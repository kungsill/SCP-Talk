CREATE TABLE chat_bots (
    id TEXT PRIMARY KEY,
    app_id TEXT NOT NULL UNIQUE REFERENCES notify_apps(id),
    org_id TEXT NOT NULL REFERENCES organizations(id),
    user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    welcome TEXT NOT NULL,
    actions TEXT NOT NULL DEFAULT '[]',
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL
);
CREATE TABLE bot_rooms (
    bot_id TEXT NOT NULL REFERENCES chat_bots(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    conversation_id TEXT NOT NULL UNIQUE REFERENCES conversations(id),
    PRIMARY KEY(bot_id,user_id)
);
ALTER TABLE messages ADD COLUMN bot_actions TEXT NOT NULL DEFAULT '[]';
ALTER TABLE notify_deliveries ADD COLUMN bot_message_id TEXT REFERENCES messages(id);
