ALTER TABLE meetings ADD COLUMN lobby_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE meetings ADD COLUMN room_locked BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE meetings ADD COLUMN screen_share TEXT NOT NULL DEFAULT 'all';
ALTER TABLE meeting_participants ADD COLUMN role TEXT NOT NULL DEFAULT 'member';
CREATE TABLE meeting_admissions (
 meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 status TEXT NOT NULL,
 requested_at BIGINT NOT NULL,
 decided_at BIGINT,
 decided_by TEXT,
 PRIMARY KEY (meeting_id, user_id)
);
