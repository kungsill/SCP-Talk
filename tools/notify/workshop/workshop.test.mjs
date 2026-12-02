import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { FileStore, NotifyService } from './node/service.mjs';
import { buildMessage } from './common/message.mjs';
import { sendLine, sendTelegram, sendMoph } from './external/channels.mjs';

function sample() {
  const store = { value: { accounts: {}, jobs: {} }, save() {} };
  const states = new Map(); const sent = []; let fail = 0;
  const client = {
    async connect(id) { states.set(id, { status: 'pending', externalId: id }); return { id, connectUrl: 'https://example.test/notify/connect/' + id }; },
    async status(id) { return states.get(id); },
    async send(payload) { sent.push(structuredClone(payload)); if (fail) { const status = fail; fail = 0; throw Object.assign(new Error('mock failure'), { status }); } return { status: 'accepted' }; },
  };
  const service = new NotifyService(store, client);
  async function link(id) { await service.connect(id); states.set(id, { status: 'connected', externalId: id, recipientId: 'recipient-' + id }); await service.confirm(id); }
  const enqueue = (id, record = 'B1', overrides = {}) => service.enqueue({ userId: id, recordId: record, type: 'booking.created', name: id, subject: 'จองสำเร็จ', detail: 'เวรเช้า\nหอผู้ป่วยใน', ...overrides });
  return { store, service, states, sent, link, enqueue, failNext: code => { fail = code; } };
}

