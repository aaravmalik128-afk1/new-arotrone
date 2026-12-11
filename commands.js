// Arow's Telegram menu: 55 slash commands, each one doing the thing it says.
//
// The menu is deliberately thin: every handler works on state the hub already keeps (sessions, jobs,
// schedules, skills, memory, the kanban board, the work dir) and every setting it changes is read back
// by the agent loop, so /fast or /goal actually changes the next turn instead of only printing a line.
// Five commands from the source list are out of scope by that list's own rule (they were the other
// project's install commands); they answer with what Arow does instead rather than pretending.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import * as C from './control.js';
import { chat, stats, activeProviders, setModel } from './router.js';
import { getHomeChannel, setHomeChannel, homeChannelStatus } from './homechannel.js';
import { listAdapters, channelStatus } from './channel.js';
import { listCards } from './kanban.js';
import { listSkills, createSkill, index as skillIndex } from './skills.js';
import { createSchedule, listSchedules, removeSchedule, describe as describeSchedule } from './scheduler.js';
import { add as memAdd, remove as memRemove, renderBlock } from './memory.js';

const sh = (cmd, cwd) => new Promise((res) => execFile('sh', ['-c', cmd], { cwd, timeout: 60000, maxBuffer: 4 * 1024 * 1024 }, (e, out, err) => res({ ok: !e, out: String(out || ''), err: String(err || e?.message || '') })));
const cut = (s, n = 1500) => { const t = String(s || '').trim(); return t.length > n ? t.slice(0, n) + ' …' : t; };
const num = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n));
const turns = (s) => (s.messages || []).filter((m) => m.role === 'user').length;
const ask = async (ctx, system, user, opts = {}) => {
  const fn = ctx.chatFn || chat;
  const r = await fn([{ role: 'system', content: system }, { role: 'user', content: user }], { role: 'chat', timeoutMs: opts.timeoutMs || 45000, ...opts });
  return String(r?.message?.content || '').trim();
};


// A model reply is only usable if it is the thing that was asked for. A refusal, an apology, an error
// line, a stub or a reply that is too short is not a skill, a plan or a digest; writing one would leave
// a broken artifact behind, so the command refuses and says why instead.
const REFUSAL = /^(i can'?t|i cannot|i'm sorry|i am sorry|sorry|unable to|as an ai|error\b|no output)/i;
const SECRETISH = /(api[_ -]?key|password|passwd|secret|token|bearer)\s*[:=]\s*\S|\bsk-[A-Za-z0-9]{16,}|\bghp_[A-Za-z0-9]{20,}/i;
function usableModelText(text, { min = 60, shape = null, what = 'reply' } = {}) {
  const t = String(text || '').trim();
  if (!t) return { ok: false, why: 'the model returned nothing, so nothing was written' };
  if (REFUSAL.test(t)) return { ok: false, why: 'the model refused instead of doing the work' };
  if (t.length < min) return { ok: false, why: 'the ' + what + ' was too short to use (' + t.length + ' chars, need ' + min + ')' };
  if (shape && !shape.test(t)) return { ok: false, why: 'the ' + what + ' did not have the shape asked for' };
  if (SECRETISH.test(t)) return { ok: false, why: 'the ' + what + ' contained something that looks like a secret, so it was not written' };
  return { ok: true, text: t };
}

