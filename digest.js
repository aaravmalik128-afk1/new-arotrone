// Morning digest: one short message with what changed - new mail, which hosts are down, and what is still
// open on the todo list. It only reads; the delivery step is whatever the caller does with the text.
import fs from 'node:fs';
import path from 'node:path';

const DATA = () => process.env.HUB_DATA || '/home/container/data';

function openTodos() {
  try {
    const all = JSON.parse(fs.readFileSync(path.join(DATA(), 'todos.json'), 'utf8'));
    return (Array.isArray(all) ? all : []).filter((t) => t && t.state === 'open');
  } catch { return []; }
}

// Deploys that are close to their valid_until: a preview link that silently dies is exactly the kind of
// thing he should hear about a few days early, not discover when he opens it.
export function expiringDeploys(records, now = Date.now(), days = 7) {
  const soon = [];
  for (const r of records || []) {
    if (!r || !r.valid_until) continue;
    const ms = new Date(r.valid_until).getTime() - now;
    if (ms <= days * 86400000) soon.push({ name: r.name, url: r.url, valid_until: r.valid_until, days_left: Math.max(0, Math.round(ms / 86400000)) });
  }
  return soon;
}

function mailLines(text, max = 5) {
  const lines = String(text || '').split('\n').slice(1).filter(Boolean);
  return lines.slice(0, max);
}

export async function digest() {
  const parts = [];
  const stamp = new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  parts.push('Arotron digest - ' + stamp);

  let mail = 'mail: not connected';
  try {
    const G = await import('./google.js');
    if (G.connected()) {
      const out = await G.inbox(5);
      const rows = mailLines(out);
      mail = rows.length ? 'mail, newest ' + rows.length + ':\n' + rows.map((r) => '  ' + r.split(' | ').slice(1, 3).join(' - ')).join('\n') : 'mail: nothing new';
    }
  } catch (e) {
    mail = 'mail: ' + (e?.message || e);
  }
  parts.push(mail);

  try {
    const U = await import('./uptime.js');
    const out = await U.check();
    parts.push(out.split('\n')[0] + (out.includes('DOWN') ? '\n' + out.split('\n').slice(1).join('\n') : ''));
  } catch (e) {
    parts.push('uptime: ' + (e?.message || e));
  }

  let deploys = [];
  try {
    const all = JSON.parse(fs.readFileSync(path.join(DATA(), 'deploys.json'), 'utf8'));
    deploys = expiringDeploys(Array.isArray(all) ? all : []);
  } catch {}
  if (deploys.length) {
    parts.push('deploys expiring soon:\n' + deploys.map((d) => '  - ' + d.name + ' in ' + d.days_left + 'd (' + String(d.valid_until).slice(0, 10) + ') ' + d.url).join('\n'));
  }

  const todos = openTodos();
  parts.push(todos.length ? 'pending (' + todos.length + '):\n' + todos.slice(0, 8).map((t) => '  - ' + String(t.text || '').slice(0, 100)).join('\n') : 'pending: kuch nahi');

  return parts.join('\n\n');
}


// ---- daily mail delivery ----
// He asked for the digest every morning by email (WhatsApp stays off). The recipient is fixed in code:
// there is no argument that can point this at anyone else, so a bad call can only fail, never mail a
// stranger. One send per day, recorded, so a restart or a double tick cannot mail him twice.
export const DIGEST_TO = 'you@example.com';
const MAIL_STATE = () => path.join(DATA(), 'digest-mail.json');
const TICK_BEAT = () => path.join(DATA(), 'digest-tick.json');
function beat() { try { fs.mkdirSync(DATA(), { recursive: true }); fs.writeFileSync(TICK_BEAT(), JSON.stringify({ at: new Date().toISOString(), pid: process.pid })); } catch {} }
function beatAge() { try { const j = JSON.parse(fs.readFileSync(TICK_BEAT(), 'utf8')); return Date.now() - new Date(j.at).getTime(); } catch { return Infinity; } }
const DIGEST_HOUR_IST = 8;
// A restart at 8:20 must not cost him the mail, but an evening digest is not what he asked for either.
const DIGEST_CATCHUP_HOUR_IST = 12;

