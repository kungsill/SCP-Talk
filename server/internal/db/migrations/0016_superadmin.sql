-- System-wide superadmin (set from the server command line only) and an index
-- for reading the audit log across the whole system, newest first.
ALTER TABLE users ADD COLUMN is_superadmin BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX idx_audit_created ON audit_logs(created_at);
