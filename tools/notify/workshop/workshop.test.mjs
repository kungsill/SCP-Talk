// node --test tools/notify/workshop/workshop.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import vm from 'node:vm';
import { buildMessage, oneLine } from './common/message.mjs';
import { FileStore, NotifyService } from './node/service.mjs';

test('multi-line message: greeting, subject, date, blank line, detail, footer', () => {
  const body = buildMessage({ name: 'สมศรี\nใจดี', subject: 'จองเวรสำเร็จ', date: '25 พ.ย. 2569 08:00', detail: 'หน่วยงาน: OPD\r\nสถานะ: บันทึกแล้ว' });
  assert.equal(body, ['สวัสดีครับ คุณสมศรี ใจดี', 'จองเวรสำเร็จ', 'วันและเวลา: 25 พ.ย. 2569 08:00', '', 'หน่วยงาน: OPD', 'สถานะ: บันทึกแล้ว', 'ขอบคุณครับ'].join('\n'));
  assert.equal(oneLine(' ก\tข\r\nค '), 'ก ข ค');
  assert.match(buildMessage({ subject: 'x' }), /^สวัสดีครับ คุณผู้ใช้งาน\n/);
  assert.throws(() => buildMessage({ subject: 'x', detail: 'ก'.repeat(4001) }), /4000/);
});

function fakeClient() {
  const connections = new Map();
  const sent = [];
  let fail = null; // next send error status
  return {
    sent, connections,
    failNext(status) { fail = status; },
    async connect(externalId) { const id = randomUUID(); connections.set(id, { status: 'pending', externalId }); return { id, connectUrl: 'https://talk.test/notify/connect/' + id }; },
    async status(id) { return connections.get(id); },
    approve(id, recipientId) { Object.assign(connections.get(id), { status: 'connected', recipientId }); },
    async send(payload) {
      if (fail) { const e = new Error('HTTP ' + fail); e.status = fail; fail = null; throw e; }
      sent.push(structuredClone(payload));
      return { status: 'accepted' };
    },
  };
}

