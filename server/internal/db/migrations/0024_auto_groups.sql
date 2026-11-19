-- Auto groups: group chats whose members follow the organization ('org') or
-- one department and its sub-departments ('dept:<id>'). Rows the sync added
-- are marked auto; people invited by hand stay when the sync runs.
ALTER TABLE conversations ADD COLUMN auto_scope TEXT NOT NULL DEFAULT '';
CREATE INDEX idx_conversations_auto ON conversations(org_id, auto_scope);
ALTER TABLE conversation_members ADD COLUMN auto BOOLEAN NOT NULL DEFAULT FALSE;
