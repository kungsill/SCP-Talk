-- Guests from outside the organization join a meeting through a link the
-- organizer shares; they always wait until a host lets them in.
CREATE TABLE meeting_guest_links (
    meeting_id TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,
    token      TEXT NOT NULL UNIQUE,
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at BIGINT NOT NULL
);
CREATE TABLE meeting_guests (
    id           TEXT PRIMARY KEY,
    meeting_id   TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    secret_hash  TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'waiting',
    ip           TEXT NOT NULL DEFAULT '',
    requested_at BIGINT NOT NULL,
    decided_at   BIGINT,
    decided_by   TEXT
);
CREATE INDEX idx_meeting_guests_meeting ON meeting_guests(meeting_id, status);
