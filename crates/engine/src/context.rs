//! Text the user carries into an agent: one conversation's context (FR-18) and today's
//! conversations (FR-30), as Markdown with secrets masked (NFR-08). Only what was said and what can
//! be counted goes in; nothing is summarised.

use std::fmt::Write as _;
use std::path::Path;

use catch_domain::{
    AgentInfo, ContextOrigin, ContextText, Language, Message, Millis, Sender, SessionSummary,
};
use catch_store::Reader;

use crate::EngineError;

mod project;
pub use project::project_context;

/// Persistent Markdown exports use the same default language as CLI context exports.
/// Changing the interface language should never move a user's files.
pub(crate) const UNNAMED_CONVERSATION: &str = "未命名会话";

/// How many of the last turns a conversation's context carries.
const TURNS: u32 = 3;
/// How many messages the user did not write a context carries: the first, which says what the
/// conversation was started with, and the latest ones, which hold an automated task's revisions.
const CARRIED_FIRST: usize = 1;
const CARRIED_LATEST: usize = 2;
/// An agent's reply is cut here; the beginning says what it did, and the receiving agent can ask.
const REPLY_CHARS: usize = 800;
/// Today's list shows each conversation's first prompt on one line, cut here.
const LINE_CHARS: usize = 120;
/// Today's list names this many changed files per conversation, then counts the rest.
const FILES_SHOWN: usize = 10;

struct Words {
    context_title: &'static str,
    source: &'static str,
    project: &'static str,
    unclassified: &'static str,
    pending_grouping: &'static str,
    first_prompt: &'static str,
    carried: &'static str,
    task: &'static str,
    recent: &'static str,
    user: &'static str,
    files_changed: &'static str,
    no_text: &'static str,
    cut: &'static str,
    carried_cut: fn(usize) -> String,
    today_title: fn(usize) -> String,
    nothing_today: &'static str,
    changed: &'static str,
    more_files: fn(usize) -> String,
    by_agent: fn(&str) -> String,
    separator: &'static str,
    list_separator: &'static str,
    project_title: fn(&str) -> String,
    purpose_edited: &'static str,
    purpose_readme: &'static str,
    purpose_first_prompt: &'static str,
    latest_conversations: &'static str,
    more_conversations: fn(u32) -> String,
    latest_artifacts: &'static str,
    more_artifacts: fn(usize) -> String,
}

fn words(language: Language) -> Words {
    match language {
        Language::Zh => Words {
            context_title: "接着这个对话继续",
            source: "来源",
            project: "项目",
            unclassified: "未归类",
            pending_grouping: "待确认归属",
            first_prompt: "用户说的第一句话",
            carried: "接力带来的上下文",
            task: "自动任务（不是用户的原话）",
            recent: "最近几轮",
            user: "用户",
            files_changed: "改动的文件",
            no_text: "（没有文字输入）",
            cut: "……（后面省略）",
            carried_cut: |rest| format!("……（中间省略 {rest} 条）"),
            today_title: |count| format!("今天的对话（{count} 个）"),
            nothing_today: "今天还没有对话。",
            changed: "改动",
            more_files: |rest| format!(" 等，另有 {rest} 个"),
            by_agent: |agent| format!("（{agent}）"),
            separator: "：",
            list_separator: "、",
            project_title: |project| format!("项目上下文：{project}"),
            purpose_edited: "这是做什么的",
            purpose_readme: "这是做什么的（取自 README）",
            purpose_first_prompt: "这是做什么的（用户在这个项目里说的第一句话）",
            latest_conversations: "最近的对话",
            more_conversations: |rest| format!("另有 {rest} 个更早的对话"),
            latest_artifacts: "最近写出的资料",
            more_artifacts: |rest| format!("另有 {rest} 份"),
        },
        Language::En => Words {
            context_title: "Continuing this conversation",
            source: "Source",
            project: "Project",
            unclassified: "Unclassified",
            pending_grouping: "Pending project grouping",
            first_prompt: "The user's first message",
            carried: "Context carried into this conversation",
            task: "Automated task (not the user's words)",
            recent: "Latest turns",
            user: "User",
            files_changed: "Files changed",
            no_text: "(no text input)",
            cut: "… (cut)",
            carried_cut: |rest| format!("… ({rest} in between not shown)"),
            today_title: |count| format!("Today's conversations ({count})"),
            nothing_today: "No conversations today yet.",
            changed: "Changed",
            more_files: |rest| format!(" and {rest} more"),
            by_agent: |agent| format!(" ({agent})"),
            separator: ": ",
            list_separator: ", ",
            project_title: |project| format!("Project context: {project}"),
            purpose_edited: "What it is for",
            purpose_readme: "What it is for (from its README)",
            purpose_first_prompt: "What it is for (the user's first message in it)",
            latest_conversations: "Latest conversations",
            more_conversations: |rest| format!("{rest} earlier conversations not listed"),
            latest_artifacts: "Latest artifacts",
            more_artifacts: |rest| format!("{rest} more not listed"),
        },
    }
}

