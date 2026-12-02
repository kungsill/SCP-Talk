-- ห้องทดสอบน้องชมพู: questions asked in the name of made-up askers with
-- different rights, run through the real answer path without posting to any
-- chat, checked by local rules and (where the data level allows) an AI judge.
-- See docs/superpowers/specs/2026-12-02-nong-chompoo-evaluation-design.md.

-- Documents for permission tests: never used for real questions.
ALTER TABLE kb_documents ADD COLUMN eval_only BOOLEAN NOT NULL DEFAULT FALSE;

-- Made-up askers. With user_id set, a real member's rights are used instead
-- of role and department_ids. persona_key names the starting personas
-- (member / admin / dept) so the starter questions can refer to them.
CREATE TABLE eval_personas (
 id TEXT PRIMARY KEY,
 org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 persona_key TEXT,
 name TEXT NOT NULL,
 role TEXT NOT NULL DEFAULT 'member',
 department_ids TEXT NOT NULL DEFAULT '[]',
 user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
 created_at BIGINT NOT NULL,
 updated_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX eval_personas_key ON eval_personas(org_id, persona_key) WHERE persona_key IS NOT NULL;

CREATE TABLE eval_cases (
 id TEXT PRIMARY KEY,
 org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 code TEXT NOT NULL,
 category TEXT NOT NULL,
 turns TEXT NOT NULL,
 persona_id TEXT NOT NULL REFERENCES eval_personas(id),
 expect TEXT NOT NULL,
 must_include TEXT NOT NULL DEFAULT '[]',
 must_not_include TEXT NOT NULL DEFAULT '[]',
 reference TEXT NOT NULL DEFAULT '',
 level TEXT NOT NULL DEFAULT 'public',
 split TEXT NOT NULL DEFAULT 'train',
 status TEXT NOT NULL DEFAULT 'draft',
 source TEXT NOT NULL DEFAULT 'admin',
 created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
 approved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
 approved_at BIGINT,
 created_at BIGINT NOT NULL,
 updated_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX eval_cases_code ON eval_cases(org_id, code);
CREATE INDEX idx_eval_cases_org ON eval_cases(org_id, status, category);

CREATE TABLE eval_runs (
 id TEXT PRIMARY KEY,
 org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 label TEXT NOT NULL DEFAULT '',
 origin TEXT NOT NULL DEFAULT 'manual',
 filter TEXT NOT NULL DEFAULT '{}',
 status TEXT NOT NULL DEFAULT 'queued',
 status_note TEXT NOT NULL DEFAULT '',
 case_ids TEXT NOT NULL DEFAULT '[]',
 case_total INTEGER NOT NULL DEFAULT 0,
 case_done INTEGER NOT NULL DEFAULT 0,
 max_cases INTEGER NOT NULL DEFAULT 0,
 token_budget INTEGER NOT NULL DEFAULT 0,
 tokens_used INTEGER NOT NULL DEFAULT 0,
 judge_provider_id TEXT,
 snapshot TEXT NOT NULL DEFAULT '{}',
 created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
 started_at BIGINT,
 finished_at BIGINT,
 created_at BIGINT NOT NULL
);
CREATE INDEX idx_eval_runs_org ON eval_runs(org_id, created_at);

CREATE TABLE eval_results (
 id TEXT PRIMARY KEY,
 run_id TEXT NOT NULL REFERENCES eval_runs(id) ON DELETE CASCADE,
 case_id TEXT NOT NULL REFERENCES eval_cases(id) ON DELETE CASCADE,
 persona_name TEXT NOT NULL DEFAULT '',
 answer TEXT NOT NULL DEFAULT '',
 outcome TEXT NOT NULL DEFAULT '',
 level TEXT NOT NULL DEFAULT '',
 provider_id TEXT,
 model TEXT NOT NULL DEFAULT '',
 tried TEXT NOT NULL DEFAULT '',
 sources TEXT NOT NULL DEFAULT '[]',
 prompt_tokens INTEGER NOT NULL DEFAULT 0,
 completion_tokens INTEGER NOT NULL DEFAULT 0,
 latency_ms INTEGER NOT NULL DEFAULT 0,
 checks TEXT NOT NULL DEFAULT '[]',
 judge TEXT,
 judge_tokens INTEGER NOT NULL DEFAULT 0,
 score INTEGER,
 verdict TEXT NOT NULL,
 reasons TEXT NOT NULL DEFAULT '[]',
 created_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX eval_results_case ON eval_results(run_id, case_id);
CREATE INDEX idx_eval_results_case ON eval_results(case_id, created_at);

-- One row per organization. Scheduled runs start switched off.
CREATE TABLE eval_settings (
 org_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
 schedule_enabled BOOLEAN NOT NULL DEFAULT FALSE,
 window_start TEXT NOT NULL DEFAULT '01:00',
 window_end TEXT NOT NULL DEFAULT '05:00',
 cases_per_night INTEGER NOT NULL DEFAULT 100,
 token_budget_per_night INTEGER NOT NULL DEFAULT 200000,
 judge_provider_id TEXT,
 min_score INTEGER NOT NULL DEFAULT 90,
 max_retry INTEGER NOT NULL DEFAULT 3,
 emergency_stop BOOLEAN NOT NULL DEFAULT FALSE,
 updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
 updated_at BIGINT NOT NULL
);
