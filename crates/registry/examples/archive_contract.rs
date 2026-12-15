//! Test bridge to the real reducers and parsers; stdin contains only explicit synthetic records.
use std::io::{self, BufRead, Write};

use serde_json::{Value, json};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut output = io::BufWriter::new(io::stdout().lock());
    for line in io::stdin().lock().lines() {
        let input: Value = serde_json::from_str(&line?)?;
        let record = input["record"].to_string();
        let (archived, parsed, original) = match input["agent"].as_str() {
            Some("claude-code") => {
                let archived = catch_adapter_claude_code::archive_record(&record);
                let parsed = catch_adapter_claude_code::parse_record(&archived);
                (archived, parsed, catch_adapter_claude_code::parse_record(&record))
            }
            Some("codex") => {
                let archived = catch_adapter_codex::archive_record(&record);
                let parsed = catch_adapter_codex::parse_record(&archived);
                (archived, parsed, catch_adapter_codex::parse_record(&record))
            }
            _ => return Err("expected an explicitly supported agent".into()),
        };
        let archived: Value = serde_json::from_str(&archived)?;
        writeln!(
            output,
            "{}",
            json!({"archived":archived, "events":parsed.events, "original_events":original.events})
        )?;
    }
    Ok(())
}
