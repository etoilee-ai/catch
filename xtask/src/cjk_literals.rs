//! The UI words what the core decides: a Rust string literal outside tests holds no Chinese,
//! Japanese or Korean text, so no sentence for the user bypasses the UI's `defineMessages` tables
//! and shows in the wrong language. Comments may name product terms such as 要处理. Which code is
//! test code comes from parsing the file (`rust_literals`), as for the agent-ids check.

use std::collections::BTreeMap;
use std::path::Path;

use crate::{process, rust_literals};

/// Files and directories whose literals are text in the user's language by design, each with why.
const ALLOWED: &[(&str, &str)] = &[
    ("crates/engine/src/context.rs", "the context Catch copies is product output in the user's language"),
    ("apps/cli/", "the CLI words its terminal output in the language it chooses"),
    ("xtask/src/corpus/filler.rs", "synthetic Chinese text for the scale corpus"),
];

const DOC: &str = "docs/ARCHITECTURE.md#user-facing-text";

pub fn check(root: &Path) -> Result<(), String> {
    let mut files = BTreeMap::new();
    for path in
        process::repo_files(root)?.into_iter().filter(|path| path.ends_with(".rs") && !test_file(path))
    {
        if let Ok(text) = std::fs::read_to_string(root.join(&path)) {
            files.insert(path, text);
        }
    }
    let problems = evaluate(&files);
    if problems.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "{}\nRust sends the UI a code with the facts it needs; the UI words it in each language \
             with defineMessages ({DOC}).",
            problems.join("\n")
        ))
    }
}

fn evaluate(files: &BTreeMap<String, String>) -> Vec<String> {
    let mut problems = Vec::new();
    let mut parsed = Vec::new();
    for (path, text) in files {
        match rust_literals::read(path, text) {
            Ok(file) => parsed.push((path, file)),
            Err(error) => problems.push(error),
        }
    }
    let tests: Vec<&String> = parsed.iter().flat_map(|(_, file)| &file.test_modules).collect();
    for (path, file) in &parsed {
        if allowed(path) || tests.iter().any(|module| rust_literals::in_module(module, path)) {
            continue;
        }
        // As written, so a character named by its code (`'\u{FF01}'`) is not text.
        for literal in file.literals.iter().filter(|literal| literal.written.chars().any(cjk)) {
            problems.push(format!("{path}:{}: {}", literal.line, literal.written));
        }
    }
    problems
}

/// Integration tests and test modules kept in files of their own.
fn test_file(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    name == "tests.rs" || name.ends_with("_tests.rs") || path.split('/').any(|part| part == "tests")
}

fn allowed(path: &str) -> bool {
    ALLOWED
        .iter()
        .any(|(allowed, _)| if allowed.ends_with('/') { path.starts_with(allowed) } else { path == *allowed })
}

fn cjk(c: char) -> bool {
    matches!(u32::from(c),
        0x3000..=0x30FF       // CJK punctuation, hiragana and katakana
        | 0x3400..=0x4DBF     // CJK extension A
        | 0x4E00..=0x9FFF     // CJK unified ideographs
        | 0xAC00..=0xD7AF     // Hangul syllables
        | 0xF900..=0xFAFF     // CJK compatibility ideographs
        | 0xFF00..=0xFFEF     // full-width forms, such as ， and ：
        | 0x20000..=0x2FA1F) // CJK extensions B and beyond
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(entries: &[(&str, &str)]) -> Vec<String> {
        evaluate(&entries.iter().map(|(path, text)| ((*path).to_owned(), (*text).to_owned())).collect())
    }

    #[test]
    fn literals_with_cjk_text_are_found_and_comments_are_not() {
        let text = "// 要处理 is a product term\n/* 常用 /* nested */ */\nconst A: &str = \"同步停止了\";\n\
                    const B: char = '，';\nconst C: &str = r#\"原始\"#;\nconst D: &[u8] = b\"ok\";\n\
                    fn f<'a>(x: &'a str) -> &'a str { x }\nconst E: &str = \"a \\\" quote\";\nconst F: char = '\\u{FF01}';\n\
                    /// 文档\nfn g() {\n    println!(\"{}\", \"宏里的\");\n}\n";
        assert_eq!(
            found(&[("crates/x/src/lib.rs", text)]),
            [
                "crates/x/src/lib.rs:3: \"同步停止了\"",
                "crates/x/src/lib.rs:4: '，'",
                "crates/x/src/lib.rs:5: r#\"原始\"#",
                "crates/x/src/lib.rs:12: \"宏里的\"",
            ]
        );
    }

    #[test]
    fn test_code_and_test_module_files_are_skipped() {
        let lib = "#[cfg(test)]\nmod tests {\n    fn f() { let _ = \"测试\"; }\n}\n\
                   #[cfg(test)]\nmod test_support;\n#[test]\nfn t() { assert_eq!(\"一\", \"一\"); }\n\
                   #[cfg(test)]\nconst X: [&str; 1] = [\"二\"];\n\
                   #[cfg(test)]\nfn name<T>() -> String\nwhere\n    T: Sized,\n{\n    format!(\"{}\", \"四\")\n}\n\
                   const SHIPPED: &str = \"三\";\n";
        assert_eq!(
            found(&[
                ("crates/x/src/lib.rs", lib),
                ("crates/x/src/test_support.rs", "const A: &str = \"五\";\n"),
                ("crates/x/src/test_support/deep.rs", "const A: &str = \"六\";\n"),
                ("crates/x/src/marked.rs", "#![cfg(test)]\nconst A: &str = \"七\";\n"),
            ]),
            ["crates/x/src/lib.rs:18: \"三\""]
        );
    }

    #[test]
    fn production_code_after_a_test_only_field_or_module_is_read() {
        let text = "struct F {\n    #[cfg(test)]\n    probe: bool,\n}\nconst A: &str = \"八\";\n\
                    mod probes {\n    #![cfg(test)]\n}\nconst B: &str = \"九\";\n";
        assert_eq!(
            found(&[("crates/x/src/lib.rs", text)]),
            ["crates/x/src/lib.rs:5: \"八\"", "crates/x/src/lib.rs:9: \"九\""]
        );
    }

    #[test]
    fn test_files_and_allowed_files_are_known_by_name() {
        assert!(test_file("crates/store/src/schema/system_reminders_tests.rs"));
        assert!(test_file("apps/cli/tests/sync_search.rs"));
        assert!(allowed("apps/cli/src/main.rs") && allowed("crates/engine/src/context.rs"));
        assert!(!allowed("crates/engine/src/context/project.rs"));
    }
}
