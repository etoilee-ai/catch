use crate::{Redacted, redact};

#[test]
fn credential_formats_are_masked() {
    // Made-up values, put together at run time so that secret scanners reading this file do
    // not take them for real ones: the token header is {"alg":"HS256"}, its payload
    // {"sub":"12345"} and its signature "signature-value".
    let github = format!("ghp_{}", "a".repeat(36));
    let jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NSJ9", "c2lnbmF0dXJlLXZhbHVl"].join(".");
    let text = format!(
        "aws AKIAIOSFODNN7EXAMPLE, gh {github}, openai sk-proj-abcdefghijklmnopqrstuv, \
         slack xoxb-1234567890-abc, jwt {jwt}"
    );
    let redacted = redact(&text);
    assert_eq!(redacted.masked, 5, "{}", redacted.text);
    for secret in ["AKIAIOSFODNN7EXAMPLE", github.as_str(), "sk-proj", "xoxb-", "eyJhbGci"] {
        assert!(!redacted.text.contains(secret), "{secret} left in {}", redacted.text);
    }
    assert!(redacted.text.starts_with("aws [REDACTED], gh [REDACTED]"));
}

#[test]
fn a_private_key_block_is_masked_whole() {
    let text =
        "key:\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk\n-----END OPENSSH PRIVATE KEY-----\ndone";
    assert_eq!(redact(text), Redacted { text: "key:\n[REDACTED]\ndone".into(), masked: 1 });
}

#[test]
fn values_given_to_secret_names_are_masked_but_not_the_names() {
    let redacted = redact("export OPENAI_API_KEY=abc123def456 and {\"token\": \"t0k3n-value\"}");
    assert_eq!(redacted.text, "export OPENAI_API_KEY=[REDACTED] and {\"token\": \"[REDACTED]\"}");
    assert_eq!(redacted.masked, 2);
}

#[test]
fn names_with_the_keyword_inside_and_short_or_spaced_values_are_masked() {
    let text = "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI DB_PASSWORD_PROD=abc password=\"two words\" \
                accessToken: 'x1' token: abc123def.";
    let redacted = redact(text);
    assert_eq!(
        redacted.text,
        "AWS_SECRET_ACCESS_KEY=[REDACTED] DB_PASSWORD_PROD=[REDACTED] password=\"[REDACTED]\" \
         accessToken: '[REDACTED]' token: [REDACTED]."
    );
    assert_eq!(redacted.masked, 5);
}

#[test]
fn lower_case_shell_and_command_line_assignments_are_masked() {
    let redacted = redact("run --password=abcdefgh\ndb_password=letmein");
    assert_eq!(redacted.text, "run --password=[REDACTED]\ndb_password=[REDACTED]");
    assert_eq!(redacted.masked, 2);
}

#[test]
fn quotes_and_code_spans_around_an_assignment_stay_closed() {
    let redacted = redact("`API_TOKEN=abc123` and docker run -e \"DB_PASSWORD=abc123\" img");
    assert_eq!(redacted.text, "`API_TOKEN=[REDACTED]` and docker run -e \"DB_PASSWORD=[REDACTED]\" img");
}

#[test]
fn what_encloses_an_assignment_decides_how_it_is_read() {
    let text = "mysql \"--password=hunter2\" db (see DB_PASSWORD=hunter2) \
                settings.configure(DEBUG=True, SECRET_KEY=secret_key)\n\
                client = OpenAI(\n    api_key=api_key\n)\n\
                run([\"docker\", \"-e\", \"DB_PASSWORD=abc\"])";
    let redacted = redact(text);
    assert_eq!(
        redacted.text,
        "mysql \"--password=[REDACTED]\" db (see DB_PASSWORD=[REDACTED]) \
         settings.configure(DEBUG=True, SECRET_KEY=secret_key)\n\
         client = OpenAI(\n    api_key=api_key\n)\n\
         run([\"docker\", \"-e\", \"DB_PASSWORD=[REDACTED]\"])"
    );
    assert_eq!(redacted.masked, 3);
}

#[test]
fn environment_variables_in_parentheses_are_masked() {
    let redacted = redact("Set it in .env (DB_PASSWORD=letmein) and run $(env SMTP_PASSWORD=hunter cmd)");
    assert_eq!(
        redacted.text,
        "Set it in .env (DB_PASSWORD=[REDACTED]) and run $(env SMTP_PASSWORD=[REDACTED] cmd)"
    );
    assert_eq!(redacted.masked, 2);
}

