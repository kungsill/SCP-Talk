ALTER TABLE attendance_settings ADD COLUMN area_mode TEXT NOT NULL DEFAULT '';
ALTER TABLE attendance_settings ADD COLUMN area_polygon TEXT NOT NULL DEFAULT '';
ALTER TABLE attendance_settings ADD COLUMN area_margin_m INTEGER NOT NULL DEFAULT 20;
