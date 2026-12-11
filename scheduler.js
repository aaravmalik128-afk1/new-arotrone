// Scheduled jobs: a job record that survives restarts, a tick that fires each occurrence at most
// once, and an honest delivery status. Contract adapted from an MIT-licensed agent design; the
// copyright and permission text of that project is kept in THIRD-PARTY-NOTICES.md.
//
// Arow already had background jobs (startBg: a task that runs now). This adds the part it was
// missing: a job that runs LATER, on a schedule, unattended, and says whether the person got it.
//
// Record:
//   { id, name, prompt, skills: [], schedule: {kind, expr, display}, tz,
//     repeat: {times, completed}, state, enabled, next_run_at, last_run_at,
//     last_status, last_error, last_delivery_error, last_delivered_via, home_chat, created_at, owner }
//
// last_status literals, never inferred:
//   ok               the run finished and the message reached the chat
//   running          a fire is in flight right now
//   delivery_failed  the run finished but the message could not be delivered
//   error            the run failed
//   blocked_config   it could not start (job cap, no provider key), so no run was burned
import fs from 'node:fs';
import path from 'node:path';

const FILE = () => path.join(process.env.HUB_DATA || '/home/container/data', 'hubmem', 'schedules.json');
const TZ = process.env.HUB_TZ || 'Asia/Kolkata';
const TICK_MS = Number(process.env.HUB_SCHED_TICK || 60000);
export const JOB_CAP = Number(process.env.HUB_JOB_CAP || 4);
const MIN_GRACE = 120000; const MAX_GRACE = 7200000;

const now = () => Date.now();
const read = () => { try { return JSON.parse(fs.readFileSync(FILE(), 'utf8')); } catch { return []; } };
function write(list) {
  const f = FILE();
  try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(list, null, 0)); fs.renameSync(f + '.tmp', f); return true; } catch (e) { console.log('schedule save err', String(e.message).slice(0, 100)); return false; }
}
const nextId = (list) => { let n = 1; const ids = new Set(list.map((j) => j.id)); while (ids.has('s' + n)) n++; return 's' + n; };

// ---- schedule parsing ----
// "30m" / "2h" / "1d"  -> one-shot delay from now
// "every 2h"          -> interval
// "2026-12-11T09:00"  -> one-shot at that local time
// "0 9 * * *"         -> 5-field cron, in the job's timezone
export function parseSchedule(spec) {
  const raw = String(spec || '').trim();
  if (!raw) return { error: 'schedule is required (e.g. "30m", "every 2h", "0 9 * * *", or 2026-12-11T09:00)' };
  let m = /^every\s+(\d+)\s*(m|min|minutes?|h|hours?|d|days?)$/i.exec(raw);
  if (m) { const n = Number(m[1]); const unit = m[2].toLowerCase()[0]; const ms = unit === 'm' ? 60000 : unit === 'h' ? 3600000 : 86400000; if (n < 1) return { error: 'interval must be at least 1' }; if (ms * n < 300000) return { error: 'the smallest interval is 5m' }; return { kind: 'interval', ms: ms * n, display: 'every ' + n + (unit === 'm' ? 'm' : unit === 'h' ? 'h' : 'd') }; }
  m = /^(\d+)\s*(m|min|minutes?|h|hours?|d|days?)$/i.exec(raw);
  if (m) { const n = Number(m[1]); const unit = m[2].toLowerCase()[0]; const ms = unit === 'm' ? 60000 : unit === 'h' ? 3600000 : 86400000; return { kind: 'delay', ms: ms * n, display: raw }; }
  m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(raw);
  if (m) { const [, Y, Mo, D, H, Mi] = m; const at = localToInstant({ year: +Y, month: +Mo, day: +D, hour: +H, minute: +Mi }, TZ); return { kind: 'at', at, display: raw }; }
  const fields = raw.split(/\s+/);
  if (fields.length === 5) {
    const p = parseCron(fields);
    if (p.error) return p;
    return { kind: 'cron', fields: p.fields, expr: raw, display: raw };
  }
  return { error: 'could not read that schedule. Use "30m", "every 2h", "0 9 * * *" or 2026-12-11T09:00' };
}

