/**
 * How long an events stream the server refused waits before it connects again. Browser flows read
 * it too: an edit made meanwhile waits for the stream before its receipt can come back.
 */
export const RETRY_MS = 3_000;
