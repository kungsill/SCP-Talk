import { useState, type FormEvent } from 'react';
import { Calendar, ChevronDown, ChevronUp, Clock, ExternalLink, LayoutGrid, SendHorizontal, Sparkles, Stethoscope, Zap } from 'lucide-react';
import { bots, type ChatBot, type BotAction } from '../lib/bots';
import { chat, errorMessage, type Message } from '../lib/api';
import { externalNotifyURL } from './NotifyPage';

export function BotMessageActions({ actions }: { actions: BotAction[] }) {
  return <div className="bot-message-actions">{actions.filter(a => a.type === 'link' && externalNotifyURL(a.url)).map((a, i) => <a className="btn small" href={externalNotifyURL(a.url)} key={i} target="_blank" rel="noopener noreferrer">{a.label} <ExternalLink size={13} aria-hidden /></a>)}</div>;
}

type FlexTheme = 'pink' | 'indigo' | 'emerald' | 'amber' | 'sky' | 'slate';

interface ShiftBlock {
  kind: 'morning' | 'afternoon' | 'night';
  title: string;
  time: string;
  people: string;
}

interface ParsedFlex {
  theme: FlexTheme;
  badge: string;
  title: string;
  subtitle: string;
  shifts?: ShiftBlock[];
  myItems?: { day: string; shift: string; kind: 'morning' | 'afternoon' | 'night' }[];
  mySummary?: string;
  bodyLines?: string[];
}

function detectTheme(firstLine: string, botName: string): { theme: FlexTheme; badge: string } {
  const s = firstLine;
  if (s.includes('ตารางเวร Refer ของคุณ')) return { theme: 'indigo', badge: 'ตารางเวรส่วนตัว' };
  if (s.includes('ตารางเวร Refer')) return { theme: 'pink', badge: 'ตารางเวร Refer' };
  if (s.includes('🔔') || s.includes('📋') || s.includes('ขายเวร') || s.includes('แลกเวร') || s.includes('อนุมัติ')) {
    return { theme: 'amber', badge: 'คำขอขาย / แลกเวร' };
  }
  if (s.includes('🎉') || s.includes('✅') || s.includes('สำเร็จ')) {
    return { theme: 'emerald', badge: 'แจ้งเตือนสถานะ' };
  }
  if (s.includes('⏰') || s.includes('เตือน')) {
    return { theme: 'sky', badge: 'แจ้งเตือนล่วงหน้า' };
  }
  if (s.includes('🔒') || s.includes('ปิดรับ')) {
    return { theme: 'slate', badge: 'ประกาศระบบ' };
  }
  return { theme: 'pink', badge: botName || 'บอทองค์กร' };
}

