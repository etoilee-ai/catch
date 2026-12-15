//! The working trees Catch has seen of each repository. A linked worktree checks out the
//! repository's files on a branch of its own, so a file in one working tree has a counterpart at
//! the same relative path in each of the others.

use catch_domain::{GitEntry, main_repository};

use crate::archive::corrupt;
use crate::paths::{file_key, names_below};
use crate::{Reader, Result};

/// A working tree and the repository it checks out, keyed as the platform compares paths.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct WorkingTree {
    pub dir: String,
    pub repository: String,
}

impl Reader {
    /// Each directory an observation found a Git entry in, and the main working tree of each
    /// linked worktree's repository, which no conversation may have run in. They stay known after
    /// a worktree is cleaned up, as its observation does.
    pub(crate) fn working_trees(&self) -> Result<Vec<WorkingTree>> {
        let mut statement = self.conn.prepare(
            "SELECT DISTINCT json_extract(level.value, '$.dir'), json_extract(level.value, '$.git')
             FROM observation, json_each(observation.data, '$.levels') AS level
             WHERE json_extract(level.value, '$.git') IS NOT NULL",
        )?;
        let rows = statement.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?;
        let mut trees = Vec::new();
        for row in rows {
            let (dir, git) = row?;
            match serde_json::from_str(&git).map_err(corrupt)? {
                GitEntry::Linked { common_dir: Some(common) } => {
                    let main = main_repository(&common);
                    let repository = file_key(&main);
                    // A bare repository, or one whose Git directory lies apart, has no main working
                    // tree: the name is its Git directory's.
                    if main != common {
                        trees.push(WorkingTree { dir: main, repository: repository.clone() });
                    }
                    trees.push(WorkingTree { dir, repository });
                }
                // Without its repository, a `.git` file shares no files with any other tree.
                GitEntry::Linked { common_dir: None } => {}
                GitEntry::Repository | GitEntry::Submodule => {
                    trees.push(WorkingTree { repository: file_key(&dir), dir });
                }
            }
        }
        Ok(trees)
    }
}

/// `path` in each other working tree of the repository whose working tree holds it, keyed as the
/// platform compares paths; none when it lies in no working tree Catch has seen.
pub(crate) fn counterparts(path: &str, trees: &[WorkingTree]) -> Vec<String> {
    // The innermost tree holds the path: a linked worktree may lie inside the main one.
    let Some((here, names)) = trees
        .iter()
        .filter_map(|tree| Some((tree, names_below(path, &tree.dir)?)))
        .min_by_key(|(_, names)| names.len())
    else {
        return Vec::new();
    };
    let (here_dir, relative) = (file_key(&here.dir), names.join("/"));
    let mut keys: Vec<String> = trees
        .iter()
        .filter(|tree| tree.repository == here.repository && file_key(&tree.dir) != here_dir)
        .map(|tree| file_key(&format!("{}/{relative}", tree.dir)))
        .collect();
    keys.sort();
    keys.dedup();
    keys
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree(dir: &str, repository: &str) -> WorkingTree {
        WorkingTree { dir: dir.into(), repository: file_key(repository) }
    }

    #[test]
    fn a_file_has_a_counterpart_in_each_other_working_tree_of_its_repository() {
        let trees = [
            tree("/w/app", "/w/app"),
            tree("/w/app/.claude/worktrees/x", "/w/app"),
            tree("/w/app-fix", "/w/app"),
            tree("/w/app-fix", "/w/app"),
            tree("/w/other", "/w/other"),
        ];
        assert_eq!(
            counterparts("/w/app/src/retry.rs", &trees),
            ["/w/app-fix/src/retry.rs", "/w/app/.claude/worktrees/x/src/retry.rs"]
        );
        // A worktree inside the main one holds its own files.
        assert_eq!(
            counterparts("/w/app/.claude/worktrees/x/src/retry.rs", &trees),
            ["/w/app-fix/src/retry.rs", "/w/app/src/retry.rs"]
        );
        assert!(counterparts("/w/other/src/retry.rs", &trees).is_empty());
        assert!(counterparts("/elsewhere/retry.rs", &trees).is_empty());
    }
}
