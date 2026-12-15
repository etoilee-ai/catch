//! A project as context for another agent (FR-18, project level): what it is for, its latest
//! conversations and the artifacts written most recently, as Markdown with secrets masked.

use std::fmt::Write as _;

use catch_domain::{AgentInfo, ContextText, HostEnv, Language, PurposeSource};
use catch_store::Reader;

use super::{Masker, agent_name, one_line, project_label, quoted, words};
use crate::folders::Folders;
use crate::{EngineError, artifact, overview};

/// The text names this many of the latest conversations and of the latest artifacts and counts
/// the rest; the receiving agent can open the project for more.
const SHOWN: u32 = 10;

/// `project_id` (`""` for unclassified conversations) as Markdown: what it is for and where that
/// was read, each latest conversation's first message on one line with its agent, and the paths
/// of the artifacts still on disk, newest first.
pub fn project_context(
    reader: &Reader,
    host: &HostEnv,
    agents: &[AgentInfo],
    project_id: &str,
    language: Language,
    instructions: &[&str],
) -> Result<ContextText, EngineError> {
    let w = words(language);
    let mut masker = Masker::default();
    let mut out = format!("# {}\n", (w.project_title)(&masker.mask(&project_label(project_id, &w))));
    let (_, first_prompt) = reader.project_beginning(project_id)?;
    if let Some(purpose) = overview::purpose(reader, &Folders::read(reader, host)?, project_id, first_prompt)?
    {
        let heading = match purpose.source {
            PurposeSource::Edited => w.purpose_edited,
            PurposeSource::Readme => w.purpose_readme,
            PurposeSource::FirstPrompt => w.purpose_first_prompt,
        };
        let _ = writeln!(out, "\n## {heading}\n");
        out.push_str(&quoted(&masker.mask(&purpose.text)));
    }
    let page = reader.sessions(Some(project_id), None, false, SHOWN)?;
    if !page.sessions.is_empty() {
        let _ = writeln!(out, "\n## {}\n", w.latest_conversations);
        for session in &page.sessions {
            let prompt = session
                .first_prompt
                .as_deref()
                .map_or_else(|| w.no_text.to_owned(), |prompt| one_line(&masker.mask(prompt)));
            let _ = writeln!(out, "- {prompt}{}", (w.by_agent)(&agent_name(agents, session.agent.as_str())));
        }
        let rest = page.total.saturating_sub(u32::try_from(page.sessions.len()).unwrap_or(u32::MAX));
        if rest > 0 {
            let _ = writeln!(out, "- {}", (w.more_conversations)(rest));
        }
    }
    // A moved or deleted file is no use to the agent the text is pasted into.
    let artifacts: Vec<String> = artifact::artifacts(reader, host, Some(project_id), instructions)?
        .into_iter()
        .filter(|artifact| !artifact.missing)
        .map(|artifact| artifact.path)
        .collect();
    if !artifacts.is_empty() {
        let _ = writeln!(out, "\n## {}\n", w.latest_artifacts);
        for path in artifacts.iter().take(SHOWN as usize) {
            let _ = writeln!(out, "- {}", masker.mask(path));
        }
        let rest = artifacts.len().saturating_sub(SHOWN as usize);
        if rest > 0 {
            let _ = writeln!(out, "- {}", (w.more_artifacts)(rest));
        }
    }
    Ok(masker.text(out))
}

#[cfg(test)]
mod tests {
    use catch_domain::{Event, Language, ParsedRecord, WriteAction};
    use catch_store::FileKey;

    use super::project_context;
    use crate::overview::project_overview;
    use crate::test_support::{add_records, dir, engine};

    #[test]
    fn a_project_carries_what_it_is_for_its_latest_conversations_and_artifacts() {
        let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let shop = dir(home.path(), "shop");
        std::fs::write(shop.join("README.md"), "# shop\n\nThe storefront.\n").unwrap();
        std::fs::write(shop.join("notes.md"), "notes").unwrap();
        let mut engine = engine(data.path(), home.path());
        let record = |session: &str, cwd: &std::path::Path, at, event| ParsedRecord {
            session_id: Some(session.into()),
            at: Some(at),
            cwd: Some(cwd.to_string_lossy().into_owned()),
            events: vec![event],
            ..Default::default()
        };
        let written = |name: &str| Event::FileWritten {
            path: shop.join(name).to_string_lossy().into_owned(),
            action: WriteAction::Created,
        };
        add_records(
            &mut engine.store,
            "s1",
            &[
                record(
                    "s1",
                    &shop,
                    1,
                    Event::Prompt { text: "Fix login\nwith OPENAI_API_KEY=abc123def456".into() },
                ),
                record("s1", &shop, 2, written("notes.md")),
                record("s1", &shop, 3, written("gone.md")),
            ],
        );
        add_records(
            &mut engine.store,
            "s2",
            &[record("s2", home.path(), 4, Event::Prompt { text: "hi".into() })],
        );
        engine.sync().unwrap();
        let agents = [crate::test_support::agent_info("claude-code", "Claude Code", true)];
        let shop_id = shop.to_string_lossy().into_owned();

        let context =
            project_context(engine.reader(), &engine.host, &agents, &shop_id, Language::En, &[]).unwrap();
        assert_eq!(
            context.markdown,
            format!(
                "# Project context: shop ({shop_id})\n\n## What it is for (from its README)\n\n> The storefront.\n\n\
                 ## Latest conversations\n\n- Fix login with OPENAI_API_KEY=[REDACTED] (Claude Code)\n\n\
                 ## Latest artifacts\n\n- {}\n",
                shop.join("notes.md").display()
            )
        );
        assert_eq!(context.masked, 1);

        let unclassified =
            project_context(engine.reader(), &engine.host, &agents, "", Language::Zh, &[]).unwrap();
        assert_eq!(unclassified.markdown, "# 项目上下文：未归类\n\n## 最近的对话\n\n- hi（Claude Code）\n");
    }

    #[test]
    fn a_conversation_archived_in_its_agent_says_nothing_of_what_the_project_is_for() {
        let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let app = dir(home.path(), "app");
        let mut engine = engine(data.path(), home.path());
        for (session, at, text) in [("old", 1, "Old plan"), ("new", 2, "Current plan")] {
            let record = ParsedRecord {
                session_id: Some(session.into()),
                at: Some(at),
                cwd: Some(app.to_string_lossy().into_owned()),
                events: vec![Event::Prompt { text: text.into() }],
                ..Default::default()
            };
            add_records(&mut engine.store, session, &[record]);
        }
        engine.store.set_archived(FileKey { agent: "claude-code", path: "/old.jsonl" }, true).unwrap();
        engine.sync().unwrap();
        let agents = [crate::test_support::agent_info("claude-code", "Claude Code", true)];
        let app_id = app.to_string_lossy().into_owned();

        let context =
            project_context(engine.reader(), &engine.host, &agents, &app_id, Language::En, &[]).unwrap();
        assert!(context.markdown.contains("> Current plan\n"), "{}", context.markdown);
        assert!(!context.markdown.contains("Old plan"), "{}", context.markdown);
        // The project still began when its first conversation did.
        let overview = project_overview(engine.reader(), &engine.host, &app_id, &[]).unwrap();
        assert_eq!(overview.started_at, Some(1));
        assert_eq!(overview.purpose.map(|purpose| purpose.text).as_deref(), Some("Current plan"));
    }
}
