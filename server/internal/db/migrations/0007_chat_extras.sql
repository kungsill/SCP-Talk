ALTER TABLE messages ADD COLUMN edited_at BIGINT;
ALTER TABLE messages ADD COLUMN mentions TEXT NOT NULL DEFAULT '';
CREATE TABLE conversation_pins (
 conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 pinned_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 pinned_at BIGINT NOT NULL,
 PRIMARY KEY (conversation_id, message_id)
);
