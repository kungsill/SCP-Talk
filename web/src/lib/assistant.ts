import { request } from './api';

// น้องชมพู: the hospital's AI assistant and knowledge centre.

export type AssistantMode = 'auto' | 'external' | 'search' | 'local_only' | 'dual';
export interface AssistantInfo {
  enabled: boolean;
  name: string;
  userId?: string;
  defaultMode: AssistantMode;
  dualAccess: 'off' | 'admins' | 'all';
  groupMention: boolean;
  conversationId?: string;
  mode: AssistantMode;
  canDual: boolean;
  admin: boolean;
}
export interface AIProvider {
  id: string;
  kind: 'ollama' | 'openai' | 'copilot' | 'router';
  name: string;
  baseUrl: string;
  model: string;
  keyEnv: string;
  keySet: boolean;
  maxLevel: 'public' | 'internal' | 'restricted';
  roles: string;
  priority: number;
  dailyTokenLimit: number;
  usedToday: number;
  enabled: boolean;
  local: boolean;
  note: string;
}
export type ProviderInput = Omit<AIProvider, 'id' | 'keySet' | 'usedToday' | 'local'> & { orgId: string };
export interface KBDoc {
  id: string;
  title: string;
  category: string;
  departmentId: string | null;
  departmentName: string;
  classification: 'public' | 'internal' | 'restricted';
  audience: 'org' | 'departments' | 'users' | 'admins';
  departmentIds: string[];
  userIds: string[];
  version: string;
  effectiveAt: number | null;
  expiresAt: number | null;
  fileId: string | null;
  fileName: string;
  status: 'active' | 'archived';
  replacesId: string | null;
  chunks: number;
  /** Permission-test document of the evaluation room: never used for real questions. */
  evalOnly?: boolean;
  createdBy: string;
  updatedAt: number;
}
export interface KBInput {
  orgId: string;
  title: string;
  category: string;
  departmentId: string;
  classification: string;
  audience: string;
  departmentIds: string[];
  userIds: string[];
  version: string;
  effectiveAt: number | null;
  expiresAt: number | null;
  fileId?: string;
  text?: string;
  replacesId?: string;
}
export interface AssistantStats {
  days: number;
  total: number;
  users: number;
  avgLatencyMs: number;
  documents: number;
  chunks: number;
  byOutcome: Record<string, number>;
  byCategory: Record<string, number>;
  byLevel: Record<string, number>;
  byPlace: Record<string, number>;
  byMode: Record<string, number>;
  byProvider: Record<string, number>;
}
export interface SearchHit {
  Title: string;
  Kind: string;
  Level: string;
  Snippet: string;
  Link: string;
  Score: number;
}

const q = (orgId: string) => 'orgId=' + encodeURIComponent(orgId);
const p = (id: string) => '/api/v1/assistant/providers/' + encodeURIComponent(id);
const k = (id: string) => '/api/v1/assistant/kb/' + encodeURIComponent(id);

export const assistant = {
  info: (orgId: string) => request<AssistantInfo>('GET', '/api/v1/assistant?' + q(orgId)),
  enable: (orgId: string) => request<AssistantInfo>('POST', '/api/v1/assistant/enable', { orgId }),
  settings: (orgId: string, input: Partial<Pick<AssistantInfo, 'enabled' | 'name' | 'defaultMode' | 'dualAccess' | 'groupMention'>>) =>
    request<AssistantInfo>('PUT', '/api/v1/assistant/settings', { orgId, ...input }),
  open: (orgId: string) => request<{ conversationId: string }>('POST', '/api/v1/assistant/open', { orgId }),
  setMode: (orgId: string, mode: AssistantMode) => request<AssistantInfo>('PUT', '/api/v1/assistant/mode', { orgId, mode }),
  providers: (orgId: string) => request<AIProvider[]>('GET', '/api/v1/assistant/providers?' + q(orgId)),
  createProvider: (input: ProviderInput) => request<AIProvider[]>('POST', '/api/v1/assistant/providers', input),
  updateProvider: (id: string, input: ProviderInput) => request<AIProvider[]>('PUT', p(id), input),
  deleteProvider: (id: string) => request<AIProvider[]>('DELETE', p(id)),
  testProvider: (id: string) => request<{ ok: boolean; message: string; ms?: number }>('POST', p(id) + '/test'),
  stats: (orgId: string, days = 30) => request<AssistantStats>('GET', `/api/v1/assistant/stats?${q(orgId)}&days=${days}`),
  kb: (orgId: string, status: 'active' | 'archived' = 'active') => request<KBDoc[]>('GET', `/api/v1/assistant/kb?${q(orgId)}&status=${status}`),
  createKB: (input: KBInput) => request<KBDoc>('POST', '/api/v1/assistant/kb', input),
  updateKB: (id: string, input: KBInput) => request<KBDoc>('PUT', k(id), input),
  archiveKB: (id: string) => request<null>('DELETE', k(id)),
  search: (orgId: string, text: string) =>
    request<{ category: string; task: string; level: string; needsSources: boolean; refused: boolean; hits: SearchHit[] }>('POST', '/api/v1/assistant/kb/search', { orgId, q: text }),
};

export const categoryNames: Record<string, string> = {
  hr: 'งานบุคคล (HR)',
  it: 'IT Helpdesk',
  admin: 'ธุรการ หนังสือ แบบฟอร์ม ระเบียบ',
  supply: 'พัสดุ จัดซื้อจัดจ้าง',
  finance: 'การเงิน บัญชี',
  announce: 'ประกาศ ข่าว กิจกรรม',
  service: 'คู่มือบริการและปฏิบัติงาน',
  medical: 'แนวทางทางการแพทย์',
  general: 'ทั่วไป',
};
export const levelNames: Record<string, string> = { public: 'Public · เผยแพร่ได้', internal: 'Internal · ภายในองค์กร', restricted: 'Restricted · จำกัด' };
export const modeNames: Record<AssistantMode, string> = { auto: '✨ อัตโนมัติ', external: '☁️ KKU Cloud', search: '🔍 ค้นหาเว็บ', local_only: '💻 เฉพาะในเครื่อง', dual: '🤝 Dual AI' };
/** Order in the room's mode menu. */
export const roomModes: AssistantMode[] = ['auto', 'external', 'search', 'local_only', 'dual'];
export const outcomeNames: Record<string, string> = {
  answered: 'ตอบแล้ว',
  no_source: 'ไม่พบในคลังความรู้',
  refused: 'ปฏิเสธตามนโยบาย',
  no_provider: 'ไม่มี AI ที่อนุญาต',
  error: 'AI ไม่ตอบ',
};

/** The text of a PDF, read in the browser with the app's PDF reader (pdf.js). */
export async function pdfText(file: File): Promise<string> {
  const [pdfjs, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false }).promise;
  const pages: string[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const content = await (await doc.getPage(n)).getTextContent();
    let line = '';
    let lastY: number | null = null;
    const lines: string[] = [];
    for (const item of content.items as { str: string; transform: number[]; hasEOL?: boolean }[]) {
      const y = item.transform?.[5] ?? 0;
      if (lastY !== null && Math.abs(y - lastY) > 2) {
        lines.push(line);
        line = '';
      }
      line += item.str;
      lastY = y;
      if (item.hasEOL) {
        lines.push(line);
        line = '';
        lastY = null;
      }
    }
    if (line) lines.push(line);
    pages.push(lines.join('\n'));
  }
  await doc.destroy();
  return pages.join('\n\n');
}
