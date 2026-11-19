-- น้องชมพู: the hospital's AI assistant and knowledge centre. New tables only.

-- One assistant per organization, speaking as an account that cannot sign in.
CREATE TABLE ai_assistants (
    org_id        TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
    user_id       TEXT NOT NULL UNIQUE REFERENCES users(id),
    name          TEXT NOT NULL,
    enabled       BOOLEAN NOT NULL DEFAULT FALSE,
    default_mode  TEXT NOT NULL DEFAULT 'auto',   -- auto | local_only
    dual_access   TEXT NOT NULL DEFAULT 'admins', -- off | admins | all: who may use Dual AI
    group_mention BOOLEAN NOT NULL DEFAULT TRUE,  -- answer @น้องชมพู in group chats
    created_at    BIGINT NOT NULL,
    updated_at    BIGINT NOT NULL
);

-- AI services. Keys live in the server's environment (key_env names a
-- SCP_AI_KEY_* variable); the database never holds a key.
CREATE TABLE ai_providers (
    id                TEXT PRIMARY KEY,
    org_id            TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    kind              TEXT NOT NULL,              -- ollama | openai | copilot
    name              TEXT NOT NULL,
    base_url          TEXT NOT NULL DEFAULT '',
    model             TEXT NOT NULL DEFAULT '',
    key_env           TEXT NOT NULL DEFAULT '',
    max_level         TEXT NOT NULL DEFAULT 'public', -- the most sensitive data it may receive
    roles             TEXT NOT NULL DEFAULT 'general',
    priority          INTEGER NOT NULL DEFAULT 10,
    daily_token_limit BIGINT NOT NULL DEFAULT 0,  -- 0: no limit
    enabled           BOOLEAN NOT NULL DEFAULT FALSE,
    note              TEXT NOT NULL DEFAULT '',
    created_at        BIGINT NOT NULL,
    updated_at        BIGINT NOT NULL
);
CREATE INDEX idx_ai_providers_org ON ai_providers(org_id);

-- Each member's private room with the assistant, and the mode they chose there.
CREATE TABLE ai_rooms (
    org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
    mode            TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (org_id, user_id)
);

-- Knowledge base documents (uploaded PDF/Word/Excel/text).
CREATE TABLE kb_documents (
    id             TEXT PRIMARY KEY,
    org_id         TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    title          TEXT NOT NULL,
    category       TEXT NOT NULL,
    department_id  TEXT REFERENCES departments(id) ON DELETE SET NULL, -- owning department
    classification TEXT NOT NULL DEFAULT 'internal', -- public | internal | restricted
    audience       TEXT NOT NULL DEFAULT 'org',      -- org | departments | users | admins
    version        TEXT NOT NULL DEFAULT '1',
    effective_at   BIGINT,
    expires_at     BIGINT,
    file_id        TEXT REFERENCES files(id),
    status         TEXT NOT NULL DEFAULT 'active',   -- active | archived
    replaces_id    TEXT REFERENCES kb_documents(id), -- the previous version
    chunk_count    INTEGER NOT NULL DEFAULT 0,
    created_by     TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at     BIGINT NOT NULL,
    updated_at     BIGINT NOT NULL
);
CREATE INDEX idx_kb_documents_org ON kb_documents(org_id, status);
CREATE TABLE kb_document_departments (
    document_id   TEXT NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
    department_id TEXT NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
    PRIMARY KEY (document_id, department_id)
);
CREATE TABLE kb_document_users (
    document_id TEXT NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (document_id, user_id)
);
CREATE TABLE kb_chunks (
    document_id TEXT NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
    seq         INTEGER NOT NULL,
    text        TEXT NOT NULL,
    PRIMARY KEY (document_id, seq)
);

-- Usage for statistics and daily quotas. No question or answer text.
CREATE TABLE ai_usage (
    id                TEXT PRIMARY KEY,
    org_id            TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id           TEXT REFERENCES users(id) ON DELETE SET NULL,
    place             TEXT NOT NULL,   -- direct | group
    category          TEXT NOT NULL,
    task              TEXT NOT NULL,
    level             TEXT NOT NULL,
    mode              TEXT NOT NULL,
    outcome           TEXT NOT NULL,   -- answered | no_source | refused | no_provider | error
    provider_id       TEXT,
    model             TEXT NOT NULL DEFAULT '',
    providers_used    TEXT NOT NULL DEFAULT '',
    sources           INTEGER NOT NULL DEFAULT 0,
    prompt_tokens     INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    latency_ms        INTEGER NOT NULL DEFAULT 0,
    created_at        BIGINT NOT NULL
);
CREATE INDEX idx_ai_usage_org_time ON ai_usage(org_id, created_at);
CREATE INDEX idx_ai_usage_provider_time ON ai_usage(provider_id, created_at);
