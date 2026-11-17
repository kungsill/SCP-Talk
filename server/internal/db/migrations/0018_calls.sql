-- Voice and video calls started from a chat. A call rings every member of the
-- conversation; each member's state is tracked so the call ends when nobody
-- is left to answer or fewer than two people remain in it.
CREATE TABLE calls (
    id               TEXT PRIMARY KEY,
    conversation_id  TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    org_id           TEXT,
    caller_id        TEXT NOT NULL REFERENCES users(id),
    kind             TEXT NOT NULL,
    status           TEXT NOT NULL,
    outcome          TEXT NOT NULL DEFAULT '',
    created_at       BIGINT NOT NULL,
    answered_at      BIGINT,
    ended_at         BIGINT
);
CREATE INDEX idx_calls_conv ON calls(conversation_id, status);

CREATE TABLE call_members (
    call_id    TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    state      TEXT NOT NULL,
    joined_at  BIGINT,
    left_at    BIGINT,
    PRIMARY KEY (call_id, user_id)
);
CREATE INDEX idx_call_members_user ON call_members(user_id, state);
