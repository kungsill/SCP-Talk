CREATE TABLE tasks (
 id TEXT PRIMARY KEY,
 org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 title TEXT NOT NULL,
 description TEXT NOT NULL DEFAULT '',
 creator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 assignee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 due_at BIGINT,
 priority TEXT NOT NULL DEFAULT 'normal',
 status TEXT NOT NULL DEFAULT 'todo',
 source_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
 source_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
 created_at BIGINT NOT NULL,
 updated_at BIGINT NOT NULL,
 completed_at BIGINT,
 due_reminded_at BIGINT,
 overdue_reminded_at BIGINT
);
CREATE INDEX idx_tasks_assignee ON tasks(org_id, assignee_id, status);
CREATE INDEX idx_tasks_creator ON tasks(org_id, creator_id, status);
CREATE INDEX idx_tasks_due ON tasks(status, due_at);
CREATE TABLE task_comments (
 id TEXT PRIMARY KEY,
 task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
 user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
 body TEXT NOT NULL,
 created_at BIGINT NOT NULL
);
CREATE INDEX idx_task_comments ON task_comments(task_id, created_at);
