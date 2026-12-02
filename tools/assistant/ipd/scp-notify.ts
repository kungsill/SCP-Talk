// คัดลอกเป็น web/src/server/scp-notify.ts หลังเพิ่ม model + migrate + generate
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';

type Connection = { id: string; connectUrl: string };
type Status = { status: string; externalId: string; recipientId?: string };
type Payload = { recipientId: string; eventId: string; title: string; body: string; url: string };

async function request<T>(method: string, path: string, data?: unknown): Promise<T> {
  const base = (process.env.SCP_NOTIFY_URL || '').replace(/\/+$/, '');
  const token = process.env.SCP_NOTIFY_TOKEN || '';
  if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(base) || !/^scpn_[A-Za-z0-9_-]+$/.test(token)) throw new Error('ตั้งค่า SCP Notify ก่อน');
  const result = await fetch(base + '/api/v1/notify' + path, {
    method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
    redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  if (!result.ok) throw Object.assign(new Error('SCP Notify HTTP ' + result.status), { status: result.status });
  return result.json() as Promise<T>;
}

// userId ต้องมาจาก route wrapper ของ IPD ที่ตรวจ session แล้ว
export async function beginScp(userId: string) {
  if (!await prisma.user.findFirst({ where: { id: userId, isActive: true }, select: { id: true } })) throw new Error('บัญชีไม่มีสิทธิ์');
  const result = await request<Connection>('POST', '/connections', { externalId: userId });
  await prisma.scpNotifyLink.upsert({
    where: { userId }, create: { userId, connectionId: result.id }, update: { connectionId: result.id },
  });
  return { connectUrl: result.connectUrl };
}
export async function confirmScp(userId: string) {
  const link = await prisma.scpNotifyLink.findUnique({ where: { userId } });
  if (!link?.connectionId) throw new Error('สร้างลิงก์ก่อน');
  const state = await request<Status>('GET', '/connections/' + encodeURIComponent(link.connectionId));
  if (state.status !== 'connected' || state.externalId !== userId || !state.recipientId) throw new Error('ตรวจลิงก์/รหัสบัญชี');
  const updated = await prisma.scpNotifyLink.updateMany({
    where: { userId, connectionId: link.connectionId }, data: { recipientId: state.recipientId, connectionId: null },
  });
  if (updated.count !== 1) throw new Error('มีลิงก์ใหม่ กรุณาตรวจอีกครั้ง');
  return { connected: true };
}

// เรียกจาก transaction ธุรกิจเดิม ใช้ userIds ที่ต้นทางตรวจสิทธิ์เหตุการณ์นั้นแล้ว
export async function queueScp(tx: Prisma.TransactionClient, input: {
  userIds: string[]; eventId: string; title: string; body: string; url?: string;
}) {
  const links = await tx.scpNotifyLink.findMany({ where: { userId: { in: [...new Set(input.userIds)] }, recipientId: { not: null } } });
  const people=await tx.user.findMany({where:{id:{in:links.map(l=>l.userId)},isActive:true},select:{id:true,displayName:true}});
  for (const link of links) {
    const person=people.find(p=>p.id===link.userId);if(!person)continue;
    const eventId = input.eventId + ':' + link.userId;
    if (eventId.length > 190 || input.title.length > 120 || input.body.length > 4000) throw new Error('ขนาดข้อความหรือ eventId เกินกำหนด');
    const greeting='สวัสดีครับ คุณ'+person.displayName.replace(/[\r\n]/g,' ').slice(0,80);
    const body=[greeting,input.title,'',input.body].join('\n').slice(0,3990).replace(/[\uD800-\uDBFF]$/,'');
    const payload: Payload = { recipientId: link.recipientId!, eventId, title: input.title, body, url: input.url || '' };
    const old = await tx.scpNotifyOutbox.findUnique({ where: { eventId } });
    if (old) {
      const saved = old.payload as unknown as Payload;
      if (Object.keys(payload).some(key => saved[key as keyof Payload] !== payload[key as keyof Payload])) throw new Error('eventId เดิมมีเนื้อหาต่างกัน');
      continue;
    }
    await tx.scpNotifyOutbox.create({ data: { eventId, ownerId: link.userId, payload } });
  }
}

// เรียกโดย scheduler ของเซิร์ฟเวอร์ทุกนาที หลัง transaction ธุรกิจ commit
export async function flushScp() {
  if(process.env.SCP_NOTIFY_ENABLED!=='true')return;
  await prisma.scpNotifyOutbox.updateMany({
    where: { state: 'sending', claimedAt: { lt: new Date(Date.now() - 90000) } }, data: { state: 'waiting' },
  });
  const jobs = await prisma.scpNotifyOutbox.findMany({ where: { state: 'waiting', nextTry: { lte: new Date() } }, take: 10, orderBy: { createdAt: 'asc' } });
  for (const job of jobs) {
    if(!await prisma.user.findFirst({where:{id:job.ownerId,isActive:true},select:{id:true}})){
      await prisma.scpNotifyOutbox.updateMany({where:{eventId:job.eventId,state:'waiting'},data:{state:'blocked'}});continue;
    }
    const claim = await prisma.scpNotifyOutbox.updateMany({
      where: { eventId: job.eventId, state: 'waiting' },
      data: { state: 'sending', claimedAt: new Date(), attempts: { increment: 1 } },
    });
    if (claim.count !== 1) continue;
    const payload = job.payload as unknown as Payload;
    let state = 'sent'; let nextTry = new Date();
    try { await request('POST', '/send', payload); }
    catch (error) {
      const code = (error as { status?: number }).status;
      state = code === 404 ? 'needs-link' : [400,401,403,409].includes(code || 0) ? 'needs-review' : 'waiting';
      nextTry = new Date(Date.now() + Math.min(300000, 5000 * 2 ** Math.min(job.attempts + 1, 6)));
      if (code === 404) await prisma.scpNotifyLink.updateMany({ where: { userId: job.ownerId, recipientId: payload.recipientId }, data: { recipientId: null } });
    }
    await prisma.scpNotifyOutbox.update({ where: { eventId: job.eventId }, data: { state, nextTry } });
  }
}
