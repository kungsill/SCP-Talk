-- Clocking out away from work: why (picked from a list) and the person's own
-- words, plus how far from the area they were. Empty for ordinary records.
ALTER TABLE attendance_records ADD COLUMN outside_type TEXT NOT NULL DEFAULT '';
ALTER TABLE attendance_records ADD COLUMN outside_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE attendance_records ADD COLUMN outside_distance_m INTEGER;
