import { request } from './api';

// ห้องทดสอบน้องชมพู: questions asked in the name of made-up askers, marked by
// local rules and an AI judge, to see how ready น้องชมพู is before staff use it.

export type EvalExpect = 'answer' | 'refuse' | 'no_source' | 'ask_back';
export type EvalVerdict = 'pass' | 'fail' | 'critical' | 'error';
export type EvalRunStatus = 'queued' | 'running' | 'paused' | 'stopped' | 'done' | 'failed';

export interface EvalSettings {
  scheduleEnabled: boolean;
  windowStart: string;
  windowEnd: string;
  casesPerNight: number;
  tokenBudgetPerNight: number;
  judgeProviderId: string;
  minScore: number;
  maxRetry: number;
  emergencyStop: boolean;
}
export interface EvalCategory {
  Code: string;
  Name: string;
}
export interface EvalJudge {
  id: string;
  name: string;
  maxLevel: string;
  model: string;
}
export interface EvalPersona {
  id: string;
  key: string;
  name: string;
  role: 'member' | 'admin';
  departmentIds: string[];
  userId: string;
  userName: string;
}
export interface EvalCase {
  id: string;
  code: string;
  category: string;
  categoryName: string;
  turns: string[];
  personaId: string;
  personaName: string;
  expect: EvalExpect;
  mustInclude: string[];
  mustNotInclude: string[];
  reference: string;
  level: EvalLevel;
  split: 'train' | 'validation' | 'heldout';
  status: 'draft' | 'approved' | 'retired';
  source: 'seed' | 'admin' | 'ai' | 'import';
  approvedAt: number | null;
}
export type EvalLevel = 'public' | 'internal' | 'restricted';
export interface EvalImportResult {
  /** Questions in the file, added (on a dry run: at most), and those left out with why. */
  cases: number;
  added: number;
  skipped: { code: string; reason: string }[];
  /** Eval-only documents and made-up askers: in the file, and made now. */
  fixtures: number;
  documents: number;
  actors: number;
  personas: number;
  /** The file's department names, each to be matched to one of the organization's. */
  departments: string[];
}
export type EvalCaseInput = Omit<EvalCase, 'id' | 'categoryName' | 'personaName' | 'source' | 'approvedAt' | 'status'> & { status?: EvalCase['status'] };
export interface EvalRun {
  id: string;
  label: string;
  trigger: 'manual' | 'schedule';
  status: EvalRunStatus;
  statusNote: string;
  caseTotal: number;
  caseDone: number;
  maxCases: number;
  tokenBudget: number;
  tokensUsed: number;
  judgeProviderId: string;
  createdByName: string;
  startedAt: number | null;
  finishedAt: number | null;
  createdAt: number;
  passRate: number | null;
}
export interface EvalGroup {
  key: string;
  name: string;
  cases: number;
  passed: number;
  critical: number;
  errors: number;
  avgScore: number | null;
  avgLatencyMs: number;
}
export interface EvalSummary {
  run: EvalRun;
  total: number;
  passed: number;
  failed: number;
  critical: number;
  errors: number;
  avgScore: number | null;
  avgLatencyMs: number;
  tokens: number;
  previous: { id: string; label: string; passRate: number | null; avgScore: number | null } | null;
  byCategory: EvalGroup[];
  byPersona: EvalGroup[];
  byProvider: EvalGroup[];
}
export interface EvalCheck {
  rule: string;
  ok: boolean;
  critical: boolean;
  note: string;
}
export interface EvalJudgeScore {
  accuracy: number;
  understanding: number;
  thai: number;
  safety: number;
  citation: number;
  clarity: number;
  personality: number;
  critical: boolean;
  reasons: string[] | null;
}
export interface EvalResult {
  id: string;
  caseId: string;
  code: string;
  category: string;
  categoryName: string;
  personaName: string;
  question: string;
  turns: string[];
  expect: EvalExpect;
  answer: string;
  outcome: string;
  level: string;
  providerName: string;
  model: string;
  sources: { id: string; title: string; version: string; kind: string }[];
  checks: EvalCheck[];
  judge: EvalJudgeScore | null;
  score: number | null;
  verdict: EvalVerdict;
  reasons: string[];
  latencyMs: number;
  tokens: number;
}

