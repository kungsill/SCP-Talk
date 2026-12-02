-- Per-user access control for clocking in/out via SCP Talk.
-- clock_access_mode: 'all' (everyone in org) or 'selected' (only users in clock_user_ids).
ALTER TABLE attendance_settings ADD COLUMN clock_access_mode TEXT NOT NULL DEFAULT 'all';
ALTER TABLE attendance_settings ADD COLUMN clock_user_ids TEXT NOT NULL DEFAULT '[]';
