-- Reparse question-reply envelopes from the archive, including files whose source is gone.
-- The adapter records the previous prompt key so existing common-prompt decisions follow it.
UPDATE file_progress SET version = -1
WHERE file_id IN (
    SELECT file_id FROM message
    WHERE agent = 'codex' AND sender = 'user'
      AND instr(text, '<send_user_message_question_reply>') > 0
);
