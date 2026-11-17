-- Emoji reactions under a message: one per person (choosing another replaces it).
CREATE TABLE message_reactions (
    message_id  TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji       TEXT NOT NULL,
    created_at  BIGINT NOT NULL,
    PRIMARY KEY (message_id, user_id)
);

-- Stickers are stored as text messages that name a sticker ("noto/1f602"),
-- since the messages type CHECK predates them; the API reports type "sticker".
ALTER TABLE messages ADD COLUMN sticker TEXT NOT NULL DEFAULT '';
