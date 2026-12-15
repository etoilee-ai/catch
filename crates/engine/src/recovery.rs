//! Recovery stays on the engine that owns the writer, including faults first seen by readers.
//! Damage to the authoritative databases, or an index that could not be reopened, fences the
//! engine: it writes nothing more, sync and the user's changes included, until a restore or a
//! restart opens a new writer.

use std::collections::BTreeMap;

use crate::{Edit, Engine, EngineError, SyncPass, SyncProgress, SyncReport, Waiting};
use catch_domain::SyncStage;
use catch_store::{RecoveryRequest, StoreError};

impl Engine {
    /// Reads what agents appended, newest files first. When a batch of records is archived and
    /// files remain, it is indexed and grouped before reading goes on, and `on_batch` hears how
    /// far the sync got: what was read so far can be shown. A sync with little to read is one
    /// batch and reports nothing on the way.
    pub fn sync_with(&mut self, on_batch: impl FnMut(SyncProgress)) -> Result<SyncReport, EngineError> {
        match self.sync_until(on_batch, || Waiting::Nothing)? {
            SyncPass::Finished(report) => Ok(report),
            SyncPass::Interrupted { .. } => unreachable!("a sync nothing waits for reads every file"),
        }
    }

    /// Syncs as [`Engine::sync_with`] does, but gives way to what `waiting` names between files and
    /// between the index's batches, so the writer's other work does not wait for a long import.
    pub(crate) fn sync_until(
        &mut self,
        on_batch: impl FnMut(SyncProgress),
        waiting: impl FnMut() -> Waiting,
    ) -> Result<SyncPass, EngineError> {
        self.sync_until_notifying(on_batch, waiting, || {})
    }

    pub(crate) fn sync_until_notifying(
        &mut self,
        mut on_batch: impl FnMut(SyncProgress),
        mut waiting: impl FnMut() -> Waiting,
        notify_library: impl FnMut(),
    ) -> Result<SyncPass, EngineError> {
        self.fence()?;
        if self.reader().collection_paused()? {
            self.store.finish_purge()?;
            return Ok(SyncPass::Finished(SyncReport::default()));
        }
        self.project_probes.begin();
        let mut result = self.sync_inner(&mut on_batch, &mut waiting);
        if let Err(EngineError::Store(error)) = &result {
            result = match self.recover_store_error(error) {
                // The repair replaced the index, which readers saw before it.
                Ok(true) => self.sync_inner(&mut on_batch, &mut waiting).map(|pass| match pass {
                    SyncPass::Finished(report) => SyncPass::Finished(SyncReport { changed: true, ..report }),
                    SyncPass::Interrupted { .. } => SyncPass::Interrupted { changed: true },
                }),
                Ok(false) => result,
                Err(error) => Err(error.into()),
            };
        }
        if let Err(EngineError::Store(error)) = &result {
            self.raise_fence(error);
        }
        self.project_probes.finish();
        // A later pass can finish without writing anything, even when this one
        // committed part of a conversation before yielding or failing.
        if matches!(result, Ok(SyncPass::Interrupted { changed: true }) | Err(_)) {
            self.markdown_current = false;
        }
        if let Ok(SyncPass::Finished(report)) = &result
            && !self.archive_only
            && !self.refresh_markdown(report.changed, || waiting() != Waiting::Nothing, notify_library)
        {
            return Ok(SyncPass::Interrupted { changed: report.changed });
        }
        result
    }

    /// Runs a change the user made. It is the one way such a change reaches the store: refused
    /// while the engine is fenced, and damage the change runs into fences the engine as damage a
    /// sync finds does.
    pub(crate) fn edit<T>(
        &mut self,
        change: impl FnOnce(&mut Edit<'_>) -> Result<T, EngineError>,
    ) -> Result<T, EngineError> {
        self.admit_edit(change, true)
    }

    /// Receipts change metadata only; normal sync reconciles provenance and document admission.
    pub(crate) fn edit_input_receipt(
        &mut self,
        receipt: &catch_domain::InputReceipt,
    ) -> Result<bool, EngineError> {
        self.admit_edit(|edit| edit.record_input_receipt(receipt), false)
    }

    fn admit_edit<T>(
        &mut self,
        change: impl FnOnce(&mut Edit<'_>) -> Result<T, EngineError>,
        refresh_documents: bool,
    ) -> Result<T, EngineError> {
        self.fence()?;
        self.project_probes.begin();
        let result = change(&mut Edit { engine: self });
        if refresh_documents
            && !self.reader().collection_paused().unwrap_or(true)
            && result.is_ok()
            && let Err(error) = self.plan_document_index()
        {
            // The edit already committed. A failed cache refresh cannot turn its receipt into a
            // refusal; discard pending observations and let the next sync retry or recover.
            self.document_index = Default::default();
            if let EngineError::Store(error) = &error {
                self.raise_fence(error);
            }
        }
        if let Err(EngineError::Store(error)) = &result {
            self.raise_fence(error);
        }
        self.project_probes.finish();
        result
    }

    /// The source directories the user saved. Index damage found reading them is repaired first,
    /// as a sync repairs it.
    pub fn source_directories(&mut self) -> Result<BTreeMap<String, String>, StoreError> {
        match self.reader().source_directories() {
            Err(error) if self.recover_store_error(&error)? => self.reader().source_directories(),
            result => result,
        }
    }

    /// Classify a store failure discovered outside sync, such as reading saved source locations.
    /// Physical index damage may be repaired; authoritative damage permanently fences this engine.
    pub fn recover_store_error(&mut self, error: &StoreError) -> Result<bool, StoreError> {
        self.fence()?;
        self.steps.begin(SyncStage::Open, None);
        let result = self.store.recover_index(error);
        if matches!(result, Ok(true)) {
            self.forget_derived_state();
        }
        self.raise_fence(result.as_ref().err().unwrap_or(error));
        result
    }

    pub fn recover_from_reader(&mut self, request: &RecoveryRequest) -> Result<bool, EngineError> {
        self.fence()?;
        self.steps.begin(SyncStage::Open, None);
        let result = self.store.recover_from_reader(request);
        if matches!(result, Ok(true)) {
            self.forget_derived_state();
        }
        if let Err(error) = &result {
            self.raise_fence(error);
        }
        result.map_err(Into::into)
    }

    /// What this engine worked out from the index that a repair replaced: the documents it planned
    /// and a paused pass, which the next sync makes again.
    pub(crate) fn forget_derived_state(&mut self) {
        self.document_index = Default::default();
        self.markdown_current = false;
        self.paused = None;
    }

    /// Why this engine writes nothing more, if it is fenced.
    pub(crate) fn fence(&self) -> Result<(), StoreError> {
        if let Some(path) = &self.damaged_archive {
            return Err(StoreError::Damaged { path: path.clone() });
        }
        if self.restart_required {
            return Err(StoreError::RestartRequired);
        }
        Ok(())
    }

    fn raise_fence(&mut self, error: &StoreError) {
        match error {
            StoreError::Damaged { path } => self.damaged_archive = Some(path.clone()),
            StoreError::RestartRequired => self.restart_required = true,
            _ => {}
        }
    }
}