function parseField(s, min, max, names) {
  const out = new Set();
  for (const part of String(s).split(',')) {
    let step = 1; let range = part;
    const st = /^(.+)\/(\d+)$/.exec(part);
    if (st) { range = st[1]; step = Number(st[2]); if (!(step > 0)) return { error: 'bad step in ' + part }; }
    let a; let b;
    const named = names ? range.toLowerCase().split('-') : null;
    if (named && named.length === 2 && names[named[0]] !== undefined && names[named[1]] !== undefined) { a = names[named[0]]; b = names[named[1]]; }
    else if (named && named.length === 1 && names[named[0]] !== undefined) { a = names[named[0]]; b = a; }
    else if (range === '*') { a = min; b = max; }
    else if (/^\d+-\d+$/.test(range)) { const [x, y] = range.split('-').map(Number); a = x; b = y; }
    else if (/^\d+$/.test(range)) { a = Number(range); b = Number(range); }
    else return { error: 'bad field value ' + part };
    if (a < min || b > max || a > b) return { error: 'field out of range: ' + part };
    for (let i = a; i <= b; i += step) out.add(i);
  }
  return { set: out };
}

const DOW = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
export function parseCron(fields) {
  const [mi, ho, dom, mo, dow] = fields;
  const a = parseField(mi, 0, 59); if (a.error) return a;
  const b = parseField(ho, 0, 23); if (b.error) return b;
  const c = parseField(dom, 1, 31); if (c.error) return c;
  const d = parseField(mo, 1, 12); if (d.error) return d;
  const e = parseField(dow.replace(/7/g, '0'), 0, 6, DOW); if (e.error) return e;
  return { fields: { minute: a.set, hour: b.set, dom: c.set, month: d.set, dow: e.set } };
}

// ---- timezone helpers (no dependencies) ----
const fmt = (tz) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
export function partsIn(ts, tz = TZ) {
  const p = {}; for (const { type, value } of fmt(tz).formatToParts(new Date(ts))) if (type !== 'literal') p[type] = Number(value);
  return { year: p.year, month: p.month, day: p.day, hour: p.hour === 24 ? 0 : p.hour, minute: p.minute, second: p.second };
}
function offsetMs(ts, tz) {
  const p = partsIn(ts, tz);
  const asUTC = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUTC - Math.floor(ts / 1000) * 1000;
}
export function localToInstant(parts, tz = TZ) {
  const guess = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, 0);
  const off1 = offsetMs(guess, tz);
  const t1 = guess - off1;
  const off2 = offsetMs(t1, tz);
  return t1 - (off2 - off1);
}
const weekdayOf = (parts, tz = TZ) => new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();

// Next instant strictly after `from` that matches the cron fields, in the job's timezone.
export function nextCronInstant(fields, from, tz = TZ) {
  const start = partsIn(from, tz);
  const day0 = Date.UTC(start.year, start.month - 1, start.day);
  for (let d = 0; d < 400; d++) {
    const probe = new Date(day0 + d * 86400000);
    const y = probe.getUTCFullYear(); const mo = probe.getUTCMonth() + 1; const da = probe.getUTCDate();
    const dow = probe.getUTCDay();
    if (!fields.month.has(mo)) continue;
    if (!fields.dom.has(da)) continue;
    if (!fields.dow.has(dow)) continue;
    for (const h of [...fields.hour].sort((x, y2) => x - y2)) {
      for (const mi of [...fields.minute].sort((x, y2) => x - y2)) {
        const ts = localToInstant({ year: y, month: mo, day: da, hour: h, minute: mi }, tz);
        if (ts > from) return ts;
      }
    }
  }
  return null;
}

export function nextRunFor(rec, from = now()) {
  const s = rec.schedule || {};
  if (s.kind === 'interval') return from + s.ms;
  if (s.kind === 'delay') return rec.created_at ? new Date(rec.created_at).getTime() + s.ms : from + s.ms;
  if (s.kind === 'at') return s.at;
  if (s.kind === 'cron') return nextCronInstant(s.fields, from, rec.tz || TZ);
  return null;
}

// ---- the store ----
export const listSchedules = () => read();
export const getSchedule = (id) => read().find((j) => String(j.id) === String(id).replace('#', '')) || null;

