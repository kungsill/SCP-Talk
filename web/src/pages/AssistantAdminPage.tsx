import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { Activity, BookOpen, Bot, CheckCircle2, Cpu, FileUp, FlaskConical, Plus, RefreshCw, Save, Search, ShieldCheck, Trash2, XCircle } from 'lucide-react';
import { api, chat, drive, errorMessage, type Member } from '../lib/api';
import {
  assistant,
  categoryNames,
  levelNames,
  outcomeNames,
  pdfText,
  type AIProvider,
  type AssistantInfo,
  type AssistantStats,
  type KBDoc,
  type KBInput,
  type ProviderInput,
  type SearchHit,
} from '../lib/assistant';
import { DeptPicker, type Dept } from './DeptPicker';
import { FileCard } from './FileCard';
import { useOrg } from './Layout';
import { AssistantWorkAdmin } from './AssistantWorkAdmin';
import { AssistantEvalTab } from './AssistantEval';
import { assistantTools } from '../lib/assistant-tools';

// จัดการ › น้องชมพู: turn it on, its policy, AI providers, knowledge base, statistics.

type Tab = 'overview' | 'providers' | 'kb' | 'work' | 'eval';

export function AssistantAdminPage() {
  const { org } = useOrg();
  const admin = org?.myRole === 'admin' || org?.myRole === 'owner';
  const [info, setInfo] = useState<AssistantInfo | null>(null);
  const [tab, setTab] = useState<Tab>('overview');
  const [error, setError] = useState('');
  const load = useCallback(() => {
    if (!org || !admin) return;
    assistant
      .info(org.id)
      .then(setInfo)
      .catch((e) => setError(errorMessage(e)));
  }, [org, admin]);
  useEffect(load, [load]);

  if (!admin) return <section className="ai-admin"><h1>น้องชมพู</h1><p role="alert">หน้านี้สำหรับผู้ดูแลองค์กร</p></section>;
  if (!org || !info) return <section className="ai-admin"><p className="muted">{error || 'กำลังโหลด…'}</p></section>;
  const created = !!info.userId;
  return (
    <section className="ai-admin">
      <header className="page-head">
        <div className="ai-admin-brand">
          <img className="ai-avatar photo" src="/nong-chompoo.webp" alt="" width={46} height={46} />
          <div>
            <h1>{info.name}</h1>
            <p className="muted small page-sub">ผู้ช่วย AI และศูนย์รวมความรู้ของโรงพยาบาล · ตอบจากคลังความรู้ตามสิทธิ์ของแต่ละคน</p>
          </div>
        </div>
        {created && <span className={'sbadge ' + (info.enabled ? 'ok' : '')}>{info.enabled ? 'เปิดให้บริการ' : 'ปิดอยู่'}</span>}
      </header>
      {error && <p className="error" role="alert">{error}</p>}
      {!created ? (
        <div className="card ai-start">
          <h2>เริ่มใช้{info.name}</h2>
          <p>ระบบจะสร้างบัญชีผู้ช่วย ห้องคุยส่วนตัวของแต่ละคน และตั้งค่า AI เริ่มต้น: Typhoon ในเครื่องโรงพยาบาล (ข้อมูลภายใน) · KKU IntelSphere (เฉพาะข้อมูลเผยแพร่ เปิดเมื่อมีกุญแจ) · Copilot (ปิดไว้จนกว่ามีสิทธิ์ SDK)</p>
          <button className="btn primary" onClick={() => assistantTools.setAccess(org.id,true,[]).then(()=>assistant.enable(org.id)).then(setInfo).catch((e) => setError(errorMessage(e)))}>
            <Bot size={17} aria-hidden /> เปิดใช้{info.name}
          </button>
        </div>
      ) : (
        <>
          <div className="seg" role="tablist" aria-label="จัดการน้องชมพู">
            {(
              [
                ['overview', 'ภาพรวมและนโยบาย', Activity],
                ['providers', 'ผู้ให้บริการ AI', Cpu],
                ['kb', 'คลังความรู้', BookOpen],
                ['work', 'ระบบงานและกลุ่มทดลอง', ShieldCheck],
                ['eval', 'ห้องทดสอบ', FlaskConical],
              ] as const
            ).map(([id, label, Icon]) => (
              <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
                <Icon size={15} aria-hidden /> {label}
              </button>
            ))}
          </div>
          {tab === 'overview' && <Overview orgId={org.id} info={info} onChange={setInfo} />}
          {tab === 'providers' && <Providers orgId={org.id} />}
          {tab === 'kb' && <Knowledge orgId={org.id} />}
          {tab === 'work' && <AssistantWorkAdmin orgId={org.id} />}
          {tab === 'eval' && <AssistantEvalTab orgId={org.id} />}
        </>
      )}
    </section>
  );
}

