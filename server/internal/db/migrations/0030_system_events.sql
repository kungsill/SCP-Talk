-- What happened to the system itself: unplanned stops, planned updates, disk
-- and backup warnings. Shown to admins; the newest few are kept in view.
CREATE TABLE system_events (
    id         TEXT PRIMARY KEY,
    kind       TEXT NOT NULL,
    detail     TEXT NOT NULL,
    created_at BIGINT NOT NULL
);
CREATE INDEX idx_system_events_time ON system_events(created_at);
