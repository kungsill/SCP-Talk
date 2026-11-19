-- Face scan at clock-in: liveness steps chosen by the server, then a 1:1 match
-- with the face the person registered (HRD approves each registration).
ALTER TABLE attendance_settings ADD COLUMN face_required BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE attendance_settings ADD COLUMN face_threshold INTEGER NOT NULL DEFAULT 80;

-- face_status: '' (no scan) | pass | review (HRD to check) | approved | rejected
ALTER TABLE attendance_records ADD COLUMN face_status TEXT NOT NULL DEFAULT '';
ALTER TABLE attendance_records ADD COLUMN face_score INTEGER;
ALTER TABLE attendance_records ADD COLUMN face_note TEXT NOT NULL DEFAULT '';
ALTER TABLE attendance_records ADD COLUMN face_reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE attendance_records ADD COLUMN face_reviewed_at BIGINT;

-- One person's registered face in one organization. status: pending | active
-- | declined. embeddings is a JSON list of 128-number vectors; the picture is
-- kept for HRD to compare against. Withdrawing consent deletes the row.
CREATE TABLE face_enrollments (
    id            TEXT PRIMARY KEY,
    org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status        TEXT NOT NULL,
    embeddings    TEXT NOT NULL,
    photo_file_id TEXT REFERENCES files(id) ON DELETE SET NULL,
    consent_at    BIGINT NOT NULL,
    decided_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
    decided_at    BIGINT,
    created_at    BIGINT NOT NULL
);
CREATE INDEX idx_face_enrollments_member ON face_enrollments(org_id, user_id, status);
