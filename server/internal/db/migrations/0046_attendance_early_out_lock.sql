-- Once clocked in, clocking out stays closed until the end of the work day
-- (on workdays that are not holidays). On by default; HRD can switch it off.
ALTER TABLE attendance_settings ADD COLUMN early_out_lock BOOLEAN NOT NULL DEFAULT TRUE;
