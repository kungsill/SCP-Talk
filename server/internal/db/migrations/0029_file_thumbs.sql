-- A video's thumbnail picture (taken in the browser when it was sent), so the
-- chat shows what the clip is without downloading it.
ALTER TABLE files ADD COLUMN thumb_file_id TEXT;
