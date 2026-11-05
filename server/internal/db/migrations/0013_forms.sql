CREATE TABLE forms (
 id TEXT PRIMARY KEY,
 org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 title TEXT NOT NULL,
 description TEXT NOT NULL DEFAULT '',
 fields TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'draft',
 audience TEXT NOT NULL DEFAULT 'org',
 allow_multiple BOOLEAN NOT NULL DEFAULT FALSE,
 created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
 created_at BIGINT NOT NULL,
 updated_at BIGINT NOT NULL
);
CREATE INDEX idx_forms_org ON forms(org_id, updated_at);
CREATE TABLE form_members (
 form_id TEXT NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 role TEXT NOT NULL,
 PRIMARY KEY (form_id, user_id)
);
CREATE TABLE form_responses (
 id TEXT PRIMARY KEY,
 form_id TEXT NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id),
 client_id TEXT NOT NULL,
 answers TEXT NOT NULL,
 submitted_at BIGINT NOT NULL,
 UNIQUE(form_id, user_id, client_id)
);
CREATE INDEX idx_form_responses ON form_responses(form_id, submitted_at);