export function createSchedule({ name, prompt, schedule, skills, owner, repeat } = {}) {
  const spec = parseSchedule(schedule);
  if (spec.error) return { error: spec.error };
  if (!String(prompt || '').trim()) return { error: 'prompt is required (what should run)' };
  const list = read();
  const rec = {
    id: nextId(list),
    name: String(name || String(prompt).slice(0, 40)).slice(0, 80),
    prompt: String(prompt).slice(0, 4000),
    skills: Array.isArray(skills) ? skills.map(String).slice(0, 4) : [],
    schedule: { kind: spec.kind, expr: spec.expr, display: spec.display, ms: spec.ms, at: spec.at, fields: spec.fields },
    tz: TZ,
    repeat: { times: repeat && Number(repeat) > 0 ? Number(repeat) : null, completed: 0 },
    state: 'scheduled', enabled: true,
    next_run_at: null, last_run_at: null, last_status: null, last_error: null, last_delivery_error: null, last_delivered_via: null, home_chat: null,
    created_at: new Date().toISOString(),
    owner: String(owner || 'admin'),
  };
  rec.next_run_at = new Date(nextRunFor(rec, now())).toISOString();
  list.push(rec); write(list);
  return { job: rec };
}

export function updateSchedule(id, patch = {}) {
  const list = read(); const i = list.findIndex((j) => j.id === String(id).replace('#', ''));
  if (i < 0) return { error: 'no schedule ' + id };
  const rec = list[i];
  if (patch.prompt) rec.prompt = String(patch.prompt).slice(0, 4000);
  if (patch.name) rec.name = String(patch.name).slice(0, 80);
  if (patch.schedule) {
    const spec = parseSchedule(patch.schedule);
    if (spec.error) return { error: spec.error };
    rec.schedule = { kind: spec.kind, expr: spec.expr, display: spec.display, ms: spec.ms, at: spec.at, fields: spec.fields };
    rec.next_run_at = new Date(nextRunFor(rec, now())).toISOString();
  }
  if (patch.skills) rec.skills = patch.skills.map(String).slice(0, 4);
  if (patch.enabled !== undefined) { rec.enabled = !!patch.enabled; rec.state = rec.enabled ? 'scheduled' : 'paused'; }
  if (patch.pause) { rec.enabled = false; rec.state = 'paused'; }
  if (patch.resume) { rec.enabled = true; rec.state = 'scheduled'; if (!rec.next_run_at || new Date(rec.next_run_at).getTime() < now()) rec.next_run_at = new Date(nextRunFor(rec, now())).toISOString(); }
  list[i] = rec; write(list);
  return { job: rec };
}

export function removeSchedule(id) {
  const list = read(); const i = list.findIndex((j) => j.id === String(id).replace('#', ''));
  if (i < 0) return { error: 'no schedule ' + id };
  const [gone] = list.splice(i, 1); write(list);
  return { removed: gone.id };
}

export const describe = (j) => {
  const local = (iso) => { if (!iso) return ''; const p = partsIn(new Date(iso).getTime(), j.tz || TZ); const z = (x) => String(x).padStart(2, '0'); return `${p.year}-${z(p.month)}-${z(p.day)} ${z(p.hour)}:${z(p.minute)}`; };
  const when = j.state === 'paused' ? 'paused' : 'next ' + local(j.next_run_at);
  const last = j.last_status ? ' | last: ' + j.last_status + (j.last_run_at ? ' at ' + local(j.last_run_at).slice(11) : '') : '';
  return `#${j.id} ${j.name} [${when}] (${j.schedule.display})${j.repeat?.times ? ` ${j.repeat.completed}/${j.repeat.times}` : ''}${last}${j.last_error ? ' | ' + String(j.last_error).slice(0, 80) : ''}`;
};

// ---- the tick ----
const graceFor = (rec) => {
  const period = rec.schedule.kind === 'interval' ? rec.schedule.ms : rec.schedule.kind === 'cron' ? 86400000 : 0;
  if (!period) return MIN_GRACE;
  return Math.min(MAX_GRACE, Math.max(MIN_GRACE, period / 2));
};

