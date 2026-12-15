use std::collections::HashMap;

use catch_domain::{ChatEntry, ChatKind};

#[derive(Default, Clone)]
pub(super) struct Entries {
    pub rows: Vec<(String, ChatEntry)>,
    positions: HashMap<String, usize>,
    pub bytes: usize,
}

impl Entries {
    pub fn retained_bytes(&self) -> usize {
        // HashMap capacity excludes its empty buckets; round up to cover buckets and control bytes.
        let buckets = if self.positions.capacity() == 0 {
            0
        } else {
            (self.positions.capacity() + 1).next_power_of_two()
        };
        self.rows.capacity() * std::mem::size_of::<(String, ChatEntry)>()
            + self.rows.iter().map(|(key, entry)| key.capacity() + entry.allocated_bytes()).sum::<usize>()
            + buckets * (std::mem::size_of::<(String, usize)>() + 1)
            + usize::from(buckets > 0) * 32
            + self.positions.keys().map(String::capacity).sum::<usize>()
    }

    pub fn insert(&mut self, logical_id: String, mut entry: ChatEntry) {
        if let Some(&index) = self.positions.get(&logical_id) {
            let old = &mut self.rows[index].1;
            self.bytes -= old.memory_bytes();
            retain_image_owner(&mut entry, old);
            retain_source_aliases(&mut entry, old);
            if entry.title.is_empty() {
                entry.title.clone_from(&old.title);
            }
            if entry.paths.is_empty() {
                entry.paths.clone_from(&old.paths);
            }
            if entry.tool.is_none() {
                entry.tool.clone_from(&old.tool);
            }
            self.bytes += entry.memory_bytes();
            self.rows[index].1 = entry;
        } else {
            self.bytes += entry.memory_bytes();
            self.positions.insert(logical_id.clone(), self.rows.len());
            self.rows.push((logical_id, entry));
        }
    }

    pub fn extend(&mut self, entries: Self) {
        for (logical, entry) in entries.rows {
            self.insert(logical, entry);
        }
    }

    pub fn finish(self) -> Vec<ChatEntry> {
        super::owners::finish(self.rows)
    }
}

/// Reverse file traversal preserves the first position. Recorded write times choose content;
/// equal or absent times retain the deterministic file-order fallback.
#[derive(Default)]
pub(super) struct HistoryEntries {
    entries: Entries,
    order: Vec<(usize, usize)>,
}

impl HistoryEntries {
    pub fn prepend(&mut self, file: Entries, file_index: usize) -> Result<(), super::HistoryError> {
        for (row_index, (logical, mut older)) in file.rows.into_iter().enumerate() {
            if let Some(&position) = self.entries.positions.get(&logical) {
                let latest = &mut self.entries.rows[position].1;
                self.entries.bytes -= latest.memory_bytes();
                // Tool keys merge lifecycle updates, rather than copies of a message record.
                if latest.kind != ChatKind::Tool
                    && older.kind != ChatKind::Tool
                    && matches!((older.at, latest.at), (Some(a), Some(b)) if a > b)
                {
                    std::mem::swap(latest, &mut older);
                }
                retain_image_owner(latest, &older);
                prefer_readable_image(latest, &mut older);
                retain_source_aliases(latest, &mut older);
                if latest.title.is_empty() {
                    latest.title = older.title;
                }
                if latest.paths.is_empty() {
                    latest.paths = older.paths;
                }
                if latest.tool.is_none() {
                    latest.tool = older.tool;
                }
                self.entries.bytes += latest.memory_bytes();
                self.order[position] = (file_index, row_index);
            } else {
                self.entries.insert(logical, older);
                self.order.push((file_index, row_index));
            }
            // A later timestamp can occur in a lower-ID file and shrink the final response.
            if self.entries.bytes > super::FILE_BUDGET {
                return Err(catch_domain::HistoryIssue::ReadLimit.into());
            }
        }
        Ok(())
    }

    pub fn finish(mut self) -> Vec<ChatEntry> {
        let mut ordered: Vec<_> = self.order.into_iter().zip(self.entries.rows).collect();
        ordered.sort_unstable_by_key(|(order, _)| *order);
        self.entries.rows = ordered.into_iter().map(|(_, row)| row).collect();
        self.entries.finish()
    }
}

