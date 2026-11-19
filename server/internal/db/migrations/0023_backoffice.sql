-- BACKoffice: each member's user id there (the number the fingerprint scanner
-- and BACKoffice use), and the sending of SCP Talk clock-ins to BACKoffice's
-- time attendance API as one more "device".
ALTER TABLE org_members ADD COLUMN backoffice_id TEXT NOT NULL DEFAULT '';
CREATE INDEX idx_org_members_backoffice ON org_members(org_id, backoffice_id);

-- backoffice_status: '' (not sent: before this feature, or a correction)
-- | hold (waiting for HRD's face review) | pending | sent | failed | no_id | skip
ALTER TABLE attendance_records ADD COLUMN backoffice_status TEXT NOT NULL DEFAULT '';
ALTER TABLE attendance_records ADD COLUMN backoffice_error TEXT NOT NULL DEFAULT '';
ALTER TABLE attendance_records ADD COLUMN backoffice_tries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE attendance_records ADD COLUMN backoffice_next_at BIGINT NOT NULL DEFAULT 0;
ALTER TABLE attendance_records ADD COLUMN backoffice_sent_at BIGINT;
CREATE INDEX idx_attendance_backoffice ON attendance_records(backoffice_status, backoffice_next_at);
