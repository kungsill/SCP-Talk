-- Files attached to an organization announcement (in order). Only the
-- announcement's recipients and the organization's admins can open them.
CREATE TABLE announcement_files (
    announcement_id TEXT NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
    file_id         TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    position        INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (announcement_id, file_id)
);
CREATE INDEX idx_announcement_files_file ON announcement_files(file_id);