/// One conversation as context for another agent: where it ran, the user's first message when the
/// last turns do not begin with it, those turns and the files it changed.
pub fn session_context(
    reader: &Reader,
    agents: &[AgentInfo],
    agent: &str,
    session_id: &str,
    language: Language,
) -> Result<ContextText, EngineError> {
    let w = words(language);
    let session = reader.session(agent, session_id)?.ok_or_else(|| EngineError::UnknownSession {
        agent: agent.to_owned(),
        session_id: session_id.to_owned(),
    })?;
    let agent_name = agent_name(agents, agent);
    let mut masker = Masker::default();
    let mut out = format!("# {}\n\n", w.context_title);
    let _ = writeln!(out, "- {}{}{agent_name}", w.source, w.separator);
    let _ = writeln!(
        out,
        "- {}{}{}",
        w.project,
        w.separator,
        masker.mask(&project_label(&session.project_id, &w))
    );
    // Without the context a conversation began from, the next agent would lose the task it
    // continues; an automated task's latest turns hold its revisions. Each run of one origin
    // keeps its first and latest messages under its own heading.
    let carried = reader.carried_context(agent, session_id)?;
    for run in carried.chunk_by(|a, b| a.0 == b.0) {
        let title = match run[0].0 {
            ContextOrigin::Relay => w.carried,
            ContextOrigin::Task => w.task,
        };
        let _ = writeln!(out, "\n## {title}\n");
        let omitted = run.len().saturating_sub(CARRIED_FIRST + CARRIED_LATEST);
        let mut pieces: Vec<String> = Vec::new();
        for (index, (_, text)) in run.iter().enumerate() {
            if index == CARRIED_FIRST && omitted > 0 {
                pieces.push(format!("{}\n", (w.carried_cut)(omitted)));
            }
            if !(CARRIED_FIRST..CARRIED_FIRST + omitted).contains(&index) {
                pieces.push(quoted(&masker.mask(text)));
            }
        }
        out.push_str(&pieces.join("\n"));
    }
    let turns = reader.recent_turns(agent, session_id, TURNS)?;
    if session.turn_count > TURNS || turns.is_empty() {
        let _ = writeln!(out, "\n## {}\n", w.first_prompt);
        out.push_str(&quoted(&masker.mask(session.first_prompt.as_deref().unwrap_or(w.no_text))));
    }
    if !turns.is_empty() {
        let _ = writeln!(out, "\n## {}\n", w.recent);
        let turns: Vec<String> =
            turns.iter().map(|message| turn(message, &w, &agent_name, &mut masker)).collect();
        out.push_str(&turns.join("\n"));
    }
    let files = reader.files_written_in(agent, session_id)?;
    if !files.is_empty() {
        let _ = writeln!(out, "\n## {}\n", w.files_changed);
        for file in &files {
            let _ = writeln!(out, "- {}", masker.mask(file));
        }
    }
    Ok(masker.text(out))
}

