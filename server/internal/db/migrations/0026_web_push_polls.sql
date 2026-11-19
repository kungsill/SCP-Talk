-- Browser notifications (Web Push): one row per browser subscription, tied
-- to the session that made it (signing out or revoking it stops them).
CREATE TABLE web_push_subs (
    endpoint    TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_id  TEXT NOT NULL,
    p256dh      TEXT NOT NULL,
    auth        TEXT NOT NULL,
    created_at  BIGINT NOT NULL
);
CREATE INDEX idx_web_push_subs_user ON web_push_subs(user_id);

-- Polls in chats: a poll is shown by its message (messages.poll_id).
CREATE TABLE polls (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    creator_id      TEXT NOT NULL REFERENCES users(id),
    question        TEXT NOT NULL,
    multiple        BOOLEAN NOT NULL DEFAULT FALSE,
    anonymous       BOOLEAN NOT NULL DEFAULT FALSE,
    created_at      BIGINT NOT NULL,
    closed_at       BIGINT
);
CREATE TABLE poll_options (
    id       TEXT PRIMARY KEY,
    poll_id  TEXT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
    text     TEXT NOT NULL,
    sort     INTEGER NOT NULL
);
CREATE INDEX idx_poll_options ON poll_options(poll_id, sort);
CREATE TABLE poll_votes (
    poll_id    TEXT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
    option_id  TEXT NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at BIGINT NOT NULL,
    PRIMARY KEY (poll_id, option_id, user_id)
);
ALTER TABLE messages ADD COLUMN poll_id TEXT REFERENCES polls(id);
