ALTER TABLE meetings ADD COLUMN room_closed_at BIGINT;
CREATE TABLE meeting_attendance (
 id TEXT PRIMARY KEY,
 meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 joined_at BIGINT NOT NULL,
 left_at BIGINT
);
CREATE INDEX idx_meeting_attendance ON meeting_attendance(meeting_id, joined_at);
CREATE TABLE media_events (
 id TEXT PRIMARY KEY,
 created_at BIGINT NOT NULL
);
