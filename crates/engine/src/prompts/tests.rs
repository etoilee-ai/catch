use std::path::Path;

use catch_domain::{Event, ParsedRecord, ProjectChange};

use super::*;
use crate::Engine;
use crate::test_support::{add_records, dir, engine};

const TESTS: &str = "跑一下测试，失败的话先告诉我原因再改";
const PUSH: &str = "按 CLAUDE.md 的规则更新 status 和 CHANGELOG，然后提交并推送到 main";

/// One conversation per prompt, sent one minute apart after those sent before.
fn sent(engine: &mut Engine, prompts: &[&str]) {
    sent_in(engine, None, prompts);
}

/// As [`sent`], in conversations working in `cwd`, which a sync puts in its project.
fn sent_in(engine: &mut Engine, cwd: Option<&Path>, prompts: &[&str]) {
    let before = engine.reader().user_prompts().unwrap().len();
    for (minute, text) in (before..).zip(prompts) {
        let record = ParsedRecord {
            session_id: Some(format!("s{minute}")),
            at: Some(60_000 * minute as i64),
            cwd: cwd.map(|cwd| cwd.to_string_lossy().into_owned()),
            events: vec![Event::Prompt { text: (*text).to_owned() }],
            ..Default::default()
        };
        add_records(&mut engine.store, &format!("s{minute}"), &[record]);
    }
}

/// Every recorded decision is a hash of 32 hex digits, left to the rules again.
fn all_automatic(engine: &Engine) -> bool {
    engine.reader().prompt_choices().unwrap().iter().all(|(key, decision)| {
        key.len() == 32
            && key.chars().all(|c| c.is_ascii_hexdigit())
            && decision.choice == PromptChoice::Automatic
    })
}

/// Text, count and variants of a repeated sentence.
type Repeated = (String, u32, Vec<String>);

/// Each repeated sentence, and the text of each marked one.
fn common(engine: &Engine) -> (Vec<Repeated>, Vec<String>) {
    let (mut repeated, mut marked) = (Vec::new(), Vec::new());
    for entry in my_prompts(engine.reader()).unwrap().common {
        match entry {
            CommonPrompt::Repeated { text, count, variants, .. } => {
                repeated.push((text, count, variants));
            }
            CommonPrompt::Marked { prompt } => marked.push(prompt.text),
        }
    }
    (repeated, marked)
}

#[test]
fn the_same_sentence_sent_three_times_is_common_whatever_its_punctuation() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let mut engine = engine(data.path(), home.path());
    let other = "把 Codex 适配器改成流式读取";
    sent(
        &mut engine,
        &[TESTS, "继续", " 跑一下测试, 失败的话先告诉我原因再改 ", other, "继续", TESTS, "继续", other],
    );

    let listed = my_prompts(engine.reader()).unwrap();
    assert_eq!(listed.prompts.len(), 8);
    assert_eq!(listed.prompts[0].text, other, "most recent first");
    // Short replies are never common, however often they are sent; two sendings are not enough.
    assert_eq!(common(&engine), (vec![(TESTS.to_owned(), 3, vec![])], vec![]));
    let commons: Vec<bool> = listed.prompts.iter().map(|p| p.common).collect();
    assert_eq!(commons, [false, false, true, false, false, true, false, true]);
}

#[test]
fn a_changed_word_in_a_long_sentence_still_counts_and_is_shown_as_another_wording() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let mut engine = engine(data.path(), home.path());
    let changed = "按 CLAUDE.md 的规则更新 status 和 CHANGELOG，然后提交再推送到 main";
    let unlike = "按设计稿的规则更新首页和项目页，然后截图给我看效果";
    sent(&mut engine, &[PUSH, changed, PUSH, unlike, unlike]);
    assert_eq!(common(&engine).0, [(PUSH.to_owned(), 3, vec![changed.to_owned()])]);
}

