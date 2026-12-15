//! Claude Code session files in the record shapes of `fixtures/claude-code/2.1.328`: prompts,
//! thinking, tool calls whose output Claude stores twice (in `tool_result` and in
//! `toolUseResult`), replies, and the metadata records around them.

use serde_json::{Value, json};

use super::filler::{Filler, Rng, timestamp};
use super::sink::Jsonl;

const VERSION: &str = "2.1.328";

#[derive(Clone, Copy)]
pub struct Session<'a> {
    pub id: &'a str,
    pub cwd: &'a str,
    pub start_ms: u64,
    /// Decoded bytes to write; the last turn may run past it.
    pub target: u64,
    /// A sub-agent's id when this file is that sub-agent's thread of the session.
    pub agent_id: Option<&'a str>,
    /// The sub-agent this session starts in its first turn.
    pub spawns: Option<&'a str>,
    /// Length of one tool result line in the first turn, as when a command printed a whole log.
    pub long_line: usize,
}

/// Writes the session and returns the time of its last record.
pub fn write(out: &mut Jsonl, rng: &mut Rng, filler: &Filler, session: &Session) -> Result<u64, String> {
    let max_output = (session.target / 40).clamp(2 << 10, 256 << 10) as usize;
    let mut thread = Thread { session, rng, filler, out, now: session.start_ms, parent: Value::Null };
    let mut last_prompt = String::new();
    let mut first = true;
    while first || thread.out.bytes < session.target {
        last_prompt = thread.turn(first, max_output)?;
        first = false;
    }
    if session.agent_id.is_none() {
        let (id, leaf) = (session.id, thread.parent.clone());
        let title = filler.sentence(thread.rng, 30);
        thread.out.write(&json!({ "aiTitle": title, "sessionId": id, "type": "ai-title" }))?;
        thread.out.write(&json!({
            "lastPrompt": last_prompt, "leafUuid": leaf, "sessionId": id, "type": "last-prompt",
        }))?;
    }
    Ok(thread.now)
}

struct Thread<'a> {
    session: &'a Session<'a>,
    rng: &'a mut Rng,
    filler: &'a Filler,
    out: &'a mut Jsonl,
    now: u64,
    parent: Value,
}