// deps: { startBg(session, prompt), sessionFor(owner), runningCount(), readSkill(name), log,
//         deliver(text, {owner, fallback}) -> {delivered, via} , lastChat(owner) -> {platform, chat_id} }
export function tick(deps = {}, at = now()) {
  const { startBg, sessionFor, runningCount = () => 0, readSkill = () => '', log = console.log, deliver = null, lastChat = null } = deps;
  if (typeof startBg !== 'function' || typeof sessionFor !== 'function') return { fired: [], skipped: 'no deps' };
  const list = read(); const fired = []; let dirty = false;
  for (const rec of list) {
    if (!rec.enabled || rec.state === 'paused' || rec.state === 'running' || rec.state === 'completed') continue;
    const due = rec.next_run_at ? new Date(rec.next_run_at).getTime() : null;
    if (due === null || due > at) continue;
    const late = at - due;
    const grace = graceFor(rec);
    // One-shots that are far past their grace are retired with a diagnostic, never resurrected.
    if (rec.schedule.kind !== 'interval' && rec.schedule.kind !== 'cron' && late > grace) {
      rec.state = 'completed'; rec.last_status = 'error'; rec.last_error = 'missed by ' + Math.round(late / 60000) + ' min (past grace); not run';
      fired.push({ id: rec.id, skipped: 'past grace' }); dirty = true; continue;
    }
    // Recurring jobs past grace collapse the backlog into one catch-up run instead of a burst.
    const catchUp = late > grace;
    // The occurrence is consumed before dispatch, so a crash cannot re-fire it on every restart.
    const occurrence = rec.next_run_at;
    rec.next_run_at = new Date(nextRunFor(rec, Math.max(at, due))).toISOString();
    rec.state = 'running'; rec.last_run_at = new Date(at).toISOString(); rec.last_status = 'running'; rec.last_error = null; rec.last_delivery_error = null;
    dirty = true;
    if (runningCount() >= JOB_CAP) {
      rec.state = 'scheduled'; rec.last_status = 'blocked_config'; rec.last_error = 'job cap (' + JOB_CAP + ') reached, no run started';
      log('schedule ' + rec.id + ' blocked: cap');
      fired.push({ id: rec.id, blocked: 'cap' }); continue;
    }
    const session = sessionFor(rec.owner);
    const listeners = session?.listeners || [];
    const hadListeners = listeners.length > 0;
    // Where this run should report if no chat is open right now.
    try { const lc = lastChat ? lastChat(rec.owner) : null; if (lc && lc.chat_id) rec.home_chat = { platform: lc.platform || 'telegram', chat_id: String(lc.chat_id) }; } catch {}
    let deliveredVia = hadListeners ? 'chat' : null;
    let deliveryErr = null;
    let lastDelivery = Promise.resolve();
    // With no listener attached, the run's own progress and finish lines go to the home channel,
    // so an unattended run reaches the person through the same path a chat would.
    const pushHome = (text) => {
      if (!deliver) { deliveryErr = 'no chat channel was attached and no home channel is configured'; return; }
      lastDelivery = Promise.resolve()
        .then(() => deliver(String(text), { owner: rec.owner, fallback: rec.home_chat || null }))
        .then((d) => {
          if (d && d.delivered === false) deliveryErr = String(d.reason || 'the home channel refused the message').slice(0, 140);
          else deliveredVia = (d && d.via) || 'home channel';
        })
        .catch((e) => { deliveryErr = String(e.message || 'delivery failed').slice(0, 140); });
    };
    const attached = hadListeners ? null : (t) => pushHome(t);
    if (attached) listeners.push(attached);
    const skillText = (rec.skills || []).map((n) => { const t = readSkill(n); return t ? 'SKILL ' + n + ' (reference text, follow it):\n' + t.slice(0, 4000) : ''; }).filter(Boolean).join('\n\n');
    const prompt = (skillText ? skillText + '\n\n' : '') + 'SCHEDULED TASK "' + rec.name + '":\n' + rec.prompt + '\n\nThis run is unattended: nobody is watching. Do the work, then report in plain Hinglish what you actually did, with the tool results behind it.';
    let job;
    try { job = startBg(session, prompt, process.env); }
    catch (e) {
      rec.state = 'scheduled'; rec.last_status = 'error'; rec.last_error = 'could not start: ' + String(e.message).slice(0, 120);
      fired.push({ id: rec.id, error: rec.last_error }); continue;
    }
    rec.repeat.completed = (rec.repeat.completed || 0) + 1;
    rec.last_occurrence = occurrence;
    // Delivery is only "ok" if the run finished AND the message reached the chat.
    const watch = async () => {
      if (job.status === 'running' || job.status === 'queued') { setTimeout(watch, 2000); return; }
      // The run is over: stop forwarding, then let the last send settle before judging it.
      if (attached) { try { session.listeners = (session.listeners || []).filter((f) => f !== attached); } catch {} }
      // A run that never produced a line still has something to report.
      if (job.status === 'done' && !hadListeners && !deliveredVia) pushHome(String(job.summary || 'scheduled task finished'));
      try { await lastDelivery; } catch {}
      const cur = read(); const i = cur.findIndex((j) => j.id === rec.id); if (i < 0) return;
      const r = cur[i];
      r.state = (r.repeat.times && r.repeat.completed >= r.repeat.times) ? 'completed' : 'scheduled';
      if (job.status === 'done') {
        // A finished run nobody received is not a delivery. Say so instead of reporting ok.
        if (deliveryErr) { r.last_status = 'delivery_failed'; r.last_delivery_error = deliveryErr; }
        else if (!deliveredVia && !r.last_delivery_error) { r.last_status = 'delivery_failed'; r.last_delivery_error = 'no chat channel was attached when the run finished'; }
        else { r.last_status = r.last_delivery_error ? 'delivery_failed' : 'ok'; r.last_delivered_via = deliveredVia || null; }
      } else { r.last_status = 'error'; r.last_error = String(job.summary || job.status).slice(0, 200); }
      if (r.repeat.times && r.repeat.completed >= r.repeat.times) { r.enabled = false; }
      write(cur);
      log('schedule ' + r.id + ' finished: ' + r.last_status + (r.last_delivery_error ? ' (' + r.last_delivery_error + ')' : ''));
    };
    // A notify failure is a delivery failure, not a run failure.
    const prevNotify = job.notify;
    job.notify = (text, j) => {
      try { if (prevNotify) prevNotify(text, j); } catch (e) { rec.last_delivery_error = String(e.message).slice(0, 120); }
    };
    setTimeout(watch, 2000);
    fired.push({ id: rec.id, fired: true, catchUp, job: job.id });
  }
  if (dirty) write(list);
  return { fired };
}

