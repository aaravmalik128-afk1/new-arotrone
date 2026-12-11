// Generic HTTP channel: any messenger that can POST JSON can talk to Arow.
//
// This is the second platform the adapter contract is proven against. A bridge for Slack, Discord,
// WhatsApp, a CLI on another machine or a web form all work the same way: POST {text, chat_id,
// user_id?, name?} with the shared secret and get the reply back in the response. Nothing about the
// agent changes; only this file knows the wire.
import http from 'node:http';
import { registerAdapter, normalizeInbound, answer } from '../channel.js';

const MAX_BODY = 64 * 1024;

export function createHttpAdapter({ token, path = '/channel/hook' } = {}) {
  return registerAdapter({
    id: 'http',
    name: 'HTTP webhook',
    caps: { text: true, buttons: false, images: false, files: false, typing: false },
    live: () => !!token,
    // Replies are returned in the HTTP response, so there is nowhere to push an async line.
    // The synchronous answer still carries the full reply, which is what a bridge needs.
    async sendText(chatId, text) { return { queued: false, chat_id: String(chatId), text: String(text) }; },
    path,
  });
}

// Start the listener. `deps` is the same set channel.answer needs.
export function startHttpAdapter({ port = 0, host = '127.0.0.1', token, path = '/channel/hook', deps = {}, log = console.log } = {}) {
  if (!token) throw new Error('the http channel needs a token; set HUB_HTTP_TOKEN');
  const adapter = createHttpAdapter({ token, path });
  const server = http.createServer((req, res) => {
    const send = (code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b) }); res.end(b); };
    if (req.method === 'GET' && req.url === path + '/health') return send(200, { ok: true, channel: 'http' });
    if (req.method !== 'POST' || req.url !== path) return send(404, { error: 'not found' });
    const given = String(req.headers['x-hub-token'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
    if (given !== token) return send(401, { error: 'bad token' });
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { req.destroy(); } else chunks.push(c); });
    req.on('end', async () => {
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return send(400, { error: 'body must be JSON' }); }
      const inbound = normalizeInbound({ platform: 'http', ...body });
      if (inbound.error) return send(400, { error: inbound.error });
      // Belt and braces: a request with no real sender id is refused here too, so nothing downstream
      // can compare an empty id against an empty owner id.
      if (!inbound.user || !String(inbound.user.id || '').trim()) return send(400, { error: 'no user id' });
      try {
        const out = await answer(inbound, deps);
        return send(out.error ? 500 : 200, out);
      } catch (e) { return send(500, { error: String(e.message || 'failed').slice(0, 300) }); }
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      log('http channel listening on ' + host + ':' + addr.port + path);
      resolve({ server, adapter, port: addr.port, path, url: 'http://' + host + ':' + addr.port + path });
    });
  });
}

export default createHttpAdapter;