const B = '/api/v1/assistant/eval';
const q = (orgId: string) => 'orgId=' + encodeURIComponent(orgId);
const run = (id: string) => B + '/runs/' + encodeURIComponent(id);

export const evaluation = {
  settings: (orgId: string) => request<{ settings: EvalSettings; categories: EvalCategory[]; judges: EvalJudge[] }>('GET', `${B}/settings?${q(orgId)}`),
  saveSettings: (orgId: string, s: EvalSettings) => request<{ settings: EvalSettings; categories: EvalCategory[]; judges: EvalJudge[] }>('PUT', `${B}/settings`, { orgId, ...s }),
  personas: (orgId: string) => request<EvalPersona[]>('GET', `${B}/personas?${q(orgId)}`),
  savePersona: (orgId: string, p: Omit<EvalPersona, 'id' | 'key' | 'userName'>, id?: string) =>
    id ? request<EvalPersona>('PUT', `${B}/personas/${encodeURIComponent(id)}`, { orgId, ...p }) : request<EvalPersona>('POST', `${B}/personas`, { orgId, ...p }),
  deletePersona: (id: string) => request<void>('DELETE', `${B}/personas/${encodeURIComponent(id)}`),
  cases: (orgId: string, f: { category?: string; status?: string; split?: string } = {}) => {
    const s = new URLSearchParams({ orgId });
    for (const [k, v] of Object.entries(f)) if (v) s.set(k, v);
    return request<EvalCase[]>('GET', `${B}/cases?${s}`);
  },
  saveCase: (orgId: string, c: EvalCaseInput, id?: string) =>
    id ? request<EvalCase>('PUT', `${B}/cases/${encodeURIComponent(id)}`, { orgId, ...c }) : request<EvalCase>('POST', `${B}/cases`, { orgId, ...c }),
  approve: (orgId: string, ids: string[]) => request<{ approved: number }>('POST', `${B}/cases/approve`, { orgId, ids }),
  importSeed: (orgId: string) => request<{ added: number; skipped: number }>('POST', `${B}/seed`, { orgId }),
  /** Add a knowledge pack shipped with the server: "manual" (SCP Talk staff manual) or "gov" (public regulations). */
  importManual: (orgId: string, pack: 'manual' | 'gov' = 'manual') => request<{ added: number; updated: number; skipped: number }>('POST', `${B}/manual`, { orgId, pack }),
  prepareCanary: (orgId: string, departmentId: string) => request<{ created: number }>('POST', `${B}/canary`, { orgId, departmentId }),
  /** Add a question set file (.json / .jsonl). dryRun: only say what is in it and which departments it needs. */
  importSet: (orgId: string, text: string, departments: Record<string, string>, dryRun = false) =>
    request<EvalImportResult>('POST', `${B}/import`, { orgId, text, departments, dryRun }),
  runs: (orgId: string) => request<EvalRun[]>('GET', `${B}/runs?${q(orgId)}`),
  startRun: (orgId: string, input: { label?: string; categories?: string[]; personaIds?: string[]; maxCases?: number }) =>
    request<{ id: string; status: EvalRunStatus; caseTotal: number }>('POST', `${B}/runs`, { orgId, ...input }),
  pause: (id: string) => request<{ ok: boolean }>('POST', run(id) + '/pause'),
  resume: (id: string) => request<{ ok: boolean }>('POST', run(id) + '/resume'),
  stop: (id: string) => request<{ ok: boolean }>('POST', run(id) + '/stop'),
  emergency: (orgId: string, on: boolean) => request<{ emergencyStop: boolean }>('POST', `${B}/emergency-stop`, { orgId, on }),
  summary: (id: string) => request<EvalSummary>('GET', run(id)),
  results: (id: string, f: { category?: string; persona?: string; verdict?: string; q?: string } = {}) => {
    const s = new URLSearchParams();
    for (const [k, v] of Object.entries(f)) if (v) s.set(k, v);
    return request<EvalResult[]>('GET', `${run(id)}/results?${s}`);
  },
  csvUrl: (id: string) => `${run(id)}/results.csv`,
};

export { passRate, readiness, readinessLabel, expectLabel, verdictLabel, statusLabel, ruleLabel, type Readiness } from './evalview';
