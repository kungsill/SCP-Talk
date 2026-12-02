import { useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { Bot, Check, Copy, ShieldCheck, Trash2 } from 'lucide-react';
import { aiConnect, errorMessage, type AIConnection } from '../lib/api';
import { useSession } from '../lib/session';
import { SUMMARY_PROMPT } from '../lib/aiprompt';
import { formatDate, formatTime } from '../lib/time';
import { Loading } from './Loading';

const when = (ms: number) => `${formatDate(ms)} ${formatTime(ms)} น.`;

/** How to connect your own AI app (Claude, ChatGPT, Gemini …) to your meetings, and the apps connected so far. */
export function AIConnectPage() {
  const [list, setList] = useState<AIConnection[] | null>(null);
  const [mcpUrl, setMcpUrl] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const load = () =>
    aiConnect
      .list()
      .then((r) => {
        setList(r.connections);
        setMcpUrl(r.mcpUrl);
      })
      .catch((e) => setError(errorMessage(e)));
  useEffect(() => {
    void load();
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(mcpUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* the address is on screen to copy by hand */
    }
  }

  return (
    <section className="ai-connect">
      <div className="page-head">
        <div>
          <h1>เชื่อม AI ช่วยสรุปการประชุม</h1>
          <p className="muted small page-sub">ต่อแอป AI ของคุณเอง (Claude, ChatGPT, Gemini หรือตัวอื่น) เข้ากับการประชุมของคุณ แล้วสั่งให้สรุป ถามว่าใครรับงานอะไร หรือร่างรายงานการประชุม</p>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {list === null && !error && <Loading />}
      {list !== null && (
        <>
          <div className="card ai-steps">
            <h2>ตั้งค่าครั้งเดียว</h2>
            <p>ที่อยู่สำหรับเชื่อมต่อ (MCP)</p>
            <div className="ai-url">
              <code>{mcpUrl || 'ยังไม่ได้ตั้งค่าเว็บประชุม'}</code>
              {mcpUrl && (
                <button type="button" className="btn small" onClick={() => void copy()}>
                  {copied ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />} {copied ? 'คัดลอกแล้ว' : 'คัดลอก'}
                </button>
              )}
            </div>
            {mcpUrl && <ConnectGuides url={mcpUrl} />}
          </div>

          <div className="card ai-rules">
            <h2>
              <ShieldCheck size={18} aria-hidden /> AI เห็นอะไรบ้าง
            </h2>
            <ul>
              <li>เฉพาะการประชุมที่คุณจัดหรือได้รับเชิญ: หัวข้อ วาระ เวลา ผู้เข้าร่วม ข้อความที่ถอดจากเสียงพูด และสรุปที่บันทึกไว้</li>
              <li>ไม่เห็นแชต งาน เอกสาร หรือการลงเวลาใน SCP Talk</li>
              <li>บันทึกสรุปกลับเข้าระบบได้เฉพาะเมื่อคุณเป็นผู้จัดหรือโฮสต์ร่วมของการประชุมนั้น</li>
              <li>ข้อความที่ AI อ่านจะถูกส่งไปที่บริษัทผู้ให้บริการ AI นั้น อย่าใช้กับการประชุมที่มีข้อมูลผู้ป่วยหรือข้อมูลลับ (ผู้จัดปิดการถอดเสียงของห้องนั้นได้)</li>
            </ul>
          </div>

          <div className="card">
            <h2>แอปที่เชื่อมไว้</h2>
            {list.length === 0 ? (
              <p className="muted">ยังไม่มีแอป AI ที่เชื่อมกับบัญชีของคุณ</p>
            ) : (
              <ul className="ai-apps">
                {list.map((c) => (
                  <li key={c.id}>
                    <Bot size={18} aria-hidden />
                    <span className="grow">
                      <strong>{c.clientName}</strong>
                      <span className="muted small">
                        {' '}
                        · เชื่อมเมื่อ {when(c.createdAt)}
                        {c.lastUsedAt ? ` · ใช้ล่าสุด ${when(c.lastUsedAt)}` : ''}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="btn ghost small danger"
                      onClick={() => {
                        if (window.confirm(`ยกเลิกการเชื่อม ${c.clientName}? แอปนี้จะอ่านการประชุมของคุณไม่ได้ทันที`))
                          void aiConnect
                            .revoke(c.id)
                            .then(load)
                            .catch((e) => setError(errorMessage(e)));
                      }}
                    >
                      <Trash2 size={15} aria-hidden /> ยกเลิกการเชื่อม
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/** /connect?req=…: an AI app asks to read this person's meetings. */
export function AIConsentPage() {
  const [params] = useSearchParams();
  const rid = params.get('req') ?? '';
  const { user } = useSession();
  const [app, setApp] = useState<{ clientName: string; redirectHost: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    aiConnect
      .request(rid)
      .then(setApp)
      .catch((e) => setError(errorMessage(e)));
  }, [rid]);

  async function decide(approve: boolean) {
    setBusy(true);
    try {
      const { redirect } = await aiConnect.decide(rid, approve);
      const u = new URL(redirect);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('ที่อยู่ส่งกลับไม่ถูกต้อง');
      window.location.assign(u.href);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <div className="center-page">
      <section className="card ai-consent" aria-labelledby="consent-title">
        <img className="brand-logo" src="/icon-192.png" alt="" width={48} height={48} />
        <h1 id="consent-title">เชื่อมแอป AI กับการประชุมของคุณ</h1>
        {error && <p className="error">{error}</p>}
        {!app && !error && <Loading />}
        {app && (
          <>
            <p>
              <strong>{app.clientName}</strong> <span className="muted">({app.redirectHost})</span> ขออ่านการประชุมของ <strong>{user?.displayName}</strong>
            </p>
            <ul>
              <li>อ่านการประชุมที่คุณจัดหรือได้รับเชิญ และข้อความที่ถอดจากเสียงพูด</li>
              <li>บันทึกสรุปการประชุม (เฉพาะประชุมที่คุณเป็นผู้จัดหรือโฮสต์ร่วม)</li>
              <li>ไม่เห็นแชต งาน เอกสาร หรือการลงเวลา</li>
            </ul>
            <p className="muted small">อนุญาตเฉพาะแอปที่คุณเพิ่งกดเชื่อมต่อเอง ยกเลิกได้ทุกเมื่อที่เมนู "เชื่อม AI ช่วยสรุป"</p>
            <div className="actions">
              <button className="btn ghost" disabled={busy} onClick={() => void decide(false)}>
                ไม่อนุญาต
              </button>
              <button className="btn primary" disabled={busy} onClick={() => void decide(true)}>
                อนุญาต
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

/** A block of text to type or paste somewhere, with its own copy button. */
function Snippet({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="ai-snippet">
      <pre aria-label={label}>{text}</pre>
      <button
        type="button"
        className="btn ghost small"
        onClick={() =>
          void navigator.clipboard
            .writeText(text)
            .then(() => {
              setDone(true);
              setTimeout(() => setDone(false), 2000);
            })
            .catch(() => undefined)
        }
      >
        {done ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />} {done ? 'คัดลอกแล้ว' : 'คัดลอก'}
      </button>
    </div>
  );
}

type GuideId = 'claude' | 'chatgpt' | 'gemini' | 'dev' | 'paste';
const GUIDES: [GuideId, string][] = [
  ['claude', 'Claude'],
  ['chatgpt', 'ChatGPT'],
  ['gemini', 'Gemini'],
  ['dev', 'โปรแกรมสาย IT'],
  ['paste', 'AI ที่ต่อไม่ได้'],
];
const GUIDE_KEY = 'scp-ai-guide';

/** Step-by-step examples for the AI apps people actually use. */
function ConnectGuides({ url }: { url: string }) {
  const [tab, setTab] = useState<GuideId>(() => {
    const saved = localStorage.getItem(GUIDE_KEY);
    return GUIDES.some(([id]) => id === saved) ? (saved as GuideId) : 'claude';
  });
  const pick = (id: GuideId) => {
    localStorage.setItem(GUIDE_KEY, id);
    setTab(id);
  };
  const allow = <li>แอปจะพามาที่เว็บประชุม ล็อกอินด้วยบัญชี SCP Talk ของคุณ (ThaID หรือรหัสที่ได้รับ) ตรวจชื่อแอป แล้วกด "อนุญาต"</li>;
  const ask = (where: ReactNode) => (
    <li>
      {where} แล้วถามได้เลย เช่น <em>"สรุปประชุมเมื่อวานให้หน่อย"</em>, <em>"ประชุมวันนี้มอบงานอะไรให้ใครบ้าง"</em> หรือ <em>"ร่างรายงานการประชุมงบประมาณ แล้วบันทึกสรุปเข้าระบบ"</em>
    </li>
  );

  return (
    <div className="ai-guides">
      <p>ตัวอย่างการเชื่อม เลือกแอปที่คุณใช้</p>
      <div className="seg" role="tablist" aria-label="แอป AI">
        {GUIDES.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => pick(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="ai-guide" role="tabpanel">
        {tab === 'claude' && (
          <>
            <ol>
              <li>
                เปิด <strong>claude.ai</strong> (หรือแอป Claude บนคอม) › กดชื่อบัญชีมุมล่างซ้าย › <strong>Settings</strong> › <strong>Connectors</strong>
              </li>
              <li>
                กด <strong>Add custom connector</strong> ช่อง Name ใส่ <em>SCP Meeting</em> ช่อง URL วางที่อยู่ด้านบน แล้วกด <strong>Add</strong>
              </li>
              <li>
                กด <strong>Connect</strong> ที่ SCP Meeting
              </li>
              {allow}
              {ask(<>ในแชตใหม่ กดปุ่ม + หรือไอคอนเครื่องมือ ดูว่า SCP Meeting เปิดอยู่</>)}
            </ol>
            <p className="muted small">เชื่อมครั้งเดียวบนเว็บ แอป Claude บนมือถือที่ใช้บัญชีเดียวกันก็ใช้ได้ด้วย ก่อนบันทึกสรุปเข้าระบบ Claude จะถามคุณก่อน</p>
          </>
        )}
        {tab === 'chatgpt' && (
          <>
            <ol>
              <li>
                เปิด <strong>chatgpt.com</strong> บนคอม › กดชื่อบัญชี › <strong>Settings</strong> › <strong>Apps</strong> (บางรุ่นชื่อ Apps &amp; Connectors หรือ Plugins)
              </li>
              <li>
                ที่ <strong>Advanced settings</strong> เปิด <strong>Developer mode</strong>
              </li>
              <li>
                กด <strong>Create</strong> (หรือ Create app) ช่อง Name ใส่ <em>SCP Meeting</em> ช่อง MCP Server URL วางที่อยู่ด้านบน ช่อง Authentication เลือก <strong>OAuth</strong> ติ๊กยอมรับ แล้วกด <strong>Create</strong>
              </li>
              {allow}
              {ask(<>ในแชตใหม่ กดปุ่ม + › More › เลือก SCP Meeting</>)}
            </ol>
            <p className="muted small">
              ใช้ได้กับ ChatGPT แบบเสียเงิน (Plus, Pro, Business, Enterprise) บนเว็บ ถ้าเป็นบัญชีขององค์กร ผู้ดูแลต้องเปิด Developer mode ให้ก่อน บางแพ็กเกจอาจให้ AI อ่านได้อย่างเดียว ถ้าบันทึกสรุปไม่ได้ ให้คัดลอกสรุปมาวางที่ "เขียนสรุป" ในหน้าการประชุมแทน
            </p>
          </>
        )}
        {tab === 'gemini' && (
          <>
            <ol>
              <li>
                เปิด <strong>gemini.google.com</strong> บนคอม › <strong>Settings &amp; help</strong> › <strong>Connected Apps</strong> (แอปที่เชื่อมต่อ)
              </li>
              <li>
                กด <strong>Add a custom app</strong> วางที่อยู่ด้านบน แล้วกดเชื่อมต่อ
              </li>
              {allow}
              {ask(<>ในแชตใหม่ พิมพ์ @SCP Meeting หรือถามถึงการประชุมตรงๆ</>)}
            </ol>
            <p className="muted small">
              Google เปิดเมนูนี้ให้บางบัญชีและบางประเทศเท่านั้น ตอนนี้ต้องตั้งภาษาของ Gemini เป็นอังกฤษ และต้องเปิด Keep Activity ไว้ ถ้าไม่เจอเมนู แปลว่าบัญชีนั้นยังใช้ไม่ได้ ให้ใช้แบบคัดลอกไปวางแทน บัญชี Google Workspace ขององค์กรต้องให้ผู้ดูแลเพิ่มให้
            </p>
          </>
        )}
        {tab === 'dev' && (
          <>
            <p>โปรแกรมเหล่านี้จะเปิดเบราว์เซอร์ให้ล็อกอินและกด "อนุญาต" ครั้งแรกที่ใช้</p>
            <p>
              <strong>Claude Code</strong> พิมพ์ในเทอร์มินัล แล้วสั่ง <code>/mcp</code> เพื่อล็อกอิน
            </p>
            <Snippet label="คำสั่ง Claude Code" text={`claude mcp add --transport http scp-meeting ${url}`} />
            <p>
              <strong>VS Code (GitHub Copilot)</strong> ไฟล์ <code>.vscode/mcp.json</code>
            </p>
            <Snippet label="ตั้งค่า VS Code" text={JSON.stringify({ servers: { 'scp-meeting': { type: 'http', url } } }, null, 2)} />
            <p>
              <strong>Cursor</strong> ไฟล์ <code>~/.cursor/mcp.json</code>
            </p>
            <Snippet label="ตั้งค่า Cursor" text={JSON.stringify({ mcpServers: { 'scp-meeting': { url } } }, null, 2)} />
            <p>
              <strong>Gemini CLI</strong> ไฟล์ <code>~/.gemini/settings.json</code> แล้วสั่ง <code>/mcp auth scp-meeting</code>
            </p>
            <Snippet label="ตั้งค่า Gemini CLI" text={JSON.stringify({ mcpServers: { 'scp-meeting': { httpUrl: url } } }, null, 2)} />
          </>
        )}
        {tab === 'paste' && (
          <>
            <p>AI ฟรีหรือแอปที่ไม่มีเมนูเชื่อมต่อ ก็ช่วยสรุปได้ แค่ต้องคัดลอกไปวางเอง</p>
            <ol>
              <li>
                เปิดการประชุมที่เมนู "ประชุมของฉัน" › ส่วน "ข้อความจากการประชุม" › กด <strong>คัดลอกพร้อมคำสั่งสรุป</strong>
              </li>
              <li>วางในแชตของ AI ตัวไหนก็ได้ แล้วส่ง</li>
              <li>ตรวจผลสรุป ถ้าคุณเป็นผู้จัด คัดลอกมาวางที่ "เขียนสรุป" ในหน้าการประชุม เพื่อให้ผู้เข้าร่วมเห็น</li>
            </ol>
            <p>คำสั่งที่ใส่ไว้ให้ (แก้ได้ตามต้องการ)</p>
            <Snippet label="คำสั่งสรุปการประชุม" text={SUMMARY_PROMPT} />
          </>
        )}
        <p className="muted small">ชื่อเมนูอาจเปลี่ยนไปตามรุ่นของแอป แอป AI อื่นที่รองรับ MCP แบบล็อกอิน (OAuth) ใช้ที่อยู่เดียวกันนี้ได้</p>
      </div>
    </div>
  );
}
