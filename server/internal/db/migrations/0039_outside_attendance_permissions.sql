-- Nobody may bypass the attendance area/network rules until an admin selects them.
ALTER TABLE attendance_settings ADD COLUMN outside_user_ids TEXT NOT NULL DEFAULT '[]';
