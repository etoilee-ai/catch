//! Reads run on the writer's reader, so damage they find reaches the writer before its IPC text.

use std::sync::Arc;

use catch_store::{Reader, StoreError};

use super::{CommandError, blocking};
use crate::sync::Shared;

pub(crate) async fn read<T, E>(
    shared: &Shared,
    query: impl FnOnce(&Reader) -> Result<T, E> + Send + 'static,
) -> Result<T, CommandError>
where
    T: Send + 'static,
    E: Into<CommandError> + From<StoreError> + std::error::Error + Send + 'static,
{
    let writer = Arc::clone(&shared.writer);
    blocking(move || writer.read(query)).await
}

/// Capture the state before scheduling, so a sync during queueing cannot establish emptiness.
pub(crate) async fn read_case<T>(
    shared: &Shared,
    query: impl FnOnce(&catch_engine::reads::Reads) -> Result<T, catch_engine::reads::ReadError> + Send + 'static,
) -> Result<T, CommandError>
where
    T: Send + 'static,
{
    let reads = shared.reads.request();
    blocking(move || query(&reads)).await
}
