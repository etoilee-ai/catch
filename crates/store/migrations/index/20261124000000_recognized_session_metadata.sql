-- Replay files with metadata that older adapters reported as unknown. The archive is sufficient
-- even when the agent has deleted its session file (ADR-0001 sections 3-4).
UPDATE file_progress SET version = -1
WHERE file_id IN (
    SELECT file_id FROM unknown_record WHERE record_type IN (
        'api-request', 'api-request-blob', 'api-request-shape', 'cost-state', 'mode',
        'session-owner', 'agent-name', 'custom-title', 'inter_agent_communication_metadata'
    )
);