// ---------------------------------------------------------------- help and session
const helpCmd = {
  name: 'help', group: 'Menu', summary: 'The command list, or the help for one command.', usage: '/help [command]',
  run(arg, ctx) {
    const name = String(arg || '').trim().replace(/^\//, '').toLowerCase();
    if (name) {
      const c = BY_NAME.get(name);
      if (!c) {
        const o = OUT_OF_SCOPE[name];
        return o ? '/' + name + ' is out of scope: ' + o : 'no command /' + name + '. /help lists them all.';
      }
      return '/' + c.name + ' — ' + c.summary + (c.usage ? '\n' + c.usage : '') + (c.adminOnly ? '\n(owner only)' : '');
    }
    const groups = new Map();
    for (const c of COMMANDS) { if (!groups.has(c.group)) groups.set(c.group, []); groups.get(c.group).push(c); }
    const lines = ['Arow ke ' + COMMANDS.length + ' command:'];
    for (const [g, list] of groups) lines.push('', g + ': ' + list.map((c) => '/' + c.name).join(' '));
    lines.push('', 'Kisi ek ke liye: /help <command>. Out of scope (Arow ka apna tareeka hai): ' + Object.keys(OUT_OF_SCOPE).map((k) => '/' + k).join(' '));
    return lines.join('\n');
  },
};

const newCmd = {
  name: 'new', group: 'Session', summary: 'Start a clean session: the history is cleared, saved facts stay.', usage: '/new',
  run(arg, ctx) {
    ctx.resetSession?.(ctx.session);
    C.setSess(ctx.key, 'topic', undefined);
    return 'Naya session shuru. Purani baat-cheet hata di, yaadein (memory) waisi hi hain.';
  },
};

const stopCmd = {
  name: 'stop', group: 'Session', summary: 'Stop the turn that is running now.', usage: '/stop',
  run(arg, ctx) {
    const stopped = ctx.stop?.();
    return stopped ? 'Rok diya. Jo tak ho chuka hai wahi sach hai; aage kuch nahi chalega.' : 'Abhi koi turn nahi chal raha.';
  },
};

const statusCmd = {
  name: 'status', group: 'Session', summary: 'Session, model, providers, jobs and pause state.', usage: '/status',
  run(arg, ctx) {
    const st = stats();
    const provs = Object.entries(st).filter(([, v]) => v.ok || v.fail).slice(0, 6).map(([k, v]) => '  ' + k + ' ' + (v.model || '-') + ' ok=' + v.ok + ' fail=' + v.fail + (v.cooldown_s ? ' cooling ' + v.cooldown_s + 's' : '')).join('\n');
    const jobs = (ctx.jobs?.() || []).filter((j) => j.status === 'running' || j.status === 'queued');
    return [
      'Session: ' + (C.titleFor(ctx.key) || ctx.key) + ' (' + ctx.role + ')',
      'Turns: ' + turns(ctx.session) + ' · messages: ' + (ctx.session.messages?.length || 0),
      'Model: ' + (C.sess(ctx.key).model || C.get('model') || 'provider default'),
      'Paused: ' + (C.isPaused() ? 'yes' : 'no') + ' · approvals: ' + C.get('approvals') + (C.get('yolo') ? ' (yolo)' : '') + ' · fast: ' + (C.get('fast') ? 'on' : 'off'),
      'Running jobs: ' + (jobs.length ? jobs.map((j) => '#' + j.id + ' ' + String(j.task).slice(0, 40)).join(', ') : 'none'),
      'Schedules: ' + listSchedules().filter((j) => j.enabled).length,
      provs ? 'Providers:\n' + provs : 'Providers: no calls yet',
    ].join('\n');
  },
};

const resumeCmd = {
  name: 'resume', group: 'Session', summary: 'Reopen a saved session by its title.', usage: '/resume <title>',
  run(arg, ctx) {
    const list = C.listTranscripts();
    if (!String(arg || '').trim()) return list.length ? 'Saved sessions:\n' + list.map((t) => '  ' + t.name + ' (' + t.turns + ' turns, ' + t.at.slice(0, 16).replace('T', ' ') + ')').join('\n') + '\n/resume <title> se kholo.' : 'Abhi koi saved session nahi. /title <naam> se naam do, phir woh save hota rahega.';
    const t = C.loadTranscript(String(arg).trim());
    if (!t) return 'no saved session called "' + arg + '". Saved: ' + (list.map((x) => x.name).join(', ') || '(none)');
    const sys = ctx.session.messages?.[0];
    ctx.session.messages = sys ? [sys, ...t.messages] : [...t.messages];
    C.setSess(ctx.key, 'title', t.name);
    return 'Reopened "' + t.name + '" (' + Math.floor(t.messages.length / 2) + ' turns from ' + t.at.slice(0, 16).replace('T', ' ') + ').';
  },
};

const modelCmd = {
  name: 'model', group: 'Session', summary: 'Show or change the model for this session (or permanently).', usage: '/model · /model provider:model · /model provider:model --permanent',
  run(arg, ctx) {
    const raw = String(arg || '').trim();
    const permanent = /--permanent\b/.test(raw);
    const name = raw.replace(/--permanent\b/, '').trim();
    const provs = activeProviders().map((p) => p.id);
    if (!name) {
      return 'Session model: ' + (C.sess(ctx.key).model || '(provider default)') + '\nPermanent: ' + (C.get('model') || '(none)') + '\nProviders with keys: ' + (provs.join(', ') || 'none') +
        '\nBadalne ke liye: /model groq:openai/gpt-oss-120b  (ya --permanent)';
    }
    if (!/^[a-z0-9_.-]+:[^:\s]+$/i.test(name)) return 'model ka format provider:model hona chahiye, jaise groq:openai/gpt-oss-120b. Providers: ' + (provs.join(', ') || 'none');
    const provider = name.split(':')[0];
    if (!provs.includes(provider)) return 'provider "' + provider + '" ke paas key nahi hai. Available: ' + (provs.join(', ') || 'none');
    if (permanent) { C.set('model', name); C.setSess(ctx.key, 'model', undefined); return 'Permanent model set to ' + name + '. Naye sessions isse chalenge.'; }
    C.setSess(ctx.key, 'model', name);
    return 'Is session ka model ' + name + '. Agle turn se lagega.';
  },
};

const approveCmd = {
  name: 'approve', group: 'Approval', summary: 'Run a command that was held for your approval.', usage: '/approve <id>',
  run: async (arg, ctx) => {
    const list = C.heldList();
    if (!String(arg || '').trim()) return list.length ? 'Ruki hui commands:\n' + list.map((h) => '  #' + h.id + '  ' + h.cmd.slice(0, 120)).join('\n') + '\n/approve <id> ya /deny <id>' : 'Koi command approval ke liye ruki nahi hai.';
    const rec = C.takeHeld(arg);
    if (!rec) return 'no held command #' + arg + '. /approve with no id lists them.';
    const r = await sh(rec.cmd, ctx.root);
    return (r.ok ? 'chal gaya: ' : 'fail hua: ') + rec.cmd.slice(0, 120) + '\n' + cut((r.out || r.err).trim() || '(no output)', 1200);
  },
};

const allowCmd = {
  name: 'allow', group: 'Approval', summary: 'Let one exact dangerous command run without asking again.', usage: '/allow <command> · /allow list · /allow off <id>', adminOnly: true,
  run(arg) {
    const raw = String(arg || '').trim();
    if (!raw || raw === 'list') {
      const l = C.allowList();
      return l.length ? 'Allowed (exact text only):\n' + l.map((a) => '  #' + a.id + '  ' + a.cmd).join('\n') + '\n/allow off <id> se hatao' : 'Allowlist khali hai. /allow <command> se ek exact command allow karo.';
    }
    if (/^off\s+/i.test(raw)) { const r = C.allowRemove(raw.replace(/^off\s+/i, '').trim()); return r.removed ? 'Allowlist se hata diya.' : 'Aisa koi id nahi.'; }
    const r = C.allowAdd(raw);
    if (r.error) return 'Allow nahi hua: ' + r.error;
    return 'Allow #' + r.item.id + ': "' + r.item.cmd + '" ab bina puche chalega. Sirf yahi exact command; thoda bhi alag ho to phir poochega.';
  },
};

const denyCmd = {
  name: 'deny', group: 'Approval', summary: 'Throw away a command that was held for approval.', usage: '/deny <id>',
  run(arg) {
    const list = C.heldList();
    if (!String(arg || '').trim()) return list.length ? 'Ruki hui commands:\n' + list.map((h) => '  #' + h.id + '  ' + h.cmd.slice(0, 120)).join('\n') + '\n/deny <id>' : 'Koi command ruki nahi hai.';
    const rec = C.takeHeld(arg);
    return rec ? 'Mana kar diya: ' + rec.cmd.slice(0, 120) + '. Kuch chala nahi.' : 'no held command #' + arg;
  },
};

const queueCmd = {
  name: 'queue', group: 'Work', summary: 'Put a prompt in line for after the current turn.', usage: '/queue <prompt> · /queue (list) · /queue --clear',
  run(arg, ctx) {
    const raw = String(arg || '').trim();
    if (!raw) {
      const list = C.queueList(ctx.key);
      return list.length ? 'Line me:\n' + list.map((q, i) => '  ' + (i + 1) + '. ' + q.slice(0, 100)).join('\n') : 'Line khali hai. /queue <prompt> se daalo.';
    }
    if (raw === '--clear') { const n = C.queueList(ctx.key).length; C.write((() => { const d = C.read(); d.queue[ctx.key] = []; return d; })()); return 'line clear (' + n + ' hataye).'; }
    const n = C.enqueue(ctx.key, raw);
    return 'Line me daal diya (' + n + ' in line). Ye turn khatam hote hi chalega.';
  },
};

const steerCmd = {
  name: 'steer', group: 'Work', summary: 'Drop a note into the turn that is running now.', usage: '/steer <note>',
  run(arg, ctx) {
    const t = String(arg || '').trim();
    if (!t) return 'kya kehna hai? /steer <note>';
    C.steer(ctx.key, t);
    return 'Note daal diya. Chalte kaam ke agle step par ise padhega.';
  },
};

const bgCmd = {
  name: 'bg', group: 'Work', summary: 'Run a task in the background so the chat stays free.', usage: '/bg <task>',
  run(arg, ctx) {
    const t = String(arg || '').trim();
    if (!t) return 'kya chalana hai? /bg <task>';
    if (!ctx.startBg) return 'background jobs is process me available nahi hain.';
    const j = ctx.startBg(t);
    return 'Background job #' + (j?.id ?? '?') + ' chalu: ' + t.slice(0, 100) + '. /agents se dekho, khatam hone par khud batayega.';
  },
};

const btwCmd = {
  name: 'btw', group: 'Work', summary: 'Ask a side question without touching the session history.', usage: '/btw <question>',
  run: async (arg, ctx) => {
    const q = String(arg || '').trim();
    if (!q) return 'kya poochna hai? /btw <sawal>';
    const hist = (ctx.session.messages || []).filter((m) => (m.role === 'user' || m.role === 'assistant') && !m.tool_calls && m.content).slice(-6);
    const r = await (ctx.chatFn || chat)([...hist, { role: 'user', content: q }], { role: 'chat', timeoutMs: 30000 });
    const t = String(r?.message?.content || '').trim();
    return t ? cut(t, 1800) : 'Model ne khali jawab diya, kuch nahi mila.';
  },
};

const reasoningCmd = {
  name: 'reasoning', group: 'Work', summary: 'Set how much thinking the next turns get: off, low, medium, high.', usage: '/reasoning off|low|medium|high',
  run(arg, ctx) {
    const v = String(arg || '').trim().toLowerCase();
    const now = C.sess(ctx.key).reasoning || 'default';
    if (!v) return 'reasoning: ' + now + '. Set: /reasoning off|low|medium|high. Ye seedha system prompt me jaata hai, provider ka apna thinking knob nahi badalta.';
    if (!['off', 'low', 'medium', 'high', 'default'].includes(v)) return 'off, low, medium, high ya default me se chuno.';
    C.setSess(ctx.key, 'reasoning', v === 'default' ? undefined : v);
    return 'reasoning ' + v + ' set. Agle turn se.';
  },
};

const platformsCmd = {
  name: 'platforms', group: 'Info', summary: 'Which channels are connected right now.', usage: '/platforms',
  run() {
    const ch = channelStatus();
    const adapters = listAdapters().map((a) => a.id);
    const home = getHomeChannel();
    return ['Telegram: bot process is running this chat', 'Home channel: ' + (home ? home.platform + ' ' + home.chat_id + ' (' + home.source + ')' : 'not set, /sethome'), 'Channel adapters: ' + (adapters.join(', ') || 'none registered'), 'WhatsApp: WhatsApp Web in the hub browser, needs one QR scan (tool whatsapp_send)', 'Web chat box: the hub serves it from the same process (web.js)', 'Status: ' + JSON.stringify(ch).slice(0, 300)].join('\n');
  },
};

const profileCmd = {
  name: 'profile', group: 'Info', summary: 'The active profile, its home channel and where it works.', usage: '/profile',
  run(arg, ctx) {
    const home = getHomeChannel();
    const s = C.sess(ctx.key);
    return ['Profile: ' + ctx.role, 'Session: ' + (s.title || ctx.key), 'Home channel: ' + (home ? home.platform + ' ' + home.chat_id + ' (' + home.source + ')' : 'not set'), 'Work dir: ' + ctx.root, 'Personality: ' + C.get('personality'), 'Voice: ' + (C.get('voice') ? 'on' : 'off') + ' · footer: ' + (C.get('footer') ? 'on' : 'off') + ' · mute: ' + (C.get('mute') ? 'on' : 'off')].join('\n');
  },
};

const whoamiCmd = {
  name: 'whoami', group: 'Info', summary: 'Your access level and chat id.', usage: '/whoami',
  run(arg, ctx) {
    return 'You are: ' + ctx.role + (ctx.role === 'admin' ? ' (full power: tools, files, shell, jobs)' : ' (answers only, own memory)') + '\nChat: ' + ctx.chatId + '\nSession: ' + ctx.key;
  },
};

const startCmd = {
  name: 'start', group: 'Info', summary: 'The quiet answer to a platform start ping.', usage: '/start',
  run() { return null; },
};

const topicCmd = {
  name: 'topic', group: 'Session', summary: 'Split this chat into a named topic with its own session.', usage: '/topic <name> · /topic off',
  run(arg, ctx) {
    const v = String(arg || '').trim();
    const now = C.sess(ctx.key).topic;
    if (!v) return 'Topic: ' + (now || '(off, one session)') + '. /topic <name> se alag session, /topic off se wapas ek.';
    if (v === 'off') { C.setSess(ctx.key, 'topic', undefined); return 'Topic band. Sab ek hi session me.'; }
    C.setSess(ctx.key, 'topic', v.replace(/[^a-zA-Z0-9 _-]/g, '').slice(0, 40));
    return 'Ab is chat ka topic "' + v.slice(0, 40) + '" hai: alag session, alag history. Wapas ek karne ke liye /topic off.';
  },
};

const saveCmd = {
  name: 'save', group: 'Session', summary: 'Save this conversation to a file and keep it under its title.', usage: '/save [title]',
  run: async (arg, ctx) => {
    const name = C.saveTranscript(ctx.key, String(arg || '').trim() || C.titleFor(ctx.key) || ctx.key, ctx.session.messages || []);
    const body = (ctx.session.messages || []).filter((m) => m.role !== 'system').map((m) => '[' + m.role + '] ' + String(m.content || '').replace(/\n{2,}/g, '\n')).join('\n\n');
    const file = path.join(ctx.root, 'chat-' + name.replace(/\s+/g, '-').toLowerCase() + '.txt');
    try { fs.writeFileSync(file, body); } catch {}
    if (ctx.sendFile) { try { await ctx.sendFile(Buffer.from(body), path.basename(file)); return 'Saved as "' + name + '" (' + Math.floor(body.split('\n').length) + ' lines) and the text file is above.'; } catch {} }
    return 'Saved as "' + name + '". File: ' + path.basename(file) + ' in the work dir. /resume ' + name + ' se wapas.';
  },
};

const retryCmd = {
  name: 'retry', group: 'Session', summary: 'Send the last message again.', usage: '/retry',
  run(arg, ctx) {
    const last = [...(ctx.session.messages || [])].reverse().find((m) => m.role === 'user' && m.content);
    if (!last) return 'Koi pichhla message nahi hai.';
    if (!ctx.runTurn) return 'retry is process me available nahi hai.';
    ctx.runTurn(String(last.content));
    return 'Wahi message dobara bhej diya: ' + String(last.content).slice(0, 80);
  },
};

const undoCmd = {
  name: 'undo', group: 'Session', summary: 'Step back a few turns and keep the rest.', usage: '/undo [turns, default 1]',
  run(arg, ctx) {
    const n = Math.max(1, Math.min(20, Number(arg) || 1));
    const msgs = ctx.session.messages || [];
    let removed = 0;
    for (let i = 0; i < n; i++) {
      // drop back to the previous user message, so a turn leaves as a whole
      let idx = -1;
      for (let j = msgs.length - 1; j > 0; j--) if (msgs[j].role === 'user') { idx = j; break; }
      if (idx < 1) break;
      removed += msgs.length - idx;
      msgs.length = idx;
    }
    if (!removed) return 'undo karne ke liye koi turn nahi bacha.';
    const last = [...msgs].reverse().find((m) => m.role === 'user');
    return removed + ' messages hata diye. Ab ' + turns(ctx.session) + ' turns bache' + (last ? ', aakhri: ' + String(last.content).slice(0, 80) : '') + '.';
  },
};

const titleCmd = {
  name: 'title', group: 'Session', summary: 'Name this session so it can be found again.', usage: '/title <name>',
  run(arg, ctx) {
    const t = String(arg || '').trim();
    if (!t) return 'Is session ka naam: ' + (C.titleFor(ctx.key) || '(koi nahi)') + '. /title <naam>';
    const name = C.saveTranscript(ctx.key, t, ctx.session.messages || []);
    return 'Naam "' + name + '" set, aur ab ye session /resume ' + name + ' se khulega.';
  },
};

const branchCmd = {
  name: 'branch', group: 'Session', summary: 'Start a new session carrying this conversation so far.', usage: '/branch [name]',
  run(arg, ctx) {
    const name = String(arg || '').trim() || ('branch-' + Date.now().toString(36).slice(-4));
    if (!ctx.sessionFor) return 'branch is process me available nahi hai.';
    const key = 'admin:' + name.replace(/[^a-zA-Z0-9 _-]/g, '').slice(0, 40);
    const s = ctx.sessionFor(key, { role: ctx.role, root: ctx.root });
    s.messages = (ctx.session.messages || []).map((m) => ({ ...m }));
    C.setSess(key, 'title', name);
    C.saveTranscript(key, name, s.messages);
    return 'Branch "' + name + '" ban gaya: wahi history, alag session. /topic ' + name + ' se isi chat me us par kaam karo, ya naye session me.';
  },
};

const compressCmd = {
  name: 'compress', group: 'Session', summary: 'Shrink the context: older turns become one short digest.', usage: '/compress [keep, default 6]',
  run: async (arg, ctx) => {
    const keep = Math.max(2, Math.min(40, Number(arg) || 6));
    const msgs = ctx.session.messages || [];
    const sys = msgs[0];
    const rest = msgs.slice(1);
    if (rest.length <= keep * 2) return 'Context chhota hi hai (' + rest.length + ' messages), compress ki zarurat nahi.';
    const old = rest.slice(0, rest.length - keep * 2);
    const recent = rest.slice(rest.length - keep * 2);
    const digest = await ask(ctx, 'You compress chat history for an assistant. Keep every fact, name, number, decision and open question. Drop pleasantries. Write dense notes, no headings, at most 200 words. Reply with the notes only.', old.map((m) => m.role + ': ' + String(m.content || '').slice(0, 800)).join('\n'));
    const use = usableModelText(digest, { min: 40, what: 'digest' });
    if (!use.ok) return 'Compress nahi hua: ' + use.why + '. Context jaisa tha waisa hai.';
    ctx.session.messages = [sys, { role: 'user', content: '[earlier conversation, compressed]\n' + use.text }, { role: 'assistant', content: 'Samajh gaya, wahi se aage.' }, ...recent];
    return 'Context chhota kar diya: ' + old.length + ' purane messages ek digest me (' + use.text.length + ' chars). Ab ' + turns(ctx.session) + ' turns ka hisab hai.';
  },
};

const rollbackCmd = {
  name: 'rollback', group: 'Files', summary: 'Put the work dir back to a checkpoint.', usage: '/rollback (list) · /rollback <id>',
  run(arg, ctx) {
    const list = C.listCheckpoints();
    if (!String(arg || '').trim()) {
      if (!list.length) return 'Abhi koi checkpoint nahi. Har turn se pehle ek banta hai (20 MB cap).';
      return 'Checkpoints:\n' + list.map((c) => '  #' + c.id + '  ' + c.at.slice(0, 16).replace('T', ' ') + '  ' + Math.round(c.bytes / 1024) + ' KB  ' + c.label).join('\n') + '\n/rollback <id>';
    }
    const r = C.restoreCheckpoint(arg, ctx.root);
    if (r.error) return r.error;
    return 'Work dir wapas ' + r.at.slice(0, 16).replace('T', ' ') + ' wali halat par (' + r.label + '). Jo files uske baad badli thi, purani ho gayi.';
  },
};

const discardCmd = {
  name: 'discard', group: 'Session', summary: 'Clear a turn that got stuck, without losing the session.', usage: '/discard',
  run(arg, ctx) {
    const stopped = ctx.stop?.();
    ctx.discardStuck?.();
    return (stopped ? 'Atka hua turn band kiya. ' : '') + 'Session saaf hai, history bachi hui hai. Naya message bhejo.';
  },
};

const pauseCmd = {
  name: 'pause', group: 'Control', summary: 'Stop all new work at once, or let it start again.', usage: '/pause · /pause off',
  run(arg) {
    const v = String(arg || '').trim().toLowerCase();
    if (v === 'off') { C.setPaused(false); return 'Pause hataya. Naya kaam chal sakta hai.'; }
    C.setPaused(true);
    return 'Pause on: naya kaam shuru nahi hoga, chalte hue turn khatam ho jayenge. /pause off se wapas.';
  },
};

const agentsCmd = {
  name: 'agents', group: 'Work', summary: 'What is running: jobs, schedules and background turns.', usage: '/agents',
  run(arg, ctx) {
    const jobs = ctx.jobs?.() || [];
    const live = jobs.filter((j) => j.status === 'running' || j.status === 'queued');
    const sched = listSchedules().filter((j) => j.enabled);
    const lines = ['Jobs chal rahe: ' + (live.length || 'koi nahi')];
    for (const j of live.slice(0, 8)) lines.push('  #' + j.id + ' [' + j.status + '] ' + String(j.task || '').slice(0, 70) + (j.step ? ' (step ' + j.step + ')' : ''));
    lines.push('Schedules: ' + (sched.length || 'koi nahi'));
    for (const s of sched.slice(0, 8)) lines.push('  #' + s.id + ' ' + s.name + ' — ' + describeSchedule(s).slice(0, 80));
    const done = jobs.filter((j) => j.status === 'done').slice(-3);
    if (done.length) lines.push('Aakhri khatam: ' + done.map((j) => '#' + j.id + ' ' + String(j.task || '').slice(0, 30)).join(', '));
    return lines.join('\n');
  },
};

const goalCmd = {
  name: 'goal', group: 'Work', summary: 'Set a long goal that stays in front of every turn.', usage: '/goal <text> · /goal (show) · /goal clear',
  run(arg, ctx) {
    const t = String(arg || '').trim();
    const now = C.goalFor(ctx.key);
    if (!t) return now ? 'Goal: ' + now + '\n(/goal clear se hatao)' : 'Koi goal set nahi. /goal <text> — har turn me ye yaad rahega.';
    if (t === 'clear') { C.clearGoal(ctx.key); return 'Goal hata diya.'; }
    C.setGoal(ctx.key, t);
    return 'Goal set: ' + t.slice(0, 200) + '\nAb har turn ke system prompt me jaayega.';
  },
};

const refineCmd = {
  name: 'refine', group: 'Memory', summary: 'Learn from this conversation: pull durable facts into memory.', usage: '/refine',
  run: async (arg, ctx) => {
    const hist = (ctx.session.messages || []).filter((m) => m.role !== 'system').slice(-14);
    if (hist.length < 2) return 'Abhi seekhne layak baat nahi hui.';
    const out = await ask(ctx, 'You keep an assistant\'s long-term memory. From this conversation list only durable facts about the person or how they want things done. One per line, no numbering, no secrets, no one-off task details. If there is nothing durable, reply exactly NONE.', hist.map((m) => m.role + ': ' + String(m.content || '').slice(0, 600)).join('\n'));
    if (!out || /^NONE$/i.test(out.trim())) return 'Is baat me koi pakki baat nahi mili, kuch save nahi kiya.';
    const facts = out.split('\n').map((l) => l.replace(/^[-*\d.\s]+/, '').trim()).filter((l) => l.length >= 8 && !REFUSAL.test(l) && !SECRETISH.test(l)).slice(0, 5);
    const saved = facts.map((f) => memAdd(ctx.session, 'memory', f)).filter((r) => /^saved/.test(r));
    return saved.length ? 'Yaad me daala:\n' + facts.slice(0, saved.length).map((f) => '  • ' + f).join('\n') : 'Kuch naya nahi mila (pehle se saved tha, ya secret jaisa laga).';
  },
};

const reviewCmd = {
  name: 'review', group: 'Work', summary: 'Send the recent work to a fresh subagent for a review.', usage: '/review [what to check]',
  run: async (arg, ctx) => {
    if (!ctx.runAgent) return 'review subagent is process me available nahi hai.';
    const hist = (ctx.session.messages || []).filter((m) => m.role !== 'system').slice(-10).map((m) => m.role + ': ' + String(m.content || '').slice(0, 500)).join('\n');
    // When the owner names something to check, the reviewer is pointed at that thing and told to go read it
    // itself; the session history is background only, because last time a named focus was ignored and the
    // reviewer reviewed whatever the last few turns happened to be about.
    const focus = String(arg || '').trim();
    const task = focus
      ? 'Review this, as a fresh pair of eyes: ' + focus + '\nGo and read the real files, tools or output for that yourself (search the work dir and the code); do not review the chat history below unless it is about that. Read only what you need for that, at most two or three files, then answer. Look for what is wrong, missing or claimed without proof. Be specific and short: a numbered list of problems that names the file or the line, then one line saying if it is good to ship. Do not change any files.\n\nSession history, background only and possibly unrelated:\n' + hist
      : 'Review the work below as a fresh pair of eyes. Look for what is wrong, missing or claimed without proof. Be specific and short: a numbered list of problems, then one line saying if it is good to ship. Do not change any files.\n\n' + hist;
    // A focused review has to open real files, so it gets more steps than a chat-only one; and a run that
    // burns them all without finishing says so instead of passing the harness line off as a review.
    const r = await ctx.runAgent(task, { maxSteps: focus ? 14 : 6 });
    const t = String(r?.summary || '').trim();
    if (!t) return 'Reviewer ne khali jawab diya, isliye review nahi hai. Dobara bhejo ya khud dekh lo.';
    if (/step limit|max steps/i.test(t)) return 'Review adhoora rah gaya (reviewer ne ' + (focus ? 14 : 6) + ' steps me kaam poora nahi kiya): ' + cut(t, 300) + '\nYaad rakho: ye review nahi hai.';
    return 'Review:\n' + cut(t, 2000);
  },
};

const loopCmd = {
  name: 'loop', group: 'Work', summary: 'Run a prompt again on an interval.', usage: '/loop every 2h <prompt> · /loop off',
  run(arg, ctx) {
    const raw = String(arg || '').trim();
    if (!raw) return 'Jaise: /loop every 2h market check karo';
    if (raw === 'off') {
      const mine = listSchedules().filter((j) => /^loop:/.test(j.name));
      return mine.length ? 'Loop jobs: ' + mine.map((j) => '#' + j.id).join(', ') + '. Hatane ke liye schedule_job tool se remove karo.' : 'Koi loop chal nahi raha.';
    }
    const m = /^(every\s+\d+\s*[mhd]|\d+\s*[mhd]|[\d*\/,\s-]{9,})\s+(.+)$/i.exec(raw);
    if (!m) return 'Pehle interval, phir prompt: /loop every 2h market check karo';
    const r = createSchedule({ name: 'loop: ' + m[2].slice(0, 40), prompt: m[2], schedule: m[1], owner: ctx.key });
    if (r.error) return 'schedule nahi bana: ' + r.error;
    return 'Loop #' + r.job.id + ' set: "' + m[2].slice(0, 80) + '" — ' + r.job.schedule.display + '. Pehla run: ' + String(r.job.next_run_at).slice(0, 16).replace('T', ' ') + '.';
  },
};

const planCmd = {
  name: 'plan', group: 'Work', summary: 'Write a plan in markdown without running anything.', usage: '/plan <goal>',
  run: async (arg, ctx) => {
    const g = String(arg || '').trim();
    if (!g) return 'kya plan karna hai? /plan <goal>';
    const out = await ask(ctx, 'You write implementation plans. Reply in markdown with: goal, numbered steps, what could go wrong, how to check it worked. No code execution, no tools. Keep it under 300 words. Answer in the same language the person used.', g);
    const use = usableModelText(out, { min: 60, shape: /(#|\d)/, what: 'plan' });
    if (!use.ok) return 'Plan nahi bana: ' + use.why + '.';
    const file = path.join(ctx.root, 'plan-' + Date.now().toString(36) + '.md');
    try { fs.writeFileSync(file, use.text); } catch {}
    return cut(use.text, 2000) + '\n\n(saved as ' + path.basename(file) + ')';
  },
};

const moaCmd = {
  name: 'moa', group: 'Work', summary: 'Ask two providers and merge the better answer (mixture of agents).', usage: '/moa <prompt>',
  run: async (arg, ctx) => {
    const q = String(arg || '').trim();
    if (!q) return 'kya poochna hai? /moa <prompt>';
    const fn = ctx.chatFn || chat;
    const a = await fn([{ role: 'user', content: q }], { role: 'chat', timeoutMs: 40000 }).catch((e) => ({ message: { content: 'error: ' + e.message.slice(0, 80) }, provider: 'fail' }));
    const b = await fn([{ role: 'user', content: q }], { role: 'chat', timeoutMs: 40000, exclude: [a.provider] }).catch((e) => ({ message: { content: 'error: ' + e.message.slice(0, 80) }, provider: 'fail' }));
    if (a.provider === 'fail' && b.provider === 'fail') return 'Dono providers fail ho gaye: ' + a.message.content + ' / ' + b.message.content;
    const merged = await ask(ctx, 'You merge two answers into one. Keep what is right, drop what is wrong or padded, and say plainly where the two disagreed. No preamble.', 'Question: ' + q + '\n\nAnswer A (' + a.provider + '):\n' + String(a.message.content).slice(0, 2500) + '\n\nAnswer B (' + b.provider + '):\n' + String(b.message.content).slice(0, 2500));
    const use = usableModelText(merged, { min: 40, what: 'merged answer' });
    const best = use.ok ? use.text : String(a.message.content || '').trim();
    if (!best) return 'Dono jawab khali aaye, kuch nahi mila.';
    return cut(best, 2200) + '\n\n(' + a.provider + ' + ' + b.provider + ' se' + (use.ok ? ' mila kar' : ' me se pehla, merge kaam nahi aaya') + ')';
  },
};

const contextCmd = {
  name: 'context', group: 'Info', summary: 'How much context this session is using.', usage: '/context',
  run(arg, ctx) {
    const msgs = ctx.session.messages || [];
    const chars = msgs.reduce((n, m) => n + String(m.content || '').length + JSON.stringify(m.tool_calls || '').length, 0);
    const mem = renderBlock(ctx.session) || '';
    return ['Messages: ' + msgs.length + ' (' + turns(ctx.session) + ' turns)', 'Chars: ' + num(chars) + ' · roughly ' + num(Math.round(chars / 4)) + ' tokens', 'System prompt: ' + num(String(msgs[0]?.content || '').length) + ' chars', 'Memory block: ' + num(mem.length) + ' chars', 'Skills on disk: ' + listSkills().length, 'Zarurat pade to /compress se purane turns chhote ho jayenge.'].join('\n');
  },
};

const sethomeCmd = {
  name: 'sethome', group: 'Control', summary: 'Make this chat the home channel for unattended results.', usage: '/sethome',
  run(arg, ctx) {
    const r = setHomeChannel({ platform: 'telegram', chatId: String(ctx.chatId) });
    return 'Home channel set: telegram ' + ctx.chatId + '. Scheduled jobs aur background kaam ka result yahin aayega.';
  },
};

const PERSONALITIES = C.PERSONALITIES;
const personalityCmd = {
  name: 'personality', group: 'Control', summary: 'Change how Arow talks to you.', usage: '/personality · /personality <name>',
  run(arg, ctx) {
    const v = String(arg || '').trim().toLowerCase();
    if (!v) return 'Personality: ' + C.get('personality') + '\nOptions: ' + Object.keys(PERSONALITIES).join(', ') + '\nYe system prompt me ek line jodta hai, isliye agle turn se asar karega.';
    if (!PERSONALITIES[v]) return 'options: ' + Object.keys(PERSONALITIES).join(', ');
    C.set('personality', v);
    return 'Personality: ' + v + '. Agle turn se.';
  },
};

const diffCmd = {
  name: 'diff', group: 'Files', summary: 'Git status and diff of the work dir.', usage: '/diff [file]',
  run: async (arg, ctx) => {
    const st = await sh('git status --porcelain=v1 2>&1 | head -40', ctx.root);
    if (!st.ok || /not a git repository/i.test(st.out + st.err)) return 'Work dir git repo nahi hai, isliye diff nahi hai: ' + ctx.root;
    const target = String(arg || '').trim();
    const d = await sh('git diff --stat ' + (target ? '-- ' + JSON.stringify(target) : '') + ' 2>&1 | tail -20', ctx.root);
    const full = target ? await sh('git diff -- ' + JSON.stringify(target) + ' 2>&1 | head -200', ctx.root) : { out: '' };
    return cut('Status:\n' + (st.out || '(clean)') + '\n\nDiff stat:\n' + (d.out || '(none)') + (full.out ? '\n\n' + full.out : ''), 2500);
  },
};

const footerCmd = {
  name: 'footer', group: 'Control', summary: 'Turn the small footer line under replies on or off.', usage: '/footer on|off',
  run(arg) {
    const v = String(arg || '').trim().toLowerCase();
    if (!['on', 'off'].includes(v)) return 'footer ' + (C.get('footer') ? 'on' : 'off') + '. /footer on|off';
    C.set('footer', v === 'on');
    return 'footer ' + v + '.';
  },
};

const muteCmd = {
  name: 'mute', group: 'Control', summary: 'Stop the progress lines; only final answers come through.', usage: '/mute on|off',
  run(arg) {
    const v = String(arg || '').trim().toLowerCase();
    if (!['on', 'off'].includes(v)) return 'mute ' + (C.get('mute') ? 'on' : 'off') + '. /mute on|off';
    C.set('mute', v === 'on');
    return 'mute ' + v + (v === 'on' ? ': progress lines band, final answer aata rahega.' : ': progress lines wapas.');
  },
};

const yoloCmd = {
  name: 'yolo', group: 'Control', summary: 'Skip the hold on dangerous commands. Owner only.', usage: '/yolo on|off', adminOnly: true,
  run(arg) {
    const v = String(arg || '').trim().toLowerCase();
    if (!['on', 'off'].includes(v)) return 'yolo ' + (C.get('yolo') ? 'on' : 'off') + '. /yolo on|off — on karne par git push jaise command bina puche chalenge.';
    C.set('yolo', v === 'on');
    return v === 'on' ? 'yolo on: dangerous commands bina approval chalenge. Sambhal ke.' : 'yolo off: dangerous commands phir se rukenge, /approve se chalenge.';
  },
};

const approvalsCmd = {
  name: 'approvals', group: 'Control', summary: 'What happens to a dangerous command: ask, auto or deny.', usage: '/approvals ask|auto|deny',
  run(arg) {
    const v = String(arg || '').trim().toLowerCase();
    if (!['ask', 'auto', 'deny'].includes(v)) return 'approvals: ' + C.get('approvals') + '. /approvals ask|auto|deny\nask = rukega aur /approve se chalega, auto = chal jayega, deny = kabhi nahi.';
    C.set('approvals', v);
    return 'approvals: ' + v + '.';
  },
};

const fastCmd = {
  name: 'fast', group: 'Control', summary: 'Fewer steps and shorter answers for quick questions.', usage: '/fast on|off',
  run(arg) {
    const v = String(arg || '').trim().toLowerCase();
    if (!['on', 'off'].includes(v)) return 'fast ' + (C.get('fast') ? 'on' : 'off') + '. /fast on|off — on karne par jobs 6 steps me ruk jayenge aur jawab chhote honge.';
    C.set('fast', v === 'on');
    return 'fast ' + v + '.';
  },
};

const voiceCmd = {
  name: 'voice', group: 'Control', summary: 'Ask for short spoken-friendly replies.', usage: '/voice on|off',
  run(arg) {
    const v = String(arg || '').trim().toLowerCase();
    if (!['on', 'off'].includes(v)) return 'voice ' + (C.get('voice') ? 'on' : 'off') + '. /voice on|off';
    C.set('voice', v === 'on');
    return 'voice ' + v + (v === 'on' ? ': jawab chhote aur bolne layak rahenge. Awaaz chahiye to "awaaz me sunao" likho, speak tool chalega.' : '.');
  },
};

const busyCmd = {
  name: 'busy', group: 'Control', summary: 'What happens when you message while work is running.', usage: '/busy queue|steer|interrupt',
  run(arg) {
    const v = String(arg || '').trim().toLowerCase();
    if (!['queue', 'steer', 'interrupt'].includes(v)) return 'busy: ' + C.get('busy') + '. /busy queue|steer|interrupt\nqueue = line me, steer = chalte kaam me note, interrupt = chalta kaam rok ke naya shuru.';
    C.set('busy', v);
    return 'busy: ' + v + '.';
  },
};

const autopruneCmd = {
  name: 'autoprune', group: 'Control', summary: 'Drop saved sessions older than 30 days.', usage: '/autoprune on|off',
  run(arg) {
    const v = String(arg || '').trim().toLowerCase();
    if (!['on', 'off'].includes(v)) return 'autoprune ' + (C.get('autoprune') ? 'on' : 'off') + ' (' + C.listTranscripts().length + ' saved sessions). /autoprune on|off';
    C.set('autoprune', v === 'on');
    if (v === 'on') { const n = C.pruneTranscripts(30); return 'autoprune on: ab 30 din se purane session hat jayenge. Abhi ' + n + ' hataye.'; }
    return 'autoprune off.';
  },
};

const memoryCmd = {
  name: 'memory', group: 'Memory', summary: 'Review what is saved about you, and delete a line.', usage: '/memory · /memory delete <text>',
  run(arg, ctx) {
    const raw = String(arg || '').trim();
    if (/^delete\s+/i.test(raw)) {
      const target = raw.replace(/^delete\s+/i, '').trim();
      const r = memRemove(ctx.session, 'memory', target);
      return /^removed|^deleted/i.test(r) ? 'Hata diya: ' + target : 'Nahi mila ya nahi hata: ' + r;
    }
    const block = renderBlock(ctx.session) || '(kuch saved nahi)';
    return cut(block, 2200) + '\n\nEk line hatane ke liye: /memory delete <usi line ka kuch hissa>';
  },
};

const bundlesCmd = {
  name: 'bundles', group: 'Memory', summary: 'The skill bundles on disk, by tag.', usage: '/bundles',
  run() {
    const all = listSkills();
    if (!all.length) return 'Abhi koi skill nahi. /learn se ek banaiye.';
    const byTag = new Map();
    for (const s of all) for (const t of String(s.tags || 'untagged').split(/[,\s]+/).filter(Boolean)) { if (!byTag.has(t)) byTag.set(t, []); byTag.get(t).push(s.name); }
    return 'Skills (' + all.length + '):\n' + [...byTag.entries()].map(([t, names]) => '  ' + t + ': ' + names.join(', ')).join('\n');
  },
};

const learnCmd = {
  name: 'learn', group: 'Memory', summary: 'Turn something you explain into a reusable skill.', usage: '/learn <name> | <what it should cover>, add --replace to overwrite',
  run: async (arg, ctx) => {
    const raw = String(arg || '').trim();
    if (!raw) return 'Jaise: /learn deploy-check | arow ko redeploy karne se pehle kya check karna hai';
    const replace = /--replace\b/.test(raw);
    const clean = raw.replace(/--replace\b/, '').trim();
    const [rawName, ...rest] = clean.split('|');
    const name = rawName.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 40);
    const what = rest.join('|').trim() || rawName.trim();
    if (!name) return 'skill ka naam chahiye: /learn <name> | <what>';
    const exists = listSkills().some((x) => x.name === name);
    if (exists && !replace) return 'skill "' + name + '" pehle se hai. Use badalna ho to /learn ' + name + ' | ... --replace, warna /bundles se dekh lo kya hai.';
    const body = await ask(ctx, 'You write a reusable skill for an assistant: numbered steps in order, the concrete tool calls or commands, and the pitfalls that cost time. Markdown, no preamble, under 400 words. Only what the person told you and what is plainly implied; never invent credentials or steps you cannot support.', 'Skill: ' + name + '\nWhat it should cover: ' + what + '\nRecent context:\n' + (ctx.session.messages || []).slice(-6).map((m) => m.role + ': ' + String(m.content || '').slice(0, 300)).join('\n'));
    const use = usableModelText(body, { min: 120, shape: /(^|\n)\s*(\d+[.)]|[-*]|#)/, what: 'skill body' });
    if (!use.ok) return 'Skill nahi likhi: ' + use.why + '. Purani skill waisi hi hai.';
    if (replace && exists) {
      const { deleteSkill } = await import('./skills.js');
      const del = deleteSkill({ name }, {});
      if (/error|refus/i.test(String(del))) return 'Purani skill hat nahi payi: ' + del + '. Naya kuch likha nahi.';
    }
    const r = createSkill({ name, description: what.slice(0, 160), body: use.text, tags: 'learned' });
    return typeof r === 'string' && /error|refus/i.test(r) ? 'Skill save nahi hui: ' + r : 'Skill "' + name + '" ban gayi (' + use.text.length + ' chars). Agli baar is kaam par khud yaad aayegi.';
  },
};

const initCmd = {
  name: 'init', group: 'Files', summary: 'Scan the work dir and write project instructions for it.', usage: '/init [project name]',
  run: async (arg, ctx) => {
    const root = ctx.root;
    const has = (f) => fs.existsSync(path.join(root, f));
    const marks = ['package.json', 'README.md', 'pyproject.toml', 'requirements.txt', 'Cargo.toml', 'go.mod', '.github/workflows'].filter(has);
    const listing = (() => { try { return fs.readdirSync(root).slice(0, 40).join(', '); } catch { return ''; } })();
    if (!marks.length && !listing) return 'Work dir khali lag raha hai: ' + root;
    const pkg = has('package.json') ? fs.readFileSync(path.join(root, 'package.json'), 'utf8').slice(0, 1200) : '';
    const project = String(arg || '').trim() || (has('package.json') ? (() => { try { return JSON.parse(pkg).name || 'project'; } catch { return 'project'; } })() : 'project');
    const rules = await ask(ctx, 'Write short project rules for an assistant working in this repo: what the project is, how to run it, how to test it, and what must never be done. Markdown, under 250 words, only from the evidence given. Say "unknown" where the evidence does not show it rather than guessing.', 'Project: ' + project + '\nFiles: ' + listing + '\nMarkers: ' + marks.join(', ') + '\npackage.json:\n' + pkg);
    const use = usableModelText(rules, { min: 80, what: 'project rules' });
    if (!use.ok) return 'Project rules nahi likhe: ' + use.why + '. Kuch overwrite nahi hua.';
    const dir = path.join(process.env.HUB_DATA || '/home/container/data', 'rules');
    const file = path.join(dir, String(project).toLowerCase().replace(/[^a-z0-9_-]/g, '') + '.md');
    let kept = '';
    if (fs.existsSync(file)) {
      // an existing rules file is his, not mine to replace: keep the old one beside it and say so
      const bak = file + '.' + new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + '.bak';
      try { fs.copyFileSync(file, bak); kept = ' Purani rules ' + path.basename(bak) + ' me safe hain.'; } catch {}
    }
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, use.text); } catch (e) { return 'rules likhne me dikkat: ' + e.message.slice(0, 100) + '. Kuch overwrite nahi hua.'; }
    return cut(use.text, 1500) + '\n\n(saved as project rules for "' + project + '", the project_rules tool reads it).' + kept;
  },
};

const suggestionsCmd = {
  name: 'suggestions', group: 'Work', summary: 'Automations worth setting up, from what you actually do.', usage: '/suggestions · /suggestions clear',
  run: async (arg, ctx) => {
    const raw = String(arg || '').trim().toLowerCase();
    if (raw === 'clear') { C.clearSuggestions(); return 'suggestions clear.'; }
    const list = C.listSuggestions();
    if (list.length && !raw) return 'Suggestions:\n' + list.slice(0, 10).map((s, i) => '  ' + (i + 1) + '. ' + s.text + '  (' + s.at.slice(0, 10) + ')').join('\n') + '\n/suggestions clear se hatao.';
    const sched = listSchedules().map((j) => j.name + ' — ' + j.prompt.slice(0, 60));
    const out = await ask(ctx, 'Suggest at most 3 automations for this assistant, one per line, each a single concrete sentence with a schedule. Only suggest things the evidence supports. No preamble.', 'Existing schedules: ' + (sched.join('; ') || 'none') + '\nRecent requests:\n' + (ctx.session.messages || []).filter((m) => m.role === 'user').slice(-8).map((m) => String(m.content || '').slice(0, 160)).join('\n'));
    const items = out.split('\n').map((l) => l.replace(/^[-*\d.\s]+/, '').trim()).filter((l) => l.length >= 20 && !REFUSAL.test(l)).slice(0, 3);
    for (const t of items) C.addSuggestion(t);
    return items.length ? 'Naye suggestions:\n' + items.map((t, i) => '  ' + (i + 1) + '. ' + t).join('\n') : 'Is baat se koi automation suggest nahi hui.';
  },
};

const BLUEPRINTS = {
  brief: { name: 'Daily brief', schedule: '0 9 * * *', prompt: 'Aaj ka short brief banao: mausam, koi zaroori email, aur chal rahe jobs ka status. 5 lines se zyada nahi.' },
  inbox: { name: 'Inbox digest', schedule: '0 20 * * *', prompt: 'Aaj ke email ka chhota digest: kis par jawab chahiye, kis par nahi. Sirf zaroori.' },
  watch: { name: 'Site watch', schedule: 'every 6h', prompt: 'Diya hua site kholo aur dekho ki page par koi badlaav ya naya offer hai; sirf tab batao jab kuch badla ho.' },
};
const blueprintCmd = {
  name: 'blueprint', group: 'Work', summary: 'Set up a ready-made automation from a template.', usage: '/blueprint · /blueprint brief|inbox|watch',
  run(arg, ctx) {
    const v = String(arg || '').trim().toLowerCase();
    if (!v) return 'Templates:\n' + Object.entries(BLUEPRINTS).map(([k, b]) => '  ' + k + ' — ' + b.name + ' (' + b.schedule + ')').join('\n') + '\n/blueprint <name>';
    const b = BLUEPRINTS[v];
    if (!b) return 'options: ' + Object.keys(BLUEPRINTS).join(', ');
    const r = createSchedule({ name: b.name, prompt: b.prompt, schedule: b.schedule, owner: ctx.key });
    if (r.error) return 'blueprint nahi bana: ' + r.error;
    return b.name + ' set (# ' + r.job.id + ', ' + r.job.schedule.display + '). Pehla run ' + String(r.job.next_run_at).slice(0, 16).replace('T', ' ') + '. Prompt badalna ho to bata do.';
  },
};

const curatorCmd = {
  name: 'curator', group: 'Memory', summary: 'Skill upkeep: what is unused or duplicated, and prune on request.', usage: '/curator · /curator --prune',
  run: async (arg) => {
    const all = listSkills();
    const prune = /--prune/.test(String(arg || ''));
    const unused = all.filter((s) => !s.loads && !s.pinned);
    const dupe = [];
    for (const a of all) for (const b of all) if (a.name < b.name && a.description && a.description.slice(0, 60) === b.description.slice(0, 60)) dupe.push(a.name + ' ~ ' + b.name);
    const lines = ['Skills: ' + all.length, 'Kabhi load nahi hue: ' + (unused.length ? unused.map((s) => s.name).join(', ') : 'koi nahi'), 'Ek jaise description: ' + (dupe.length ? dupe.join(', ') : 'koi nahi')];
    if (!prune) return lines.join('\n') + '\nUnused hatane ke liye: /curator --prune (unused aur unpinned sirf).';
    if (!unused.length) return lines.join('\n') + '\nHatane ke liye kuch nahi.';
    const { deleteSkill } = await import('./skills.js');
    const out = unused.map((s) => s.name + ': ' + deleteSkill({ name: s.name }, {})).join('\n');
    return lines.join('\n') + '\nPruned:\n' + cut(out, 800);
  },
};

const kanbanCmd = {
  name: 'kanban', group: 'Work', summary: 'The board: what is todo, doing, blocked and done.', usage: '/kanban [status]',
  run(arg) {
    const status = String(arg || '').trim().toLowerCase();
    const r = listCards(status ? { status } : {});
    return cut('Board:\n' + r, 2200);
  },
};

const reloadCmd = {
  name: 'reload', group: 'Control', summary: 'Re-read skills, plugins and tools without restarting.', usage: '/reload',
  run: async () => {
    const out = [];
    try { const idx = skillIndex(); out.push('skills: ' + (Array.isArray(idx) ? idx.length : JSON.stringify(idx).length) + ' indexed'); } catch (e) { out.push('skills: ' + e.message.slice(0, 80)); }
    try { const { loadPlugins } = await import('./extend.js'); const n = loadPlugins(); out.push('plugins: ' + (typeof n === 'number' ? n : 'reloaded')); } catch (e) { out.push('plugins: ' + e.message.slice(0, 80)); }
    return 'Reloaded without restarting: ' + out.join(', ') + '. Chalte hue jobs par asar nahi.';
  },
};

// ---------------------------------------------------------------- the four from Antigravity's list
// /swarm: one job, split into parts, parts run at the same time in separate subagents, then merged.
// The split is the model's, the runs are real subagent runs, and the merge is a model pass over what
// the parts actually reported. If the split or the merge does not come back usable, the command says
// so instead of dressing one worker's answer up as a swarm.
const swarmCmd = {
  name: 'swarm', group: 'Work', summary: 'Split one job across several subagents running in parallel, then merge their results.', usage: '/swarm [2-4] <job>',
  run: async (arg, ctx) => {
    if (!ctx.runAgent) return 'Swarm ke liye subagents chahiye, jo is process me available nahi hain.';
    const raw = String(arg || '').trim();
    if (!raw) return 'kya karna hai? /swarm <job> — ya /swarm 3 <job> se teen hisse.';
    const m = /^([2-4])\s+([\s\S]+)$/.exec(raw);
    const n = m ? Number(m[1]) : 3;
    const job = m ? m[2] : raw;
    const split = await ask(ctx, 'You split one job into exactly ' + n + ' parts that can be done at the same time by separate workers with no shared state. Reply with the parts only, one per line, no numbering, no preamble. Each line must be a self-contained instruction a worker can follow alone. Answer in the same language the person used.', 'Job: ' + job, { timeoutMs: 45000 });
    const parts = split.split('\n').map((l) => l.replace(/^[-*\d.)\s]+/, '').trim()).filter((l) => l.length >= 8).slice(0, n);
    if (parts.length < 2) return 'Swarm nahi bana: kaam ' + n + ' alag hisson me nahi baanta (mile ' + parts.length + '). Poora kaam ek worker ko dena hoga — /goal se karo.';
    const t0 = Date.now();
    const runs = await Promise.all(parts.map((p, i) => ctx.runAgent('You are part ' + (i + 1) + ' of ' + parts.length + ' of one job, running in parallel with the others.\nWhole job: ' + job + '\nYour part only: ' + p + '\nDo your part now. Report what you actually did and paste the command output that proves it. Do not claim anything you did not run.', { maxSteps: 8 }).then((r) => ({ part: p, text: String(r?.summary || '').trim() })).catch((e) => ({ part: p, text: '', fail: String(e.message || e).slice(0, 160) }))));
    const good = runs.filter((r) => r.text);
    if (!good.length) return 'Swarm ke ' + runs.length + ' workers sab fail hue: ' + runs.map((r) => r.fail || 'khali jawab').join(' | ');
    const merged = await ask(ctx, 'You merge the reports of parallel workers into one answer. Keep what was actually done and the proof for it, drop padding and anything a worker claimed without output. Say plainly which parts failed. No preamble.', 'Job: ' + job + '\n\n' + good.map((r, i) => 'Part ' + (i + 1) + ' (' + r.part + '):\n' + r.text.slice(0, 1800)).join('\n\n') + (runs.length > good.length ? '\n\nFailed parts: ' + runs.filter((r) => !r.text).map((r) => r.part + ' — ' + (r.fail || 'khali jawab')).join('; ') : ''), { timeoutMs: 50000 });
    const use = usableModelText(merged, { min: 30, what: 'merged report' });
    const body = use.ok ? use.text : good.map((r, i) => 'Part ' + (i + 1) + ': ' + r.text).join('\n\n');
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    return 'Swarm: ' + good.length + '/' + runs.length + ' parts done in ' + secs + 's (parallel).\n\n' + cut(body, 2200) + (use.ok ? '' : '\n\n(merge kaam nahi aaya, hisse jaisa aaya waisa dikhaye)');
  },
};

// /grill-me: the interview happens before the work, one question at a time, and the answers become the
// brief. State is kept per session so a later /grill-me <answer> continues the same interview instead
// of starting a new one, and /grill-me go runs the work with the brief it built.
const grillKey = (ctx) => 'grill:' + ctx.key;
const grillCmd = {
  name: 'grill-me', group: 'Work', summary: 'Interview you one question at a time before starting, then do the work with what it learned.', usage: '/grill-me <job> · /grill-me <answer> · /grill-me go · /grill-me stop',
  run: async (arg, ctx) => {
    const raw = String(arg || '').trim();
    const st = C.get(grillKey(ctx)) || null;
    if (!raw) return 'Jaise: /grill-me ek landing page banao jise main bech sakun — phir ek-ek sawal poochhunga.';
    if (/^(stop|cancel)$/i.test(raw)) { C.set(grillKey(ctx), null); return 'Interview band. Kuch shuru nahi kiya, koi file nahi chhui.'; }
    if (/^go$/i.test(raw)) {
      if (!st || !st.qa?.length) return 'Pehle /grill-me <job> se interview shuru karo, phir /grill-me go.';
      const brief = await ask(ctx, 'Turn this interview into a tight work brief: what to build, the constraints the person gave, and what done looks like. No questions, no preamble, under 200 words. Same language the person used.', 'Job: ' + st.job + '\n\n' + st.qa.map((x, i) => 'Q' + (i + 1) + ': ' + x.q + '\nA: ' + x.a).join('\n'));
      C.set(grillKey(ctx), null);
      if (!ctx.runAgent) return 'Brief ban gaya (' + st.qa.length + ' sawal), par is process me runner nahi hai:\n' + cut(brief, 1200);
      const r = await ctx.runAgent('Work from this brief and do the job. Report what you actually did, with the output that proves it.\n\n' + brief, { maxSteps: 10 }).catch((e) => ({ summary: 'runner failed: ' + String(e.message || e).slice(0, 200) }));
      return 'Interview khatam (' + st.qa.length + ' sawal). Brief:\n' + cut(brief, 900) + '\n\nKaam:\n' + cut(String(r?.summary || '(runner ne kuch nahi bola)'), 1500);
    }
    if (st && st.pending) {
      st.qa = st.qa || []; st.qa.push({ q: st.pending, a: raw });
      const next = await ask(ctx, 'You are interviewing the person before the work starts. Ask the single most important question still unanswered, one line, no preamble, no numbering. If you have enough to start, reply exactly READY. Same language the person used.', 'Job: ' + st.job + '\n\nSo far:\n' + st.qa.map((x, i) => 'Q' + (i + 1) + ': ' + x.q + '\nA: ' + x.a).join('\n'));
      if (!next || /^READY\b/i.test(next.trim()) || st.qa.length >= 5) {
        st.pending = null; C.set(grillKey(ctx), st);
        return 'Interview khatam (' + st.qa.length + ' sawal). Ab /grill-me go se kaam shuru karo, ya /grill-me stop.';
      }
      st.pending = next.split('\n')[0].trim(); C.set(grillKey(ctx), st);
      return 'Sawal ' + (st.qa.length + 1) + ': ' + st.pending + '\n\nJawab: /grill-me <jawab>';
    }
    const first = await ask(ctx, 'You interview the person before the work starts. Ask the single most important question first, one line, no preamble, no numbering. Same language the person used.', 'Job: ' + raw);
    const q = String(first || '').split('\n')[0].trim();
    if (!q) return 'Interview ka pehla sawal nahi bana (model ne khali jawab diya). Job set nahi hua.';
    C.set(grillKey(ctx), { job: raw, qa: [], pending: q });
    return 'Sawal 1: ' + q + '\n\nJawab: /grill-me <jawab> · band karna ho to /grill-me stop';
  },
};

// /automation: recurring work on a clock, an interval or a one-shot time, with the jobs it created
// listed and removable from the same command. It reads the scheduler's own records, so the list it
// prints is what will actually fire.
const automationCmd = {
  name: 'automation', group: 'Work', summary: 'Schedule recurring work on a time, an interval or a one-shot, and manage what is scheduled.', usage: '/automation · /automation every 2h <prompt> · /automation 0 9 * * * <prompt> · /automation off <id>',
  run(arg, ctx) {
    const raw = String(arg || '').trim();
    const mine = () => listSchedules();
    if (!raw || /^(list|show)$/i.test(raw)) {
      const all = mine();
      if (!all.length) return 'Koi automation set nahi. Jaise: /automation every 2h inbox dekho';
      return 'Automations (' + all.length + '):\n' + all.slice(0, 12).map((j) => '  #' + j.id + ' ' + (j.enabled === false ? '[off] ' : '') + j.name + ' — ' + describeSchedule(j) + '\n     next: ' + String(j.next_run_at || '').slice(0, 16).replace('T', ' ') + (j.last_status ? ' · last: ' + j.last_status : '')).join('\n') + '\nHatane ke liye: /automation off <id>';
    }
    const off = /^(off|remove|delete)\s+#?(\S+)$/i.exec(raw);
    if (off) {
      const j = mine().find((x) => String(x.id) === off[2]);
      if (!j) return 'Aisa koi automation nahi: #' + off[2] + '. /automation se list dekho.';
      const r = removeSchedule(j.id);
      return (r && !r.error) ? 'Automation #' + j.id + ' hata diya ("' + j.name + '").' : 'Automation #' + j.id + ' nahi hata: ' + String(r?.error || 'scheduler ne kuch nahi kaha');
    }
    const m = /^(every\s+\d+\s*[mhd]|\d+\s*[mhd]|[\d*\/,\s-]{9,})\s+([\s\S]+)$/i.exec(raw);
    if (!m) return 'Pehle time, phir kaam: /automation every 2h market check karo · /automation 0 9 * * * subah ka brief';
    const r = createSchedule({ name: 'automation: ' + m[2].slice(0, 40), prompt: m[2], schedule: m[1], owner: ctx.key });
    if (r.error) return 'Automation nahi bani: ' + r.error;
    return 'Automation #' + r.job.id + ' set: "' + m[2].slice(0, 90) + '"\n' + describeSchedule(r.job) + ' · pehla run ' + String(r.job.next_run_at).slice(0, 16).replace('T', ' ') + '\nBand karna ho to /automation off ' + r.job.id;
  },
};

// /goal: the sticky goal Arow already kept, plus the part Antigravity's /goal has - it plans, runs the
// work, then verifies the result against the goal and reports what was verified and what was not.
const goalRunCmd = {
  name: 'goal', group: 'Work', summary: 'A big goal: plan it, do it, verify it end to end, and report what was verified.', usage: '/goal <text> · /goal (show) · /goal clear',
  run: async (arg, ctx) => {
    const t = String(arg || '').trim();
    const now = C.goalFor(ctx.key);
    if (!t) return now ? 'Goal: ' + now + '\n(/goal clear se hatao)' : 'Koi goal set nahi. /goal <text> — plan, kaam, verify, report.';
    if (t === 'clear') { C.clearGoal(ctx.key); return 'Goal hata diya.'; }
    C.setGoal(ctx.key, t);
    if (!ctx.runAgent) return 'Goal set: ' + t.slice(0, 200) + '\n(is process me runner nahi, isliye sirf goal set hua)';
    const plan = await ask(ctx, 'You plan a job end to end. Reply with numbered steps, and for each step the exact check that will show it worked. Under 200 words. Same language the person used.', t, { timeoutMs: 45000 });
    const exec = await ctx.runAgent('Goal: ' + t + '\n\nPlan to follow:\n' + plan + '\n\nDo the work now, step by step. Run the real commands. Report what you did and paste the output that proves each step.', { maxSteps: 12 }).catch((e) => ({ summary: 'runner failed: ' + String(e.message || e).slice(0, 200) }));
    const did = String(exec?.summary || '').trim();
    if (!did) return 'Goal set, par kaam ka jawab khali aaya — kuch verify nahi hua.\n\nPlan:\n' + cut(plan, 900);
    const ver = await ctx.runAgent('Verify this goal was actually met. Goal: ' + t + '\nWhat the worker claims:\n' + did.slice(0, 3000) + '\n\nCheck the claims by running commands and reading the result. Reply with one line per claim: VERIFIED <claim> — <the command output that proves it>, or NOT VERIFIED <claim> — <why>. Do not accept a claim without output. Nothing else.', { maxSteps: 8 }).catch((e) => ({ summary: 'verify failed: ' + String(e.message || e).slice(0, 160) }));
    const v = String(ver?.summary || '').trim();
    // The verifier is asked for one VERIFIED/NOT VERIFIED line per claim, but a model sometimes answers
    // in prose instead. Counting only the exact lines would then report "0 verified" for a goal that was
    // checked, so any line that says verified counts, and the verdict line is shown either way.
    const vLines = v.split('\n').map((l) => l.trim()).filter((l) => /verified/i.test(l));
    const bad = vLines.filter((l) => /not\s+verified|nahi hua|verify nahi/i.test(l)).length;
    const ok = vLines.filter((l) => !/not\s+verified|nahi hua|verify nahi/i.test(l) && /verified|verify ho|pass ho/i.test(l)).length;
    return 'Goal: ' + t.slice(0, 160) + '\n\nPlan:\n' + cut(plan, 700) + '\n\nKiya:\n' + cut(did, 1200) + '\n\nVerify: ' + (vLines.length ? ok + ' verified, ' + bad + ' not verified' : 'verifier ne format follow nahi kiya, uska poora jawab neeche hai') + '\n' + cut(v || '(khali)', 900);
  },
};

// ---------------------------------------------------------------- /skill: the catalogue trigger
// When a job needs a capability Arow does not have, the honest answer is to look for a skill rather
// than to improvise one. This searches the public catalogue (claudeskills.info), checks the licence of
// each hit against GitHub's own API, and pulls a skill's SKILL.md as REFERENCE TEXT only when the owner
// asks for it. Nothing that ships with a skill is ever executed: the text lands under
// data/skills/reference/<slug>/ with a NOT-EXECUTED marker, so it can be read and copied by hand and
// can never be picked up as a runnable skill.
const PERMISSIVE = /^(MIT|MIT-0|CC0-1.0|BSD-2-Clause|BSD-3-Clause|Apache-2.0|ISC|Unlicense|0BSD|CC-BY-4.0|CC-BY-3.0)$/i;
const skillSearchKey = (ctx) => 'skillsearch:' + ctx.key;
const refDir = (slug) => path.join(process.env.HUB_DATA || '/home/container/data', 'skills', 'reference', String(slug).replace(/[^a-z0-9._-]/gi, '-'));

const skillCmd = {
  name: 'skill', group: 'Work', summary: 'Search the public skills catalogue for a capability Arow lacks, check its licence, and pull the SKILL.md as reference text.', usage: '/skill <query> · /skill get <n> · /skill list',
  run: async (arg, ctx) => {
    const raw = String(arg || '').trim();
    if (!raw) return 'Jaise: /skill pdf ocr — catalogue search, licence check, phir batao kaunsa lena hai. SKILL.md sirf /skill get <n> par aata hai.';
    if (/^list$/i.test(raw)) {
      const base = path.join(process.env.HUB_DATA || '/home/container/data', 'skills', 'reference');
      let dirs = [];
      try { dirs = fs.readdirSync(base).filter((d) => fs.existsSync(path.join(base, d, 'SKILL.md'))); } catch {}
      return dirs.length ? 'Reference skills liye hue (' + dirs.length + '):\n' + dirs.map((d) => '  ' + d).join('\n') + '\nYe sirf padhne ke liye hain, chalti nahi hain.' : 'Abhi koi reference skill nahi liya. /skill <query> se dhoondo.';
    }

    // ---- pull one SKILL.md as reference text (only on an explicit ask, never executed)
    const g = /^(?:get|add|fetch|pull)\s+#?(\d)$/i.exec(raw);
    if (g) {
      const saved = C.get(skillSearchKey(ctx));
      const items = Array.isArray(saved?.items) ? saved.items : [];
      const pick = items[Number(g[1]) - 1];
      if (!pick) return 'Pehle /skill <query> chalao, phir /skill get 1 se 3 tak. Abhi saved results nahi hain.';
      // Only a licence we can read and that is permissive goes in without asking. An unknown licence is
      // not a permissive one: it is a question for the owner, exactly like a copyleft one.
      if (!pick.license || !PERMISSIVE.test(pick.license)) {
        return 'Ruk gaya: "' + pick.name + '" ka licence ' + (pick.license ? pick.license + ' hai, jo permissive list me nahi hai' : 'GitHub par kahin nahi mila (unknown)') + '. Aise skill ka text main apne aap nahi laata — pehle aap decide karo. Permissive list: MIT, Apache-2.0, BSD-2/3, CC0, ISC, Unlicense, CC-BY.';
      }
      const urls = [pick.raw_url, pick.raw_url2].filter(Boolean);
      let text = '', usedUrl = '', why = '';
      for (const u of urls) {
        try {
          const r = await fetch(u, { signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'arow-hub' } });
          if (!r.ok) { why = 'http ' + r.status; continue; }
          text = await r.text(); usedUrl = u; break;
        } catch (e) { why = String(e.message || e).slice(0, 80); }
      }
      if (!text.trim()) return 'SKILL.md nahi aaya (' + (why || 'khali jawab') + '). URL tha: ' + (urls[0] || 'none');
      // A skill's own text often shows a key shape as an example (`api_key: $TOKEN`), so the whole file
      // is not thrown away for that: the matching lines are redacted and the count is written down.
      let redacted = 0;
      const clean = text.split('\n').map((l) => {
        if (!SECRETISH.test(l)) return l;
        redacted++;
        return l.replace(/([:=]\s*)\S+/, '$1[REDACTED]');
      }).join('\n');
      text = clean;
      const dir = refDir(pick.slug || pick.name);
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'SKILL.md'), text);
        fs.writeFileSync(path.join(dir, 'NOT-EXECUTED.txt'), 'Reference text only, fetched ' + new Date().toISOString() + ' from ' + usedUrl + '\nLicence: ' + (pick.license || 'unknown') + '\nRepo: ' + (pick.repo || '') + '\nSecret-shaped lines redacted: ' + redacted + '\nNothing from this skill is executed by Arow. Read it, take what is useful, write it yourself.\n');
      } catch (e) { return 'Save nahi hua: ' + String(e.message || e).slice(0, 120); }
      return 'SKILL.md saved as reference: ' + path.relative(process.env.HUB_DATA || '/home/container/data', dir) + '/SKILL.md (' + text.length + ' chars, from ' + usedUrl + ')\nLicence: ' + (pick.license || 'unknown') + ' · repo: ' + (pick.repo || '-') + '\nYe sirf text hai: iska koi script nahi chalta, kuch install nahi hota.';
    }

    // ---- search
    const q = encodeURIComponent(raw);
    let j = null;
    try {
      const r = await fetch('https://claudeskills.info/api/v1/search?q=' + q + '&type=skill&limit=5&sort=stars', { signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'arow-hub' } });
      if (!r.ok) return 'Catalogue ne ' + r.status + ' diya, isliye kuch nahi mila.';
      j = await r.json();
    } catch (e) { return 'Catalogue tak nahi pahuncha: ' + String(e.message || e).slice(0, 120); }
    const hits = (j?.results || []).slice(0, 3);
    if (!hits.length) return 'Catalogue me "' + raw + '" ke liye kuch nahi mila (' + (j?.total ?? 0) + ' total).';
    const items = [];
    for (const h of hits) {
      const repo = String(h.source?.repo || '');
      const treeUrl = String(h.source?.url || '');
      const parts = treeUrl.split('/tree/')[1] || '';
      const [ref, ...rest] = parts.split('/');
      const sub = rest.join('/');
      let license = null, updated = null, stars = h.stars ?? null;
      if (/^[\w.-]+\/[\w.-]+$/.test(repo)) {
        try {
          const r = await fetch('https://api.github.com/repos/' + repo, { signal: AbortSignal.timeout(15000), headers: { 'user-agent': 'arow-hub', accept: 'application/vnd.github+json' } });
          if (r.ok) { const m = await r.json(); license = m?.license?.spdx_id || null; updated = m?.updated_at ? String(m.updated_at).slice(0, 10) : null; stars = m?.stargazers_count ?? stars; }
        } catch {}
      }
      const rawUrl = ref && sub ? 'https://raw.githubusercontent.com/' + repo + '/' + ref + '/' + sub + '/SKILL.md' : null;
      items.push({ slug: h.slug, name: h.name, description: String(h.description || '').slice(0, 180), repo, repo_url: repo ? 'https://github.com/' + repo : '', tree_url: treeUrl, license, updated, stars, raw_url: rawUrl });
    }
    C.set(skillSearchKey(ctx), { q: raw, items, at: new Date().toISOString() });
    const lines = items.map((it, i) => '  ' + (i + 1) + '. ' + it.name + ' — ' + it.description + '\n     repo: ' + (it.repo_url || '-') + ' · licence: ' + (it.license || 'unknown') + ' · last update: ' + (it.updated || '-') + ' · stars: ' + (it.stars ?? '-'));
    const free = items.filter((it) => it.license && PERMISSIVE.test(it.license)).length;
    return 'Catalogue "' + raw + '": ' + (j?.total ?? '?') + ' matches, top ' + items.length + ' yahan:\n' + lines.join('\n') + '\n\n' + free + '/' + items.length + ' permissive licence par hain. SKILL.md sirf tab laata hoon jab aap bolo: /skill get 1 (ya 2, 3). Non-permissive licence wale par main ruk jaata hoon aur aapse poochta hoon.';
  },
};