function istParts(at = Date.now()) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  const o = {};
  for (const part of f.formatToParts(new Date(at))) if (part.type !== 'literal') o[part.type] = part.value;
  return { date: o.year + '-' + o.month + '-' + o.day, hour: Number(o.hour), minute: Number(o.minute) };
}

function mailState() { try { return JSON.parse(fs.readFileSync(MAIL_STATE(), 'utf8')) || {}; } catch { return {}; } }
function saveMailState(s) { try { fs.mkdirSync(DATA(), { recursive: true }); fs.writeFileSync(MAIL_STATE(), JSON.stringify(s, null, 1)); } catch {} }

export async function mailDigest({ force = false, at = Date.now() } = {}) {
  const g = await import('./google.js');
  if (!g.connected()) return 'digest mail: google is not connected, nothing sent';
  const today = istParts(at).date;
  const st = mailState();
  if (!force && st.date === today) return 'digest mail: already sent today at ' + String(st.at || '').slice(11, 16) + ' UTC, nothing sent again';
  const body = await digest();
  const subject = 'Arotron digest';
  const out = await g.send({ to: DIGEST_TO, subject, body });
  if (!/^sent to /.test(String(out))) return 'digest mail failed: ' + out;
  saveMailState({ date: today, at: new Date(at).toISOString(), to: DIGEST_TO, result: String(out).slice(0, 200) });
  return 'digest mailed to ' + DIGEST_TO + ' (' + subject + ')\n' + String(out);
}

// A minute tick that only acts in the 8 o'clock hour, Indian time, and only once per day.
export function startDailyMailer(opts = {}) {
  if (globalThis.__HUB_DIGEST_MAIL) return globalThis.__HUB_DIGEST_MAIL;
  const log = opts.log || ((m) => console.log(m));
  const every = Number(opts.everyMs || 60000);
  const run = async () => {
    try {
      beat();
      const p = istParts();
      if (p.hour < DIGEST_HOUR_IST || p.hour >= DIGEST_CATCHUP_HOUR_IST) return;
      const st = mailState();
      if (st.date === p.date) return;
      const r = await mailDigest();
      log('digest mailer: ' + String(r).split('\n')[0]);
    } catch (e) { log('digest mailer error: ' + String(e?.message || e).slice(0, 160)); }
  };
  const h = setInterval(run, every);
  if (h.unref) h.unref();
  globalThis.__HUB_DIGEST_MAIL = h;
  setTimeout(run, 15000);
  log('digest mailer started (daily ' + DIGEST_HOUR_IST + ':00 Asia/Kolkata)');
  return h;
}

export async function run(a = {}) {
  const act = String(a.action || 'digest').toLowerCase();
  if (act === 'status') {
    const st = mailState();
    const p = istParts();
    const age = beatAge();
    const alive = Number.isFinite(age) && age < 180000;
    return 'digest mail status: ' + (alive ? 'tick alive, last beat ' + Math.round(age / 1000) + 's ago' : 'tick NOT beating (last beat ' + (Number.isFinite(age) ? Math.round(age / 1000) + 's ago' : 'never') + ')') +
      '\nsends at ' + DIGEST_HOUR_IST + ':00 Asia/Kolkata to ' + DIGEST_TO +
      '\nlast sent: ' + (st.date ? st.date + ' at ' + String(st.at || '').slice(11, 16) + ' UTC (' + (st.result || '').split('\n')[0] + ')' : 'never') +
      '\ntoday (IST): ' + p.date + ', ' + (st.date === p.date ? 'already sent' : 'not sent yet');
  }
  if (act === 'mail') {
    try { return await mailDigest({ force: a.force === true }); } catch (e) { return 'digest mail error: ' + (e?.message || e); }
  }
  if (act !== 'digest' && act !== 'run') return 'digest: unknown action ' + act + ' (use digest or mail)';
  try {
    return await digest();
  } catch (e) {
    return 'digest error: ' + (e?.message || e);
  }
}
