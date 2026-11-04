CREATE TABLE user_security (
 user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 secret TEXT NOT NULL DEFAULT '', pending_secret TEXT NOT NULL DEFAULT '',
 enabled BOOLEAN NOT NULL DEFAULT FALSE, last_counter BIGINT NOT NULL DEFAULT -1,
 verified_phone TEXT UNIQUE
);
CREATE TABLE mfa_recovery (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, hash TEXT PRIMARY KEY);
CREATE TABLE qr_logins (
 id TEXT PRIMARY KEY, poll_hash TEXT NOT NULL, approval_hash TEXT NOT NULL,
 device_name TEXT NOT NULL, platform TEXT NOT NULL, expires_at BIGINT NOT NULL,
 approved_by TEXT REFERENCES users(id), consumed BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE TABLE sms_challenges (
 id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
 phone TEXT NOT NULL, kind TEXT NOT NULL, code_hash TEXT NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0, expires_at BIGINT NOT NULL, consumed BOOLEAN NOT NULL DEFAULT FALSE
);
ALTER TABLE files ADD COLUMN org_id TEXT REFERENCES organizations(id) ON DELETE CASCADE;
CREATE INDEX idx_files_org ON files(org_id, created_at);
ALTER TABLE conversations ADD COLUMN secret BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE conversations ADD COLUMN retention_seconds INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN expires_at BIGINT;
CREATE INDEX idx_messages_expiry ON messages(expires_at);
CREATE TABLE calendar_events (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', location TEXT NOT NULL DEFAULT '',
 start_at BIGINT NOT NULL, end_at BIGINT NOT NULL, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL
);
CREATE INDEX idx_calendar_user ON calendar_events(user_id, start_at);
CREATE TABLE push_tokens (
 token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, updated_at BIGINT NOT NULL
);
CREATE TABLE push_jobs (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 title TEXT NOT NULL, body TEXT NOT NULL, data TEXT NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0, next_at BIGINT NOT NULL
);
