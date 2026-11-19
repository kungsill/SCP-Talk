import { useState, type FormEvent } from 'react';
import { SendHorizontal } from 'lucide-react';
import { bots, type ChatBot, type BotAction } from '../lib/bots';
import { chat, errorMessage, type Message } from '../lib/api';
import { externalNotifyURL } from './NotifyPage';

export function BotMessageActions({ actions }: { actions: BotAction[] }) {
  return <div className="bot-message-actions">{actions.filter(a => a.type === 'link' && externalNotifyURL(a.url)).map((a, i) => <a className="btn small" href={externalNotifyURL(a.url)} key={i} target="_blank" rel="noopener noreferrer">{a.label}</a>)}</div>;
}
export function BotChatFooter({ bot, conversationId, onMessages, onChanged }: { bot: ChatBot; conversationId: string; onMessages: (m: Message[]) => void; onChanged: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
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
  return <div className="bot-chat-footer">
    {error && <p className="error" role="alert">{error}</p>}
    {!bot.enabled ? <p className="muted">บอตนี้หยุดให้บริการแล้ว</p> : <>
      <div className="bot-rich-menu" role="group" aria-label="เมนูบอต">{bot.actions.map((a, i) => a.type === 'link' && externalNotifyURL(a.url)
        ? <a key={i} className={'bot-menu-button' + (busy ? ' busy' : '')} href={externalNotifyURL(a.url)} target="_blank" rel="noopener noreferrer" onClick={e => { if (busy) e.preventDefault(); else void send(i); }}>{a.label}</a>
        : <button key={i} type="button" className="bot-menu-button" disabled={busy} onClick={() => void send(i)}>{a.label}</button>)}</div>
      <form className="bot-chat-input" onSubmit={submit}><input value={text} onChange={e => setText(e.target.value)} maxLength={5000} aria-label="ข้อความถึงบอต" placeholder="พิมพ์ชื่อเมนูหรือคำสั่ง…" /><button className="btn primary" aria-label="ส่งข้อความถึงบอต" disabled={busy || !text.trim()}><SendHorizontal size={19} aria-hidden /></button></form>
      <p className="muted small">บอตตอบตามเมนูที่ตั้งไว้ การจองและยกเลิกให้ยืนยันในเว็บไซต์ต้นทาง</p>
    </>}
  </div>;
}
