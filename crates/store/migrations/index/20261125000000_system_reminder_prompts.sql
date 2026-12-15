-- Replay Claude Code prompts that may include an injected worktree reminder. The archive retains
-- block boundaries: the parser removes known worktree blocks and preserves user-authored tags.
UPDATE file_progress SET version = -1
WHERE file_id IN (
    SELECT file_id FROM message
    WHERE agent = 'claude-code' AND sender = 'user'
        AND instr(text, '<system-reminder>') > 0
);
