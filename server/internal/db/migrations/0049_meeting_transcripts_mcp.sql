-- What was said in a meeting, as text. Each person's browser turns their own
-- microphone into text while their mic is on and sends the finished sentences
-- here; the organizer can switch this off for a room (meetings.transcribe).
ALTER TABLE meetings ADD COLUMN transcribe BOOLEAN NOT NULL DEFAULT TRUE;
CREATE TABLE meeting_transcripts (
 id TEXT PRIMARY KEY,
 meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
 user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
 guest_id TEXT,
 speaker TEXT NOT NULL,
 at BIGINT NOT NULL,
 text TEXT NOT NULL,
 created_at BIGINT NOT NULL
);
CREATE INDEX idx_meeting_transcripts ON meeting_transcripts(meeting_id, at);

-- The meeting's summary (minutes): written by a host on the web, or saved by a
-- host's own AI app through /mcp. One per meeting; saving again replaces it.
CREATE TABLE meeting_summaries (
 meeting_id TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,
 text TEXT NOT NULL,
 author_id TEXT REFERENCES users(id) ON DELETE SET NULL,
 via TEXT NOT NULL DEFAULT '',
 updated_at BIGINT NOT NULL
);

-- AI apps people connect to the meeting site (OAuth 2.1 with PKCE; apps
-- register themselves, RFC 7591). A token reaches /mcp only: meetings the
-- person can see, nothing else in SCP Talk.
CREATE TABLE oauth_clients (
 id TEXT PRIMARY KEY,
 name TEXT NOT NULL,
 redirect_uris TEXT NOT NULL,
 ip TEXT NOT NULL DEFAULT '',
 created_at BIGINT NOT NULL
);
CREATE TABLE oauth_requests (
 id TEXT PRIMARY KEY,
 client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
 redirect_uri TEXT NOT NULL,
 state TEXT NOT NULL,
 code_challenge TEXT NOT NULL,
 expires_at BIGINT NOT NULL
);
CREATE INDEX idx_oauth_requests_expiry ON oauth_requests(expires_at);
CREATE TABLE oauth_codes (
 code_hash TEXT PRIMARY KEY,
 client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 redirect_uri TEXT NOT NULL,
 code_challenge TEXT NOT NULL,
 expires_at BIGINT NOT NULL,
 consumed BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX idx_oauth_codes_expiry ON oauth_codes(expires_at);
CREATE TABLE mcp_tokens (
 id TEXT PRIMARY KEY,
 client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 access_hash TEXT NOT NULL UNIQUE,
 refresh_hash TEXT NOT NULL UNIQUE,
 access_expires_at BIGINT NOT NULL,
 refresh_expires_at BIGINT NOT NULL,
 created_at BIGINT NOT NULL,
 last_used_at BIGINT,
 revoked_at BIGINT
);
CREATE INDEX idx_mcp_tokens_user ON mcp_tokens(user_id);
