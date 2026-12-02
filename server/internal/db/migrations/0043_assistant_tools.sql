CREATE TABLE ai_access_policy (
 org_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
 pilot_only BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE TABLE ai_pilot_members (
 org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 PRIMARY KEY(org_id,user_id)
);
CREATE TABLE ai_connectors (
 id TEXT PRIMARY KEY,
 org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 kind TEXT NOT NULL,
 name TEXT NOT NULL,
 base_url TEXT NOT NULL,
 key_env TEXT NOT NULL,
 enabled BOOLEAN NOT NULL DEFAULT FALSE,
 allow_drafts BOOLEAN NOT NULL DEFAULT FALSE,
 notify_app_id TEXT REFERENCES notify_apps(id),
 created_at BIGINT NOT NULL,
 updated_at BIGINT NOT NULL
);
CREATE TABLE ai_connector_accounts (
 connector_id TEXT NOT NULL REFERENCES ai_connectors(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 external_id TEXT NOT NULL,
 verified_by TEXT NOT NULL REFERENCES users(id),
 verified_at BIGINT NOT NULL,
 PRIMARY KEY(connector_id,user_id),
 UNIQUE(connector_id,external_id)
);
CREATE TABLE ai_action_drafts (
 id TEXT PRIMARY KEY,
 org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 connector_id TEXT NOT NULL REFERENCES ai_connectors(id),
 external_id TEXT NOT NULL,
 kind TEXT NOT NULL,
 arguments TEXT NOT NULL,
 summary TEXT NOT NULL,
 handoff_url TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending',
 expires_at BIGINT NOT NULL,
 created_at BIGINT NOT NULL,
 confirmed_at BIGINT
);
CREATE INDEX idx_ai_drafts_owner ON ai_action_drafts(org_id,user_id,created_at);
CREATE TABLE ai_notify_routes (
 app_id TEXT PRIMARY KEY REFERENCES notify_apps(id) ON DELETE CASCADE,
 org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 to_assistant BOOLEAN NOT NULL DEFAULT FALSE
);
