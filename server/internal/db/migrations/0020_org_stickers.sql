-- Stickers an organization's admins upload (PNG, GIF or WebP), grouped by pack
-- name. Removing one hides it from the picker but keeps the picture, so
-- messages that already used it still show it.
CREATE TABLE org_stickers (
    id           TEXT PRIMARY KEY,
    org_id       TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    pack         TEXT NOT NULL,
    label        TEXT NOT NULL DEFAULT '',
    mime         TEXT NOT NULL,
    size         BIGINT NOT NULL,
    storage_key  TEXT NOT NULL,
    created_by   TEXT NOT NULL REFERENCES users(id),
    created_at   BIGINT NOT NULL,
    deleted_at   BIGINT
);
CREATE INDEX idx_org_stickers_org ON org_stickers(org_id, deleted_at);
