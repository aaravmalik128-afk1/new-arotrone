// Where an unattended run reports when nobody has a chat open.
//
// A scheduled job fires at 3am with no Telegram window attached: bot.js and web.js only attach a
// listener while a conversation is live, so the run used to finish and tell nobody. This module
// answers "which chat does this hub report to" from configuration, never from a hardcoded id:
//
//   1. env HUB_HOME_PLATFORM / HUB_HOME_CHAT   (explicit override, wins)
//   2. hubmem/home_channel.json               (set_home_channel, survives restarts)
//   3. the hub's own Telegram admin chat      (OWNER_ID, which bot.js already treats as the admin chat)
//
// If none of those is usable the caller falls back to the last chat this owner was seen in.
import fs from 'node:fs';
import path from 'node:path';

const DATA = () => process.env.HUB_DATA || '/home/container/data';
const FILE = () => path.join(DATA(), 'hubmem', 'home_channel.json');
const LAST = () => path.join(DATA(), 'hubmem', 'last_chat.json');

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
function writeJson(f, obj) {
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f + '.tmp', JSON.stringify(obj, null, 2));
    fs.renameSync(f + '.tmp', f);
    return true;
  } catch (e) { console.log('home channel save err', String(e.message).slice(0, 120)); return false; }
}

export const PLATFORMS = ['telegram'];

// The configured home channel, or null. `source` says where it came from, so a status line can
// show the truth instead of guessing.
export function getHomeChannel() {
  const cfg = readJson(FILE()) || {};
  const envPlatform = String(process.env.HUB_HOME_PLATFORM || '').trim();
  const envChat = String(process.env.HUB_HOME_CHAT || '').trim();
  if (envChat) return { platform: envPlatform || cfg.platform || 'telegram', chat_id: envChat, source: 'env' };
  if (cfg.chat_id) return { platform: cfg.platform || 'telegram', chat_id: String(cfg.chat_id), source: 'config' };
  const owner = String(process.env.OWNER_ID || '').trim();
  if (owner && !envPlatform) return { platform: 'telegram', chat_id: owner, source: 'hub admin chat' };
  return null;
}

export function setHomeChannel({ platform = 'telegram', chatId } = {}) {
  const id = String(chatId || '').trim();
  if (!id) return { error: 'chatId is required' };
  if (!PLATFORMS.includes(platform)) return { error: 'platform must be one of ' + PLATFORMS.join(', ') };
  if (!/^-?\d{3,}$/.test(id)) return { error: 'chatId must be a numeric chat id' };
  if (!writeJson(FILE(), { platform, chat_id: id, updated_at: new Date().toISOString() })) return { error: 'could not write the home channel config' };
  return { ok: true, platform, chat_id: id };
}

// Remember the last chat a person actually talked in, so an unattended run still has a way back.
export function noteActiveChat(owner, platform, chatId) {
  if (!owner || !chatId || !PLATFORMS.includes(platform)) return false;
  const all = readJson(LAST()) || {};
  all[String(owner)] = { platform, chat_id: String(chatId), at: new Date().toISOString() };
  return writeJson(LAST(), all);
}

export function lastActiveChat(owner) {
  const all = readJson(LAST()) || {};
  const hit = all[String(owner || 'admin')];
  return hit && hit.chat_id ? { platform: hit.platform || 'telegram', chat_id: String(hit.chat_id) } : null;
}

// ---- senders, one per platform ----
// Adding a platform means adding one entry here; the scheduler never learns the wire format.
const tgToken = () => {
  const k = globalThis.__HUBKEYS && globalThis.__HUBKEYS.tg;
  if (k) return String(k).trim();
  try { return fs.readFileSync(process.env.TG_TOKEN_FILE || '', 'utf8').trim(); } catch { return ''; }
};

export const SENDERS = {
  telegram: async (chatId, text) => {
    const tok = tgToken();
    if (!tok) throw new Error('telegram token is not available to this process');
    const r = await fetch('https://api.telegram.org/bot' + tok + '/sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: String(text).slice(0, 4000), disable_web_page_preview: true }),
      signal: AbortSignal.timeout(30000),
    });
    const j = await r.json().catch(() => ({}));
    if (!j.ok) throw new Error('telegram said ' + String(j.description || r.status).slice(0, 120));
    return true;
  },
};

// Deliver to the home channel. Returns {delivered, via} or {delivered:false, reason} - never throws
// for a configuration gap, so the scheduler can record why it failed.
export async function sendHome(text, opts = {}) {
  const target = getHomeChannel() || (opts.fallback && opts.fallback.chat_id ? { platform: opts.fallback.platform || 'telegram', chat_id: String(opts.fallback.chat_id), source: 'last active chat' } : null);
  if (!target) return { delivered: false, reason: 'no home channel is configured and no last active chat is on record' };
  const sender = SENDERS[target.platform];
  if (!sender) return { delivered: false, reason: 'no sender for platform ' + target.platform };
  try {
    await sender(target.chat_id, text);
    return { delivered: true, via: target.platform + ' via ' + target.source, chat_id: target.chat_id };
  } catch (e) {
    return { delivered: false, reason: String(e.message || 'send failed').slice(0, 140), chat_id: target.chat_id };
  }
}

export function homeChannelStatus() {
  const h = getHomeChannel();
  return h ? { ...h, last_active: lastActiveChat('admin') } : { configured: false, last_active: lastActiveChat('admin') };
}
