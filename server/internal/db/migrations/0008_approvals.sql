CREATE TABLE approval_templates (
 id TEXT PRIMARY KEY,
 org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 name TEXT NOT NULL,
 description TEXT NOT NULL DEFAULT '',
 icon TEXT NOT NULL DEFAULT '',
 fields TEXT NOT NULL,
 steps TEXT NOT NULL,
 cc TEXT NOT NULL DEFAULT '[]',
 archived BOOLEAN NOT NULL DEFAULT FALSE,
 created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
 created_at BIGINT NOT NULL,
 updated_at BIGINT NOT NULL
);
CREATE INDEX idx_approval_templates_org ON approval_templates(org_id);
CREATE TABLE approval_requests (
 id TEXT PRIMARY KEY,
 org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 template_id TEXT REFERENCES approval_templates(id) ON DELETE SET NULL,
 template_name TEXT NOT NULL,
 requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 title TEXT NOT NULL,
 fields TEXT NOT NULL,
 form TEXT NOT NULL,
 status TEXT NOT NULL,
 current_step INTEGER NOT NULL DEFAULT 0,
 created_at BIGINT NOT NULL,
 updated_at BIGINT NOT NULL,
 finished_at BIGINT
);
CREATE INDEX idx_approval_requests_org ON approval_requests(org_id, created_at);
CREATE INDEX idx_approval_requests_requester ON approval_requests(requester_id, created_at);
CREATE TABLE approval_steps (
 request_id TEXT NOT NULL REFERENCES approval_requests(id) ON DELETE CASCADE,
 step_index INTEGER NOT NULL,
 name TEXT NOT NULL,
 mode TEXT NOT NULL,
 PRIMARY KEY (request_id, step_index)
);
CREATE TABLE approval_approvers (
 request_id TEXT NOT NULL REFERENCES approval_requests(id) ON DELETE CASCADE,
 step_index INTEGER NOT NULL,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 decision TEXT NOT NULL DEFAULT 'pending',
 comment TEXT NOT NULL DEFAULT '',
 decided_at BIGINT,
 PRIMARY KEY (request_id, step_index, user_id)
);
CREATE INDEX idx_approval_approvers_user ON approval_approvers(user_id, decision);
CREATE TABLE approval_cc (
 request_id TEXT NOT NULL REFERENCES approval_requests(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 PRIMARY KEY (request_id, user_id)
);
CREATE TABLE approval_events (
 id TEXT PRIMARY KEY,
 request_id TEXT NOT NULL REFERENCES approval_requests(id) ON DELETE CASCADE,
 actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
 action TEXT NOT NULL,
 detail TEXT NOT NULL DEFAULT '',
 created_at BIGINT NOT NULL
);
CREATE INDEX idx_approval_events ON approval_events(request_id, created_at);
