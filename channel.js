// Chat channels: one contract, many platforms, Arow's own session and dispatch behind all of them.
//
// Telegram was the only channel, and its delivery logic lived inside the bot's update loop. A
// platform adapter now owns only the platform: how to send text, buttons, a picture or a file, and
// how to receive a message. Everything else - the session per person, the agent loop, progress
// lines, the reply, a clarify question - is shared. Adding a platform is writing one adapter.
// Adapted from an MIT-licensed agent design; the copyright and permission text is kept in
// THIRD-PARTY-NOTICES.md.

export const CAPS = { text: true, buttons: false, images: false, files: false, typing: false };

const registry = new Map();

export function registerAdapter(a = {}) {
  const id = String(a.id || '').trim();
  if (!id) throw new Error('adapter needs an id');
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) throw new Error('adapter id must be a simple slug: ' + id);
  if (typeof a.sendText !== 'function') throw new Error('adapter ' + id + ' needs sendText(chatId, text)');
  const profile = { ...a, id, name: a.name || id, caps: { ...CAPS, ...(a.caps || {}) } };
  registry.set(id, profile);
  return profile;
}

export const getAdapter = (id) => registry.get(String(id || '').trim()) || null;
export const listAdapters = () => [...registry.values()];
export const adaptersWith = (cap) => listAdapters().filter((a) => a.caps[cap]);

// One inbound message from any platform, in the same shape.
// Role for one inbound sender. Admin only when the hub has an owner id AND this sender is exactly it;
// an unset owner id never matches anybody, so a blank id cannot become the admin.
export function roleFor(userId, ownerId) {
  const u = String(userId == null ? '' : userId).trim();
  const o = String(ownerId == null ? '' : ownerId).trim();
  return (u && o && u === o) ? 'admin' : 'user';
}

export function normalizeInbound(raw = {}) {
  const platform = String(raw.platform || '').trim();
  const chatId = raw.chat_id ?? raw.chatId ?? raw.chat?.id;
  const userId = raw.user_id ?? raw.userId ?? raw.user?.id ?? chatId;
  const text = String(raw.text ?? raw.message ?? '').trim();
  if (!platform) return { error: 'no platform' };
  if (chatId == null || chatId === '') return { error: 'no chat id' };
  // An empty id used to fall through to the owner comparison and match an unset OWNER_ID, which
  // handed out an admin session. A message must carry a real sender id; there is no default.
  if (userId == null || String(userId).trim() === '') return { error: 'no user id' };
  if (!text) return { error: 'empty message' };
  return {
    platform,
    chat: { id: String(chatId) },
    user: { id: String(userId), name: raw.name || raw.user?.name || null, role: raw.role || null },
    text,
    raw,
  };
}

// The shared answer path. `deps` carries the pieces the hub already has, so this module owns no
// copy of the agent: sessionFor, converse, takeClarify, clarifyKeyboard.
export async function answer(inbound, deps = {}) {
  const { sessionFor, converse, takeClarify = () => null, clarifyKeyboard = () => null, log = () => {} } = deps;
  if (typeof sessionFor !== 'function' || typeof converse !== 'function') return { error: 'channel is not wired to the agent' };
  const adapter = getAdapter(inbound.platform);
  if (!adapter) return { error: 'no adapter for ' + inbound.platform };
  const session = sessionFor(inbound);
  if (!session) return { error: 'no session' };
  const chatId = inbound.chat.id;
  // Progress and the finish line go back out over this adapter, exactly as they do in Telegram.
  const listener = (t) => { Promise.resolve(adapter.sendText(chatId, String(t))).catch((e) => log('send failed: ' + String(e.message).slice(0, 120))); };
  session.listeners = session.listeners || [];
  session.listeners.push(listener);
  let out;
  try {
    const res = await converse(session, inbound.text, { channel: inbound.platform });
    const reply = String(res?.reply ?? '').slice(0, 3900);
    if (reply) await adapter.sendText(chatId, reply);
    out = { reply, providers: res?.providers || [], toolCalls: res?.toolCalls || 0 };
  } catch (e) {
    const msg = 'Error: ' + String(e.message || 'failed').slice(0, 300);
    try { await adapter.sendText(chatId, msg); } catch {}
    out = { error: msg };
  } finally {
    session.listeners = session.listeners.filter((f) => f !== listener);
  }
  // A clarify question becomes buttons where the platform has them.
  const pending = takeClarify(session);
  if (pending) {
    const kb = adapter.caps.buttons ? clarifyKeyboard(pending) : null;
    try {
      // an adapter may own the keyboard send, or take it as an option on sendText
      if (kb && typeof adapter.sendKeyboard === 'function') await adapter.sendKeyboard(chatId, pending.question, kb);
      else await adapter.sendText(chatId, pending.question, kb ? { keyboard: kb } : {});
    } catch (e) { log('clarify send failed: ' + String(e.message).slice(0, 120)); }
    out.clarify = { question: pending.question, options: pending.options || [] };
  }
  return out;
}

// What this hub can talk over right now, for status output and for the agent's own answers.
export function channelStatus() {
  return listAdapters().map((a) => ({ id: a.id, name: a.name, caps: a.caps, live: typeof a.live === 'function' ? !!a.live() : true }));
}
