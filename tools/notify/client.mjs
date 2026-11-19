// Server-side only. Keep the app token in environment variables.
export class SCPNotify {
  constructor(baseURL, token) {
    const url = new URL(baseURL);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) throw new Error('SCP Notify requires HTTPS');
    if (!token?.startsWith('scpn_')) throw new Error('Missing SCP Notify app token');
    this.baseURL = baseURL.replace(/\/$/, '');
    this.token = token;
  }
  async call(method, path, data) {
    const response = await fetch(this.baseURL + '/api/v1/notify' + path, {
      method, headers: { Authorization: 'Bearer ' + this.token, 'Content-Type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data),
      signal: AbortSignal.timeout(15_000), redirect: 'error',
    });
    const body = await response.json();
    if (!response.ok) {
      const error = new Error(body.error?.message ?? `SCP Notify HTTP ${response.status}`);
      error.status = response.status;
      error.code = body.error?.code;
      throw error;
    }
    return body;
  }
  // externalId must come from your authenticated server-side session.
  connect(externalId) { return this.call('POST', '/connections', { externalId: String(externalId) }); }
  status(connectionId) { return this.call('GET', '/connections/' + encodeURIComponent(connectionId)); }
  // Preserve eventId when retrying: one stable ID per business event.
  send({ recipientId, eventId, title, body = '', url = '' }) { return this.call('POST', '/send', { recipientId, eventId, title, body, url }); }
}
