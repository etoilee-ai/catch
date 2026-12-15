//! The edits the development server takes, named as the UI's `Api` calls them. Each goes through
//! the engine's background writer as the desktop's command of the same name does; the writer then
//! announces the change with the edit's receipt (`crate::events`).

use std::path::Path;

use catch_domain::ProjectChange;
use catch_engine::writer::WriteError;
use catch_engine::{Edit, EngineError};
use serde::Serialize;
use serde_json::{Value, json};

use crate::reads::{Engine, ReadError};

pub fn answer(engine: &Engine, method: &str, args: &Value) -> Option<Result<Value, ReadError>> {
    crate::methods::dispatch(METHODS, engine, method, args)
}

crate::methods::methods! { engine;
    "cleanData" => CleanData { all:bool,confirmation:String } {
        write(engine,None,move |edit|edit.clean_data(all,&confirmation))
    },
    "resumeCollection" => ResumeCollection {} {
        write(engine,None,|edit| {edit.resume_collection()?; Ok(())})
    },
    "setMarkdownGeneration" => SetMarkdownGeneration { enabled: bool } {
        write(engine, None, move |edit| edit.set_markdown_generation(enabled))
    },
    "moveMarkdownLibrary" => MoveMarkdownLibrary { parent: String } {
        let parent=std::fs::canonicalize(parent).map_err(|e| crate::reads::bad_request(e.to_string()))?;
        if !engine.own_home || !parent.starts_with(std::fs::canonicalize(&engine.host.home).map_err(|e| crate::reads::bad_request(e.to_string()))?) {
            return Err(crate::reads::bad_request("choose a directory inside the fixture home"));
        }
        write(engine,None,move |edit| edit.move_markdown_library(&parent))
    },
    "setSourceDirectory" => SetSourceDirectory { agent: String, directory: Option<String> } {
        let host = engine.host.clone();
        write(engine, None, move |edit| {
            let dirs = directory.iter().map(|path| (agent.clone(), path.clone())).collect();
            let (_, adapters) = catch_registry::configured_adapters(&host, &dirs);
            let adapter = adapters.into_iter()
                .find(|adapter| adapter.id.as_str() == agent)
                .ok_or(catch_domain::SourceDirectoryIssue::UnsupportedAgent)?;
            edit.set_source_directory(&agent, directory.as_deref(), &adapter)
        })
    },
    "retrySync" => RetrySync {} {
        engine.writer.request_retry();
        Ok(Value::Null)
    },
    "recoverFromBackups" => RecoverFromBackups {} {
        engine.writer.request_backup_recovery().map_err(|_| crate::reads::RequestError::NoRecovery)?;
        Ok(Value::Null)
    },
    "changeProject" => ChangeProject { project_id: String, changes: Vec<ProjectChange>, edit_receipt: Option<String> } {
        write(engine, edit_receipt, move |edit| edit.change_project(&project_id, changes))
    },
    "mergeProject" => MergeProject { project_id: String, into: String, edit_receipt: Option<String> } {
        write(engine, edit_receipt, move |edit| edit.merge_project(&project_id, &into))
    },
    "unmergeProject" => UnmergeProject { project_id: String, edit_receipt: Option<String> } {
        write(engine, edit_receipt, move |edit| edit.unmerge_project(&project_id))
    },
    "placeSession" => PlaceSession { agent: String, session_id: String, project_id: Option<String>, edit_receipt: Option<String> } {
        write(engine, edit_receipt, move |edit| edit.assign_session(&agent, &session_id, project_id.as_deref()))
    },
    "excludeDir" => ExcludeDir { dir: String } {
        write(engine, None, move |edit| edit.exclude_dir(Path::new(&dir)))
    },
    "includeDir" => IncludeDir { dir: String } {
        write(engine, None, move |edit| edit.include_dir(Path::new(&dir)))
    },
    "setPromptCommon" => SetPromptCommon { sentence: String, common: bool } {
        write(engine, None, move |edit| edit.set_prompt_common(&sentence, common))
    },
    "viewChat" => ViewChat { agent: String, session_id: String } {
        write(engine, None, move |edit| edit.view_chat(&agent, &session_id))
    },
    "ignoreChat" => IgnoreChat { agent: String, session_id: String } {
        write(engine, None, move |edit| edit.ignore_chat(&agent, &session_id))
    },
    "requestFolderAccess" => RequestFolderAccess { folder: catch_domain::ProtectedFolder } {
        write(engine, None, move |edit| edit.request_folder_access(folder))
    },
    "finishFirstRun" => FinishFirstRun {} {
        #[expect(clippy::redundant_closure_for_method_calls, reason = "the callback accepts any Edit lifetime")]
        let written = write(engine, None, |edit| edit.finish_first_run());
        written
    },
    "rescanSources" => RescanSources {} {
        engine.writer.request_rescan();
        Ok(json!(null))
    },
}

/// Writes `change` with `receipt` and answers what it returned once it is written.
fn write<T: Serialize + Send + 'static>(
    engine: &Engine,
    receipt: Option<String>,
    change: impl FnOnce(&mut Edit<'_>) -> Result<T, EngineError> + Send + 'static,
) -> Result<Value, ReadError> {
    let written = engine.writer.write_with_receipt(receipt, change).map_err(WriteError::Refused)?;
    Ok(json!(written.wait()?))
}
