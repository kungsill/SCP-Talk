ALTER TABLE messages ADD COLUMN ding BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE messages ADD COLUMN forwarded_from TEXT NOT NULL DEFAULT '';

CREATE TABLE ding_recipients (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    acked_at BIGINT,
    PRIMARY KEY (message_id, user_id)
);
CREATE INDEX idx_ding_user ON ding_recipients(user_id, acked_at);
