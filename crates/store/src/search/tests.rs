use catch_domain::{Event, FileRole, ParsedRecord, ProjectAssignment, ProjectEdit, WriteAction};

use super::Listing;
use crate::query::tests::{index, record};
use crate::{FileKey, Writer};

#[test]
fn search_reads_prompts_and_project_names_and_marks_hidden_file_locations() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let wrote =
        |at, path: &str| record(at, Event::FileWritten { path: path.into(), action: WriteAction::Created });
    index(
        &mut writer,
        "/s1.jsonl",
        FileRole::Main,
        &[
            record(10, Event::Prompt { text: "整理一下 Q3 的销售数据".into() }),
            wrote(20, "/work/app/docs/Q3 销售报告.md"),
            wrote(30, "/work/app/销售/notes.txt"),
            wrote(40, "/work/app/docs/\u{212a}pi.md"),
        ],
    );
    let app = ProjectAssignment::Project { root: "/work/app".into() };
    writer.set_projects(&[("claude-code".into(), "s1".into(), app)]).unwrap();
    let renamed = ProjectEdit { name: Some("销售看板".into()), ..ProjectEdit::default() };
    writer.edit_project("/work/app", &renamed).unwrap();

    let reader = writer.reader();
    assert_eq!(reader.search("销售", 10).unwrap()[0].highlights, [(9, 11)]);
    let files = reader.searchable_files().unwrap();
    assert_eq!(files.len(), 3);
    assert!(files.iter().all(|file| !file.hidden && file.session_id == "s1"));
    assert_eq!(files[2].path, "/work/app/docs/Q3 销售报告.md");
    let projects = reader.projects_named("看板", Listing::Shown).unwrap();
    assert_eq!(
        (projects[0].project.id.as_str(), projects[0].highlights.clone()),
        ("/work/app", vec![(2, 4)])
    );
    assert!(
        reader.projects_named("app", Listing::Shown).unwrap().is_empty(),
        "the user's name replaces the directory's"
    );

    assert_eq!(reader.left_out_prompts("销售").unwrap(), 0);

    // An archived conversation's words stay out of search, and are counted as left out.
    let file = FileKey { agent: "claude-code", path: "/s1.jsonl" };
    writer.set_archived(file, true).unwrap();
    let reader = writer.reader();
    assert!(reader.search("销售", 10).unwrap().is_empty());
    assert_eq!(reader.left_out_prompts("销售").unwrap(), 1);
    assert_eq!(reader.left_out_prompts("没有这个词").unwrap(), 0);
    writer.set_archived(file, false).unwrap();

    // A hidden project's words and files stay out of search, as it stays out of lists.
    writer.edit_project("/work/app", &ProjectEdit { hidden: true, ..renamed }).unwrap();
    let reader = writer.reader();
    assert!(reader.search("销售", 10).unwrap().is_empty());
    assert_eq!(reader.left_out_prompts("销售").unwrap(), 1);
    assert!(reader.projects_named("看板", Listing::Shown).unwrap().is_empty());
    // ...and are found among the hidden ones, which search only counts.
    let hidden_files = reader.searchable_files().unwrap();
    assert_eq!(hidden_files.len(), 3);
    assert!(hidden_files.iter().all(|file| file.hidden));
    assert_eq!(reader.projects_named("看板", Listing::Hidden).unwrap().len(), 1);
}

#[test]
fn every_conversation_a_search_finds_is_counted_in_full() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let prompts = |session: &str, count: i64, first: i64| -> Vec<ParsedRecord> {
        (0..count)
            .map(|at| ParsedRecord {
                session_id: Some(session.into()),
                ..record(first + at, Event::Prompt { text: format!("导出第 {at} 版报表") })
            })
            .collect()
    };
    index(&mut writer, "/s1.jsonl", FileRole::Main, &prompts("s1", 40, 100));
    index(&mut writer, "/s2.jsonl", FileRole::Main, &prompts("s2", 15, 1_000));

    // More prompts match than a search lists; each conversation still counts all of its own.
    let reader = writer.reader();
    assert_eq!(reader.search("导出", 50).unwrap().len(), 50);
    let found: Vec<_> = reader
        .matching_sessions("导出")
        .unwrap()
        .into_iter()
        .map(|each| (each.session.session_id, each.matches))
        .collect();
    assert_eq!(found, [("s2".to_owned(), 15), ("s1".to_owned(), 40)]);
    assert!(reader.matching_sessions("   ").unwrap().is_empty());
}