fn retain_image_owner(latest: &mut ChatEntry, older: &ChatEntry) {
    if let (Some(latest), Some(older)) = (&mut latest.image, &older.image)
        && latest.sender == older.sender
        && latest.message_id.is_none()
    {
        latest.message_id.clone_from(&older.message_id);
    }
}

fn retain_source_aliases(latest: &mut ChatEntry, older: &mut ChatEntry) {
    if latest.kind != older.kind || !matches!(latest.kind, ChatKind::User | ChatKind::Tool) {
        return;
    }
    latest.source_aliases.merge(&mut older.source_aliases);
    if latest.kind == ChatKind::User && older.id != latest.id {
        latest.source_aliases.insert(std::mem::take(&mut older.id));
    }
    latest.source_aliases.remove(&latest.id);
}

fn prefer_readable_image(latest: &mut ChatEntry, older: &mut ChatEntry) {
    if latest.kind == ChatKind::Image
        && older.kind == ChatKind::Image
        && latest.detail_bytes == 0
        && older.detail_bytes > 0
        && older.id.starts_with("source/")
        && latest
            .detail_revision
            .as_ref()
            .is_some_and(|revision| older.detail_revision.as_ref() == Some(revision))
    {
        // Fingerprints establish equal bodies; the retained source locator still verifies every read.
        latest.id = std::mem::take(&mut older.id);
        latest.detail_bytes = older.detail_bytes;
        latest.unavailable_bytes = older.unavailable_bytes;
        latest.status.clone_from(&older.status);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tool_lifecycle_records_keep_each_physical_write_location() {
        let mut entries = Entries::default();
        let mut started = catch_source::history::item("1/2/tool", ChatKind::Tool, "Edit".into()).entry;
        started.source_aliases.insert("1/2/tool".into());
        let mut completed =
            catch_source::history::item("source/1/1/40/50/3/check/1/3/tool", ChatKind::Tool, "done".into())
                .entry;
        completed.source_aliases.insert("1/3/tool".into());
        entries.insert("tool/call".into(), started);
        entries.insert("tool/call".into(), completed);
        let row = &entries.rows[0].1;
        assert!(
            row.source_aliases.iter().any(|id| id == "1/2/tool"),
            "a merged tool must retain the recorded write location"
        );
        assert!(row.source_aliases.iter().any(|id| id == "1/3/tool"));
        assert_eq!(entries.bytes, row.memory_bytes());
    }

    #[test]
    fn single_prompt_aliases_do_not_exhaust_a_previously_readable_history() {
        let mut entries = Entries::default();
        entries.insert(
            "answer".into(),
            catch_source::history::item(
                "answer",
                ChatKind::Assistant,
                "x".repeat(super::super::HISTORY_BUDGET - 2 * 1024 * 1024),
            )
            .entry,
        );
        for replay in [false, true] {
            for index in 0..5000 {
                entries.insert(
                    format!("prompt-{index}"),
                    catch_source::history::item(
                        format!("{}/{index}/0", usize::from(replay)),
                        ChatKind::User,
                        "Short prompt".into(),
                    )
                    .entry,
                );
            }
            assert!(
                entries.bytes <= super::super::HISTORY_BUDGET,
                "one source alias must not cost more than a replayed message"
            );
        }
        assert_eq!(entries.finish().len(), 5001);
    }

    #[test]
    fn prompt_aliases_survive_many_replays_and_count_toward_both_memory_budgets() {
        let mut entries = Entries::default();
        for index in 0..10_000 {
            entries.insert(
                "same".into(),
                catch_source::history::item(format!("1/{index}/0"), ChatKind::User, "Prompt".into()).entry,
            );
        }
        let entry = &entries.rows[0].1;
        assert_eq!(entry.id, "1/9999/0");
        assert_eq!(entry.source_aliases.len(), 9999);
        assert!(!entry.source_aliases.iter().any(|id| id == &entry.id));
        let aliases: usize = entry.source_aliases.iter().map(String::len).sum();
        assert!(entry.allocated_bytes() > aliases + 9999 * std::mem::size_of::<String>());
        assert_eq!(entries.bytes, entry.memory_bytes());
        assert!(entries.retained_bytes() >= entry.allocated_bytes());
        let mut bare = entry.clone();
        bare.source_aliases = Default::default();
        assert!(entry.memory_bytes() >= bare.memory_bytes() + aliases);
        let restored: ChatEntry = serde_json::from_value(serde_json::to_value(entry).unwrap()).unwrap();
        assert_eq!(restored.memory_bytes(), entry.memory_bytes());
    }

    #[test]
    fn replay_timestamps_do_not_reopen_completed_tools() {
        let mut merged = HistoryEntries::default();
        for (file, at, status) in [(1, 1, "completed"), (0, 2, "pending")] {
            let mut entry =
                catch_source::history::item(file.to_string(), ChatKind::Tool, status.into()).entry;
            entry.at = Some(at);
            entry.status = status.into();
            let mut entries = Entries::default();
            entries.insert("tool/call".into(), entry);
            merged.prepend(entries, file).unwrap();
        }
        assert_eq!(merged.finish()[0].status, "completed");
    }

    #[test]
    fn a_missing_write_time_preserves_file_order_precedence() {
        for times in [(Some(1), None), (None, Some(1)), (Some(1), Some(1))] {
            let mut merged = HistoryEntries::default();
            for (file, at) in [(1, times.1), (0, times.0)] {
                let mut entry =
                    catch_source::history::item(file.to_string(), ChatKind::Assistant, file.to_string())
                        .entry;
                entry.at = at;
                let mut entries = Entries::default();
                entries.insert("same".into(), entry);
                merged.prepend(entries, file).unwrap();
            }
            assert_eq!(merged.finish()[0].text, "1");
        }
    }

    #[test]
    fn a_newer_record_can_shrink_the_final_history_below_the_response_budget() {
        let mut old = Entries::default();
        let mut entry =
            catch_source::history::item("old", ChatKind::Assistant, "x".repeat(super::super::HISTORY_BUDGET))
                .entry;
        entry.at = Some(1);
        old.insert("same".into(), entry);
        let mut new = Entries::default();
        let mut entry = catch_source::history::item("new", ChatKind::Assistant, "Latest answer".into()).entry;
        entry.at = Some(2);
        new.insert("same".into(), entry);
        let mut merged = HistoryEntries::default();
        merged.prepend(old, 1).unwrap();
        merged.prepend(new, 0).unwrap();
        assert_eq!(merged.finish()[0].text, "Latest answer");
    }

    #[test]
    fn retained_storage_counts_inline_rows_and_unused_allocation_capacity() {
        let mut entries = Entries::default();
        for index in 0..10_000 {
            entries.insert(
                index.to_string(),
                catch_source::history::item("", ChatKind::User, String::new()).entry,
            );
        }
        let rows = entries.rows.capacity() * std::mem::size_of::<(String, ChatEntry)>();
        assert!(entries.retained_bytes() >= rows);
        assert!(entries.retained_bytes() > entries.bytes);
        let logical = entries.bytes;
        let before = entries.retained_bytes();
        entries.rows[0].1.text.reserve(32 * 1024);
        entries.rows[0].1.paths.reserve(200);
        entries.rows.reserve(20_000);
        entries.positions.reserve(20_000);
        assert_eq!(entries.bytes, logical, "allocation capacity never changes the response budget");
        assert!(entries.retained_bytes() >= before + 32 * 1024 + 200 * std::mem::size_of::<String>());
        entries.rows.clear();
        entries.positions.clear();
        assert!(entries.retained_bytes() >= rows, "empty collections still own their allocation");
    }

    #[test]
    fn reverse_file_merge_matches_forward_replacement_and_first_position() {
        let mut files = Vec::new();
        for file in 0..4 {
            let mut entries = Entries::default();
            for id in [file, 4, 2, 0] {
                let mut entry = catch_source::history::item(
                    format!("{file}/{id}"),
                    ChatKind::Tool,
                    format!("body-{file}-{id}"),
                )
                .entry;
                if file % 2 == 0 {
                    entry.title = format!("title-{file}");
                }
                if file == 1 {
                    entry.paths = vec!["path".into()];
                }
                entries.insert(id.to_string(), entry);
            }
            files.push(entries);
        }
        let mut forward = Entries::default();
        for file in &files {
            forward.extend(file.clone());
        }
        let mut reversed = HistoryEntries::default();
        for (index, file) in files.into_iter().enumerate().rev() {
            reversed.prepend(file, index).unwrap();
        }
        assert_eq!(
            serde_json::to_value(forward.finish()).unwrap(),
            serde_json::to_value(reversed.finish()).unwrap()
        );
    }
}
