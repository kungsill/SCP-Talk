CREATE TABLE drive_folders (
 id TEXT PRIMARY KEY,
 org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 parent_id TEXT REFERENCES drive_folders(id) ON DELETE CASCADE,
 name TEXT NOT NULL,
 restricted BOOLEAN NOT NULL DEFAULT FALSE,
 created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
 created_at BIGINT NOT NULL,
 updated_at BIGINT NOT NULL,
 deleted_at BIGINT,
 deleted_by TEXT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX idx_drive_folders_parent ON drive_folders(org_id, parent_id);
CREATE TABLE drive_acl (
 folder_id TEXT NOT NULL REFERENCES drive_folders(id) ON DELETE CASCADE,
 principal_type TEXT NOT NULL,
 principal_id TEXT NOT NULL,
 role TEXT NOT NULL,
 PRIMARY KEY (folder_id, principal_type, principal_id)
);
ALTER TABLE files ADD COLUMN folder_id TEXT REFERENCES drive_folders(id) ON DELETE SET NULL;
ALTER TABLE files ADD COLUMN version_no INTEGER NOT NULL DEFAULT 1;
ALTER TABLE files ADD COLUMN updated_at BIGINT;
ALTER TABLE files ADD COLUMN deleted_by TEXT REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX idx_files_folder ON files(org_id, folder_id);
CREATE TABLE file_versions (
 id TEXT PRIMARY KEY,
 file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
 version_no INTEGER NOT NULL,
 name TEXT NOT NULL,
 mime TEXT NOT NULL,
 size BIGINT NOT NULL,
 sha256 TEXT NOT NULL,
 storage_key TEXT NOT NULL,
 uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
 created_at BIGINT NOT NULL
);
CREATE INDEX idx_file_versions ON file_versions(file_id, version_no);
CREATE TABLE drive_links (
 id TEXT PRIMARY KEY,
 token_hash TEXT NOT NULL UNIQUE,
 file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
 created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
 created_at BIGINT NOT NULL,
 expires_at BIGINT NOT NULL,
 revoked_at BIGINT,
 downloads INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_drive_links_file ON drive_links(file_id);