// The five from the source list that are out of scope by that list's own rule, and what Arow does
// instead. Answering with the real situation is better than a command that pretends to restart a hub.
export const OUT_OF_SCOPE = {
  restart: 'Arow restarts by the deploy agent that owns the live box, never from a chat message (a restart in the middle of a job is how work gets lost).',
  update: 'Arow updates by pulling the new code on the branch and letting the deploy agent deploy it; there is no in-chat self-update.',
  debug: 'the install report belongs to the deploy agent. /status shows the live state, and the hub log is on the box.',
  usage: 'token accounting is per provider and visible with /status; there is no separate quota command.',
  login: 'there is no account to sign in to: Arow is his own hub, and provider keys are loaded on the box, not by a login.',
};

export const COMMANDS = [
  helpCmd, newCmd, stopCmd, statusCmd, resumeCmd, modelCmd,
  approveCmd, allowCmd, denyCmd, queueCmd, steerCmd, bgCmd, btwCmd, reasoningCmd,
  platformsCmd, profileCmd, whoamiCmd, startCmd, topicCmd, saveCmd, retryCmd, undoCmd, titleCmd,
  branchCmd, compressCmd, rollbackCmd, discardCmd, pauseCmd, agentsCmd, goalRunCmd, refineCmd, swarmCmd, grillCmd, automationCmd, skillCmd,
  reviewCmd, loopCmd, planCmd, moaCmd, contextCmd, sethomeCmd, personalityCmd, diffCmd, footerCmd,
  muteCmd, yoloCmd, approvalsCmd, fastCmd, voiceCmd, busyCmd, autopruneCmd, memoryCmd, bundlesCmd,
  learnCmd, initCmd, suggestionsCmd, blueprintCmd, curatorCmd, kanbanCmd, reloadCmd,
];
export const BY_NAME = new Map(COMMANDS.map((c) => [c.name, c]));
export const COMMAND_NAMES = COMMANDS.map((c) => c.name);

