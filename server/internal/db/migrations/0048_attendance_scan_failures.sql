-- Face scans that did not clock anyone in or out: refused by the server, given
-- up, or left until the scan timed out. The person sees them in their history
-- ("scanned at 19:28 but it did not pass") and HRD in the daily log, with why.
-- Three in a day for one kind let the person send a scan to HRD instead.
CREATE TABLE attendance_scan_failures (
 id TEXT PRIMARY KEY,
 org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 work_date TEXT NOT NULL,
 kind TEXT NOT NULL,
 at BIGINT NOT NULL,
 reason TEXT NOT NULL DEFAULT '',
 score INTEGER,
 ip TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_scan_failures_user_date ON attendance_scan_failures(org_id, user_id, work_date);
CREATE INDEX idx_scan_failures_org_date ON attendance_scan_failures(org_id, work_date);
