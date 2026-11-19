CREATE TABLE notify_apps (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL REFERENCES organizations(id),
    name TEXT NOT NULL,
    origin TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at BIGINT NOT NULL,
    revoked_at BIGINT
);
CREATE INDEX notify_apps_org ON notify_apps(org_id);
CREATE TABLE notify_connections (
    id TEXT PRIMARY KEY,
    app_id TEXT NOT NULL REFERENCES notify_apps(id),
    external_id TEXT NOT NULL,
    code_hash TEXT NOT NULL UNIQUE,
    expires_at BIGINT NOT NULL,
    used_at BIGINT,
    subscription_id TEXT
);
CREATE TABLE notify_subscriptions (
    id TEXT PRIMARY KEY,
    app_id TEXT NOT NULL REFERENCES notify_apps(id),
    external_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id),
    created_at BIGINT NOT NULL,
    revoked_at BIGINT
);
CREATE INDEX notify_subscriptions_user ON notify_subscriptions(user_id);
CREATE UNIQUE INDEX notify_subscriptions_external ON notify_subscriptions(app_id, external_id) WHERE revoked_at IS NULL;
CREATE TABLE notify_deliveries (
    id TEXT PRIMARY KEY,
    app_id TEXT NOT NULL REFERENCES notify_apps(id),
    subscription_id TEXT NOT NULL REFERENCES notify_subscriptions(id),
    event_id TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    notification_id TEXT NOT NULL REFERENCES notifications(id),
    created_at BIGINT NOT NULL,
    UNIQUE(app_id, subscription_id, event_id)
);