function parseBotFlex(body: string, botName: string): ParsedFlex {
  const lines = body.replace(/\r\n/g, '\n').split('\n').map(l => l.trim()).filter(Boolean);
  const first = lines[0] ?? botName;
  const { theme, badge } = detectTheme(first, botName);

  // Case 1: Daily Refer Schedule (☀️ เวรเช้า / 🌤️ เวรบ่าย / 🌙 เวรดึก)
  if (first.includes('ตารางเวร Refer') && !first.includes('ของคุณ') && body.includes('เวรเช้า')) {
    const cleanHeader = first.replace(/^📅\s*/, '');
    const m = cleanHeader.match(/^(.+?)\s*\((.+)\)$/);
    const title = m ? m[1].trim() : cleanHeader;
    const subtitle = m ? m[2].trim() : 'โรงพยาบาลสีชมพู';
    const shifts: ShiftBlock[] = [];
    for (let i = 1; i < lines.length; i++) {
      const l = lines[i];
      if (l.includes('เวรเช้า') || l.includes('เวรบ่าย') || l.includes('เวรดึก')) {
        const kind: ShiftBlock['kind'] = l.includes('เวรเช้า') ? 'morning' : l.includes('เวรบ่าย') ? 'afternoon' : 'night';
        const tm = l.match(/\(([^)]+)\)/);
        const shiftLabel = kind === 'morning' ? 'เวรเช้า' : kind === 'afternoon' ? 'เวรบ่าย' : 'เวรดึก';
        const people = (lines[i + 1] && !lines[i + 1].includes('เวรเช้า') && !lines[i + 1].includes('เวรบ่าย') && !lines[i + 1].includes('เวรดึก'))
          ? lines[++i]
          : '— ยังไม่มีผู้จอง —';
        shifts.push({ kind, title: shiftLabel, time: tm ? tm[1] : '', people });
      }
    }
    if (shifts.length > 0) {
      return { theme, badge, title, subtitle, shifts };
    }
  }

  // Case 2: My Refer Schedule (🩺 ตารางเวร Refer ของคุณ ...)
  if (first.includes('ตารางเวร Refer ของคุณ')) {
    const cleanHeader = first.replace(/^🩺\s*/, '');
    const m = cleanHeader.match(/^(.+?)\s*\((.+)\)$/);
    const title = m ? m[1].trim() : cleanHeader;
    const subtitle = m ? `ประจำเดือน ${m[2].trim()}` : 'ตารางเวรส่วนตัว';
    const myItems: NonNullable<ParsedFlex['myItems']> = [];
    let mySummary = '';
    for (let i = 1; i < lines.length; i++) {
      const l = lines[i];
      if (l.startsWith('•')) {
        const parts = l.replace(/^•\s*/, '').split('—').map(x => x.trim());
        const shiftText = parts[1] ?? '';
        const kind: 'morning' | 'afternoon' | 'night' = shiftText.includes('เช้า') ? 'morning' : shiftText.includes('บ่าย') ? 'afternoon' : 'night';
        myItems.push({ day: parts[0] ?? l, shift: shiftText, kind });
      } else {
        mySummary = mySummary ? `${mySummary}\n${l}` : l;
      }
    }
    return { theme, badge, title, subtitle, myItems, mySummary };
  }

  // Case 3: General Notification / Announcement / Bot Reply
  const title = first.replace(/^[📅🩺🔔📋⏰🎉🔒✅📢]+\s*/, '');
  const bodyLines = lines.slice(1);
  return {
    theme,
    badge,
    title: title || botName,
    subtitle: 'โรงพยาบาลสีชมพู · SCP Talk',
    bodyLines,
  };
}