function Overview({ orgId, info, onChange }: { orgId: string; info: AssistantInfo; onChange: (i: AssistantInfo) => void }) {
  const [form, setForm] = useState(info);
  const [stats, setStats] = useState<AssistantStats | null>(null);
  const [providers, setProviders] = useState<AIProvider[]>([]);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    void assistant.stats(orgId).then(setStats).catch(() => undefined);
    void assistant.providers(orgId).then(setProviders).catch(() => undefined);
  }, [orgId]);
  const names = Object.fromEntries(providers.map((p) => [p.id, p.name]));
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      onChange(await assistant.settings(orgId, { enabled: form.enabled, name: form.name, defaultMode: form.defaultMode, dualAccess: form.dualAccess, groupMention: form.groupMention }));
      setMsg('บันทึกแล้ว');
    } catch (err) {
      setMsg(errorMessage(err));
    }
  }
  const local = providers.find((p) => p.local && p.enabled);
  const kku = providers.find((p) => p.keyEnv === 'SCP_AI_KEY_KKU');
  const copilot = providers.find((p) => p.kind === 'copilot');
  return (
    <div className="ai-grid">
      <form className="card form" onSubmit={save} aria-label="ตั้งค่าน้องชมพู">
        <h2>ตั้งค่าและสิทธิ์</h2>
        <label className="check">
          <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} /> เปิดให้เจ้าหน้าที่ใช้งาน
        </label>
        <label>
          ชื่อผู้ช่วย
          <input value={form.name} maxLength={40} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </label>
        <label>
          โหมดเริ่มต้น
          <select value={form.defaultMode} onChange={(e) => setForm({ ...form, defaultMode: e.target.value as AssistantInfo['defaultMode'] })}>
            <option value="auto">อัตโนมัติ: เลือก AI ตามประเภทงานและนโยบายข้อมูล</option>
            <option value="local_only">เฉพาะในเครื่อง: ใช้เฉพาะ AI ในเซิร์ฟเวอร์โรงพยาบาล</option>
          </select>
        </label>
        <label>
          ใครใช้ Dual AI ได้ (ถาม 2 ระบบแล้วรวมคำตอบ)
          <select value={form.dualAccess} onChange={(e) => setForm({ ...form, dualAccess: e.target.value as AssistantInfo['dualAccess'] })}>
            <option value="off">ปิด</option>
            <option value="admins">เฉพาะผู้ดูแล</option>
            <option value="all">ทุกคน</option>
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={form.groupMention} onChange={(e) => setForm({ ...form, groupMention: e.target.checked })} /> ตอบเมื่อถูกเรียก @{form.name} ในแชตกลุ่ม (ใช้เฉพาะความรู้ที่ทั้งองค์กรเห็นได้)
        </label>
        <button className="btn primary">
          <Save size={16} aria-hidden /> บันทึก
        </button>
        {msg && <p className="small" role="status">{msg}</p>}
      </form>

      <section className="card" aria-label="นโยบายข้อมูล">
        <h2>
          <ShieldCheck size={18} aria-hidden /> นโยบายข้อมูล (บังคับในระบบ)
        </h2>
        <table className="ai-table">
          <tbody>
            <tr><th>Public</th><td>ข้อมูลเผยแพร่ ความรู้ทั่วไป · ใช้ AI ภายนอกที่อนุมัติได้</td></tr>
            <tr><th>Internal</th><td>ระเบียบ คู่มือ ประกาศ ข้อความที่ผู้ใช้วางมาให้สรุป · AI ในเครื่องเป็นค่าเริ่มต้น ภายนอกต้องยกระดับให้เองในหน้าผู้ให้บริการ</td></tr>
            <tr><th>Restricted</th><td>ข้อมูลผู้ป่วย เวชระเบียน ข้อมูลบุคลากรอ่อนไหว · ปฏิเสธ ไม่ส่งออกภายนอกเด็ดขาด</td></tr>
          </tbody>
        </table>
        <ul className="small ai-rules">
          <li>คำถามระเบียบ/ข้อมูลภายใน ต้องมีเอกสารรองรับ ถ้าไม่พบจะตอบว่าไม่พบ ไม่ให้ AI เดา</li>
          <li>ค้นเอกสารตามสิทธิ์ของผู้ถาม · ในกลุ่มใช้เฉพาะความรู้ที่ทั้งองค์กรเห็นได้</li>
          <li>ระบบสำรอง (fallback) เลือกได้เฉพาะ AI ที่อนุญาตสำหรับระดับข้อมูลนั้น</li>
          <li>สถิติไม่เก็บข้อความคำถาม · แชตหลักใช้ได้ต่อแม้ AI ไม่พร้อม</li>
        </ul>
      </section>

      <section className="card" aria-label="สิ่งที่ต้องเตรียม">
        <h2>สิ่งที่ต้องเตรียม</h2>
        <ul className="ai-checklist">
          <Check ok={!!local} text={local ? `AI ในเครื่อง: ${local.model}` : 'AI ในเครื่อง (Typhoon ผ่าน Ollama) ยังไม่เปิด'} />
          <Check ok={!!kku?.keySet} text={kku?.keySet ? 'กุญแจ KKU IntelSphere ตั้งไว้แล้ว' : 'กุญแจ KKU: ใส่ SCP_AI_KEY_KKU ในไฟล์ตั้งค่าเซิร์ฟเวอร์ แล้วรีสตาร์ต'} />
          <Check ok={false} text="ยืนยันนโยบายมหาวิทยาลัยก่อนให้ KKU รับข้อมูลระดับ Internal" warn />
          <Check
            ok={!!(copilot?.keySet || (copilot?.enabled && copilot?.baseUrl === 'copilot-sdk'))}
            text={
              copilot?.keySet
                ? `Microsoft Copilot SDK: ตั้งกุญแจ ${copilot.keyEnv} แล้ว (${copilot.model || 'gpt-4o'})`
                : 'Microsoft Copilot SDK: ใส่ SCP_AI_KEY_COPILOT ใน scptalk.env หรือตั้งที่อยู่เป็น copilot-sdk'
            }
            warn={!copilot?.keySet}
          />
          <Check ok={(stats?.documents ?? 0) > 0} text={`คลังความรู้: ${stats?.documents ?? 0} เอกสาร`} />
        </ul>
      </section>

      {stats && (
        <section className="card ai-stats" aria-label="สถิติการใช้งาน">
          <h2>สถิติ {stats.days} วันล่าสุด</h2>
          <div className="ai-kpis">
            <div><b>{stats.total}</b><span>คำถาม</span></div>
            <div><b>{stats.users}</b><span>ผู้ใช้</span></div>
            <div><b>{stats.avgLatencyMs ? (stats.avgLatencyMs / 1000).toFixed(1) + ' วิ' : '–'}</b><span>เวลาตอบเฉลี่ย</span></div>
            <div><b>{stats.documents}</b><span>เอกสาร ({stats.chunks} ช่วง)</span></div>
          </div>
          <Bars title="ผลลัพธ์" data={stats.byOutcome} names={outcomeNames} />
          <Bars title="หมวดคำถาม" data={stats.byCategory} names={categoryNames} />
          <Bars title="ระดับข้อมูล" data={stats.byLevel} names={levelNames} />
          <Bars title="AI ที่ตอบ" data={stats.byProvider} names={{ ...names, '': 'ไม่ได้เรียก AI' }} />
          <p className="muted small">ไม่เก็บข้อความคำถามและคำตอบในสถิติ</p>
        </section>
      )}
    </div>
  );
}