test('greeting has actual newlines, keeps detail lines and normalizes display name', () => {
  const body = buildMessage({ name: 'ก\nข', subject: 'จองสำเร็จ', date: '25 พ.ย.', detail: 'ชั้น 1\r\nเวรเช้า' });
  assert.equal(body.split('\n')[0], 'สวัสดีครับ คุณก ข');
  assert.match(body, /25 พ.ย.\n\nชั้น 1\nเวรเช้า/);
  assert.throws(() => buildMessage({ name: 'ก', detail: 'a'.repeat(4001) }), /4000/);
});
test('two users receive only their own payload, even when names match', async () => {
  const h = sample(); await h.link('A'); await h.link('B');
  h.enqueue('A', 'B1', { name: 'ชื่อซ้ำ' }); h.enqueue('B', 'B2', { name: 'ชื่อซ้ำ' });
  await h.service.flush();
  assert.deepEqual(h.sent.map(p => p.recipientId), ['recipient-A', 'recipient-B']);
  assert.notEqual(h.sent[0].eventId, h.sent[1].eventId);
});
test('unlinked user waits, and confirmation validates external identity', async () => {
  const h = sample(); h.enqueue('A'); await h.service.flush(); assert.equal(h.sent.length, 0);
  await h.service.connect('A'); await assert.rejects(h.service.confirm('A'));
  h.states.set('A', { status: 'connected', externalId: 'B', recipientId: 'recipient-B' });
  await assert.rejects(h.service.confirm('A')); assert.equal(h.store.value.accounts.A.recipient, undefined);
  await h.link('A'); await h.service.flush(); assert.equal(h.sent[0].recipientId, 'recipient-A');
});
test('retry preserves frozen event and body after a timeout or temporary error', async () => {
  const h = sample(); await h.link('A'); const id = h.enqueue('A'); h.failNext(503);
  await h.service.flush(); const first = structuredClone(h.sent[0]);
  h.store.value.jobs[id].nextTry = 0; await h.service.flush();
  assert.deepEqual(h.sent[1], first); assert.equal(h.store.value.jobs[id].state, 'sent');
  h.enqueue('A'); await h.service.flush(); assert.equal(h.sent.length, 2);
  assert.throws(() => h.enqueue('A', 'B1', { detail: 'เปลี่ยนข้อความ' }), /ต่างกัน/);
});
test('revoked receiver is blocked, not rerouted to new account or administrator', async () => {
  const h = sample(); await h.link('A'); const id = h.enqueue('A'); h.failNext(404); await h.service.flush();
  assert.equal(h.store.value.jobs[id].state, 'needs-link'); assert.equal(h.store.value.accounts.A.recipient, undefined);
  await h.link('A'); await h.service.flush(); assert.equal(h.sent.length, 1);
});
test('file store survives restart and rejects dangerous account keys', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scp-notify-course-'));
  try {
    const file = join(dir, 'private', 'state.json'); const store = new FileStore(file);
    store.value.accounts.A = { recipient: 'recipient-A' }; store.save();
    assert.equal(new FileStore(file).value.accounts.A.recipient, 'recipient-A');
    await assert.rejects(new NotifyService(store, {}).connect('__proto__'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function portalHarness() {
  const values = new Map([['SCP_NOTIFY_URL', 'https://example.test'], ['SCP_NOTIFY_TOKEN', 'scpn_example'], ['SCP_ALLOWED_EMAILS', 'a@example.test,b@example.test'], ['SCP_PORTAL_ENABLED', 'true'], ['SCP_ADMIN_EMAILS', 'admin@example.test']]);
  let email = 'a@example.test'; const states = new Map(); const delivered = []; const props = {
    getProperty: key => values.get(key) ?? null, setProperty(key, value) { values.set(key, value); }, deleteProperty(key) { values.delete(key); },
    getProperties: () => Object.fromEntries(values),
  };
  const context = vm.createContext({
    Session: { getActiveUser: () => ({ getEmail: () => email }) },
    PropertiesService: { getScriptProperties: () => props },
    LockService: { getScriptLock: () => ({ waitLock() {}, tryLock: () => true, releaseLock() {} }) },
    Utilities: { DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' }, computeDigest: (_,value) => [...createHash('sha256').update(value).digest()] },
    UrlFetchApp: { fetch(url, options) {
      assert.equal(options.headers.Authorization, 'Bearer scpn_example');
      let result;
      if (url.endsWith('/send')) {
        delivered.push(JSON.parse(options.payload)); result = { status: 'accepted' };
      } else if (options.method === 'post') {
        const { externalId } = JSON.parse(options.payload); states.set(externalId, { status: 'pending', externalId });
        result = { id: externalId, connectUrl: 'https://example.test/notify/connect/mock' };
      } else result = states.get(decodeURIComponent(url.split('/').pop()));
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify(result) };
    } },
  });
  vm.runInContext(readFileSync(new URL('./gas/SelfService.gs', import.meta.url), 'utf8'), context);
  return { context, states, values, delivered, as: value => { email = value; } };
}
test('Apps Script portal rejects missing or unapproved identity and separates users', () => {
  const h = portalHarness(); h.as(''); assert.throws(() => h.context.scpPortalBegin(), /อีเมล/);
  h.as('outsider@example.test'); assert.throws(() => h.context.scpPortalBegin(), /อนุญาต/);
  for (const email of ['a@example.test', 'b@example.test']) {
    h.as(email); h.context.scpPortalBegin(); assert.throws(() => h.context.scpPortalConfirm(), /ยืนยัน/);
    h.states.set(email, { status: 'connected', externalId: 'other@example.test', recipientId: 'wrong' });
    assert.throws(() => h.context.scpPortalConfirm());
    h.states.set(email, { status: 'connected', externalId: email, recipientId: 'recipient-' + email });
    h.context.scpPortalConfirm();
    const key = 'SCP_RECIPIENT_' + createHash('sha256').update(email).digest('hex');
    assert.equal(h.values.get(key), 'recipient-' + email);
  }
});
test('shared Apps Script project protects owner setup functions from portal users', () => {
  const h = portalHarness();
  vm.runInContext(readFileSync(new URL('../GoogleFormsExample.gs', import.meta.url), 'utf8'), h.context);
  for (const name of ['createConnection', 'confirmConnection', 'installTriggers', 'testLinkedAccount']) {
    assert.throws(() => h.context[name](), /แอดมิน/);
  }
  h.values.delete('SCP_PORTAL_ENABLED');
  assert.throws(() => h.context.scpPortalBegin(), /SCP_PORTAL_ENABLED/);
  assert.throws(() => h.context.createConnection(), /แอดมิน/, 'adding portal source must protect setup even before enabling portal');
});
test('Apps Script business events wait for consent and preserve sent markers', () => {
  const h = portalHarness();
  vm.runInContext(readFileSync(new URL('./gas/BusinessEvents.gs', import.meta.url), 'utf8'), h.context);
  const record = { id: 'B1', ownerEmail: 'a@example.test', ownerName: 'พนักงาน ก', dateLabel: '25 พ.ย.', detail: 'เช้า\nหอผู้ป่วยใน' };
  h.context.queueBusinessEvent_(record); h.context.businessRetryPending(); assert.equal(h.delivered.length, 0);
  h.context.scpPortalBegin(); h.states.set('a@example.test', { status: 'connected', externalId: 'a@example.test', recipientId: 'recipient-a' });
  h.context.scpPortalConfirm(); h.context.businessRetryPending();
  assert.equal(h.delivered[0].recipientId, 'recipient-a'); assert.match(h.delivered[0].body, /^สวัสดีครับ คุณพนักงาน ก\n/);
  h.context.queueBusinessEvent_(record); h.context.businessRetryPending(); assert.equal(h.delivered.length, 1);
  assert.throws(() => h.context.queueBusinessEvent_({ ...record, detail: 'ต่างกัน' }), /ต่างกัน/);
});
test('external examples send multiline bodies to private recipients without real network', async () => {
  const original = globalThis.fetch; const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true, message_code: 200 }) };
  };
  try {
    const text = 'สวัสดีครับ คุณ ก\nเวรเช้า';
    await sendLine({ token: 'mock', lineUserId: 'U' + 'a'.repeat(32), text });
    await sendTelegram({ token: '123:mock', chatId: '456', text });
    await sendMoph({ baseURL: 'https://morpromt2c.moph.go.th', clientKey: 'mock', secretKey: 'mock', cid: '0000000000000', title: 'ทดสอบ', text, detailURL: 'https://example.test/my' });
    assert.equal(calls[0].body.messages[0].text, text); assert.equal(calls[1].body.text, text);
    assert.match(calls[2].body.messages[0].text, /เวรเช้า\nhttps:/);
    await assert.rejects(sendTelegram({ token: '123:mock', chatId: '-100123', text }));
    await assert.rejects(sendMoph({ baseURL: 'https://evil.test', cid: '0000000000000' }));
  } finally { globalThis.fetch = original; }
});
