CREATE TABLE web_handoffs (
 code_hash TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
 next_path TEXT NOT NULL,
 expires_at BIGINT NOT NULL,
 consumed BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX idx_web_handoffs_expiry ON web_handoffs(expires_at);