#[test]
fn long_numbers_given_to_secret_names_in_calls_are_masked() {
    let text = "Settings(API_TOKEN=12345678) os.environ.update(DB_PASSWORD=12345678) token_limit: 128000 \
                \"token_budget\": 100000 TOKEN_TTL=86400 password_min_length: 12 \
                \"token_limit\": \"4096\" TOKEN_TTL=\"86400\" token_limit: 128_000 \
                ACCESS_TOKEN_EXPIRY=15m JWT_TOKEN_TIMEOUT=30s";
    let redacted = redact(text);
    assert_eq!(
        redacted.text,
        "Settings(API_TOKEN=[REDACTED]) os.environ.update(DB_PASSWORD=[REDACTED]) token_limit: 128000 \
         \"token_budget\": 100000 TOKEN_TTL=86400 password_min_length: 12 \
         \"token_limit\": \"4096\" TOKEN_TTL=\"86400\" token_limit: 128_000 \
         ACCESS_TOKEN_EXPIRY=15m JWT_TOKEN_TIMEOUT=30s"
    );
    assert_eq!(redacted.masked, 2);
}

#[test]
fn apostrophes_in_words_and_quotes_in_strings_enclose_nothing() {
    let text = "Here's the .env: DB_PASSWORD=it'sTheKey\nlogin(msg=\"don't\", password=pwd)\n\
                Use ' for the .env: DB_PASSWORD=it'sTheKey";
    let redacted = redact(text);
    assert_eq!(
        redacted.text,
        "Here's the .env: DB_PASSWORD=[REDACTED]\nlogin(msg=\"don't\", password=pwd)\n\
         Use ' for the .env: DB_PASSWORD=[REDACTED]"
    );
    assert_eq!(redacted.masked, 2);
}

#[test]
fn prefixed_strings_open_and_close_like_strings() {
    let text = "os.system(f'DB_PASSWORD=hunter ./migrate')\nlogin(f'{user}', password=pwd)";
    let redacted = redact(text);
    assert_eq!(
        redacted.text,
        "os.system(f'DB_PASSWORD=[REDACTED] ./migrate')\nlogin(f'{user}', password=pwd)"
    );
    assert_eq!(redacted.masked, 1);
}

#[test]
fn a_closing_delimiter_before_chinese_prose_stays() {
    let redacted = redact("设置 `DB_PASSWORD=hunter2`然后运行迁移，再看结果");
    assert_eq!(redacted.text, "设置 `DB_PASSWORD=[REDACTED]`然后运行迁移，再看结果");
}

#[test]
fn words_after_multibyte_punctuation_are_read_whole() {
    let redacted = redact("注意：don't forget DB_PASSWORD=hunter2");
    assert_eq!(redacted, Redacted { text: "注意：don't forget DB_PASSWORD=[REDACTED]".into(), masked: 1 });
}

#[test]
fn quoted_parts_inside_a_shell_value_are_part_of_it() {
    let redacted = redact("DB_PASSWORD=prefix\"suffix\" done");
    assert_eq!(redacted, Redacted { text: "DB_PASSWORD=[REDACTED] done".into(), masked: 1 });
}

#[test]
fn a_shell_value_is_masked_whatever_it_holds() {
    let text = "DB_PASSWORD=12345678 SMTP_PASSWORD=Summer.Sale2024 API_TOKEN=(abc)x \
                MAIL_PASSWORD=Summer[2024] TOKEN=$OTHER";
    let redacted = redact(text);
    assert_eq!(
        redacted.text,
        "DB_PASSWORD=[REDACTED] SMTP_PASSWORD=[REDACTED] API_TOKEN=[REDACTED] \
         MAIL_PASSWORD=[REDACTED] TOKEN=$OTHER"
    );
    assert_eq!(redacted.masked, 4);
}

#[test]
fn an_escaped_quote_does_not_end_a_quoted_value() {
    let text = r#"DB_PASSWORD="abc\"remaining-secret" next
{"password": "p\"w\\", "user": "me"}
SMTP_PASSWORD='C:\dir\'"#;
    let redacted = redact(text);
    assert_eq!(
        redacted.text,
        r#"DB_PASSWORD="[REDACTED]" next
{"password": "[REDACTED]", "user": "me"}
SMTP_PASSWORD='[REDACTED]'"#
    );
    assert_eq!(redacted.masked, 3);
}

#[test]
fn authorization_credentials_and_url_passwords_are_masked() {
    let text = "curl -H \"Authorization: Bearer opaque-credential-value\" https://api.example.com\n\
                headers = {\"Authorization\": \"Basic dXNlcjpwYXNz\"}\n\
                DATABASE_URL=postgres://admin:example-password@db:5432/app";
    let redacted = redact(text);
    assert_eq!(
        redacted.text,
        "curl -H \"Authorization: Bearer [REDACTED]\" https://api.example.com\n\
         headers = {\"Authorization\": \"Basic [REDACTED]\"}\n\
         DATABASE_URL=postgres://admin:[REDACTED]@db:5432/app"
    );
    assert_eq!(redacted.masked, 3);
}