function Check({ ok, text, warn }: { ok: boolean; text: string; warn?: boolean }) {
  return (
    <li className={ok ? 'ok' : warn ? 'warn' : 'todo'}>
      {ok ? <CheckCircle2 size={16} aria-hidden /> : <XCircle size={16} aria-hidden />} {text}
    </li>
  );
}

function Bars({ title, data, names }: { title: string; data: Record<string, number>; names: Record<string, string> }) {
  const entries = Object.entries(data).sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...entries.map((e) => e[1]));
  if (!entries.length) return null;
  return (
    <div className="ai-bars">
      <h3>{title}</h3>
      {entries.map(([k, n]) => (
        <div key={k} className="ai-bar">
          <span>{names[k] ?? (k || '–')}</span>
          <span className="ai-bar-track"><span style={{ width: (n / max) * 100 + '%' }} /></span>
          <b>{n}</b>
        </div>
      ))}
    </div>
  );
}

const roleNames: Record<string, string> = { general: 'ทั่วไป', it: 'IT', analysis: 'วิเคราะห์/สรุป/ร่าง', medical: 'การแพทย์', judge: 'ผู้ตรวจห้องทดสอบ' };

function Providers({ orgId }: { orgId: string }) {
  const [list, setList] = useState<AIProvider[] | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    void assistant.providers(orgId).then(setList).catch((e) => setError(errorMessage(e)));
  }, [orgId]);
  if (!list) return <p className="muted">{error || 'กำลังโหลด…'}</p>;
  const blank: AIProvider = { id: '', kind: 'openai', name: '', baseUrl: 'https://gen.ai.kku.ac.th/api/v1', model: '', keyEnv: 'SCP_AI_KEY_KKU', keySet: false, maxLevel: 'public', roles: 'general', priority: 10, dailyTokenLimit: 0, usedToday: 0, enabled: false, local: false, note: '' };
  return (
    <div className="ai-providers">
      <p className="muted small">กุญแจไม่เก็บในฐานข้อมูล: ใส่ในไฟล์ตั้งค่าเซิร์ฟเวอร์ (ชื่อขึ้นต้น SCP_AI_KEY_) แล้วรีสตาร์ต · ระดับข้อมูลสูงสุดคือสิ่งที่ AI นั้นได้รับอนุญาตให้เห็น การยกระดับบันทึกใน audit log</p>
      {error && <p className="error" role="alert">{error}</p>}
      {list.map((p) => (
        <ProviderCard key={p.id} orgId={orgId} p={p} onList={setList} onError={setError} />
      ))}
      {adding ? (
        <ProviderCard orgId={orgId} p={blank} onList={(l) => { setList(l); setAdding(false); }} onError={setError} />
      ) : (
        <button className="btn" onClick={() => setAdding(true)}>
          <Plus size={16} aria-hidden /> เพิ่มผู้ให้บริการ (เช่น โมเดลอื่นของ KKU)
        </button>
      )}
    </div>
  );
}