#[test]
fn the_user_takes_a_repeated_sentence_out_and_marks_any_other_and_settings_keep_no_words() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let mut engine = engine(data.path(), home.path());
    let once = "请你以产品经理的视角，输出成一份成文的、严格的、正式的 PRD";
    sent(&mut engine, &[TESTS, TESTS, TESTS, once]);
    let listed = my_prompts(engine.reader()).unwrap();
    let sentence = |text: &str| listed.prompts.iter().find(|p| p.text == text).unwrap().sentence.clone();

    engine.edit(|edit| edit.set_prompt_common(&sentence(TESTS), false)).unwrap();
    engine.edit(|edit| edit.set_prompt_common(&sentence(once), true)).unwrap();
    assert_eq!(common(&engine), (vec![], vec![once.to_owned()]));
    // A new wording of a sentence taken out does not bring it back, even sent more often.
    let reworded = "跑一下测试，失败的话先告诉我原因再修改";
    sent(&mut engine, &[reworded, reworded, reworded, reworded]);
    assert_eq!(common(&engine).0, []);
    assert!(engine.reader().prompt_choices().unwrap().keys().all(|k| k.len() == 32 && !k.contains('跑')));

    // Putting any wording back brings the whole sentence back; unmarking takes the other out.
    engine.edit(|edit| edit.set_prompt_common(&sentence(TESTS), true)).unwrap();
    engine.edit(|edit| edit.set_prompt_common(&sentence(once), false)).unwrap();
    assert_eq!(common(&engine), (vec![(reworded.to_owned(), 7, vec![TESTS.to_owned()])], vec![]));
    assert!(all_automatic(&engine));
}

#[test]
fn putting_back_or_unmarking_holds_for_a_wording_hidden_at_the_time() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let mut engine = engine(data.path(), home.path());
    let side = dir(home.path(), "side");
    let reworded = "跑一下测试，失败的话先告诉我原因再修改";
    let (marked, changed) = ("please refactor the database layer", "please refactor the database layers");
    sent(&mut engine, &[TESTS, TESTS, TESTS, marked]);
    sent_in(&mut engine, Some(&side), &[reworded, changed]);
    engine.sync().unwrap();
    let listed = my_prompts(engine.reader()).unwrap();
    let sentence = |text: &str| listed.prompts.iter().find(|p| p.text == text).unwrap().sentence.clone();
    engine.edit(|edit| edit.set_prompt_common(&sentence(TESTS), false)).unwrap();
    engine.edit(|edit| edit.set_prompt_common(&sentence(marked), true)).unwrap();

    let side_id = side.to_string_lossy().into_owned();
    engine.edit(|edit| edit.change_project(&side_id, vec![ProjectChange::Hidden(true)])).unwrap();
    engine.edit(|edit| edit.set_prompt_common(&sentence(TESTS), true)).unwrap();
    engine.edit(|edit| edit.set_prompt_common(&sentence(marked), false)).unwrap();
    engine.edit(|edit| edit.change_project(&side_id, vec![ProjectChange::Hidden(false)])).unwrap();
    assert_eq!(common(&engine), (vec![(TESTS.to_owned(), 4, vec![reworded.to_owned()])], vec![]));
}

#[test]
fn a_marked_sentence_stays_marked_in_every_wording_even_one_sent_more_often_later() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let mut engine = engine(data.path(), home.path());
    // Five words: never common on its own, however often it is sent.
    let (marked, changed) = ("please refactor the database layer", "please refactor the database layers");
    sent(&mut engine, &[marked]);
    let sentence = my_prompts(engine.reader()).unwrap().prompts[0].sentence.clone();
    engine.edit(|edit| edit.set_prompt_common(&sentence, true)).unwrap();
    sent(&mut engine, &[changed, changed]);
    let listed = my_prompts(engine.reader()).unwrap();
    assert!(listed.prompts.iter().all(|p| p.common && p.sentence == sentence));
    // Listed once, as last sent.
    assert_eq!(common(&engine), (vec![], vec![changed.to_owned()]));

    engine.edit(|edit| edit.set_prompt_common(&listed.prompts[0].sentence, false)).unwrap();
    assert!(my_prompts(engine.reader()).unwrap().prompts.iter().all(|p| !p.common));
    assert!(all_automatic(&engine));
}