impl Thread<'_> {
    /// One prompt and everything the agent did for it; returns the prompt.
    fn turn(&mut self, first: bool, max_output: usize) -> Result<String, String> {
        let prompt = self.sentence(40, 600);
        if self.session.agent_id.is_none() && self.rng.one_in(4) {
            self.now += 300;
            self.out.write(&json!({
                "content": prompt, "operation": "enqueue", "sessionId": self.session.id,
                "timestamp": timestamp(self.now), "type": "queue-operation",
            }))?;
        }
        let prompt_id = self.rng.uuid();
        self.emit(
            "user",
            json!({
                "message": { "content": prompt, "role": "user" },
                "origin": { "kind": "human" }, "promptId": prompt_id,
            }),
        )?;
        let message = format!("msg_synthetic{}", self.rng.hex(16));
        let signature = self.block(200, 4000);
        let thinking = json!([{ "signature": signature, "thinking": "", "type": "thinking" }]);
        self.assistant(&message, &thinking, "tool_use")?;
        if first && let Some(agent) = self.session.spawns {
            self.spawn(&message, agent)?;
        }
        if first && self.session.long_line > 0 {
            let output = self.filler.block(self.rng, self.session.long_line / 2);
            self.bash(&message, &output)?;
        }
        for _ in 0..self.rng.below(5) {
            let size = self.rng.spread(64, max_output);
            match self.rng.below(4) {
                0 => {
                    let output = self.filler.block(self.rng, size);
                    self.bash(&message, &output)?;
                }
                1 => self.read(&message, size)?,
                2 => self.write_file(&message, size)?,
                _ => self.edit(&message, size)?,
            }
        }
        let reply = self.sentence(80, 3000);
        self.assistant(&message, &json!([{ "text": reply, "type": "text" }]), "end_turn")?;
        Ok(prompt)
    }

    /// A record with the envelope every conversation record carries, chained to the previous one.
    fn emit(&mut self, kind: &str, fields: Value) -> Result<(), String> {
        self.now += 200 + self.rng.below(8000) as u64;
        let uuid = self.rng.uuid();
        let mut record = json!({
            "cwd": self.session.cwd, "entrypoint": "cli", "gitBranch": "main",
            "isSidechain": self.session.agent_id.is_some(), "parentUuid": self.parent,
            "sessionId": self.session.id, "timestamp": timestamp(self.now), "type": kind,
            "userType": "external", "uuid": uuid, "version": VERSION,
        });
        if let (Value::Object(record), Value::Object(fields)) = (&mut record, fields) {
            record.extend(fields);
            if let Some(agent) = self.session.agent_id {
                record.insert("agentId".to_owned(), agent.into());
            }
        }
        self.out.write(&record)?;
        self.parent = uuid.into();
        Ok(())
    }

    fn assistant(&mut self, message: &str, content: &Value, stop: &str) -> Result<(), String> {
        let usage = json!({
            "cache_creation_input_tokens": self.rng.below(30_000),
            "cache_read_input_tokens": self.rng.below(200_000), "input_tokens": self.rng.below(50),
            "output_tokens": self.rng.below(4000), "service_tier": "standard",
        });
        let request = format!("req_synthetic{}", self.rng.hex(16));
        self.emit(
            "assistant",
            json!({
                "message": {
                    "content": content, "id": message, "model": "claude-synthetic", "role": "assistant",
                    "stop_reason": stop, "stop_sequence": null, "type": "message", "usage": usage,
                },
                "requestId": request,
            }),
        )
    }

    /// A tool call and the user record that carries its result.
    fn tool(
        &mut self,
        message: &str,
        name: &str,
        input: &Value,
        text: &str,
        result: &Value,
    ) -> Result<(), String> {
        let id = format!("toolu_synthetic{}", self.rng.hex(16));
        let call = json!([{ "id": id, "input": input, "name": name, "type": "tool_use" }]);
        self.assistant(message, &call, "tool_use")?;
        let caller = self.parent.clone();
        self.emit(
            "user",
            json!({
                "message": {
                    "content": [{ "content": text, "tool_use_id": id, "type": "tool_result" }],
                    "role": "user",
                },
                "sourceToolAssistantUUID": caller, "toolUseResult": result,
            }),
        )
    }

    fn bash(&mut self, message: &str, output: &str) -> Result<(), String> {
        let command = format!("cargo test -p module-{} -- --nocapture", self.rng.below(40));
        let input = json!({ "command": command, "description": self.sentence(30, 60) });
        let result = json!({
            "interrupted": false, "isImage": false, "noOutputExpected": false, "stderr": "",
            "stdout": output,
        });
        self.tool(message, "Bash", &input, output, &result)
    }

    fn read(&mut self, message: &str, size: usize) -> Result<(), String> {
        let path = self.path("rs");
        let content = self.filler.block(self.rng, size);
        let lines = content.lines().count();
        let result = json!({
            "file": {
                "content": content, "filePath": path, "numLines": lines, "startLine": 1, "totalLines": lines,
            },
            "type": "text",
        });
        self.tool(message, "Read", &json!({ "file_path": path }), &content, &result)
    }

    fn write_file(&mut self, message: &str, size: usize) -> Result<(), String> {
        let extension = ["md", "html", "rs", "ts"][self.rng.below(4)];
        let path = self.path(extension);
        let content = self.filler.block(self.rng, size);
        let input = json!({ "content": content, "file_path": path });
        let result = json!({
            "content": content, "filePath": path, "originalFile": null, "structuredPatch": [],
            "type": "create", "userModified": false,
        });
        self.tool(message, "Write", &input, &format!("File created successfully at: {path}"), &result)
    }

    fn edit(&mut self, message: &str, size: usize) -> Result<(), String> {
        let path = self.path("rs");
        let (old, new) = (self.sentence(20, 40), self.sentence(20, 60));
        let original = self.filler.block(self.rng, size);
        let input = json!({ "file_path": path, "new_string": new, "old_string": old, "replace_all": false });
        let result = json!({
            "filePath": path, "newString": new, "oldString": old, "originalFile": original,
            "replaceAll": false, "structuredPatch": [], "userModified": false,
        });
        self.tool(
            message,
            "Edit",
            &input,
            &format!("The file {path} has been updated successfully."),
            &result,
        )
    }

    fn spawn(&mut self, message: &str, agent: &str) -> Result<(), String> {
        let input = json!({
            "description": self.sentence(20, 40), "prompt": self.sentence(60, 300),
            "run_in_background": false, "subagent_type": "Explore",
        });
        let report = self.sentence(100, 600);
        let result = json!({
            "agentId": agent, "agentType": "Explore", "content": [{ "text": report, "type": "text" }],
        });
        self.tool(message, "Agent", &input, &report, &result)
    }

    fn sentence(&mut self, shortest: usize, longest: usize) -> String {
        let len = self.rng.spread(shortest, longest);
        self.filler.sentence(self.rng, len)
    }

    fn block(&mut self, shortest: usize, longest: usize) -> String {
        let len = self.rng.spread(shortest, longest);
        self.filler.block(self.rng, len)
    }

    fn path(&mut self, extension: &str) -> String {
        format!("{}/src/file-{}.{extension}", self.session.cwd, self.rng.below(200))
    }
}
