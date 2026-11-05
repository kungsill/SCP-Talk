CREATE TABLE wiki_spaces (
 id TEXT PRIMARY KEY,
 org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 name TEXT NOT NULL,
 description TEXT NOT NULL DEFAULT '',
 icon TEXT NOT NULL DEFAULT '',
 visibility TEXT NOT NULL DEFAULT 'org_view',
 created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
 created_at BIGINT NOT NULL,
 updated_at BIGINT NOT NULL,
 deleted_at BIGINT
);
CREATE TABLE wiki_space_members (
 space_id TEXT NOT NULL REFERENCES wiki_spaces(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 role TEXT NOT NULL,
 PRIMARY KEY (space_id, user_id)
);
CREATE TABLE docs (
 id TEXT PRIMARY KEY,
 org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 title TEXT NOT NULL,
 visibility TEXT NOT NULL DEFAULT 'org_edit',
 space_id TEXT REFERENCES wiki_spaces(id) ON DELETE CASCADE,
 parent_id TEXT REFERENCES docs(id) ON DELETE SET NULL,
 sort INTEGER NOT NULL DEFAULT 0,
 search_text TEXT NOT NULL DEFAULT '',
 last_seq INTEGER NOT NULL DEFAULT 0,
 created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
 updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
 created_at BIGINT NOT NULL,
 updated_at BIGINT NOT NULL,
 deleted_at BIGINT
);
CREATE INDEX idx_docs_org ON docs(org_id, updated_at);
CREATE INDEX idx_docs_space ON docs(space_id, parent_id, sort);
CREATE TABLE doc_members (
 doc_id TEXT NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 role TEXT NOT NULL,
 PRIMARY KEY (doc_id, user_id)
);
CREATE TABLE doc_updates (
 doc_id TEXT NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
 seq INTEGER NOT NULL,
 data TEXT NOT NULL,
 user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
 created_at BIGINT NOT NULL,
 PRIMARY KEY (doc_id, seq)
);
CREATE TABLE doc_versions (
 id TEXT PRIMARY KEY,
 doc_id TEXT NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
 label TEXT NOT NULL DEFAULT '',
 title TEXT NOT NULL,
 state TEXT NOT NULL,
 created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
 created_at BIGINT NOT NULL
);
CREATE INDEX idx_doc_versions ON doc_versions(doc_id, created_at);
CREATE TABLE doc_comments (
 id TEXT PRIMARY KEY,
 doc_id TEXT NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
 user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
 quote TEXT NOT NULL DEFAULT '',
 body TEXT NOT NULL,
 resolved BOOLEAN NOT NULL DEFAULT FALSE,
 created_at BIGINT NOT NULL
);
CREATE INDEX idx_doc_comments ON doc_comments(doc_id, created_at);
CREATE TABLE doc_presence (
 doc_id TEXT NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 client_id TEXT NOT NULL,
 seen_at BIGINT NOT NULL,
 PRIMARY KEY (doc_id, user_id, client_id)
);
