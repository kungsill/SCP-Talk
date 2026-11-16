-- Staff imported from HR: they log in with a national ID (stored only as an
-- HMAC, never in clear) and a temporary password they must change.
ALTER TABLE users ADD COLUMN login_key TEXT;
ALTER TABLE users ADD COLUMN must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN initial_password_expires_at BIGINT;
ALTER TABLE users ADD COLUMN managed_org_id TEXT REFERENCES organizations(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX idx_users_login_key ON users(login_key);
-- bcrypt hash of the organization's temporary staff password, so HRD can
-- reset an imported account back to it.
ALTER TABLE organizations ADD COLUMN staff_password_hash TEXT;