function formatTimeShort(ms: number): string {
  try {
    return new Date(ms).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function BotFlexCard({ m, bot }: { m: Message; bot: ChatBot }) {
  const parsed = parseBotFlex(m.body ?? '', bot.name);
  const linkActions = (m.botActions ?? []).filter(a => a.type === 'link' && externalNotifyURL(a.url));
  const timeStr = formatTimeShort(m.createdAt);

  return (
    <div className="bot-flex-row">
      <article className={`bot-flex-card theme-${parsed.theme}`} aria-label={parsed.title}>
        {/* Visual Banner Header */}
        <header className="bot-flex-hero">
          <div className="bot-flex-hero-bg" aria-hidden />
          <div className="bot-flex-hero-top">
            <img src="/logo.webp" alt="โรงพยาบาลสีชมพู" className="bot-flex-logo" />
            <span className="bot-flex-badge">
              <Sparkles size={11} aria-hidden />
              {parsed.badge}
            </span>
          </div>
          <h3 className="bot-flex-title">{parsed.title}</h3>
          {parsed.subtitle && <p className="bot-flex-sub">{parsed.subtitle}</p>}
        </header>

        {/* Card Body */}
        <div className="bot-flex-body">
          {parsed.shifts ? (
            <div className="bot-flex-shifts">
              {parsed.shifts.map((sh, idx) => {
                const isEmpty = sh.people.includes('ยังไม่มีผู้จอง');
                return (
                  <div key={idx} className={`bot-shift-tile is-${sh.kind}`}>
                    <div className="bot-shift-head">
                      <span className={`bot-shift-pill is-${sh.kind}`}>
                        {sh.kind === 'morning' ? '☀️' : sh.kind === 'afternoon' ? '🌤️' : '🌙'} {sh.title}
                      </span>
                      {sh.time && (
                        <span className="bot-shift-time">
                          <Clock size={11} aria-hidden /> {sh.time}
                        </span>
                      )}
                    </div>
                    <div className={`bot-shift-people${isEmpty ? ' is-empty' : ''}`}>{sh.people}</div>
                  </div>
                );
              })}
            </div>
          ) : parsed.myItems ? (
            <div className="bot-flex-mine">
              {parsed.myItems.length > 0 ? (
                <ul className="bot-mine-list">
                  {parsed.myItems.map((it, idx) => (
                    <li key={idx} className="bot-mine-item">
                      <span className="bot-mine-day">
                        <Calendar size={13} aria-hidden /> {it.day}
                      </span>
                      <span className={`bot-shift-pill is-${it.kind}`}>{it.shift}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="bot-mine-empty">
                  <Stethoscope size={24} aria-hidden />
                  <span>{parsed.mySummary || 'ยังไม่พบรายการเวรในเดือนนี้ครับ'}</span>
                </div>
              )}
              {parsed.myItems.length > 0 && parsed.mySummary && (
                <p className="bot-mine-summary">{parsed.mySummary}</p>
              )}
            </div>
          ) : (
            <div className="bot-flex-text">
              {(parsed.bodyLines && parsed.bodyLines.length > 0 ? parsed.bodyLines : [m.body]).map((line, idx) => (
                <p key={idx}>{line}</p>
              ))}
            </div>
          )}
        </div>

        {/* Footer Action Buttons (LINE Flex Style) */}
        {linkActions.length > 0 && (
          <footer className="bot-flex-actions">
            {linkActions.map((a, i) => (
              <a
                key={i}
                href={externalNotifyURL(a.url)}
                target="_blank"
                rel="noopener noreferrer"
                className={`bot-flex-btn${i === 0 ? ' is-primary' : ''}`}
              >
                <span>{a.label}</span>
                <ExternalLink size={14} aria-hidden />
              </a>
            ))}
          </footer>
        )}
      </article>
      {timeStr && <time className="bot-flex-time" dateTime={new Date(m.createdAt).toISOString()}>{timeStr}</time>}
    </div>
  );
}

export function BotChatFooter({ bot, conversationId, onMessages, onChanged }: { bot: ChatBot; conversationId: string; onMessages: (m: Message[]) => void; onChanged: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [menuOpen, setMenuOpen] = useState(true);
  async function send(index?: number) {
    setBusy(true); setError('');
    try {
      const clientMsgId = crypto.randomUUID();
      const sent = index === undefined ? await chat.send(conversationId, { clientMsgId, body: text }) : await bots.action(conversationId, index, clientMsgId);
      onMessages([sent, ...await chat.messages(conversationId, { after: sent.seq, limit: 20 })]);
      setText(''); onChanged();
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  function submit(e: FormEvent) { e.preventDefault(); if (text.trim() && !busy) void send(); }
  const cols = bot.actions.length === 2 || bot.actions.length === 4 ? 2 : 3;
  return <div className="bot-chat-footer">
    {error && <p className="error small" role="alert">{error}</p>}
    {!bot.enabled ? <p className="muted">บอตนี้หยุดให้บริการแล้ว</p> : <>
      {bot.actions.length > 0 && (
        <div className="bot-menu-shell">
          <button type="button" className="bot-menu-toggle" onClick={() => setMenuOpen(o => !o)} aria-expanded={menuOpen}>
            <span className="bot-menu-toggle-left">
              <LayoutGrid size={14} aria-hidden />
              <span>เมนูลัด ({bot.name})</span>
            </span>
            {menuOpen ? <ChevronDown size={15} aria-hidden /> : <ChevronUp size={15} aria-hidden />}
          </button>
          {menuOpen && (
            <div className={`bot-rich-menu cols-${cols}`} role="group" aria-label="เมนูบอต">
              {bot.actions.map((a, i) => a.type === 'link' && externalNotifyURL(a.url)
                ? <a key={i} className={'bot-menu-button is-link' + (busy ? ' busy' : '')} href={externalNotifyURL(a.url)} target="_blank" rel="noopener noreferrer" onClick={e => { if (busy) e.preventDefault(); else void send(i); }}>
                    <span className="bot-menu-label">{a.label}</span>
                    <ExternalLink size={14} className="bot-menu-ico" aria-hidden />
                  </a>
                : <button key={i} type="button" className="bot-menu-button is-reply" disabled={busy} onClick={() => void send(i)}>
                    <Zap size={14} className="bot-menu-ico" aria-hidden />
                    <span className="bot-menu-label">{a.label}</span>
                  </button>)}
            </div>
          )}
        </div>
      )}
      <form className="bot-chat-input" onSubmit={submit}>
        <input value={text} onChange={e => setText(e.target.value)} maxLength={5000} aria-label="ข้อความถึงบอต" placeholder="พิมพ์คำสั่ง เช่น เวรวันนี้, เวรพรุ่งนี้, เวรของฉัน…" />
        <button className="btn primary bot-send-btn" aria-label="ส่งข้อความถึงบอต" disabled={busy || !text.trim()}>
          <SendHorizontal size={18} aria-hidden />
        </button>
      </form>
    </>}
  </div>;
}