#[test]
fn a_secrets_value_whose_url_password_was_masked_keeps_the_rest() {
    let redacted = redact("password: postgres://app:hunter2@db/x\nSECRET_URL=redis://:hunter2@cache");
    assert_eq!(
        redacted,
        Redacted {
            text: "password: postgres://app:[REDACTED]@db/x\nSECRET_URL=redis://:[REDACTED]@cache".into(),
            masked: 2
        }
    );
}

#[test]
fn a_mask_in_a_later_assignment_spares_no_earlier_secret() {
    let key = "sk-proj-abcdefghijklmnopqrstuv";
    let query = redact(&format!("https://api.example.com/x?password=hunter2abc&api_key={key}"));
    assert_eq!(query, Redacted { text: "https://api.example.com/x?password=[REDACTED]".into(), masked: 2 });
    let piped = redact(&format!("https://api.example.com/x?password=hunter2abc|api_key={key}"));
    assert_eq!(piped, Redacted { text: "https://api.example.com/x?password=[REDACTED]".into(), masked: 2 });
    let call = redact(&format!("connect(password=hunter2x,token={key})"));
    assert_eq!(call, Redacted { text: "connect(password=[REDACTED],token=[REDACTED])".into(), masked: 2 });
}

#[test]
fn a_value_starting_with_its_own_masked_credential_is_counted_once() {
    let text = "curl \"https://api.example.com/v1?api_key=sk-proj-abcdefghijklmnopqrstuv&format=json\"";
    assert_eq!(
        redact(text),
        Redacted { text: "curl \"https://api.example.com/v1?api_key=[REDACTED]\"".into(), masked: 1 }
    );
}

#[test]
fn variables_in_place_of_a_header_or_url_secret_stay() {
    let text = "-H \"Authorization: Bearer $TOKEN\" -H \"Authorization: Bearer ${API_TOKEN}\" \
                headers: { Authorization: `Bearer ${token}` } {\"Authorization\": f\"Bearer {token}\"} \
                Authorization: Bearer <token> Authorization uses a Bearer token-based scheme \
                postgres://user:${DB_PASSWORD}@db \"postgresql://%s:%s@%s\" https://github.com:443/a@b \
                ssh://git@github.com:22/repo";
    assert_eq!(redact(text), Redacted { text: text.into(), masked: 0 });
}

#[test]
fn a_credential_a_format_masked_is_counted_once_and_keeps_its_punctuation() {
    let token = format!("ghp_{}", "a".repeat(36));
    let redacted = redact(&format!("GITHUB_TOKEN={token}."));
    assert_eq!(redacted, Redacted { text: "GITHUB_TOKEN=[REDACTED].".into(), masked: 1 });
}

#[test]
fn masked_text_is_not_masked_or_counted_again() {
    let token = format!("ghp_{}", "a".repeat(36));
    let once = redact(&format!("password=\"two words\" token: \"{token}\""));
    assert_eq!(once.text, "password=\"[REDACTED]\" token: \"[REDACTED]\"");
    assert_eq!(once.masked, 2);
    assert_eq!(redact(&once.text), Redacted { text: once.text.clone(), masked: 0 });
    let bearer = redact(&format!("Authorization token: \"Bearer {token}\""));
    assert_eq!(bearer, Redacted { text: "Authorization token: \"[REDACTED]\"".into(), masked: 1 });
    let fallback = redact(&format!("password: \"{token} fallback-hunter2\""));
    assert_eq!(fallback, Redacted { text: "password: \"[REDACTED]\"".into(), masked: 1 });
    assert_eq!(redact(&fallback.text).masked, 0);
}

#[test]
fn code_that_computes_a_secret_is_left_as_it_is() {
    let text = "const apiKey = process.env.OPENAI_API_KEY; password: Option<String>, \
                token = localStorage.getItem(\"token\"); export TOKEN=$GITHUB_TOKEN \
                max_tokens=4096 TOKENIZERS_PARALLELISM=false MAX_TOKENS=2048 password: string \
                login(password=pwd) OpenAI(api_key=api_key) client = OpenAI(\n    api_key=api_key,\n) \
                api_key=os.getenv(\"API_KEY\") SECRET_KEY=os.environ[\"SECRET_KEY\"] \
                api_key=config['openai']";
    assert_eq!(redact(text), Redacted { text: text.into(), masked: 0 });
}

#[test]
fn ordinary_words_and_paths_survive() {
    let text = "fix the task-list on /Users/me/risk-assessment.md; the password field needs a label";
    assert_eq!(redact(text), Redacted { text: text.into(), masked: 0 });
}
