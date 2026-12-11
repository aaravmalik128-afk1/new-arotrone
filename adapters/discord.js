// Discord adapter: the platform half only, like the Telegram one.
//
// Outbound is REST (send a message, a picture, a file). Inbound is the bot gateway: identify, keep the
// heartbeat, and hand each message to the shared channel answer path, so the session, the loop and the
// reply are Arow's own. Adapted from an MIT-licensed agent design; the copyright and permission text
// is kept in THIRD-PARTY-NOTICES.md.
import { registerAdapter, answer } from '../channel.js';
import { token, discordInbound } from '../discord.js';

const API = 'https://discord.com/api/v10';
const GATEWAY = 'wss://gateway.discord.gg/?v=10&encoding=json';

async function api(method, path, { body, form } = {}) {
  const tok = token();
  if (!tok) throw new Error('no Discord bot token is available to this process');
  const r = await fetch(API + path, {
    method,
    headers: { Authorization: 'Bot ' + tok, ...(form ? {} : { 'Content-Type': 'application/json' }) },
    body: form || (body ? JSON.stringify(body) : undefined),
    signal: AbortSignal.timeout(30000),
  });
  const text = await r.text().catch(() => '');
  if (!r.ok) throw new Error('discord ' + method + ' ' + path + ': ' + String(text || r.status).slice(0, 160));
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}

// Discord caps a message at 2000 characters; a longer reply is split on a boundary, never truncated.
export function splitMessage(text, limit = 1900) {
  const s = String(text ?? '');
  if (s.length <= limit) return s ? [s] : [];
  const out = [];
  let rest = s;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < limit * 0.5) cut = rest.lastIndexOf(' ', limit);
    if (cut < limit * 0.5) cut = limit;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, '');
  }
  if (rest) out.push(rest);
  return out;
}

export const discord = registerAdapter({
  id: 'discord',
  name: 'Discord',
  caps: { text: true, buttons: false, images: true, files: true, typing: true },
  live: () => !!token(),
  async sendText(chatId, text) {
    const sent = [];
    for (const part of splitMessage(text)) sent.push(await api('POST', '/channels/' + String(chatId) + '/messages', { body: { content: part } }));
    return sent;
  },
  async sendTyping(chatId) { return api('POST', '/channels/' + String(chatId) + '/typing'); },
  async sendImage(chatId, buf, caption = '') {
    const fd = new FormData();
    fd.append('payload_json', JSON.stringify({ content: String(caption).slice(0, 1900) }));
    fd.append('files[0]', new Blob([buf], { type: 'image/png' }), 'screenshot.png');
    return api('POST', '/channels/' + String(chatId) + '/messages', { form: fd });
  },
  async sendFile(chatId, buf, name) {
    const fd = new FormData();
    fd.append('payload_json', JSON.stringify({}));
    fd.append('files[0]', new Blob([buf]), name || 'file');
    return api('POST', '/channels/' + String(chatId) + '/messages', { form: fd });
  },
});

// The gateway. Returns a stop function; resolves once the socket is identified.
export function startDiscordGateway({ deps = {}, log = console.log, WebSocketImpl = globalThis.WebSocket } = {}) {
  const tok = token();
  if (!tok) throw new Error('the discord gateway needs a bot token');
  if (typeof WebSocketImpl !== 'function') throw new Error('this Node has no WebSocket, so the discord gateway cannot run');
  // GUILDS + MESSAGE_CONTENT: read message text in the servers the bot was invited to.
  const intents = (1 << 0) | (1 << 15);
  let selfId = '';
  let stopped = false;
  let ws = null;
  let heartbeat = null;

  const connect = () => {
    ws = new WebSocketImpl(GATEWAY);
    ws.addEventListener('message', (ev) => {
      let p;
      try { p = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
      if (p.op === 10) {
        const every = Math.max(5000, Number(p.d?.heartbeat_interval) || 41250);
        clearInterval(heartbeat);
        heartbeat = setInterval(() => { try { ws.send(JSON.stringify({ op: 1, d: null })); } catch {} }, every);
        ws.send(JSON.stringify({ op: 2, d: { token: tok, intents, properties: { os: 'linux', browser: 'arow', device: 'arow' } } }));
        return;
      }
      if (p.op === 7) { try { ws.close(); } catch {} return; } // reconnect requested
      if (p.t === 'READY') { selfId = String(p.d?.user?.id || ''); log('discord gateway ready as ' + (p.d?.user?.username || selfId)); return; }
      if (p.t === 'MESSAGE_CREATE') {
        const inbound = discordInbound(p, { selfId });
        if (inbound.error) return;
        answer(inbound, deps).catch((e) => log('discord answer failed: ' + String(e.message).slice(0, 140)));
      }
    });
    ws.addEventListener('close', () => {
      clearInterval(heartbeat);
      if (!stopped) setTimeout(() => { if (!stopped) { try { connect(); } catch (e) { log('discord reconnect failed: ' + String(e.message).slice(0, 120)); } } }, 3000);
    });
    ws.addEventListener('error', () => {});
  };
  connect();
  return () => { stopped = true; clearInterval(heartbeat); try { ws && ws.close(); } catch {} };
}

export default discord;
