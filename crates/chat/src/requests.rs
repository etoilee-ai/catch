use catch_domain::{ChatChoice, ChatRequest};
use serde_json::{Value, json};

use super::{ChatError, state::string};

pub(super) fn permission(value: &Value) -> ChatRequest {
    ChatRequest {
        id: String::new(),
        kind: "permission".into(),
        title: value["title"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| string(&value["toolCall"], "title")),
        schema: None,
        choices: value["options"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|o| ChatChoice {
                id: string(o, "optionId"),
                name: string(o, "name"),
                kind: string(o, "kind"),
            })
            .collect(),
    }
}

pub(super) fn validate(request: &ChatRequest, answer: &Value) -> Result<(), ChatError> {
    if request.kind == "permission" {
        if answer["outcome"]["outcome"] == "cancelled" {
            return Ok(());
        }
        if answer["outcome"]["outcome"] == "selected"
            && request.choices.iter().any(|c| answer["outcome"]["optionId"] == c.id)
        {
            return Ok(());
        }
        return Err(ChatError::Issue(catch_domain::ChatIssue::InvalidPermission));
    }
    if answer["action"] == "cancel" || answer["action"] == "decline" {
        return Ok(());
    }
    if answer["action"] != "accept" {
        return Err(ChatError::Issue(catch_domain::ChatIssue::UnknownFormAnswer));
    }
    let schema: Value = serde_json::from_str(request.schema.as_deref().unwrap_or("{}"))?;
    validate_form(&schema, &answer["content"])
}

/// ACP forms are flat objects. Check the supported schema constraints again in the engine;
/// a stale or modified UI response cannot grant an option the agent never offered.
fn validate_form(schema: &Value, content: &Value) -> Result<(), ChatError> {
    let fail = || ChatError::Issue(catch_domain::ChatIssue::InvalidFormAnswer);
    let fields = content.as_object().ok_or_else(fail)?;
    let properties = schema["properties"].as_object().ok_or_else(fail)?;
    for key in schema["required"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        if !fields.contains_key(key) {
            return Err(fail());
        }
    }
    for (key, value) in fields {
        let rule = properties.get(key).ok_or_else(fail)?;
        let valid = match rule["type"].as_str() {
            Some("string") => value.is_string(),
            Some("boolean") => value.is_boolean(),
            Some("integer") => value.is_i64() || value.is_u64(),
            Some("number") => value.is_number(),
            Some("array") => value.as_array().is_some_and(|a| a.iter().all(Value::is_string)),
            _ => false,
        };
        if !valid {
            return Err(fail());
        }
        if let Some(choices) = rule["enum"].as_array()
            && !choices.contains(value)
        {
            return Err(fail());
        }
        if let Some(choices) = rule["oneOf"].as_array()
            && !choices.iter().any(|c| c["const"] == *value)
        {
            return Err(fail());
        }
        if let Some(text) = value.as_str() {
            let len = text.chars().count() as u64;
            if rule["minLength"].as_u64().is_some_and(|n| len < n)
                || rule["maxLength"].as_u64().is_some_and(|n| len > n)
            {
                return Err(fail());
            }
        }
        if let Some(number) = value.as_f64()
            && (rule["minimum"].as_f64().is_some_and(|n| number < n)
                || rule["maximum"].as_f64().is_some_and(|n| number > n))
        {
            return Err(fail());
        }
        if let Some(items) = value.as_array() {
            let len = items.len() as u64;
            if rule["minItems"].as_u64().is_some_and(|n| len < n)
                || rule["maxItems"].as_u64().is_some_and(|n| len > n)
            {
                return Err(fail());
            }
            if let Some(choices) = rule["items"]["anyOf"].as_array()
                && items.iter().any(|v| !choices.iter().any(|c| c["const"] == *v))
            {
                return Err(fail());
            }
            if let Some(choices) = rule["items"]["enum"].as_array()
                && items.iter().any(|v| !choices.contains(v))
            {
                return Err(fail());
            }
        }
    }
    Ok(())
}

pub(super) fn cancelled_permission() -> Value {
    json!({"outcome":{"outcome":"cancelled"}})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_ids_must_belong_to_the_pending_request() {
        let request = permission(&json!({"toolCall":{"title":"write"}, "options":[
            {"optionId":"one", "name":"Once", "kind":"allow_once"}]}));
        assert!(validate(&request, &json!({"outcome":{"outcome":"selected","optionId":"all"}})).is_err());
        assert!(validate(&request, &json!({"outcome":{"outcome":"selected","optionId":"one"}})).is_ok());
        assert!(validate(&request, &cancelled_permission()).is_ok());
    }

    #[test]
    fn required_questions_cannot_be_skipped_or_answered_with_other_choices() {
        let schema =
            json!({"properties":{"choice":{"type":"string","enum":["a","b"]}},"required":["choice"]});
        assert!(validate_form(&schema, &json!({})).is_err());
        assert!(validate_form(&schema, &json!({"choice":"c"})).is_err());
        assert!(validate_form(&schema, &json!({"choice":"b"})).is_ok());
    }
}
