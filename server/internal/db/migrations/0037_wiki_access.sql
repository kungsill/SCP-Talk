-- Knowledge-base spaces: who may read them, by department, and the files
-- (PDF manuals, forms) kept in a space.
--
-- A space with visibility 'departments' is open to members of the listed
-- departments and their sub-departments (as viewers), plus its explicit
-- members, the creator and the organization's admins.
CREATE TABLE wiki_space_departments (
    space_id      TEXT NOT NULL REFERENCES wiki_spaces(id) ON DELETE CASCADE,
    department_id TEXT NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
    PRIMARY KEY (space_id, department_id)
);

-- Files kept in a space (in order). Whoever can read the space can open them.
CREATE TABLE wiki_space_files (
    space_id TEXT NOT NULL REFERENCES wiki_spaces(id) ON DELETE CASCADE,
    file_id  TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    added_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    added_at BIGINT NOT NULL,
    PRIMARY KEY (space_id, file_id)
);
CREATE INDEX idx_wiki_space_files_file ON wiki_space_files(file_id);
