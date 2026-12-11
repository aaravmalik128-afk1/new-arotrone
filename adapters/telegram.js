// Telegram adapter: the platform half only. Sending, typing, pictures and files over the Bot API.
// The session, the loop and the reply live in channel.js, so a second platform needs none of this.
import fs from 'node:fs';
import { registerAdapter } from '../channel.js';

const token = () => {
  const k = globalThis.__HUBKEYS && globalThis.__HUBKEYS.tg;
  if (k) return String(k).trim();
  try { return fs.readFileSync(process.env.TG_TOKEN_FILE || '', 'utf8').trim(); } catch { return ''; }
};

async function api(method, body, timeout = 65000) {
  const tok = token();
  if (!tok) throw new Error('telegram token is not available to this process');
  const r = await fetch('https://api.telegram.org/bot' + tok + '/' + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error('telegram ' + method + ': ' + String(j.description || r.status).slice(0, 140));
  return j.result;
}

export const telegram = registerAdapter({
  id: 'telegram',
  name: 'Telegram',
  caps: { text: true, buttons: true, images: true, files: true, typing: true },
  live: () => !!token(),
  async sendText(chatId, text, opts = {}) {
    const extra = {};
    if (opts.keyboard) extra.reply_markup = opts.keyboard;
    return api('sendMessage', { chat_id: chatId, text: String(text).slice(0, 4000), disable_web_page_preview: true, ...extra });
  },
  async sendTyping(chatId) { return api('sendChatAction', { chat_id: chatId, action: 'typing' }, 15000); },
  async sendImage(chatId, buf, caption = '') {
    const fd = new FormData();
    fd.append('chat_id', String(chatId));
    fd.append('caption', String(caption).slice(0, 900));
    fd.append('document', new Blob([buf], { type: 'image/png' }), 'screenshot.png');
    const tok = token();
    if (!tok) throw new Error('telegram token is not available to this process');
    const j = await fetch('https://api.telegram.org/bot' + tok + '/sendDocument', { method: 'POST', body: fd, signal: AbortSignal.timeout(30000) }).then((r) => r.json()).catch(() => ({}));
    if (!j.ok) throw new Error('telegram sendDocument: ' + String(j.description || 'failed').slice(0, 140));
    return j.result;
  },
  async sendFile(chatId, buf, name) {
    const fd = new FormData();
    fd.append('chat_id', String(chatId));
    fd.append('document', new Blob([buf]), name);
    const tok = token();
    if (!tok) throw new Error('telegram token is not available to this process');
    const j = await fetch('https://api.telegram.org/bot' + tok + '/sendDocument', { method: 'POST', body: fd, signal: AbortSignal.timeout(60000) }).then((r) => r.json()).catch(() => ({}));
    if (!j.ok) throw new Error('telegram sendDocument: ' + String(j.description || 'failed').slice(0, 140));
    return j.result;
  },
});

export default telegram;
