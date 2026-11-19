-- Chat look chosen by each person (background for all chats or one chat),
-- kept with the account so it follows them to every device.
ALTER TABLE users ADD COLUMN chat_prefs TEXT NOT NULL DEFAULT '{}';
CREATE INDEX idx_attendance_user_at ON attendance_records(user_id, at);
