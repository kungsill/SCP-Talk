-- Photo at clock-in: HRD can require a live camera picture with each clock-in
-- and clock-out. Without a camera the person gives a reason instead, and the
-- record is flagged for HRD.
ALTER TABLE attendance_settings ADD COLUMN photo_required BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE attendance_records ADD COLUMN photo_file_id TEXT REFERENCES files(id) ON DELETE SET NULL;
ALTER TABLE attendance_records ADD COLUMN photo_skip_reason TEXT NOT NULL DEFAULT '';
CREATE INDEX idx_attendance_photo ON attendance_records(photo_file_id);