// "/model groq:x" -> { name: 'model', arg: 'groq:x' }. A bare "/" or ordinary text is not a command.
export function parseCommand(text) {
  const raw = String(text || '').trim();
  if (!raw.startsWith('/')) return null;
  const m = /^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(raw);
  if (!m) return null;
  return { name: m[1].toLowerCase(), arg: String(m[2] || '').trim(), raw };
}

// Every command comes back as a string to send, or null when there is nothing to say (a quiet /start).
export async function runCommand(text, ctx = {}) {
  const p = parseCommand(text);
  if (!p) return null;
  const cmd = BY_NAME.get(p.name);
  if (!cmd) {
    if (OUT_OF_SCOPE[p.name]) return '/' + p.name + ' is out of scope: ' + OUT_OF_SCOPE[p.name];
    const near = COMMAND_NAMES.filter((n) => n.startsWith(p.name.slice(0, 2))).slice(0, 4);
    return 'Aisa koi command nahi: /' + p.name + '. /help se poori list.' + (near.length ? ' Kya aap /' + near.join(', /') + ' chahte the?' : '');
  }
  if (cmd.adminOnly && ctx.role !== 'admin') return '/' + cmd.name + ' sirf owner ke liye hai.';
  if (C.isPaused() && !['pause', 'status', 'help', 'agents', 'stop', 'discard'].includes(cmd.name)) {
    return 'Pause on hai: naya kaam shuru nahi hoga. /pause off se chalu karo.';
  }
  try {
    const out = await cmd.run(p.arg, ctx);
    return out === null || out === undefined ? null : String(out);
  } catch (e) {
    return 'error in /' + cmd.name + ': ' + String(e.message || e).slice(0, 200);
  }
}