test('Node service: link, queue once, retry with the same event, disconnected recipient', async () => {
  const client = fakeClient();
  const store = new FileStore(join(mkdtempSync(join(tmpdir(), 'scpn-')), 'private', 'notify.json'));
  const svc = new NotifyService(store, client);

  const link = await svc.connect('nurse01');
  const [id] = client.connections.keys();
  await assert.rejects(svc.confirm('nurse01'), /ยังไม่ยืนยัน/); // not approved yet
  client.approve(id, 'rcpt-1');
  assert.deepEqual(await svc.confirm('nurse01'), { status: 'connected' });
  assert.match(link.connectUrl, /^https:\/\//);
  assert.throws(() => svc.enqueue({ userId: 'x y', recordId: 'B1', type: 'booking' }), /รหัสบัญชี/);

  const job = { userId: 'nurse01', recordId: 'B-77', type: 'booking.created', name: 'สมศรี', subject: 'จองเวรสำเร็จ', date: '25 พ.ย.', detail: 'เวรเช้า' };
  const eventId = svc.enqueue(job);
  assert.equal(eventId, 'booking.created:B-77:nurse01');
  assert.equal(svc.enqueue(job), eventId); // the same booking again: no second job
  assert.throws(() => svc.enqueue({ ...job, detail: 'เวรบ่าย' }), /ต่างกัน/);

  client.failNext(503); // the server is busy: keep the job and try later
  await svc.flush();
  assert.equal(client.sent.length, 0);
  assert.equal(store.value.jobs[eventId].state, 'waiting');
  assert.ok(store.value.jobs[eventId].nextTry > Date.now());
  store.value.jobs[eventId].nextTry = 0;
  await svc.flush();
  assert.equal(client.sent.length, 1);
  assert.equal(client.sent[0].eventId, eventId); // the retry kept the event ID
  assert.equal(client.sent[0].body.split('\n')[0], 'สวัสดีครับ คุณสมศรี');
  assert.equal(store.value.jobs[eventId].state, 'sent');
  await svc.flush();
  assert.equal(client.sent.length, 1); // sent jobs are not sent again

  // The person stopped receiving: the job waits for a new link, the old recipient is forgotten.
  const e2 = svc.enqueue({ ...job, recordId: 'B-78' });
  client.failNext(404);
  await svc.flush();
  assert.equal(store.value.jobs[e2].state, 'needs-link');
  assert.equal(store.value.accounts.nurse01.recipient, undefined);

  // Survives a restart (file store).
  const again = new FileStore(store.filename);
  assert.equal(again.value.jobs[eventId].state, 'sent');
});

test('Apps Script self-service page links the signed-in Google account, and the form trigger then sends to it', () => {
  const formID = '16FipL4AxB4ZBPEHtCf5UsbRsEj6T3tUHHmV_2qOqYus';
  const data = new Map([['SCP_NOTIFY_URL', 'https://talk.test'], ['SCP_NOTIFY_TOKEN', 'scpn_example'], ['SCP_ALLOWED_EMAILS', 'Nurse@Example.test, other@example.test']]);
  const props = { getProperty: k => data.get(k) ?? null, setProperty(k, v) { data.set(k, v); return this; }, deleteProperty(k) { data.delete(k); return this; }, getProperties: () => Object.fromEntries(data) };
  const connections = new Map();
  const sent = [];
  let user = 'nurse@example.test';
  const respond = (status, body) => ({ getResponseCode: () => status, getContentText: () => JSON.stringify(body) });
  const ctx = vm.createContext({
    console: { log() {} },
    Session: { getActiveUser: () => ({ getEmail: () => user }) },
    HtmlService: { createHtmlOutputFromFile: () => ({ setTitle: () => 'page' }) },
    PropertiesService: { getScriptProperties: () => props },
    LockService: { getScriptLock: () => ({ waitLock() {}, tryLock: () => true, releaseLock() {} }) },
    Utilities: { DigestAlgorithm: { SHA_256: 1 }, Charset: { UTF_8: 1 }, computeDigest: (_, t) => [...createHash('sha256').update(t).digest()].map(b => (b > 127 ? b - 256 : b)), formatDate: () => '19/11/2026 18:00', getUuid: randomUUID },
    UrlFetchApp: { fetch(url, o) {
      assert.equal(o.headers.Authorization, 'Bearer scpn_example');
      const path = new URL(url).pathname;
      const body = o.payload ? JSON.parse(o.payload) : undefined;
      if (path.endsWith('/connections') && o.method === 'post') { const id = randomUUID(); connections.set(id, { status: 'pending', externalId: body.externalId }); return respond(201, { id, connectUrl: 'https://talk.test/notify/connect/' + id }); }
      if (path.includes('/connections/')) return respond(200, connections.get(path.split('/').pop()));
      if (path.endsWith('/send')) { sent.push(body); return respond(202, { status: 'accepted', notificationId: 'n1' }); }
      return respond(404, { error: { message: 'no' } });
    } },
  });
  // Both files live in one Apps Script project.
  vm.runInContext(readFileSync(new URL('../GoogleFormsExample.gs', import.meta.url), 'utf8'), ctx);
  vm.runInContext(readFileSync(new URL('./gas/SelfService.gs', import.meta.url), 'utf8'), ctx);

  user = 'stranger@example.test';
  assert.throws(() => ctx.scpPortalInfo(), /ยังไม่ได้รับอนุญาต/); // not on the admin's list
  user = '';
  assert.throws(() => ctx.scpPortalBegin(), /Google ไม่ส่งอีเมล/);

  user = 'nurse@example.test';
  assert.equal(ctx.scpPortalInfo().connected, false);
  const { connectUrl } = ctx.scpPortalBegin();
  assert.match(connectUrl, /^https:\/\/talk\.test\/notify\/connect\//);
  assert.throws(() => ctx.scpPortalConfirm(), /ยังไม่ยืนยัน/);
  const [cid] = connections.keys();
  Object.assign(connections.get(cid), { status: 'connected', recipientId: 'rcpt-nurse' });
  assert.deepEqual({ ...ctx.scpPortalConfirm() }, { connected: true });
  assert.equal(ctx.scpPortalInfo().connected, true);

  // A form answer from that verified email now reaches her, greeted by name, over several lines.
  const item = (title, value) => ({ getItem: () => ({ getTitle: () => title }), getResponse: () => value });
  ctx.onFormSubmit({
    source: { getId: () => formID, getTitle: () => 'แบบฟอร์มทดสอบ', getPublishedUrl: () => 'https://docs.google.com/forms/d/e/x/viewform' },
    response: { getId: () => 'resp-1', getRespondentEmail: () => 'NURSE@example.test', getTimestamp: () => new Date(), getItemResponses: () => [item('ชื่อ-นามสกุล', 'สมศรี ใจดี'), item('Enter your test message', 'ทดสอบหลายบรรทัด')] },
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].recipientId, 'rcpt-nurse');
  const lines = sent[0].body.split('\n');
  assert.equal(lines[0], 'สวัสดีครับ คุณสมศรี ใจดี');
  assert.equal(lines[3], '');
  assert.equal(lines.at(-1), 'ขอบคุณครับ');
});
