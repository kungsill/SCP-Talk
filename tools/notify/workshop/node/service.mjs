import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { SCPNotify } from '../../client.mjs';
import { buildMessage } from '../common/message.mjs';

// ตัวอย่างคิวบนไฟล์: ใช้ process เดียวเท่านั้น เก็บไฟล์นี้นอก public/webroot
export class FileStore {
  constructor(filename) {
    this.filename = filename;
    try { this.value = JSON.parse(readFileSync(filename, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; this.value = { accounts: {}, jobs: {} }; }
  }
  save() {
    mkdirSync(dirname(this.filename), { recursive: true });
    writeFileSync(this.filename + '.tmp', JSON.stringify(this.value, null, 2), { mode: 0o600 });
    renameSync(this.filename + '.tmp', this.filename); // เขียนสำเร็จก่อนสลับไฟล์ ลดโอกาสไฟล์ขาด
  }
}

function identity(value) {
  const id = String(value ?? '').trim();
  // รหัสนี้ต้องมาจาก session/เจ้าของรายการที่ backend ตรวจแล้ว ไม่ใช่ input สาธารณะ
  if (!/^[A-Za-z0-9@._:-]{1,160}$/.test(id) || ['__proto__', 'constructor', 'prototype'].includes(id)) throw new Error('รหัสบัญชีไม่ถูกต้อง');
  return id;
}

export class NotifyService {
  constructor(store, client = new SCPNotify(process.env.SCP_NOTIFY_URL, process.env.SCP_NOTIFY_TOKEN)) {
    this.store = store; this.client = client;
  }
  async connect(authenticatedUserId) {
    const id = identity(authenticatedUserId);
    const result = await this.client.connect(id);
    this.store.value.accounts[id] = { ...this.store.value.accounts[id], pending: result.id };
    this.store.save();
    return result; // ส่งเฉพาะ connectUrl ให้ผู้ใช้เปิด ไม่ส่ง app token
  }
  async confirm(authenticatedUserId) {
    const id = identity(authenticatedUserId);
    const account = this.store.value.accounts[id];
    if (!account?.pending) throw new Error('สร้างลิงก์สำหรับบัญชีนี้ก่อน');
    const result = await this.client.status(account.pending);
    if (result.status !== 'connected' || result.externalId !== id || !result.recipientId) {
      throw new Error('ยังไม่ยืนยัน/หมดอายุ/รหัสไม่ตรง ให้ตรวจลิงก์ของบัญชีนี้');
    }
    account.recipient = result.recipientId; delete account.pending;
    this.store.save();
    return { status: 'connected' };
  }
  enqueue({ userId, recordId, type, name, subject, date, detail, url = '' }) {
    const id = identity(userId);
    if (!/^[A-Za-z0-9._:-]{1,80}$/.test(recordId) || !/^[A-Za-z0-9._-]{1,40}$/.test(type)) throw new Error('รหัสเหตุการณ์ไม่ถูกต้อง');
    const eventId = `${type}:${recordId}:${id}`; // คนละผู้รับต้องมี event ID แยกกัน
    if (eventId.length > 190) throw new Error('eventId ยาวเกิน 190 ตัวอักษร ใช้รหัสรายการที่สั้นลง');
    const input = { userId: id, payload: { eventId, title: subject, body: buildMessage({ name, subject, date, detail }), url } };
    const existing = this.store.value.jobs[eventId];
    if (existing) {
      if (existing.input !== JSON.stringify(input)) throw new Error('เหตุการณ์เดิมมีเนื้อหาต่างกัน');
      return eventId; // ใช้รายการเก่า ไม่ส่งซ้ำด้วย event ID ใหม่
    }
    this.store.value.jobs[eventId] = { ...input, input: JSON.stringify(input), state: 'waiting', attempts: 0 };
    this.store.save(); // ระบบจริง: ควรบันทึก outbox ใน transaction เดียวกับการจอง
    return eventId;
  }
  async flush() {
    let attempted = 0;
    for (const job of Object.values(this.store.value.jobs)) {
      if (attempted >= 10) break;
      if (job.state !== 'waiting' || (job.nextTry || 0) > Date.now()) continue;
      const account = this.store.value.accounts[job.userId];
      if (!account?.recipient) continue; // ไม่ส่งแทนไปยังแอดมิน
      job.payload.recipientId ??= account.recipient; // ตรึง payload ก่อนส่งครั้งแรก
      job.attempts++; attempted++;
      this.store.save();
      try {
        await this.client.send(job.payload);
        job.state = 'sent'; // 202 หมายถึงรับเข้าระบบแล้ว ไม่รับประกันว่าผู้ใช้เปิดอ่าน
      } catch (error) {
        job.lastStatus = error.status || 'network'; // ไม่เก็บ token/รายละเอียดตอบกลับลง log
        if (error.status === 404) {
          job.state = 'needs-link';
          if (account.recipient === job.payload.recipientId) delete account.recipient;
        } else if ([400, 401, 403, 409].includes(error.status)) job.state = 'needs-review';
        else job.nextTry = Date.now() + Math.min(300000, 5000 * 2 ** Math.min(job.attempts, 6));
      }
      this.store.save();
    }
    return { attempted };
  }
}
