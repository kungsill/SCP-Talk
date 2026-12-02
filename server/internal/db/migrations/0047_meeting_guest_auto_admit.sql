-- The organizer can let guests with the link straight into the room, for when
-- no host stays in the meeting to let them in.
ALTER TABLE meeting_guest_links ADD COLUMN auto_admit BOOLEAN NOT NULL DEFAULT FALSE;