/// The conversations with activity since `since` (the start of the user's day), by project, with
/// each one's first message, agent and changed files.
pub fn today(
    reader: &Reader,
    agents: &[AgentInfo],
    since: Millis,
    language: Language,
) -> Result<ContextText, EngineError> {
    let w = words(language);
    let mut masker = Masker::default();
    let sessions = reader.sessions_since(since)?;
    if sessions.is_empty() {
        return Ok(masker.text(format!("{}\n", w.nothing_today)));
    }
    let mut out = format!("# {}\n", (w.today_title)(sessions.len()));
    // Projects in the order of their latest conversation, as `sessions` is newest first.
    let mut projects: Vec<&str> = Vec::new();
    for session in &sessions {
        if !projects.contains(&session.project_id.as_str()) {
            projects.push(&session.project_id);
        }
    }
    for project in projects {
        let in_project: Vec<&SessionSummary> = sessions.iter().filter(|s| s.project_id == project).collect();
        let _ = writeln!(out, "\n## {}\n", masker.mask(&project_label(project, &w)));
        for session in in_project {
            let prompt = session
                .first_prompt
                .as_deref()
                .map_or_else(|| w.no_text.to_owned(), |prompt| one_line(&masker.mask(prompt)));
            let _ = writeln!(out, "- {prompt}{}", (w.by_agent)(&agent_name(agents, session.agent.as_str())));
            let files = reader.files_written_in(session.agent.as_str(), &session.session_id)?;
            if !files.is_empty() {
                let names: Vec<&str> = files.iter().take(FILES_SHOWN).map(|f| file_name(f)).collect();
                let rest = files.len().saturating_sub(FILES_SHOWN);
                let more = if rest > 0 { (w.more_files)(rest) } else { String::new() };
                let names = masker.mask(&names.join(w.list_separator));
                let _ = writeln!(out, "  - {}{}{names}{more}", w.changed, w.separator);
            }
        }
    }
    Ok(masker.text(out))
}

/// Masks each part of the text that comes from a session as it goes in: a message before it is
/// shortened, since a cut through a secret leaves a part no pattern recognises, and the paths and
/// names around it. The finished text is not read again: a cut makes no new secret, while a cut
/// call (`api_key=os.ge…`) or mask (`API_TOKEN=[RE…`) would pass for a literal value.
#[derive(Default)]
struct Masker {
    masked: u32,
}

impl Masker {
    fn mask(&mut self, text: &str) -> String {
        let redacted = catch_redact::redact(text);
        self.masked += redacted.masked;
        redacted.text
    }

    fn text(self, markdown: String) -> ContextText {
        ContextText { markdown, masked: self.masked }
    }
}

fn agent_name(agents: &[AgentInfo], agent: &str) -> String {
    agents
        .iter()
        .find(|info| info.id.as_str() == agent)
        .map_or_else(|| agent.to_owned(), |info| info.name.clone())
}

/// A project as its directory's name with the full path, or "unclassified".
fn project_label(project_id: &str, w: &Words) -> String {
    if project_id.is_empty() {
        return w.unclassified.to_owned();
    }
    if project_id == catch_domain::PENDING_PROJECT_ID {
        return w.pending_grouping.to_owned();
    }
    format!("{} ({project_id})", file_name(project_id))
}

fn file_name(path: &str) -> &str {
    Path::new(path).file_name().and_then(|name| name.to_str()).unwrap_or(path)
}

fn turn(message: &Message, w: &Words, agent_name: &str, masker: &mut Masker) -> String {
    let text = masker.mask(&message.text);
    let (who, text) = match message.sender {
        Sender::User => (w.user, text),
        Sender::Agent => (agent_name, cut(&text, REPLY_CHARS, w.cut)),
    };
    format!("**{who}{}**\n\n{}", w.separator.trim_end(), quoted(&text))
}

/// `text` as a Markdown quote, every line marked, so its own Markdown stays inside it.
fn quoted(text: &str) -> String {
    text.trim()
        .lines()
        .map(|line| if line.is_empty() { ">\n".to_owned() } else { format!("> {line}\n") })
        .collect()
}

fn one_line(text: &str) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    cut(&line, LINE_CHARS, "…")
}

