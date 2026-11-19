-- Public holidays and hospital days off: not counted as absent or late.
CREATE TABLE attendance_holidays (
    org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    date   TEXT NOT NULL,
    name   TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (org_id, date)
);