#[test]
fn a_sentence_taken_out_keeps_its_wordings_and_hides_no_other() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let mut engine = engine(data.path(), home.path());
    // B is like A and more like C; A and C are not alike. Spaced, each letter is a word.
    let spaced = |text: &str| text.chars().map(String::from).collect::<Vec<_>>().join(" ");
    let a = spaced("abcdefghijklmnopqrstuvwxyz0123456789");
    let b = spaced("abcdefghijklmnopqrstuvwxyz0123456甲乙丙");
    let c = spaced("abcdefghijklmnopqrstuvwxyz012345甲乙丙丁");
    sent(&mut engine, &[&a, &a, &a, &b, &b]);
    let sentence = |engine: &Engine, text: &str| {
        let listed = my_prompts(engine.reader()).unwrap();
        listed.prompts.iter().find(|p| p.text == text).unwrap().sentence.clone()
    };
    assert_eq!(common(&engine).0, [(a.clone(), 5, vec![b.clone()])]);
    let wording = sentence(&engine, &a);
    engine.edit(|edit| edit.set_prompt_common(&wording, false)).unwrap();

    // Sent more often than A, C is a sentence of its own; B stays with the one taken out.
    sent(&mut engine, &[&c, &c, &c, &c, &c]);
    assert_eq!(common(&engine).0, [(c.clone(), 5, vec![])]);
    // Put back, the sentence returns as it was taken out, beside C.
    let wording = sentence(&engine, &a);
    engine.edit(|edit| edit.set_prompt_common(&wording, true)).unwrap();
    assert_eq!(common(&engine).0, [(c.clone(), 5, vec![]), (a.clone(), 5, vec![b.clone()])]);
}

#[test]
fn a_new_wording_joins_the_sentence_it_is_most_like_not_one_taken_out() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let mut engine = engine(data.path(), home.path());
    // X is like A and more like Y; A and Y are not alike. Spaced, each letter is a word.
    let spaced = |text: &str| text.chars().map(String::from).collect::<Vec<_>>().join(" ");
    let a = spaced("abcdefghijklmnopqrstuvwxyz0123456789");
    let x = spaced("abcdefghijklmnopqrstuvwxyz0123456甲乙丙");
    let y = spaced("abcdefghijklmnopqrstuvwxyz012345甲乙丙丁");
    sent(&mut engine, &[&a, &a, &a]);
    let sentence = my_prompts(engine.reader()).unwrap().prompts[0].sentence.clone();
    engine.edit(|edit| edit.set_prompt_common(&sentence, false)).unwrap();

    sent(&mut engine, &[&y, &y, &x]);
    assert_eq!(common(&engine).0, [(y.clone(), 3, vec![x.clone()])]);
}

#[test]
#[ignore = "sends 20,000 prompts; run on request"]
fn my_prompts_at_scale() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let mut engine = engine(data.path(), home.path());
    // Words drawn from 3,000 CJK characters, as varied as real prompts; about one prompt in ten
    // repeats one of 200 sentences, sometimes with a character changed.
    let mut seed: u64 = 1;
    let mut next = move |below: u64| {
        seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (seed >> 33) % below
    };
    let sentence = |next: &mut dyn FnMut(u64) -> u64| -> String {
        (0..8 + next(40)).map(|_| char::from_u32(0x4E00 + next(3_000) as u32).unwrap()).collect()
    };
    let repeated: Vec<String> = (0..200).map(|_| sentence(&mut next)).collect();
    let texts: Vec<String> = (0..20_000)
        .map(|_| {
            if next(10) == 0 {
                let mut text = repeated[next(200) as usize].clone();
                if next(3) == 0 {
                    text.push('了');
                }
                text
            } else {
                sentence(&mut next)
            }
        })
        .collect();
    let refs: Vec<&str> = texts.iter().map(String::as_str).collect();
    sent(&mut engine, &refs);
    let started = std::time::Instant::now();
    let listed = my_prompts(engine.reader()).unwrap();
    eprintln!("{} prompts, {} common in {:?}", listed.prompts.len(), listed.common.len(), started.elapsed());
    assert!(started.elapsed() < std::time::Duration::from_secs(2));
}

#[test]
fn compared_characters_ignore_punctuation_space_case_and_width() {
    assert_eq!(compared("Ｒｕｎ  the TESTS，好吗？"), compared("run the tests 好吗"));
    assert_eq!(words("继续。"), 2);
    assert_eq!(words("run the unit tests again"), 5);
    assert_eq!(words("跑一下 tests"), 4);
}