fn cut(text: &str, chars: usize, marker: &str) -> String {
    match text.char_indices().nth(chars) {
        Some((end, _)) => format!("{}{marker}", &text[..end]),
        None => text.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use catch_domain::{Cursor, Event, FileRole, Fingerprint, ParsedRecord, ProjectAssignment, WriteAction};
    use catch_store::{FileKey, Writer};

    use super::*;

    fn record(at: i64, event: Event) -> ParsedRecord {
        ParsedRecord {
            session_id: Some("s1".into()),
            at: Some(at),
            cwd: Some("/w/shop".into()),
            events: vec![event],
            ..Default::default()
        }
    }

    /// A store holding conversation `s1` of `claude-code` in project `/w/shop`.
    fn store(records: &[ParsedRecord]) -> (tempfile::TempDir, Writer) {
        let dir = tempfile::tempdir().expect("a temporary directory");
        let mut writer = Writer::open(dir.path()).expect("the store opens");
        let cursor = Cursor {
            offset: 1,
            fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
            size: 1,
            modified: 0,
            compressed: false,
        };
        let lines: Vec<String> = records.iter().map(|_| "{}".to_owned()).collect();
        writer
            .append(FileKey { agent: "claude-code", path: "/s1.jsonl" }, FileRole::Main, &cursor, &lines, 1)
            .expect("records are archived");
        for work in writer.reader().pending_index_work().expect("index work") {
            let parsed: Vec<_> = (work.from_seq..).zip(records.iter().cloned()).collect();
            let next = work.from_seq + parsed.len() as u64;
            writer.apply_index(&work, &parsed, next).expect("records are indexed");
        }
        writer
            .set_projects(&[(
                "claude-code".into(),
                "s1".into(),
                ProjectAssignment::Project { root: "/w/shop".into() },
            )])
            .expect("grouped");
        (dir, writer)
    }

    fn agents() -> Vec<AgentInfo> {
        vec![crate::test_support::agent_info("claude-code", "Claude Code", true)]
    }

    #[test]
    fn an_automated_task_carries_its_first_and_latest_turns_and_says_what_it_left_out() {
        let task = |at: i64| {
            record(
                at,
                Event::Context { text: format!("turn {at}"), origin: catch_domain::ContextOrigin::Task },
            )
        };
        let relay =
            record(0, Event::Context { text: "relayed".into(), origin: catch_domain::ContextOrigin::Relay });
        let (_dir, writer) = store(&std::iter::once(relay).chain((1..=6).map(task)).collect::<Vec<_>>());
        let context = session_context(writer.reader(), &agents(), "claude-code", "s1", Language::Zh)
            .expect("the context");
        // What was left out is said under the heading of what it was.
        let carried = context.markdown.split("## 接力带来的上下文\n\n").nth(1).expect("the relay");
        assert!(
            carried.starts_with(
                "> relayed\n\n## 自动任务（不是用户的原话）\n\n> turn 1\n\n……（中间省略 3 条）\n\n> turn 5\n\n> turn 6\n"
            ),
            "{carried}"
        );
    }

    #[test]
    fn a_conversation_carries_its_words_turns_and_files_with_secrets_masked() {
        let (_dir, writer) = store(&[
            record(1, Event::Prompt { text: "修复登录页\n用 OPENAI_API_KEY=abc123def456 测试".into() }),
            record(2, Event::Reply { text: "已修复".into() }),
            record(3, Event::FileWritten { path: "/w/shop/login.ts".into(), action: WriteAction::Modified }),
        ]);
        let context = session_context(writer.reader(), &agents(), "claude-code", "s1", Language::Zh)
            .expect("the context");
        assert_eq!(context.masked, 1);
        assert_eq!(
            context.markdown,
            "# 接着这个对话继续\n\n- 来源：Claude Code\n- 项目：shop (/w/shop)\n\n## 最近几轮\n\n\
             **用户：**\n\n> 修复登录页\n> 用 OPENAI_API_KEY=[REDACTED] 测试\n\n\
             **Claude Code：**\n\n> 已修复\n\n## 改动的文件\n\n- /w/shop/login.ts\n"
        );
        let unknown = session_context(writer.reader(), &agents(), "claude-code", "s2", Language::En);
        assert!(matches!(unknown, Err(EngineError::UnknownSession { .. })));
    }

    #[test]
    fn the_first_message_is_added_when_the_last_turns_leave_it_out() {
        let prompts: Vec<_> =
            (1..=4).map(|at| record(at, Event::Prompt { text: format!("prompt {at}") })).collect();
        let (_dir, writer) = store(&prompts);
        let context = session_context(writer.reader(), &agents(), "claude-code", "s1", Language::En)
            .expect("the context")
            .markdown;
        assert!(
            context.contains("## The user's first message\n\n> prompt 1\n\n## Latest turns\n"),
            "{context}"
        );
        assert!(context.ends_with("**User:**\n\n> prompt 4\n"), "{context}");
        assert!(!context.contains("> prompt 1\n\n**User"), "{context}");
    }

    #[test]
    fn todays_list_groups_conversations_by_project() {
        let (_dir, writer) = store(&[
            record(10, Event::Prompt { text: "把结论整理成   一份 md 文件".into() }),
            record(11, Event::FileWritten { path: "/w/shop/notes.md".into(), action: WriteAction::Created }),
        ]);
        let list = today(writer.reader(), &agents(), 5, Language::Zh).expect("today's list");
        assert_eq!(
            list.markdown,
            "# 今天的对话（1 个）\n\n## shop (/w/shop)\n\n- 把结论整理成 一份 md 文件（Claude Code）\n  - 改动：notes.md\n"
        );
        assert_eq!(
            today(writer.reader(), &agents(), 12, Language::En).expect("empty").markdown,
            "No conversations today yet.\n"
        );
    }

    #[test]
    fn a_secret_is_masked_before_its_message_is_cut() {
        let key = format!(
            "-----BEGIN OPENSSH PRIVATE KEY-----\n{}\n-----END OPENSSH PRIVATE KEY-----",
            "b3BlbnNzaC1rZXk".repeat(60)
        );
        let token = format!("ghp_{}", "a".repeat(36));
        let (_dir, writer) = store(&[
            record(10, Event::Prompt { text: format!("{} {token}", "看".repeat(100)) }),
            record(11, Event::Reply { text: format!("{}\n{key}", "好".repeat(790)) }),
        ]);
        let context = session_context(writer.reader(), &agents(), "claude-code", "s1", Language::Zh)
            .expect("the context");
        assert!(!context.markdown.contains("b3BlbnNzaC1rZXk"), "{}", context.markdown);
        assert_eq!(context.masked, 2);
        let list = today(writer.reader(), &agents(), 5, Language::Zh).expect("today's list");
        assert!(!list.markdown.contains("ghp_"), "{}", list.markdown);
        assert_eq!(list.masked, 1);
    }

    #[test]
    fn a_cut_reply_is_not_read_for_secrets_again() {
        let (_dir, writer) = store(&[
            record(10, Event::Prompt { text: "one".into() }),
            record(11, Event::Reply { text: format!("{} api_key=os.getenv(\"API_KEY\")", "好".repeat(786)) }),
            record(12, Event::Prompt { text: "two".into() }),
            record(13, Event::Reply { text: format!("{} API_TOKEN=abc123def", "好".repeat(786)) }),
        ]);
        let context = session_context(writer.reader(), &agents(), "claude-code", "s1", Language::En)
            .expect("the context");
        assert!(context.markdown.contains(" api_key=os.ge… (cut)\n"), "{}", context.markdown);
        assert!(context.markdown.contains(" API_TOKEN=[RE… (cut)\n"), "{}", context.markdown);
        assert_eq!(context.masked, 1);
    }

    #[test]
    fn long_replies_are_cut_where_they_are_marked() {
        assert_eq!(cut("一二三四", 2, "…"), "一二…");
        assert_eq!(cut("一二", 2, "…"), "一二");
    }
}
