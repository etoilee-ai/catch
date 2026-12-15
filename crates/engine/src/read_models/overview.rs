//! Read project summaries with the engine's protected-folder policy.

use catch_domain::{HostEnv, ProjectOverview, ProjectPurpose};
use catch_store::Reader;

use crate::EngineError;
use crate::folders::Folders;

pub fn project_overview(
    reader: &Reader,
    host: &HostEnv,
    project_id: &str,
    instructions: &[&str],
) -> Result<ProjectOverview, EngineError> {
    Ok(catch_query::overview::project_overview(reader, host, project_id, instructions, || {
        Folders::read_policy(reader, host)
    })?)
}

pub fn project_purposes(
    reader: &Reader,
    host: &HostEnv,
    project_ids: &[String],
) -> Result<Vec<Option<ProjectPurpose>>, EngineError> {
    Ok(catch_query::overview::project_purposes(reader, project_ids, &Folders::read_policy(reader, host)?)?)
}

pub(crate) fn purpose(
    reader: &Reader,
    folders: &Folders,
    project_id: &str,
    first_prompt: Option<String>,
) -> Result<Option<ProjectPurpose>, EngineError> {
    Ok(catch_query::overview::purpose(reader, &|path| folders.readable(path), project_id, first_prompt)?)
}

#[cfg(test)]
mod tests {
    use catch_domain::{ProjectEdit, PurposeSource};

    use super::{project_overview, project_purposes};
    use crate::test_support::{add, dir, engine};

    #[test]
    fn what_the_user_wrote_wins_then_the_readme_then_their_first_words() {
        let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, b) = (dir(home.path(), "a"), dir(home.path(), "b"));
        std::fs::write(a.join("README.md"), "# a\n\nWhat a is for.\n").unwrap();
        let mut engine = engine(data.path(), home.path());
        add(&mut engine.store, &[("s1", a.as_path()), ("s2", b.as_path()), ("s3", home.path())]);
        engine.sync().unwrap();
        let (a_id, b_id) = (a.to_string_lossy().into_owned(), b.to_string_lossy().into_owned());
        let purpose = |engine: &crate::Engine, id: &str| {
            let overview = project_overview(engine.reader(), &engine.host, id, &[]).unwrap();
            overview.purpose.map(|purpose| (purpose.source, purpose.text))
        };

        assert_eq!(purpose(&engine, &a_id), Some((PurposeSource::Readme, "What a is for.".into())));
        assert_eq!(purpose(&engine, &b_id), Some((PurposeSource::FirstPrompt, "prompt of s2".into())));
        // No README or first words speak for conversations from unrelated directories.
        assert_eq!(purpose(&engine, ""), None);

        let edit = ProjectEdit { purpose: Some("Mine".into()), ..Default::default() };
        engine.edit(|admitted| admitted.edit_project(&a_id, &edit)).unwrap();
        assert_eq!(purpose(&engine, &a_id), Some((PurposeSource::Edited, "Mine".into())));
        // The home page asks for many projects at once and gets what each project's page says.
        let ids = [a_id.clone(), b_id.clone(), String::new()];
        let each = project_purposes(engine.reader(), &engine.host, &ids).unwrap();
        let expected: Vec<_> = ids
            .iter()
            .map(|id| project_overview(engine.reader(), &engine.host, id, &[]).unwrap().purpose)
            .collect();
        assert_eq!(each, expected);
        let overview = project_overview(engine.reader(), &engine.host, &b_id, &[]).unwrap();
        assert_eq!((overview.started_at, overview.artifact_count), (Some(1), 0));
    }
}
