//! Release measurements for the weekly scale job, independent of the CLI's source corpus.
use super::{browser, ensure_default};
use crate::test_support::{add_records, dir, engine};
use catch_domain::{Event, ParsedRecord};
use std::time::{Duration, Instant};

fn median_ms(mut read: impl FnMut()) -> f64 {
    read();
    let mut samples = [Duration::ZERO; 7];
    for sample in &mut samples {
        let start = Instant::now();
        read();
        *sample = start.elapsed();
    }
    samples.sort_unstable();
    samples[3].as_secs_f64() * 1000.0
}

#[test]
#[ignore = "filesystem benchmark for the scale workflow"]
fn markdown_library_at_scale() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().canonicalize().unwrap();
    let data = home.join("data");
    let mut engine = engine(&data, &home);
    engine.store.finish_first_run(1).unwrap();
    ensure_default(&data).unwrap();
    let mut previous = 0;
    for count in [100, 1000, 6000] {
        for i in previous..count {
            let id = format!("session-{i}");
            let project = dir(&home, &format!("project-{}", i / 25));
            let record = ParsedRecord {
                session_id: Some(id.clone()),
                cwd: Some(project.to_string_lossy().into_owned()),
                at: Some(1),
                events: vec![Event::Prompt { text: format!("Question {i}") }],
                ..Default::default()
            };
            add_records(&mut engine.store, &id, &[record]);
        }
        engine.sync().unwrap();
        let reader = engine.reader();
        let (_, path) = browser::conversation(&data, "claude-code", "session-0").unwrap();
        let listing = median_ms(|| {
            let listing = browser::folders(reader, &data, None).unwrap();
            assert_eq!(listing.files.len(), count);
        });
        let body = median_ms(|| {
            assert!(browser::body(&data, &path).unwrap().contains("Question 0"));
        });
        let reconcile = median_ms(|| {
            assert_eq!(engine.reconcile_markdown().unwrap(), 0);
        });
        println!("\nMarkdown | {count} | {listing:.2} | {body:.2} | {reconcile:.2} |");
        previous = count;
    }
}
