//! Codex rollouts in the record shapes of `fixtures/codex/0.118.0`: the session header with
//! Codex's instructions, turn context, prompts, reasoning, shell commands whose output appears
//! in the command's end event and again as the call's output, `apply_patch` calls and replies.

use serde_json::{Value, json};

use super::filler::{Filler, Rng, day, timestamp};
use super::sink::Jsonl;

/// What Codex keeps of a long command output for the model.
const MODEL_OUTPUT: usize = 10_000;

pub struct Rollout<'a> {
    pub id: &'a str,
    pub cwd: &'a str,
    pub start_ms: u64,
    /// Decoded bytes to write; the last turn may run past it.
    pub target: u64,
    /// Length of one command's end event in the first turn, as when a command printed a whole log.
    pub long_line: usize,
}

/// `sessions/YYYY/MM/DD/rollout-YYYY-MM-DDThh-mm-ss-<id>.jsonl`, named from the start time as
/// Codex names it.
pub fn relative_path(rollout: &Rollout) -> String {
    let date = day(rollout.start_ms / 86_400_000);
    let time = timestamp(rollout.start_ms)[11..19].replace(':', "-");
    format!("sessions/{}/rollout-{date}T{time}-{}.jsonl", date.replace('-', "/"), rollout.id)
}

/// Writes the rollout and returns the time of its last record.
pub fn write(out: &mut Jsonl, rng: &mut Rng, filler: &Filler, rollout: &Rollout) -> Result<u64, String> {
    let max_output = (rollout.target / 40).clamp(2 << 10, 256 << 10) as usize;
    let mut thread = Thread { rollout, rng, filler, out, now: rollout.start_ms };
    let instructions = filler.block(thread.rng, 14_000);
    let commit = thread.rng.hex(40);
    let project = rollout.cwd.rsplit('/').next().unwrap_or_default();
    thread.emit(
        "session_meta",
        &json!({
            "base_instructions": { "text": instructions }, "cli_version": "0.118.0", "cwd": rollout.cwd,
            "git": {
                "branch": "main", "commit_hash": commit,
                "repository_url": format!("git@example.com:example/{project}.git"),
            },
            "id": rollout.id, "model_provider": "openai", "originator": "codex-tui", "source": "cli",
            "timestamp": timestamp(rollout.start_ms),
        }),
    )?;
    let developer = filler.block(thread.rng, 4000);
    thread.emit(
        "response_item",
        &json!({
            "content": [{ "text": developer, "type": "input_text" }], "role": "developer", "type": "message",
        }),
    )?;
    let mut first = true;
    while first || thread.out.bytes < rollout.target {
        thread.turn(first, max_output)?;
        first = false;
    }
    Ok(thread.now)
}

struct Thread<'a> {
    rollout: &'a Rollout<'a>,
    rng: &'a mut Rng,
    filler: &'a Filler,
    out: &'a mut Jsonl,
    now: u64,
}

