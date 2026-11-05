ALTER TABLE approval_templates ADD COLUMN system TEXT NOT NULL DEFAULT '';
ALTER TABLE approval_requests ADD COLUMN system TEXT NOT NULL DEFAULT '';
CREATE TABLE attendance_settings (
 org_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
 work_start TEXT NOT NULL DEFAULT '08:00',
 work_end TEXT NOT NULL DEFAULT '17:00',
 grace_minutes INTEGER NOT NULL DEFAULT 5,
 workdays TEXT NOT NULL DEFAULT '1,2,3,4,5',
 allowed_networks TEXT NOT NULL DEFAULT '',
 office_lat DOUBLE PRECISION,
 office_lng DOUBLE PRECISION,
 office_radius_m INTEGER NOT NULL DEFAULT 0,
 updated_at BIGINT NOT NULL
);
CREATE TABLE attendance_records (
 id TEXT PRIMARY KEY,
 org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 work_date TEXT NOT NULL,
 kind TEXT NOT NULL,
 at BIGINT NOT NULL,
 source TEXT NOT NULL,
 ip TEXT NOT NULL DEFAULT '',
 lat DOUBLE PRECISION,
 lng DOUBLE PRECISION,
 note TEXT NOT NULL DEFAULT '',
 approval_id TEXT REFERENCES approval_requests(id) ON DELETE SET NULL,
 created_at BIGINT NOT NULL
);
CREATE INDEX idx_attendance_user_date ON attendance_records(org_id, user_id, work_date);
CREATE INDEX idx_attendance_org_date ON attendance_records(org_id, work_date);
