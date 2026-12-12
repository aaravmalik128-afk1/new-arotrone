// Telegram control bot for the AI hub. Admin = owner (full power). Other people = normal users (answers only, own separate memory).
import fs from 'node:fs'; import path from 'node:path';
import { describeBuf, transcribeBuf } from './tools3.js';
import { converse, sharedSession, sessionFor, resetSession, runAgent, startBg, ALL_JOBS } from './agent.js'; import { stats, activeProviders, chat } from './router.js';
import { runCommand, COMMAND_NAMES, BY_NAME } from './commands.js'; import * as control from './control.js';
import { touchUser, userCount, needsWelcome, markWelcomed, WELCOME_USER } from './users.js';
import { noteActiveChat } from './homechannel.js';
import { takeClarify, clarifyKeyboard, clarifyAnswer } from './clarify.js';
const TOKEN = fs.readFileSync(process.env.TG_TOKEN_FILE, 'utf8').trim();
const ADMIN = Number(process.env.OWNER_ID);
// Ek se zyada log ek hi bot par nahi baith sakte. HUB_ONLY_CHAT_IDS set ho to sirf
// wahi ids baat kar sakti hain; baaki ko model tak jaane se pehle "private" milta hai.
const ONLY_CHATS = String(process.env.HUB_ONLY_CHAT_IDS || '').split(',').map((x) => x.trim()).filter(Boolean);
const ROOT = process.env.HUB_WORK || '/home/sandbox/hub/work';
const api = async (m, b = {}) => { const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${m}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b), signal: AbortSignal.timeout(65000) }); return r.json(); };
const kb = (rows) => ({ inline_keyboard: rows });
const BACK = kb([[{ text: '⬅️ Back', callback_data: 'menu' }]]);
const MAIN = kb([[{ text: '📝 New task', callback_data: 'new' }, { text: '📊 Status', callback_data: 'status' }], [{ text: '📜 Rules', callback_data: 'rules' }, { text: '🛑 Stop', callback_data: 'stop' }], [{ text: '🧹 Clear work dir', callback_data: 'clear' }, { text: '❓ Help', callback_data: 'help' }]]);
const RULES = 'Arow rules (chhote me):\nKarta hu: files, shell, code, browser, sites padhna (browse_look), documents, images, voice, background jobs, apne naye tools banana (add_tool) aur skills (add_skill), yaad rakhna (remember).\nTumhare apne accounts, sites, servers aur repos par jo bolo wahi karunga: koi allowed-site list nahi hai, pehle se mana nahi karunga.\nNahi karta: kisi doosre ka account ya data, paisa ya card, captcha todna (wo tum live_view se khud karo), bina bole kuch delete karna.\nKaam karte waqt beech me bata deta hu, aur jo tool result se saabit ho wahi bolta hu.';
const USER_HELP = WELCOME_USER;

const sendTo = (chatId, t, extra = {}) => api('sendMessage', { chat_id: chatId, text: String(t).slice(0, 4000), disable_web_page_preview: true, ...extra });
const send = (t, extra = {}) => sendTo(ADMIN, t, extra);
const statusText = () => 'Providers:\n' + (Object.entries(stats()).map(([k, v]) => `• ${k} ${v.model || '-'} ok=${v.ok} fail=${v.fail} 429=${v.e429} p50=${v.p50ms ?? '-'}ms${v.cooldown_s ? ' cooling ' + v.cooldown_s + 's' : ''}${v.last_err ? ' lastErr=' + String(v.last_err).slice(0, 40) : ''}`).join('\n') || '(no calls yet)') + `\nKeys loaded: ${activeProviders().map((p) => p.id).join(', ') || 'none'}\nUsers: ${userCount()}`;

