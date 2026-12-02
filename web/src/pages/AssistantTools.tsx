import { useEffect, useState } from 'react';
import { assistantTools, type AssistantDraft, type Connector, type RosterItem } from '../lib/assistant-tools';
import { errorMessage } from '../lib/api';

export function AssistantTools({orgId}:{orgId:string}) {
 const [open,setOpen]=useState(false);
 return <><button type="button" className="btn ghost small conv-tools-btn" title="เวรและคำขอของฉัน" onClick={()=>setOpen(true)}><span className="hide-phone">เวรและคำขอของฉัน</span><span className="phone-only">เวร/คำขอ</span></button>{open&&<div className="dialog-backdrop"><div className="dialog card" role="dialog" aria-modal="true" aria-label="เวรและคำขอของฉัน" style={{width:'min(720px,95vw)',maxHeight:'90vh',overflowY:'auto'}}><div className="page-head"><h2>เวรและคำขอของฉัน</h2><button className="btn ghost" onClick={()=>setOpen(false)}>ปิด</button></div><ToolsContent orgId={orgId}/></div></div>}</>;
}
function ToolsContent({orgId}:{orgId:string}){
 const [connectors,setConnectors]=useState<Connector[]>([]); const [selected,setSelected]=useState('');
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const [from,setFrom]=useState(today);const [to,setTo]=useState(today);const [items,setItems]=useState<RosterItem[]|null>(null);
 const [drafts,setDrafts]=useState<AssistantDraft[]>([]);const [kind,setKind]=useState('off');const [reason,setReason]=useState('');
 const [error,setError]=useState('');const [busy,setBusy]=useState(false);const [handoff,setHandoff]=useState('');const [message,setMessage]=useState('');
 useEffect(()=>{let live=true;Promise.all([assistantTools.connectors(orgId),assistantTools.drafts(orgId)]).then(([c,d])=>{if(live){setConnectors(c);setSelected(c.find(v=>v.linked)?.id||'');setDrafts(d)}}).catch(e=>live&&setError(errorMessage(e)));return()=>{live=false}},[orgId]);
 async function run(fn:()=>Promise<void>){setBusy(true);setError('');try{await fn()}catch(e){setError(errorMessage(e))}finally{setBusy(false)}}
 const connector=connectors.find(c=>c.id===selected);
 return <>
 <p className="muted">อ่านข้อมูลเฉพาะบัญชีของคุณจากต้นทาง ร่างคำขอยังไม่ใช่วัน off ที่ได้รับอนุมัติหรือการเปลี่ยนตารางเวร</p>
 {error&&<p className="error" role="alert">{error}</p>}
 <label>ระบบต้นทาง<select value={selected} onChange={e=>{setSelected(e.target.value);setItems(null);setHandoff('')}}><option value="">เลือกระบบที่เชื่อมแล้ว</option>{connectors.map(c=><option key={c.id} value={c.id} disabled={!c.linked||!c.configured}>{c.name}{!c.linked?' · รอผู้ดูแลยืนยันบัญชี':!c.configured?' · ยังไม่ตั้งกุญแจ':''}</option>)}</select></label>
 {!connectors.length&&<p>ยังไม่มีตัวเชื่อม IPD/Refer ให้ผู้ดูแลตั้งค่าใน น้องชมพู → ระบบงานและกลุ่มทดลอง</p>}
 <div className="form-grid"><label>เริ่มวันที่<input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label><label>ถึงวันที่<input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label></div>
 <button className="btn" disabled={busy||!selected} onClick={()=>void run(async()=>setItems((await assistantTools.roster(orgId,selected,from,to)).items))}>ดูเวรของฉันจากต้นทาง</button>
 {items&&<><p className="small">ข้อมูลจาก {connector?.name} ณ เวลาที่ตรวจ</p>{items.length?<table><thead><tr><th>วันที่</th><th>เวร</th><th>เวลา</th><th>สถานะ</th></tr></thead><tbody>{items.map((i,n)=><tr key={n}><td>{i.date}</td><td>{i.label}</td><td>{i.start}–{i.end}</td><td>{i.status}</td></tr>)}</tbody></table>:<p>ไม่พบรายการในช่วงที่เลือก ไม่ได้หมายถึงวันหยุดที่อนุมัติ</p>}</>}
 {connector?.allowDrafts&&<section><h3>เตรียมคำขอให้ตรวจ</h3><label>ประเภท<select value={kind} onChange={e=>setKind(e.target.value)}><option value="off">ขอวัน off</option><option value="swap">ขอแลกเวร</option></select></label><p className="small">ใช้วันเริ่ม {from} สำหรับคำขอ แลกเวรจะให้เลือกเพื่อน/เวรและตรวจเงื่อนไขอีกครั้งที่ IPD</p><label>เหตุผล<textarea maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></label><button className="btn primary" disabled={busy} onClick={()=>void run(async()=>{await assistantTools.prepare(orgId,selected,kind,{date:from,reason});setDrafts(await assistantTools.drafts(orgId));setMessage('สร้างร่างแล้ว กรุณาอ่านสรุปก่อนยืนยัน')})}>สร้างร่างคำขอ</button></section>}
 {message&&<p role="status">{message}</p>}
 {handoff&&<p><a className="btn primary" href={handoff} target="_blank" rel="noopener noreferrer">เปิด IPD เพื่อตรวจและยืนยันบันทึก</a></p>}
 <h3>ร่างของฉัน</h3><button className="btn ghost small" disabled={busy} onClick={()=>void run(async()=>setDrafts(await assistantTools.drafts(orgId)))}>ตรวจผลจากต้นทาง</button>{!drafts.length&&<p className="muted">ยังไม่มีร่างคำขอ</p>}{drafts.map(d=><article className="card" key={d.id} style={{margin:'12px 0',padding:16}}><p style={{whiteSpace:'pre-wrap'}}>{d.summary}</p><p className="small">{d.status==='pending'?'รอตรวจยืนยัน':d.status==='confirmed'?'ยืนยันร่างแล้ว · ยังต้องบันทึกที่ IPD':d.status==='completed'?'ต้นทางบันทึกคำขอแล้ว · รอขั้นตอนอนุมัติเดิม':d.status==='cancelled'?'ยกเลิกแล้ว':'หมดอายุ'} · ใช้ได้ถึง {new Date(d.expiresAt).toLocaleString('th-TH')}</p>{['pending','confirmed'].includes(d.status)&&d.expiresAt>Date.now()&&<button className="btn" disabled={busy} onClick={()=>void run(async()=>{const result=await assistantTools.confirm(d.id);const u=new URL(result.handoffUrl);if(!['http:','https:'].includes(u.protocol))throw new Error('ลิงก์ไม่ถูกต้อง');setHandoff(u.href);setMessage(result.message);setDrafts(await assistantTools.drafts(orgId))})}>{d.status==='pending'?'ตรวจแล้ว ยืนยันร่างและไปขั้นตอนต้นทาง':'เปิดขั้นตอนต้นทางอีกครั้ง'}</button>}{d.status==='pending'&&<button className="btn ghost" disabled={busy} onClick={()=>void run(async()=>{await assistantTools.cancel(d.id);setDrafts(await assistantTools.drafts(orgId))})}>ยกเลิกร่าง</button>}</article>)}
 </>;
}