function ProviderCard({ orgId, p, onList, onError }: { orgId: string; p: AIProvider; onList: (l: AIProvider[]) => void; onError: (m: string) => void }) {
  const [f, setF] = useState(p);
  const [test, setTest] = useState('');
  const isNew = !p.id;
  const roles = new Set(f.roles.split(',').filter(Boolean));
  const input = (): ProviderInput => ({ orgId, kind: f.kind, name: f.name, baseUrl: f.baseUrl, model: f.model, keyEnv: f.keyEnv, maxLevel: f.maxLevel, roles: f.roles, priority: Number(f.priority) || 0, dailyTokenLimit: Number(f.dailyTokenLimit) || 0, enabled: f.enabled, note: f.note });
  async function save() {
    try {
      onList(isNew ? await assistant.createProvider(input()) : await assistant.updateProvider(p.id, input()));
      onError('');
    } catch (e) {
      onError(errorMessage(e));
    }
  }
  const pct = f.dailyTokenLimit > 0 ? Math.min(100, (p.usedToday / f.dailyTokenLimit) * 100) : 0;
  return (
    <article className={'card ai-provider' + (f.enabled ? ' on' : '')} aria-label={'ผู้ให้บริการ ' + (f.name || 'ใหม่')}>
      <header>
        <span className={'ai-kind ' + f.kind}>{f.kind === 'router' ? (f.model === 'local' ? 'Router · ในเครื่อง' : 'Router · Cloud + เว็บ') : f.kind === 'ollama' ? 'ในเครื่อง' : f.kind === 'copilot' ? 'Copilot SDK' : 'ภายนอก'}</span>
        <input className="ai-pname" aria-label="ชื่อผู้ให้บริการ" value={f.name} placeholder="ชื่อ" onChange={(e) => setF({ ...f, name: e.target.value })} />
        <label className="check">
          <input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> เปิดใช้
        </label>
      </header>
      {f.note && <p className="muted small">{f.note}</p>}
      <div className="ai-pgrid">
        <label>
          ประเภท
          <select
            value={f.kind}
            onChange={(e) => {
              const nextKind = e.target.value as AIProvider['kind'];
              if (nextKind === 'copilot') {
                setF({
                  ...f,
                  kind: nextKind,
                  baseUrl: f.baseUrl || 'https://models.inference.ai.azure.com',
                  model: f.model || 'gpt-4o',
                  keyEnv: f.keyEnv || 'SCP_AI_KEY_COPILOT',
                });
              } else {
                setF({ ...f, kind: nextKind });
              }
            }}
          >
            <option value="router">น้องชมพู Router (KKU Cloud · ค้นหาเว็บ · Typhoon)</option>
            <option value="ollama">Ollama ในเครื่อง (เช่น Typhoon)</option>
            <option value="openai">OpenAI-compatible (เช่น KKU IntelSphere)</option>
            <option value="copilot">Microsoft / GitHub Copilot SDK</option>
          </select>
        </label>
        <label>
          ที่อยู่ API {f.kind === 'copilot' && <span className="muted small">(GitHub Models / Copilot API / copilot-sdk)</span>}
          <input
            value={f.baseUrl}
            onChange={(e) => setF({ ...f, baseUrl: e.target.value })}
            placeholder={f.kind === 'copilot' ? 'https://models.inference.ai.azure.com หรือ copilot-sdk' : 'https://…/v1'}
          />
        </label>
        <label>
          {f.kind === 'router' ? 'โหมดของ router' : 'โมเดล'}
          {f.kind === 'router' ? (
            <select value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })}>
              <option value="">เลือกโหมด…</option>
              <option value="external">external: KKU Cloud + ค้นหาเว็บ (ส่งออกภายนอก)</option>
              <option value="local">local: Typhoon ใน router (ข้อมูลอยู่ในเครื่อง)</option>
            </select>
          ) : (
            <input
              value={f.model}
              onChange={(e) => setF({ ...f, model: e.target.value })}
              placeholder={f.kind === 'copilot' ? 'เช่น gpt-4o, gpt-4.1, gpt-4o-mini, o3-mini' : 'ชื่อโมเดล'}
            />
          )}
        </label>
        <label>
          ตัวแปรกุญแจ {f.keyEnv && <span className={f.keySet || !p.id ? 'ok-text' : 'warn-text'}>{p.id ? (p.keySet ? '· ตั้งแล้ว' : '· ยังไม่ตั้ง') : ''}</span>}
          <input value={f.keyEnv} onChange={(e) => setF({ ...f, keyEnv: e.target.value.toUpperCase() })} placeholder="SCP_AI_KEY_… (ไม่ต้องใส่ถ้าไม่ใช้กุญแจ)" />
        </label>
        <label>
          ระดับข้อมูลสูงสุดที่ส่งได้
          <select value={f.maxLevel} onChange={(e) => setF({ ...f, maxLevel: e.target.value as AIProvider['maxLevel'] })}>
            <option value="public">Public เท่านั้น</option>
            <option value="internal">ถึง Internal (ต้องได้รับอนุมัติ)</option>
            <option value="restricted" disabled={!f.local && !p.local}>ถึง Restricted (เฉพาะในเครื่อง)</option>
          </select>
        </label>
        <label>
          ลำดับ (น้อย = ใช้ก่อน)
          <input type="number" value={f.priority} onChange={(e) => setF({ ...f, priority: Number(e.target.value) })} />
        </label>
        <label>
          โควตาโทเคนต่อวัน (0 = ไม่จำกัด)
          <input type="number" min={0} value={f.dailyTokenLimit} onChange={(e) => setF({ ...f, dailyTokenLimit: Number(e.target.value) })} />
        </label>
        <fieldset className="ai-roles">
          <legend>ใช้กับงาน</legend>
          {Object.entries(roleNames).map(([r, label]) => (
            <label key={r} className="check">
              <input
                type="checkbox"
                checked={roles.has(r)}
                onChange={(e) => {
                  const next = new Set(roles);
                  if (e.target.checked) next.add(r);
                  else next.delete(r);
                  setF({ ...f, roles: [...next].join(',') });
                }}
              />
              {label}
            </label>
          ))}
        </fieldset>
      </div>
      {f.dailyTokenLimit > 0 && !isNew && (
        <div className="ai-quota">
          <span className="small muted">ใช้วันนี้ {p.usedToday.toLocaleString()} / {f.dailyTokenLimit.toLocaleString()} โทเคน</span>
          <span className="ai-bar-track"><span style={{ width: pct + '%' }} /></span>
        </div>
      )}
      <div className="actions">
        <button className="btn primary small" onClick={() => void save()}>
          <Save size={15} aria-hidden /> {isNew ? 'เพิ่ม' : 'บันทึก'}
        </button>
        {!isNew && (
          <>
            <button className="btn small" onClick={() => { setTest('กำลังทดสอบ…'); void assistant.testProvider(p.id).then((r) => setTest((r.ok ? '✓ ' : '✗ ') + r.message + (r.ms ? ` (${r.ms} ms)` : ''))).catch((e) => setTest(errorMessage(e))); }}>
              <FlaskConical size={15} aria-hidden /> ทดสอบการเชื่อมต่อ
            </button>
            <button className="btn ghost small" onClick={() => { if (confirm('ลบผู้ให้บริการนี้?')) void assistant.deleteProvider(p.id).then(onList).catch((e) => onError(errorMessage(e))); }}>
              <Trash2 size={15} aria-hidden /> ลบ
            </button>
          </>
        )}
        {test && <span className="small" role="status">{test}</span>}
      </div>
    </article>
  );
}