#[test]
fn search_locations_distinguish_repeated_inputs_and_include_child_inputs_in_project_search() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let prompt = |at| record(at, Event::Prompt { text: "find repeated input".into() });
    index(&mut writer, "/main.jsonl", FileRole::Main, &[prompt(10), prompt(20)]);
    let main = writer.reader().matching_sessions("repeated").unwrap().remove(0);
    let recent = writer.reader().search("repeated", 10).unwrap();
    assert_eq!(main.source, recent[0].source);
    assert_ne!(recent[0].source, recent[1].source);

    index(&mut writer, "/child.jsonl", FileRole::Sidechain, &[prompt(30)]);
    let reader = writer.reader();
    let child = reader.matching_sessions("repeated").unwrap().remove(0);
    assert_eq!(child.matches, 3);
    let preview = child.preview.unwrap();
    assert_eq!(preview.at, Some(30));
    assert_eq!(preview.snippet, "find repeated input");
    assert_eq!(preview.highlights, [(5, 13)]);
    assert_ne!(child.source, main.source);
    assert_eq!(child.source.unwrap().text, "find repeated input");
    assert_eq!(reader.search("repeated", 10).unwrap().len(), 2);
    assert_eq!(reader.user_prompts().unwrap().len(), 2);
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn source_titles_track_main_file_names_and_search_visibility() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let file = FileKey { agent: "claude-code", path: "/s1.jsonl" };
    let title = |text: &str, manual| Event::SessionTitle { text: text.into(), manual };
    let prompt = || record(10, Event::Prompt { text: "Please check the dialog".into() });
    index(
        &mut writer,
        file.path,
        FileRole::Main,
        &[
            prompt(),
            record(20, title("Dialog draft", false)),
            record(30, title("Original name", true)),
            record(40, title("Dialog controls", true)),
            record(50, title("Automatic title", false)),
        ],
    );
    index(
        &mut writer,
        "/s1/subagents/agent-other.jsonl",
        FileRole::Sidechain,
        &[record(60, title("Subagent name", true))],
    );
    let app = ProjectAssignment::Project { root: "/work/app".into() };
    writer.set_projects(&[("claude-code".into(), "s1".into(), app)]).unwrap();

    let query = super::NameQuery::new("CONTROLS").unwrap();
    let reader = writer.reader();
    let (hits, left_out) = reader.search_titles(&query, 10).unwrap();
    assert_eq!(left_out, 0);
    assert_eq!(hits[0].snippet, "Dialog controls");
    assert_eq!(hits[0].highlights, [(7, 15)]);
    assert_eq!(hits[0].session.turn_count, 1);
    assert_eq!(hits[0].session.updated_at, Some(10));
    assert!(reader.search("controls", 10).unwrap().is_empty());
    let both = reader.matching_sessions("dialog").unwrap().remove(0);
    assert_eq!(both.matches, 1);
    assert_eq!(both.title_highlights, [(0, 6)]);
    assert!(both.source.is_some());
    let title_only = reader.matching_sessions("controls").unwrap().remove(0);
    assert_eq!(title_only.matches, 0);
    assert_eq!(title_only.title_highlights, [(7, 15)]);
    assert!(title_only.source.is_none());
    assert!(title_only.preview.is_none());

    writer.set_archived(file, true).unwrap();
    assert_eq!(writer.reader().search_titles(&query, 10).unwrap(), (vec![], 1));
    assert!(writer.reader().matching_sessions("controls").unwrap().is_empty());
    writer.set_archived(file, false).unwrap();

    writer.edit_project("/work/app", &ProjectEdit { hidden: true, ..Default::default() }).unwrap();
    assert_eq!(writer.reader().search_titles(&query, 10).unwrap(), (vec![], 1));
    writer.edit_project("/work/app", &ProjectEdit::default()).unwrap();

    writer.replace(file, FileRole::Main, &crate::query::tests::cursor(), &["{}".into()], 1).unwrap();
    let work = writer.reader().pending_index_work().unwrap();
    writer.apply_index(&work[0], &[(0, prompt())], 1).unwrap();
    let reader = writer.reader();
    assert_eq!(reader.search_titles(&query, 10).unwrap(), (vec![], 0));
    assert!(reader.session(file.agent, "s1").unwrap().unwrap().source_title.is_none());
}

#[test]
fn an_excluded_directory_leaves_nothing_to_find() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    index(
        &mut writer,
        "/s1.jsonl",
        FileRole::Main,
        &[
            record(10, Event::Prompt { text: "密钥放在哪里".into() }),
            record(
                20,
                Event::FileWritten { path: "/work/app/密钥说明.md".into(), action: WriteAction::Created },
            ),
        ],
    );
    writer.exclude_dir("/work/app", 1).unwrap();
    writer.purge_under("/work/app").unwrap();
    writer.finish_purge().unwrap();
    let reader = writer.reader();
    assert!(reader.search("密钥", 10).unwrap().is_empty());
    assert!(reader.searchable_files().unwrap().is_empty());
    assert!(reader.projects_named("app", Listing::Shown).unwrap().is_empty());
}
