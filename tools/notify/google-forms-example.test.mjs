import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import vm from 'node:vm';

const source = readFileSync(new URL('./GoogleFormsExample.gs', import.meta.url), 'utf8');
const formID = '16FipL4AxB4ZBPEHtCf5UsbRsEj6T3tUHHmV_2qOqYus';
function harness() {
  const data = new Map([['SCP_NOTIFY_URL', 'https://notify.example.test'], ['SCP_NOTIFY_TOKEN', 'scpn_example'], ['SCP_LINK_EMAIL', 'alice@example.test']]);
  const props = { getProperty: key => data.get(key) ?? null, setProperty(key, value) { data.set(key, value); return this; }, deleteProperty(key) { data.delete(key); return this; }, getProperties: () => Object.fromEntries(data) };
  const connections = new Map(); const sent = []; const deliveries = new Map(); const triggers = []; const logs = [];
  let failure = 0; let collectEmail = true;
  const lock = { waitLock() {}, tryLock: () => true, releaseLock() {} };
  const form = { getId: () => formID, getTitle: () => 'Notification Test Form', getPublishedUrl: () => 'https://docs.google.com/forms/d/e/example/viewform', collectsEmail: () => collectEmail };
  const respond = (status, body) => ({ getResponseCode: () => status, getContentText: () => JSON.stringify(body) });
  const context = vm.createContext({
    console: { log: value => logs.push(value) },
    PropertiesService: { getScriptProperties: () => props },
    LockService: { getScriptLock: () => lock },
    FormApp: { openById: id => { assert.equal(id, formID); return form; } },
    ScriptApp: { EventType: { ON_FORM_SUBMIT: 'submit', CLOCK: 'clock' }, getProjectTriggers: () => triggers.slice(), newTrigger: handler => {
      let type; let sourceID;
      const builder = { forForm(value) { assert.equal(value, form); sourceID = formID; return this; }, onFormSubmit() { type = 'submit'; return this; }, timeBased() { type = 'clock'; return this; }, everyMinutes(n) { assert.equal(n, 5); return this; }, create() { const trigger = { getHandlerFunction: () => handler, getEventType: () => type, getTriggerSourceId: () => sourceID }; triggers.push(trigger); return trigger; } };
      return builder;
    } },
    Utilities: { DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' }, computeDigest: (_, text) => [...createHash('sha256').update(text).digest()], formatDate: () => '19/11/2026 18:00', getUuid: randomUUID },
    UrlFetchApp: { fetch: (url, options) => {
      assert.equal(options.headers.Authorization, 'Bearer scpn_example');
      assert.equal(options.followRedirects, false);
      const pathname = new URL(url).pathname;
      const payload = options.payload ? JSON.parse(options.payload) : undefined;
      if (pathname.endsWith('/connections') && options.method === 'post') {
        const id = randomUUID(); const entry = { status: 'pending', externalId: payload.externalId, recipientId: '' };
        connections.set(id, entry);
        return respond(201, { id, connectUrl: 'https://notify.example.test/notify/connect/' + id });
      }
      if (pathname.includes('/connections/') && options.method === 'get') {
        return respond(200, connections.get(pathname.split('/').pop()));
      }
      assert.equal(pathname, '/api/v1/notify/send');
      if (failure) { const status = failure; failure = 0; return respond(status, { error: { message: 'temporary or revoked' } }); }
      const key = payload.recipientId + '/' + payload.eventId;
      const encoded = JSON.stringify(payload);
      if (deliveries.has(key)) {
        assert.equal(deliveries.get(key), encoded, 'retries must preserve the payload');
        return respond(202, { notificationId: key, duplicate: true });
      }
      deliveries.set(key, encoded); sent.push(payload);
      return respond(202, { notificationId: key, duplicate: false });
    } },
  });
  vm.runInContext(source, context);
  const link = (email, recipient) => {
    data.set('SCP_LINK_EMAIL', email); context.createConnection();
    const entry = [...connections.values()].at(-1); entry.status = 'connected'; entry.recipientId = recipient;
    context.confirmConnection();
  };
  const submit = (email, id, message = 'ข้อความของ ' + email, channel, name) => context.onFormSubmit({ source: form, response: {
    getRespondentEmail: () => email, getId: () => id, getTimestamp: () => new Date('2026-11-19T11:00:00Z'),
    getItemResponses: () => [{ getItem: () => ({ getTitle: () => 'Enter your test message' }), getResponse: () => message }, ...(channel === undefined ? [] : [{ getItem: () => ({ getTitle: () => 'Select the notification channel' }), getResponse: () => channel }]), ...(name === undefined ? [] : [{ getItem: () => ({ getTitle: () => 'ชื่อ-นามสกุล' }), getResponse: () => name }])],
  } });
  return { context, data, connections, sent, triggers, logs, link, submit, failNext: status => { failure = status; }, setCollect: value => { collectEmail = value; } };
}

test('per-respondent routing is independent of the currently selected setup email', () => {
  const h = harness(); h.link('Alice@EXAMPLE.test', 'recipient-alice'); h.link('bob@example.test', 'recipient-bob');
  h.submit('alice@example.test', 'response-a'); h.submit('BOB@example.test', 'response-b');
  assert.equal(h.sent.length, 2);
  assert.equal(h.sent[0].recipientId, 'recipient-alice'); assert.equal(h.sent[1].recipientId, 'recipient-bob');
  assert.match(h.sent[0].body, /ข้อความของ alice@example.test/);
  assert.ok(h.sent[0].eventId.length < 200);
});
test('display name changes greeting only, with actual multiline body', () => {
  const h = harness(); h.link('alice@example.test', 'recipient-alice');
  h.submit('alice@example.test', 'named-response', 'ชั้น 1\nเวรเช้า', 'Scp notify', 'ชื่อของบ๊อบ\nต่อบรรทัด');
  assert.equal(h.sent[0].recipientId, 'recipient-alice');
  assert.equal(h.sent[0].body.split('\n')[0], 'สวัสดีครับ คุณชื่อของบ๊อบ ต่อบรรทัด');
  assert.match(h.sent[0].body, /รายละเอียด: ชั้น 1\nเวรเช้า/);
});
test('unlinked respondents wait until consent, with no fallback to the form owner', () => {
  const h = harness(); h.link('alice@example.test', 'recipient-alice');
  h.submit('carol@example.test', 'response-c'); assert.equal(h.sent.length, 0);
  assert.equal([...h.data.keys()].filter(k => k.startsWith('SCP_JOB_')).length, 1);
  h.link('carol@example.test', 'recipient-carol');
  assert.equal(h.sent.length, 1); assert.equal(h.sent[0].recipientId, 'recipient-carol');
});
test('pending or mismatched consent cannot save a recipient', () => {
  const h = harness(); h.context.createConnection();
  assert.throws(() => h.context.confirmConnection(), /pending/);
  const state = [...h.connections.values()].at(-1);
  state.status = 'connected'; state.recipientId = 'wrong'; state.externalId = 'someone-else@example.test';
  assert.throws(() => h.context.confirmConnection(), /อีเมล/);
  assert.equal([...h.data.keys()].filter(k => k.startsWith('SCP_RECIPIENT_')).length, 0);
});
test('temporary failure retains the job and repeated events deliver once', () => {
  const h = harness(); h.link('alice@example.test', 'recipient-alice');
  h.failNext(503); h.submit('alice@example.test', 'response-a'); assert.equal(h.sent.length, 0);
  h.context.retryPending(); h.submit('alice@example.test', 'response-a');
  assert.equal(h.sent.length, 1); assert.equal([...h.data.keys()].filter(k => k.startsWith('SCP_JOB_')).length, 0);
});
test('revocation clears only that recipient and waits for explicit relinking', () => {
  const h = harness(); h.link('alice@example.test', 'recipient-alice');
  h.failNext(404); h.submit('alice@example.test', 'response-a'); h.context.retryPending();
  assert.equal(h.sent.length, 0);
  assert.equal([...h.data.keys()].filter(k => k.startsWith('SCP_RECIPIENT_')).length, 0);
  h.link('alice@example.test', 'new-recipient'); assert.equal(h.sent[0].recipientId, 'new-recipient');
});
test('trigger installation is idempotent and invalid submission events fail closed', () => {
  const h = harness(); h.context.installTriggers(); h.context.installTriggers(); assert.equal(h.triggers.length, 2);
  assert.throws(() => h.context.onFormSubmit(), /Trigger/);
  assert.throws(() => h.submit('', 'no-email'), /ไม่มีอีเมล/);
  const bad = harness(); bad.setCollect(false); assert.throws(() => bad.context.installTriggers(), /Verified/); assert.equal(bad.triggers.length, 0);
});
test('the notification-channel question is respected', () => {
  const h = harness(); h.link('alice@example.test', 'recipient-alice');
  h.submit('alice@example.test', 'not-scp', 'test', 'Email'); assert.equal(h.sent.length, 0);
  h.submit('alice@example.test', 'scp', 'test', 'Scp notify'); assert.equal(h.sent.length, 1);
});
