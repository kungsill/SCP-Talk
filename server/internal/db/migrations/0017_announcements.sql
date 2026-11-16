-- Announcements (ประกาศ): HRD posts to the whole organization or to chosen
-- departments (with their sub-departments). Recipients are fixed when posted;
-- each has a receipt that records reading and, if asked, acknowledging.
CREATE TABLE announcements (
    id           TEXT PRIMARY KEY,
    org_id       TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    author_id    TEXT NOT NULL REFERENCES users(id),
    title        TEXT NOT NULL,
    body         TEXT NOT NULL DEFAULT '',
    require_ack  BOOLEAN NOT NULL DEFAULT FALSE,
    pinned       BOOLEAN NOT NULL DEFAULT FALSE,
    created_at   BIGINT NOT NULL,
    deleted_at   BIGINT
);
CREATE INDEX idx_announcements_org ON announcements(org_id, created_at);

CREATE TABLE announcement_departments (
    announcement_id TEXT NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
    department_id   TEXT NOT NULL,
    name            TEXT NOT NULL,
    PRIMARY KEY (announcement_id, department_id)
);

CREATE TABLE announcement_receipts (
    announcement_id TEXT NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
    user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    read_at         BIGINT,
    acked_at        BIGINT,
    PRIMARY KEY (announcement_id, user_id)
);
CREATE INDEX idx_announcement_receipts_user ON announcement_receipts(user_id);