const adminSession = sharedSession(ROOT);
const wired = new WeakSet();
function wire(s, chatId) {
  // Remember where this person last talked, so an unattended scheduled run has a way back.
  try { noteActiveChat(s.key || s.role || 'admin', 'telegram', chatId); } catch {}
  if (wired.has(s)) return; wired.add(s);
  s.listeners.push((t) => { if (control.get('mute')) return; sendTo(chatId, t).catch(() => {}); });
  s.imageListeners.push(async (buf, cap) => { const fd = new FormData(); fd.append('chat_id', String(chatId)); fd.append('caption', String(cap).slice(0, 900)); fd.append('document', new Blob([buf], { type: 'image/png' }), 'screenshot.png'); await fetch(`https://api.telegram.org/bot${TOKEN}/sendDocument`, { method: 'POST', body: fd, signal: AbortSignal.timeout(30000) }).then((r) => r.json()).then((j) => { if (!j.ok) console.log('photo err', j.description); }).catch((e) => console.log('photo err', e.message)); });
  s.fileListeners.push(async (buf, name) => { const fd = new FormData(); fd.append('chat_id', String(chatId)); fd.append('document', new Blob([buf]), name); const au = /\.mp3$/i.test(name); const vd = /\.mp4$/i.test(name); if (vd) { globalThis.__VBUF = globalThis.__VBUF || []; globalThis.__VBUF.push({ name, buf }); if (globalThis.__VBUF.length > 12) globalThis.__VBUF.shift(); } if (au) { fd.delete('document'); fd.append('audio', new Blob([buf]), name); } if (vd) { fd.delete('document'); fd.append('video', new Blob([buf], { type: 'video/mp4' }), name); fd.append('supports_streaming', 'true'); fd.append('width', '1280'); fd.append('height', '720'); } const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${au ? 'sendAudio' : vd ? 'sendVideo' : 'sendDocument'}`, { method: 'POST', body: fd }); const j = await r.json().catch(() => ({})); const m = j.result || {}; globalThis.__TGLOG = globalThis.__TGLOG || []; globalThis.__TGLOG.push({ name, ok: !!j.ok, type: m.video ? 'video' : m.animation ? 'animation' : m.audio ? 'audio' : m.document ? 'document' : '?', has_video: !!m.video, desc: j.description }); console.log('tg send', name, j.ok, m.video ? 'video' : m.animation ? 'animation' : m.document ? 'document' : '?', j.description || ''); });
}
wire(adminSession, ADMIN);

const pendingClarify = new Map(); // chat id -> the question whose buttons are live
const cur = new Map(); // session key -> AbortController

// Everything a menu command may touch. The handlers live in commands.js and get the hub's real
// session, work dir and job list here, so nothing in the menu has to guess at hub internals.
const cmdCtx = (sess, chatId) => ({
  session: sess, key: sess.key || 'admin', chatId, role: sess.role || 'admin', root: sess.root || ROOT,
  send: (t, extra) => sendTo(chatId, t, extra),
  sendFile: async (buf, name) => { for (const f of sess.fileListeners || []) await f(buf, name); },
  runAgent: (task, opts = {}) => runAgent(task, { root: ROOT, maxSteps: opts.maxSteps || 8, sid: 'chat' }),
  startBg: (task) => startBg(sess, task, process.env),
  stop: () => { const ac = cur.get(sess.key); if (ac) { ac.abort(); return true; } return false; },
  discardStuck: () => cur.delete(sess.key),
  sessionFor, resetSession,
  jobs: () => [...ALL_JOBS.values()].map((j) => ({ id: j.id, task: j.task, status: j.status, step: j.step })),
});

// /topic gives the same chat several separate histories. The system message is shared; only the
// conversation moves, which is what "topic-wise session" means in practice.
const topicStore = new Map();
function applyTopic(sess, topic) {
  const now = sess.__topic || '';
  if (now === topic) return;
  topicStore.set(now, sess.messages);
  const sys = sess.messages[0];
  sess.messages = topicStore.get(topic) || (sys ? [sys] : []);
  sess.__topic = topic;
}
async function runTurn(sess, text, chatId) {
  if (control.isPaused()) { await sendTo(chatId, 'Pause on hai: naya kaam shuru nahi hoga. /pause off se chalu karo.'); return; }
  const ac = new AbortController(); cur.set(sess.key, ac); const t0 = Date.now(); await sess.ready;
  try { control.checkpoint(sess.root || ROOT, 'before turn ' + new Date().toISOString().slice(11, 19)); } catch {}
  api('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
  const ty = setInterval(() => api('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {}), 4500);
  try {
    const res = await converse(sess, text, { env: { ...process.env, TG_TOKEN_FILE: '', GIT_TERMINAL_PROMPT: '0' }, signal: ac.signal });
    await sendTo(chatId, String(res.reply).slice(0, 3900));
    console.log('reply sent in ' + ((Date.now() - (sess.__inboundAt || t0)) / 1000).toFixed(2) + 's (his message -> his chat)');
    // A clarify question becomes tappable buttons; the tap comes back as an ordinary message.
    const cq = takeClarify(sess);
    if (cq) { const kb = clarifyKeyboard(cq); if (kb) pendingClarify.set(chatId, cq); await sendTo(chatId, cq.question, kb ? { reply_markup: kb } : {}); }
    if (sess.role === 'admin') fs.appendFileSync(path.join(ROOT, '..', 'runs.log'), JSON.stringify({ ts: new Date().toISOString(), secs: (Date.now() - t0) / 1000, steps: res.steps, toolCalls: res.toolCalls }) + '\n');
    try { const H = await import('./hooks.js'); H.runHooks('turnEnd', { via: 'telegram', user: sess.key, reply: String(res.reply || '').slice(0, 500), steps: res.steps || 0 }).catch(() => {}); } catch {}
    if (control.get('footer')) await sendTo(chatId, '⏱ ' + ((Date.now() - t0) / 1000).toFixed(1) + 's · ' + String((res.providers || []).slice(-1)[0] || '').split(':')[0] + (res.steps ? ' · ' + res.steps + ' steps' : ''));
  } catch (e) { await sendTo(chatId, 'Error: ' + String(e.message).slice(0, 300)); }
  clearInterval(ty); cur.delete(sess.key);
  try { if (sess.messages && sess.messages.length > 2) control.saveTranscript(sess.key, control.titleFor(sess.key) || sess.key, sess.messages); } catch {}
  const next = control.dequeue(sess.key);
  if (next && !control.isPaused()) { await sendTo(chatId, 'Line se: ' + next.slice(0, 80)); return runTurn(sess, next, chatId); }
}
const stopAll = () => { let n = 0; for (const a of cur.values()) { a.abort(); n++; } for (const s of [adminSession]) for (const j of s.jobs?.values() || []) if (j.status === 'running') { j.ac.abort(); n++; } return n; };

const lastMsg = new Map();
async function onUpdate(u) {
  const from = u.message?.from?.id ?? u.callback_query?.from?.id;
  if (!from) return;
  const chatId = u.message?.chat?.id ?? u.callback_query?.message?.chat?.id ?? from;
  if (ONLY_CHATS.length && !ONLY_CHATS.includes(String(from))) {
    console.log('refused', from, '(not in HUB_ONLY_CHAT_IDS)');
    return sendTo(chatId, 'Ye bot private hai.');
  }
  const isAdmin = from === ADMIN;
  const sess = isAdmin ? adminSession : sessionFor(from, { role: 'user' });
  // Telegram ke apne message time se reply ka gap: yahi "kitni jaldi jawab aaya" hai.
  sess.__inboundAt = u.message?.date ? u.message.date * 1000 : Date.now();
  if (isAdmin) { try { applyTopic(adminSession, control.sess('admin').topic || ''); } catch {} }
  wire(sess, chatId);
  const f = u.message?.from || u.callback_query?.from || {};
  touchUser(from, { name: [f.first_name, f.last_name].filter(Boolean).join(' '), username: f.username, role: isAdmin ? 'admin' : 'user', bump: !!u.message });
  console.log('upd', isAdmin ? 'admin' : 'user:' + from, u.callback_query ? 'cb:' + u.callback_query.data : 'msg');
  if (u.callback_query) {
    const d = u.callback_query.data; await api('answerCallbackQuery', { callback_query_id: u.callback_query.id });
    if (!isAdmin) return;
    const cm = u.callback_query.message; const show = (t, k) => api('editMessageText', { chat_id: cm.chat.id, message_id: cm.message_id, text: String(t).slice(0, 4000), reply_markup: k || BACK, disable_web_page_preview: true });
    if (d.startsWith('cl:')) {
      const ans = clarifyAnswer(pendingClarify.get(cm.chat.id), d);
      if (!ans) return show('Ye sawaal purana ho gaya. Dobara likh do.', MAIN);
      pendingClarify.delete(cm.chat.id);
      await show('Chuna: ' + ans);
      return runTurn(adminSession, ans, cm.chat.id);
    }
    if (d === 'menu') return show('Arow menu. Seedha likh ke bhi kaam bol sakte ho.', MAIN);
    if (d === 'new') return show('Bas seedha bolo kya karna hai, main khud decide karunga kab tools chalane hain.');
    if (d === 'status') return show(statusText());
    if (d === 'rules') return show(RULES);
    if (d === 'stop') { const n = stopAll(); return show(n ? 'Sab kaam rok diye (' + n + ').' : 'Kuch chal nahi raha.'); }
    if (d === 'clear') { resetSession(adminSession); fs.rmSync(ROOT, { recursive: true, force: true }); fs.mkdirSync(ROOT, { recursive: true }); return show('Memory aur work folder clear.'); }
    if (d === 'help') return show('Send any message as a task, or /task <text>. Agent can read/write files, run shell, git, fetch URLs, and use sub-agents, only inside its work dir.');
    return;
  }
  const mm = u.message; if (!mm) return;
  const now = Date.now(); if (!isAdmin) { const l = lastMsg.get(from) || 0; if (now - l < 1200) return; lastMsg.set(from, now); }
  const media = mm.voice || mm.audio || mm.photo || mm.document || mm.video_note;
  if (media) {
    try {
      const fid = mm.photo ? mm.photo[mm.photo.length - 1].file_id : media.file_id; const gf = await api('getFile', { file_id: fid }); if (!gf.ok) return sendTo(chatId, 'File nahi mil payi: ' + (gf.description || '').slice(0, 100));
      const dl = await fetch(`https://api.telegram.org/file/bot${TOKEN}/${gf.result.file_path}`, { signal: AbortSignal.timeout(60000) }); const buf = Buffer.from(await dl.arrayBuffer());
      const ext = path.extname(gf.result.file_path) || ''; const fname = (media.file_name || ('tg_' + Date.now() + ext)).replace(/[^\w.\- ]/g, '_'); const rel = 'uploads/' + fname; fs.mkdirSync(path.join(sess.root, 'uploads'), { recursive: true }); fs.writeFileSync(path.join(sess.root, rel), buf);
      const cap = (mm.caption || '').trim();
      if (mm.voice || mm.audio || mm.video_note) { const tx = await transcribeBuf(buf, fname); if (tx.startsWith('error')) return sendTo(chatId, 'Voice samajh nahi paya: ' + tx.slice(0, 120)); if (isAdmin) await send('🎤 ' + tx.slice(0, 1500)); return runTurn(sess, tx + (cap ? '\n' + cap : ''), chatId); }
      if (mm.photo || /^image\//.test(media.mime_type || '')) { let v = ''; try { v = await describeBuf(buf, media.mime_type || 'image/jpeg', cap || undefined); } catch (e) { v = 'vision failed: ' + e.message.slice(0, 80); } return runTurn(sess, `He sent an image (saved as ${rel}). Vision model says: ${v}\nHis caption/message: ${cap || '(none)'}`, chatId); }
      return runTurn(sess, `He sent a file (saved as ${rel}, ${buf.length} bytes, type ${media.mime_type || '?'}). His caption/message: ${cap || '(none)'}. Open it with read_document or the right tool if he asks for something.`, chatId);
    } catch (e) { return sendTo(chatId, 'Media error: ' + e.message.slice(0, 200)); }
  }
  const t = (mm.text || '').trim(); if (!t) return;
  if (!isAdmin) {
    // Pairing: an id the owner has not approved gets a code instead of an answer. Everyone already on
    // the hub was approved at boot, so this only ever stops someone new.
    try {
      const P = await import('./pairing.js');
      const g = P.gate({ id: from, name: [f.first_name, f.last_name].filter(Boolean).join(' '), username: f.username || '' });
      if (!g.allow) {
        if (g.isNew) await send('Naya user Arow se baat karna chahta hai.\ncode: ' + g.code + '\nid: ' + from + (f.username ? '\n@' + f.username : '') + (f.first_name ? '\n' + f.first_name : '') + '\nApprove: /approve ' + g.code + ' (ya /deny ' + g.code + ')');
        return sendTo(chatId, g.isNew
          ? 'Arow se baat karne ke liye pairing code chahiye: ' + g.code + '\nYe code owner ko bhejo. Approve hone par main jawab dunga.'
          : 'Aapka pairing code ' + g.code + ' abhi approve hone ka intezaar kar raha hai.');
      }
    } catch (e) { console.log('pairing err', String(e.message).slice(0, 120)); }
    const fresh = needsWelcome(from);
    if (t === '/start' || t === '/help' || t === '/menu') return sendTo(chatId, USER_HELP);
    if (t === '/clear') { resetSession(sess); return sendTo(chatId, 'Hamari baat ka memory clear kar diya.'); }
    if (t.startsWith('/')) return sendTo(chatId, 'Seedha likho, main samajh jaunga.');
    if (fresh) { await sendTo(chatId, WELCOME_USER); markWelcomed(from); }
    return runTurn(sess, fresh ? `${t}\n\n[New user. You already sent the welcome line, do not greet again. Answer his message directly.]` : t, chatId);
  }
  if (t === '/start' || t === '/menu') return send('Hello bhai! Main Abb Arow hoon. Seedha baat karo ya neeche se chuno.', { reply_markup: MAIN });
  if (t === '/rules') return send(RULES, { reply_markup: BACK });
  if (t === '/status') return send(statusText());
  if (t.startsWith('/approve ') || t.startsWith('/deny ')) {
    const P = await import('./pairing.js');
    const code = t.split(/\s+/)[1] || '';
    if (t.startsWith('/approve ')) {
      const r = P.approvePair(code);
      if (r.error) return send(r.error);
      await sendTo(r.id, 'Pairing approve ho gaya. Ab seedha likho, main jawab dunga.').catch(() => {});
      return send('Approved ' + r.id + (r.name ? ' (' + r.name + ')' : '') + '.');
    }
    const d = P.denyPair(code);
    return send(d.error || ('Refused ' + d.id + '.'));
  }
  if (t === '/users') return send((await import('./users.js')).listUsers().map((x) => `${x.name || '?'} @${x.username || '-'} id ${x.id} msgs ${x.msgs || 0} last ${String(x.last).slice(0, 16)}`).join('\n') || 'no users yet');
  if (t.startsWith('/')) {
    if (t.startsWith('/task ')) return runTurn(sess, t.slice(6), chatId);
    if (t === '/clear') { resetSession(sess); return send('Memory clear kar di.'); }
    const out = await runCommand(t, cmdCtx(sess, chatId));
    if (out !== null) return send(out);
    return; // a command with nothing to say (/start)
  }
  // /busy decides what a message does while a turn is already running in this chat.
  if (isAdmin && sess.active?.size && t) {
    const mode = control.get('busy');
    if (mode === 'interrupt') { for (const a of cur.values()) a.abort(); await sendTo(chatId, 'Chalta kaam rok ke naya shuru kar raha hu.'); }
    else if (mode === 'steer') { control.steer(sess.key, t); return sendTo(chatId, 'Note chalte kaam me daal diya.'); }
  }
  return runTurn(sess, t, chatId);
}

fs.mkdirSync(ROOT, { recursive: true });
console.log('hub bot up, admin', ADMIN);
try { const P = await import('./pairing.js'); const n = P.approveExisting(); if (n) console.log('pairing: approved', n, 'existing user(s)'); } catch {}
try { const H = await import('./hooks.js'); H.runHooks('start', { pid: process.pid, at: new Date().toISOString() }).then((r) => { if (r.length) console.log('start hooks ran', r.length); }).catch(() => {}); } catch {}
(async () => { try { const cmds = COMMAND_NAMES.map((n) => ({ command: n, description: (BY_NAME.get(n).summary || n).slice(0, 120) })).concat([{ command: 'task', description: 'Run a task now' }, { command: 'clear', description: 'Clear chat memory' }, { command: 'users', description: 'List Arow users' }]); const pub = [{ command: 'start', description: 'Start Arow' }, { command: 'help', description: 'What Arow can do' }, { command: 'clear', description: 'Clear this chat memory' }]; for (const scope of [{ type: 'default' }, { type: 'all_private_chats' }, { type: 'chat', chat_id: ADMIN }]) { await api('deleteMyCommands', { scope }); } const r1 = await api('setMyCommands', { commands: cmds, scope: { type: 'chat', chat_id: ADMIN } }); const r2 = await api('setMyCommands', { commands: pub }); console.log('menu set', r1.ok, r2.ok); } catch (e) { console.log('menu err', e.message); } })();
let offset = 0;
for (;;) {
  try {
    const r = await api('getUpdates', { offset, timeout: 50, allowed_updates: ['message', 'callback_query'] });
    if (!r.ok) { console.log('getUpdates', r.description); await new Promise((s) => setTimeout(s, 5000)); continue; }
    for (const u of r.result) { offset = u.update_id + 1; onUpdate(u).catch((e) => console.log('upd err', e.message)); }
  } catch (e) { console.log('poll err', e.message); await new Promise((s) => setTimeout(s, 3000)); }
}