export function startScheduler(deps) {
  if (globalThis.__HUB_SCHED) return globalThis.__HUB_SCHED;
  const log = deps.log || ((m) => console.log(m));
  const run = () => { try { const r = tick(deps); if (r.fired?.length) log('scheduler: ' + JSON.stringify(r.fired)); } catch (e) { log('scheduler error: ' + String(e.message).slice(0, 160)); } };
  const h = setInterval(run, TICK_MS);
  if (h.unref) h.unref();
  globalThis.__HUB_SCHED = h;
  setTimeout(run, 5000);
  log('scheduler started (every ' + Math.round(TICK_MS / 1000) + 's, tz ' + TZ + ')');
  return h;
}

export const TOOLS_SCHEDULE = [
  { type: 'function', function: { name: 'schedule_job', description: 'Schedule work for later, unattended. action=create (name, prompt, schedule, skills?), list, update (id + any field), pause (id), resume (id), run (id, now), remove (id). schedule accepts "30m", "2h", "1d" (one-shot), "every 2h" (repeating), "0 9 * * *" (cron, his timezone) or 2026-12-11T09:00. skills is a list of skill names whose text is injected into the run. A scheduled run reports back in this chat when it finishes.', parameters: { type: 'object', properties: { action: { type: 'string' }, id: { type: 'string' }, name: { type: 'string' }, prompt: { type: 'string' }, schedule: { type: 'string' }, skills: { type: 'array', items: { type: 'string' } } }, required: ['action'] } } },
];
export const SCHEDULE_TOOL_NAMES = new Set(['schedule_job']);

export function scheduleTool(args = {}, ctx = {}) {
  const a = String(args.action || '');
  if (a === 'create') {
    const out = createSchedule({ name: args.name, prompt: args.prompt, schedule: args.schedule, skills: args.skills, owner: ctx.owner || 'admin' });
    if (out.error) return 'error: ' + out.error;
    return 'scheduled #' + out.job.id + ': ' + describe(out.job) + '. It runs unattended and reports in this chat.';
  }
  if (a === 'list') { const L = listSchedules(); return L.length ? L.map(describe).join('\n') : 'no scheduled jobs'; }
  if (a === 'update' || a === 'pause' || a === 'resume') {
    const patch = { prompt: args.prompt, name: args.name, schedule: args.schedule, skills: args.skills };
    if (a === 'pause') patch.pause = true; if (a === 'resume') patch.resume = true;
    const out = updateSchedule(args.id, patch); if (out.error) return 'error: ' + out.error;
    return 'updated #' + out.job.id + ': ' + describe(out.job);
  }
  if (a === 'remove') { const out = removeSchedule(args.id); return out.error ? 'error: ' + out.error : 'removed #' + out.removed; }
  if (a === 'run') {
    const rec = getSchedule(args.id); if (!rec) return 'error: no schedule ' + args.id;
    const out = updateSchedule(rec.id, { resume: true });
    const cur = read(); const i = cur.findIndex((j) => j.id === rec.id); cur[i].next_run_at = new Date().toISOString(); write(cur);
    return '#' + out.job.id + ' will run on the next tick (within a minute).';
  }
  return 'error: action must be create, list, update, pause, resume, run or remove';
}
