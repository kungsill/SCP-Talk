-- Group board: notes (posts with pictures and comments) and photo albums kept
-- beside a chat, so things worth keeping do not scroll away. Pictures are files
-- of the conversation, so only its members can open them.
CREATE TABLE conv_notes (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    author_id       TEXT NOT NULL REFERENCES users(id),
    body            TEXT NOT NULL,
    files           TEXT NOT NULL DEFAULT '[]',
    created_at      BIGINT NOT NULL,
    updated_at      BIGINT NOT NULL,
    deleted_at      BIGINT
);
CREATE INDEX idx_conv_notes ON conv_notes(conversation_id, created_at);

CREATE TABLE conv_note_comments (
    id          TEXT PRIMARY KEY,
    note_id     TEXT NOT NULL REFERENCES conv_notes(id) ON DELETE CASCADE,
    author_id   TEXT NOT NULL REFERENCES users(id),
    body        TEXT NOT NULL,
    created_at  BIGINT NOT NULL,
    deleted_at  BIGINT
);
CREATE INDEX idx_conv_note_comments ON conv_note_comments(note_id, created_at);

CREATE TABLE conv_albums (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    created_by      TEXT NOT NULL REFERENCES users(id),
    created_at      BIGINT NOT NULL,
    updated_at      BIGINT NOT NULL,
    deleted_at      BIGINT
);
CREATE INDEX idx_conv_albums ON conv_albums(conversation_id, updated_at);

CREATE TABLE conv_album_photos (
    album_id  TEXT NOT NULL REFERENCES conv_albums(id) ON DELETE CASCADE,
    file_id   TEXT NOT NULL REFERENCES files(id),
    added_by  TEXT NOT NULL REFERENCES users(id),
    added_at  BIGINT NOT NULL,
    PRIMARY KEY (album_id, file_id)
);
