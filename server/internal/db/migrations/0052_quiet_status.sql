-- A status a person sets: "dnd" (do not disturb) or "meeting" (in a meeting).
-- Messages still arrive; nothing notifies them until it ends (quiet_until,
-- or by hand when it is NULL). Being in an SCP Talk meeting room counts as
-- "meeting" by itself and is not stored here.
ALTER TABLE users ADD COLUMN quiet_mode TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN quiet_until BIGINT;