impl Thread<'_> {
    fn turn(&mut self, first: bool, max_output: usize) -> Result<(), String> {
        let turn = self.rng.uuid();
        self.emit(
            "event_msg",
            &json!({
                "collaboration_mode_kind": "default", "model_context_window": 258_400, "turn_id": turn,
                "type": "task_started",
            }),
        )?;
        self.emit(
            "turn_context",
            &json!({
                "approval_policy": "on-request", "current_date": day(self.now / 86_400_000),
                "cwd": self.rollout.cwd, "model": "gpt-synthetic", "summary": "none", "timezone": "UTC",
                "sandbox_policy": {
                    "network_access": false, "type": "workspace-write", "writable_roots": [],
                },
                "turn_id": turn,
            }),
        )?;
        let prompt = self.sentence(40, 600);
        self.emit(
            "response_item",
            &json!({
                "content": [{ "text": prompt, "type": "input_text" }], "role": "user", "type": "message",
            }),
        )?;
        self.emit(
            "event_msg",
            &json!({
                "images": [], "local_images": [], "message": prompt, "text_elements": [],
                "type": "user_message",
            }),
        )?;
        if first && self.rollout.long_line > 0 {
            let output = self.filler.block(self.rng, self.rollout.long_line);
            self.exec(&turn, &output)?;
        }
        for _ in 0..=self.rng.below(4) {
            let len = self.rng.spread(200, 3000);
            let reasoning = self.filler.block(self.rng, len);
            self.emit(
                "response_item",
                &json!({
                    "content": null, "encrypted_content": reasoning, "summary": [], "type": "reasoning",
                }),
            )?;
            let size = self.rng.spread(64, max_output);
            if self.rng.one_in(3) {
                self.patch(&turn, size)?;
            } else {
                let output = self.filler.block(self.rng, size);
                self.exec(&turn, &output)?;
            }
        }
        let reply = self.sentence(80, 3000);
        self.emit(
            "event_msg",
            &json!({ "message": reply, "phase": "final_answer", "type": "agent_message" }),
        )?;
        self.emit(
            "response_item",
            &json!({
                "content": [{ "text": reply, "type": "output_text" }], "phase": "final_answer",
                "role": "assistant", "type": "message",
            }),
        )?;
        self.emit("event_msg", &json!({ "info": null, "rate_limits": null, "type": "token_count" }))?;
        self.emit(
            "event_msg",
            &json!({ "last_agent_message": reply, "turn_id": turn, "type": "task_complete" }),
        )
    }

    fn emit(&mut self, kind: &str, payload: &Value) -> Result<(), String> {
        self.now += 200 + self.rng.below(8000) as u64;
        self.out.write(&json!({ "payload": payload, "timestamp": timestamp(self.now), "type": kind }))
    }

    fn exec(&mut self, turn: &str, output: &str) -> Result<(), String> {
        let call = format!("call_synthetic{}", self.rng.hex(12));
        let command = format!("cargo test -p module-{}", self.rng.below(40));
        let cwd = self.rollout.cwd;
        let arguments = json!({ "cmd": command, "workdir": cwd }).to_string();
        self.emit(
            "response_item",
            &json!({
                "arguments": arguments, "call_id": call, "name": "exec_command", "type": "function_call",
            }),
        )?;
        self.emit(
            "event_msg",
            &json!({
                "aggregated_output": output, "call_id": call, "command": ["/bin/bash", "-lc", command],
                "cwd": cwd, "duration": { "nanos": 4167, "secs": 0 }, "exit_code": 0, "formatted_output": "",
                "parsed_cmd": [{ "cmd": command, "type": "unknown" }], "process_id": "52810",
                "source": "unified_exec_startup", "status": "completed", "stderr": "", "stdout": "",
                "turn_id": turn, "type": "exec_command_end",
            }),
        )?;
        // The filler is ASCII, so any length is a character boundary.
        let for_model = &output[..output.len().min(MODEL_OUTPUT)];
        self.emit(
            "response_item",
            &json!({ "call_id": call, "output": for_model, "type": "function_call_output" }),
        )
    }

    fn patch(&mut self, turn: &str, size: usize) -> Result<(), String> {
        let call = format!("call_synthetic{}", self.rng.hex(12));
        let path = format!("{}/src/file-{}.rs", self.rollout.cwd, self.rng.below(200));
        let content = self.filler.block(self.rng, size);
        let added = content.replace('\n', "\n+");
        let patch = format!("*** Begin Patch\n*** Add File: {path}\n+{added}\n*** End Patch");
        self.emit(
            "response_item",
            &json!({
                "call_id": call, "input": patch, "name": "apply_patch", "status": "completed",
                "type": "custom_tool_call",
            }),
        )?;
        let stdout = format!("Success. Updated the following files:\nA {path}\n");
        let mut changes = serde_json::Map::new();
        changes.insert(path, json!({ "content": content, "type": "add" }));
        self.emit(
            "event_msg",
            &json!({
                "call_id": call, "changes": changes, "status": "completed", "stderr": "", "stdout": stdout,
                "success": true, "turn_id": turn, "type": "patch_apply_end",
            }),
        )?;
        let output = json!({ "metadata": { "duration_seconds": 0.0, "exit_code": 0 }, "output": stdout });
        self.emit(
            "response_item",
            &json!({ "call_id": call, "output": output.to_string(), "type": "custom_tool_call_output" }),
        )
    }

    fn sentence(&mut self, shortest: usize, longest: usize) -> String {
        let len = self.rng.spread(shortest, longest);
        self.filler.sentence(self.rng, len)
    }
}