const ACCEPT = '.pdf,.docx,.xlsx,.txt,.md,.csv';
const emptyKB = (orgId: string): KBInput => ({ orgId, title: '', category: 'hr', departmentId: '', classification: 'internal', audience: 'org', departmentIds: [], userIds: [], version: '1', effectiveAt: null, expiresAt: null });
const dayValue = (ms: number | null) => (ms ? new Date(ms - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10) : '');
const dayMs = (v: string) => (v ? new Date(v + 'T00:00:00').getTime() : null);

function Knowledge({ orgId }: { orgId: string }) {
  const [docs, setDocs] = useState<KBDoc[] | null>(null);
  const [archived, setArchived] = useState(false);
  const [depts, setDepts] = useState<Dept[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [form, setForm] = useState<KBInput>(emptyKB(orgId));
  const [editing, setEditing] = useState<KBDoc | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<{ level: string; category: string; needsSources: boolean; refused: boolean; hits: SearchHit[] } | null>(null);
  const [inputKey, setInputKey] = useState(0);
  const load = useCallback(() => {
    void assistant.kb(orgId, archived ? 'archived' : 'active').then(setDocs).catch((e) => setMsg(errorMessage(e)));
  }, [orgId, archived]);
  useEffect(load, [load]);
  useEffect(() => {
    void drive.departments(orgId).then(setDepts).catch(() => undefined);
    void api.members(orgId).then(setMembers).catch(() => undefined);
  }, [orgId]);
  const deptName = useMemo(() => Object.fromEntries(depts.map((d) => [d.id, d.name])), [depts]);

  function startEdit(d: KBDoc, newVersion = false) {
    setEditing(newVersion ? null : d);
    setForm({ orgId, title: d.title, category: d.category, departmentId: d.departmentId ?? '', classification: d.classification, audience: d.audience, departmentIds: d.departmentIds, userIds: d.userIds, version: newVersion ? String((Number(d.version) || 1) + 1) : d.version, effectiveAt: d.effectiveAt, expiresAt: d.expiresAt, replacesId: newVersion ? d.id : undefined });
    setMsg(newVersion ? `อัปโหลดฉบับใหม่ของ "${d.title}" ฉบับเดิมจะถูกเก็บถาวร` : `แก้ไขรายละเอียด "${d.title}" (เนื้อหาไม่เปลี่ยน ถ้าต้องการเปลี่ยนเนื้อหาให้อัปโหลดฉบับใหม่)`);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function reset() {
    setForm(emptyKB(orgId));
    setEditing(null);
    setFile(null);
    setInputKey((k) => k + 1);
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    setMsg('');
    try {
      if (editing) {
        setBusy('กำลังบันทึก…');
        await assistant.updateKB(editing.id, form);
        setMsg('บันทึกรายละเอียดแล้ว');
      } else {
        if (!file) return setMsg('เลือกไฟล์ก่อน');
        setBusy('กำลังอ่านไฟล์…');
        const text = file.name.toLowerCase().endsWith('.pdf') ? await pdfText(file) : undefined;
        setBusy('กำลังอัปโหลด…');
        const up = await drive.upload('assistantKb=' + encodeURIComponent(orgId), file);
        setBusy('กำลังจัดทำดัชนี…');
        const d = await assistant.createKB({ ...form, title: form.title || file.name.replace(/\.[^.]+$/, ''), fileId: up.id, text });
        setMsg(`เพิ่ม "${d.title}" แล้ว (${d.chunks} ช่วงข้อความ)`);
      }
      reset();
      load();
    } catch (err) {
      setMsg(errorMessage(err));
    } finally {
      setBusy('');
    }
  }
  const audienceText = (d: KBDoc) =>
    d.audience === 'org' ? 'ทุกคนในองค์กร' : d.audience === 'admins' ? 'เฉพาะผู้ดูแล' : d.audience === 'departments' ? 'เฉพาะ ' + d.departmentIds.map((id) => deptName[id] ?? '?').join(', ') : `เฉพาะ ${d.userIds.length} คน`;
  const now = Date.now();
  return (
    <div className="ai-kb">
      <form className="card form" onSubmit={submit} aria-label="เพิ่มเอกสารคลังความรู้">
        <h2>
          <FileUp size={18} aria-hidden /> {editing ? 'แก้ไขรายละเอียดเอกสาร' : form.replacesId ? 'อัปโหลดฉบับใหม่' : 'เพิ่มเอกสาร'}
        </h2>
        {!editing && (
          <label>
            ไฟล์ (PDF, Word .docx, Excel .xlsx, ข้อความ .txt/.md/.csv)
            <input key={inputKey} type="file" accept={ACCEPT} aria-label="ไฟล์เอกสาร" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </label>
        )}
        <div className="ai-pgrid">
          <label>
            ชื่อเอกสาร
            <input value={form.title} maxLength={200} placeholder={file ? file.name.replace(/\.[^.]+$/, '') : 'เช่น ระเบียบการลา พ.ศ. 2569'} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </label>
          <label>
            หมวด
            <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
              {Object.entries(categoryNames).map(([id, n]) => <option key={id} value={id}>{n}</option>)}
            </select>
          </label>
          <label>
            หน่วยงานเจ้าของเอกสาร
            <select value={form.departmentId} onChange={(e) => setForm({ ...form, departmentId: e.target.value })}>
              <option value="">— ไม่ระบุ —</option>
              {depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
          <label>
            ระดับข้อมูล
            <select value={form.classification} onChange={(e) => setForm({ ...form, classification: e.target.value })}>
              <option value="public">Public · เผยแพร่ได้ (ใช้ AI ภายนอกได้)</option>
              <option value="internal">Internal · ภายในองค์กร</option>
              <option value="restricted">Restricted · จำกัด (น้องชมพูจะไม่นำไปตอบ)</option>
            </select>
          </label>
          <label>
            ฉบับที่
            <input value={form.version} maxLength={30} onChange={(e) => setForm({ ...form, version: e.target.value })} />
          </label>
          <label>
            เริ่มใช้
            <input type="date" value={dayValue(form.effectiveAt)} onChange={(e) => setForm({ ...form, effectiveAt: dayMs(e.target.value) })} />
          </label>
          <label>
            หมดอายุ
            <input type="date" value={dayValue(form.expiresAt)} onChange={(e) => setForm({ ...form, expiresAt: dayMs(e.target.value) })} />
          </label>
        </div>
        <fieldset>
          <legend>ใครใช้เอกสารนี้ได้ (น้องชมพูตอบจากเอกสารนี้ให้เฉพาะคนเหล่านี้)</legend>
          {([['org', 'ทุกคนในองค์กร'], ['departments', 'เฉพาะหน่วยงาน (รวมหน่วยงานย่อย)'], ['users', 'เฉพาะบุคคล'], ['admins', 'เฉพาะผู้ดูแล']] as const).map(([v, label]) => (
            <label key={v} className="check">
              <input type="radio" name="kb-audience" checked={form.audience === v} onChange={() => setForm({ ...form, audience: v })} /> {label}
            </label>
          ))}
          {form.audience === 'departments' && <DeptPicker depts={depts} chosen={new Set(form.departmentIds)} onChange={(s) => setForm({ ...form, departmentIds: [...s] })} label="หน่วยงานที่ใช้ได้" />}
          {form.audience === 'users' && (
            <select multiple aria-label="บุคคลที่ใช้ได้" className="ai-users" value={form.userIds} onChange={(e) => setForm({ ...form, userIds: Array.from(e.target.selectedOptions, (o) => o.value) })}>
              {members.map((m) => <option key={m.userId} value={m.userId}>{m.displayName}</option>)}
            </select>
          )}
        </fieldset>
        <div className="actions">
          <button className="btn primary" disabled={!!busy}>
            <Save size={16} aria-hidden /> {busy || (editing ? 'บันทึกรายละเอียด' : 'เพิ่มเข้าคลังความรู้')}
          </button>
          {(editing || form.replacesId) && <button type="button" className="btn ghost" onClick={() => { reset(); setMsg(''); }}>ยกเลิก</button>}
        </div>
        {msg && <p className="small" role="status">{msg}</p>}
      </form>

      <form className="card form" aria-label="ทดลองค้น" onSubmit={(e) => { e.preventDefault(); void assistant.search(orgId, query).then(setHits).catch((err) => setMsg(errorMessage(err))); }}>
        <h2>
          <Search size={18} aria-hidden /> ทดลองค้น (ไม่เรียก AI)
        </h2>
        <div className="notify-copy">
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="พิมพ์คำถามแบบที่เจ้าหน้าที่จะถาม" aria-label="คำถามทดลอง" />
          <button className="btn">ค้น</button>
        </div>
        {hits && (
          <div className="small">
            <p>
              หมวด {categoryNames[hits.category] ?? hits.category} · ระดับ {hits.level}
              {hits.refused ? ' · จะถูกปฏิเสธ (ข้อมูลระบุตัวบุคคล)' : hits.needsSources ? ' · ต้องมีเอกสารรองรับ' : ''}
            </p>
            {hits.hits.length === 0 ? <p className="warn-text">ไม่พบเอกสาร{hits.needsSources ? ': น้องชมพูจะตอบว่าไม่พบ' : ''}</p> : (
              <ol className="ai-hits">
                {hits.hits.map((h, i) => <li key={i}><b>{h.Title}</b> <span className="muted">({h.Kind} · {h.Level} · {h.Score.toFixed(1)})</span><br />{h.Snippet}</li>)}
              </ol>
            )}
          </div>
        )}
      </form>

      <section className="card" aria-label="เอกสารในคลังความรู้">
        <header className="ai-kb-head">
          <h2>เอกสาร {docs ? `(${docs.length})` : ''}</h2>
          <label className="check small">
            <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> แสดงฉบับที่เก็บถาวร
          </label>
          <button className="icon-btn" aria-label="โหลดใหม่" onClick={load}><RefreshCw size={16} aria-hidden /></button>
        </header>
        {!docs ? <p className="muted">กำลังโหลด…</p> : docs.length === 0 ? <p className="muted">ยังไม่มีเอกสาร {archived ? 'ที่เก็บถาวร' : '· เพิ่มระเบียบ คู่มือ หรือแบบฟอร์มด้านบนเพื่อให้น้องชมพูตอบได้'}</p> : (
          <ul className="ai-doc-list">
            {docs.map((d) => {
              const expired = d.expiresAt !== null && d.expiresAt <= now;
              const soon = !expired && d.expiresAt !== null && d.expiresAt - now < 30 * 86400000;
              return (
                <li key={d.id}>
                  <div className="grow">
                    <strong>{d.title}</strong> <span className="muted small">ฉบับ {d.version}</span>
                    <div className="ai-doc-meta small">
                      <span className="chip">{categoryNames[d.category] ?? d.category}</span>
                      <span className={'chip lvl-' + d.classification}>{d.classification}</span>
                      <span className="chip">{audienceText(d)}</span>
                      {d.departmentName && <span className="chip">เจ้าของ: {d.departmentName}</span>}
                      <span className="muted">{d.chunks} ช่วง</span>
                      {expired && <span className="chip danger">หมดอายุแล้ว (ไม่ถูกใช้ตอบ)</span>}
                      {soon && <span className="chip warn">ใกล้หมดอายุ</span>}
                      {d.evalOnly && <span className="chip warn">ใช้ทดสอบเท่านั้น (พนักงานค้นไม่เจอ)</span>}
                    </div>
                    {d.fileId && <FileCard name={d.fileName} size={0} load={() => chat.fileBlob(d.fileId!)} />}
                  </div>
                  {d.status === 'active' && (
                    <div className="ai-doc-actions">
                      <button className="btn small" onClick={() => startEdit(d)}>แก้ไข</button>
                      <button className="btn small" onClick={() => startEdit(d, true)}>ฉบับใหม่</button>
                      <button className="btn ghost small" onClick={() => { if (confirm(`เลิกใช้ "${d.title}"? (เก็บถาวร ไม่ลบ)`)) void assistant.archiveKB(d.id).then(load); }}>เลิกใช้</button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <p className="muted small">
        น้องชมพูยังค้นจาก <Link to="/wiki">คลังความรู้ (wiki)</Link> และ <Link to="/announcements">ประกาศ</Link> ที่ผู้ถามมีสิทธิ์ให้อัตโนมัติ
      </p>
    </div>
  );
}
