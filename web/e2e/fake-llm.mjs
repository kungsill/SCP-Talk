// An OpenAI-compatible stand-in for Typhoon, for e2e tests: answers from the
// first source in the prompt so a test can check grounding and citations.
//   node e2e/fake-llm.mjs [port]
import http from 'node:http';

const port = Number(process.argv[2] ?? 18091);
http
  .createServer((req, res) => {
    const send = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(obj));
    };
    if (req.url === '/v1/models') return send(200, { data: [{ id: 'typhoon' }] });
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return send(404, {});
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const msgs = JSON.parse(body).messages ?? [];
      const user = msgs.find((m) => m.role === 'user')?.content ?? '';
      const source = /\[1\][^\n]*\n([^\n]+)/.exec(user);
      const text = source ? `จากเอกสาร: ${source[1].slice(0, 120)} [1] ค่ะ` : 'นี่คือคำตอบทั่วไปค่ะ';
      send(200, { choices: [{ message: { role: 'assistant', content: text } }], usage: { prompt_tokens: 50, completion_tokens: 10 } });
    });
  })
  .listen(port, '127.0.0.1', () => console.log('fake LLM on', port));
