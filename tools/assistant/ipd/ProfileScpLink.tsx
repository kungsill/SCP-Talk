// วางเป็น web/src/components/profile-scp-link.tsx
'use client';
import { useEffect, useState } from 'react';

export function ProfileScpLink() {
  const [url, setUrl] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [enabled,setEnabled]=useState(false);
  useEffect(()=>{fetch('/api/profile/scp-link').then(async r=>r.ok?r.json():{enabled:false}).then(info=>setEnabled(info.enabled===true)).catch(()=>setEnabled(false))},[]);
  async function call(method: 'POST' | 'PATCH') {
    setBusy(true); setStatus('กำลังทำรายการ…');
    try {
      const response = await fetch('/api/profile/scp-link', { method, credentials: 'same-origin' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error?.message || 'ทำรายการไม่สำเร็จ');
      if (method === 'POST') {
        const target = new URL(data.connectUrl);
        if (target.protocol !== 'https:') throw new Error('ลิงก์ไม่ถูกต้อง');
        setUrl(target.href); setStatus('เปิดลิงก์และยืนยัน จากนั้นกลับมาตรวจการเชื่อมต่อ');
      } else setStatus('เชื่อม SCP Talk สำเร็จแล้ว');
    } catch (error) { setStatus(error instanceof Error ? error.message : 'ทำรายการไม่สำเร็จ'); }
    finally { setBusy(false); }
  }
  if(!enabled)return null;
  return <section aria-label="เชื่อม SCP Talk" className="space-y-3 rounded-2xl border bg-white p-5">
    <h2>รับแจ้งเตือนส่วนตัวใน SCP Talk</h2>
    <button disabled={busy} onClick={() => void call('POST')}>สร้างลิงก์เชื่อมบัญชี</button>
    {url && <p><a href={url} target="_blank" rel="noopener noreferrer">เปิด SCP Talk เพื่อยืนยัน</a></p>}
    <button disabled={busy} onClick={() => void call('PATCH')}>ตรวจการเชื่อมต่อหลังยืนยัน</button>
    <p role="status">{status}</p>
  </section>;
}
