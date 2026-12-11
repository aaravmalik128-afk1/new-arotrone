// One job state, shared by the four things that each keep their own today: the background job runner
// (agent.js), the subagent runner (subagents.js), the state graph (stategraph.js) and the crew runner
// (crew.js).
//
// This module owns the vocabulary and the rules, not the loops. Each runner keeps its own loop and its own
// files on disk, so nothing it wrote before this module existed becomes unreadable; what moves here is the
// part that was copied four times: what a status is, what a checkpoint is, how a failure is classified,
// when to retry and how long to wait, how a record survives a restart, and how a job parks on a question
// for the owner and picks up where it stopped.
import fs from 'node:fs';
import path from 'node:path';

// A job is in exactly one of these. 'parked' is the one the approval gate needed and nothing had: the job
// is alive, waiting for the owner's answer, and will continue from its checkpoint when it arrives.
export const STATUS = Object.freeze({
  queued: 'queued',
  running: 'running',
  parked: 'parked',
  done: 'done',
  failed: 'failed',
  stopped: 'stopped',
  interrupted: 'interrupted',
});

// Why it failed decides what happens next. There is no fourth kind on purpose: if a failure is not
// obviously retryable it is treated as permanent, because a retry that cannot work is just noise.
export const FAILURE = Object.freeze({
  transient: 'transient',   // the network, the provider, a timeout: the same call may work later
  permanent: 'permanent',   // bad input, a missing file, a refusal: retrying changes nothing
  needsUser: 'needs-user',  // only the owner can unblock it: a login, a captcha, an approval
});

const TRANSIENT = /(timed?\s?out|timeout|ECONNRESET|ECONNREFUSED|ECONNABORTED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|socket hang up|network|fetch failed|\b429\b|\b50[234]\b|rate.?limit|overloaded|temporar)/i;
const NEEDS_USER = /(approval|approved|needs? (his|the owner)|permission denied|unauthori[sz]ed|\b401\b|\b403\b|log ?in|sign ?in|captcha|vault|two.?factor|\botp\b)/i;

export function classifyError(e) {
  const text = typeof e === 'string' ? e : String(e?.message || e?.code || e || '');
  if (NEEDS_USER.test(text)) return FAILURE.needsUser;
  if (TRANSIENT.test(text)) return FAILURE.transient;
  return FAILURE.permanent;
}

// Three attempts in all, and the wait doubles: 1s, then 2s. A job that needs the owner is never retried by
// itself; it parks instead, because trying again cannot produce the answer he has to give.
export const MAX_ATTEMPTS = 3;
export const backoffMs = (attempt) => Math.min(60000, 1000 * Math.pow(2, Math.max(0, Number(attempt) - 1)));

export function shouldRetry(job) {
  if (!job || job.status === STATUS.done || job.status === STATUS.stopped) return false;
  if (job.failure === FAILURE.needsUser) return false;
  if (job.failure === FAILURE.permanent) return false;
  return Number(job.attempts || 0) < MAX_ATTEMPTS;
}

// The one record shape. Every runner adds its own fields on top; these are the ones the state machine owns.
export function makeJob({ id, kind = 'job', owner = '', task = '', status = STATUS.queued, meta = {} } = {}) {
  return {
    id: String(id || ''),
    kind,
    owner: String(owner || ''),
    task: String(task || '').slice(0, 400),
    status,
    t0: Date.now(),
    secs: 0,
    step: 0,
    last: '',
    cp: null,
    attempts: 0,
    failure: null,
    parked: null,
    resumedOnce: false,
    resumedAt: null,
    summary: '',
    error: '',
    meta,
  };
}

// A checkpoint is the last step that finished, and what it returned, so a resume can say "you were here".
export function checkpoint(job, { step, last = '', out = '', ts = Date.now(), data = null } = {}) {
  if (!job) return null;
  job.step = Number(step ?? job.step ?? 0);
  job.last = String(last || job.last || '').slice(0, 200);
  job.cp = { step: job.step, last: job.last, out: String(out || '').slice(0, 200), ts, ...(data ? { data } : {}) };
  return job.cp;
}

export const lastCheckpoint = (job) => (job && job.cp) || null;

// A job that needs an answer parks: status parked, the question kept, and the checkpoint kept with it, so
// the resume can put the answer where the job stopped.
export function park(job, { question = '', key = '', askedAt = new Date().toISOString() } = {}) {
  if (!job) return null;
  job.status = STATUS.parked;
  job.parked = { question: String(question).slice(0, 600), key: String(key), asked_at: askedAt };
  return job.parked;
}

const YES = /^(haan|han|ha|haa|yes|yep|y|ok|okay|oke|karo|kar\s*do|kardo|chalo|theek|thik|sure|go\s*ahead|approve|approved|allowed|chalega)\b/i;
const NO = /^(nahi|nahin|na|no|nope|mat\s*karo|mat|dont|don'?t|stop|cancel|deny|denied|ruk|ruko)\b/i;

// His reply to a parked job. 'yes' resumes it, 'no' fails it with needs-user, null means "not an answer".
export function answer(job, text) {
  if (!job || !job.parked) return null;
  const t = String(text || '').trim();
  if (!t) return null;
  // The question is answered once: the record moves to lastParked so the report can still show what he
  // was asked, and job.parked is empty so a later message cannot answer it again.
  const settle = (answer) => { job.lastParked = { ...job.parked, answered_at: new Date().toISOString(), answer }; delete job.parked; };
  if (YES.test(t)) { job.status = STATUS.queued; settle('yes'); return 'yes'; }
  if (NO.test(t)) { const q = String(job.parked?.question || '').slice(0, 160); job.status = STATUS.failed; job.failure = FAILURE.needsUser; job.error = 'he said no: ' + q; settle('no'); return 'no'; }
  return null;
}

export function finish(job, { status = STATUS.done, summary = '', error = '', failure = null } = {}) {
  if (!job) return null;
  job.status = status;
  if (summary) job.summary = String(summary).slice(0, 600);
  if (error) job.error = String(error).slice(0, 400);
  job.failure = status === STATUS.failed ? (failure || classifyError(error || job.error)) : null;
  job.secs = Math.round((Date.now() - Number(job.t0 || Date.now())) / 1000);
  return job;
}

export function cancel(job) {
  if (!job) return false;
  try { job.ac?.abort(); } catch {}
  if (job.status === STATUS.running || job.status === STATUS.queued || job.status === STATUS.parked) job.status = STATUS.stopped;
  return true;
}

// The record that goes on disk. Unknown fields are kept, so a runner that adds its own is not stripped.
export function toRecord(job) {
  if (!job) return null;
  return {
    ...job.meta,
    id: String(job.id),
    kind: job.kind,
    owner: job.owner || '',
    task: String(job.task || '').slice(0, 400),
    status: job.status,
    t0: job.t0,
    secs: job.secs || 0,
    step: job.step || 0,
    last: job.last || '',
    cp: job.cp || null,
    attempts: job.attempts || 0,
    failure: job.failure || null,
    parked: job.parked || null,
    risky: !!job.risky,
    resumedOnce: !!job.resumedOnce,
    resumedAt: job.resumedAt || null,
    summary: String(job.summary || '').slice(0, 600),
    error: String(job.error || '').slice(0, 400),
  };
}

// A record read back after a restart. Anything that was running when the process died is interrupted, not
// running: there is no live task behind it any more, and saying otherwise makes a dead job look alive.
export function fromRecord(rec = {}) {
  const wasLive = rec.status === STATUS.running || rec.status === STATUS.queued;
  const job = makeJob({ id: rec.id, kind: rec.kind || 'job', owner: rec.owner, task: rec.task, status: wasLive ? STATUS.interrupted : rec.status });
  job.t0 = rec.t0 || Date.now();
  job.secs = rec.secs || 0;
  job.step = rec.step || 0;
  job.last = rec.last || '';
  job.cp = rec.cp || null;
  job.attempts = rec.attempts || 0;
  job.failure = rec.failure || null;
  job.parked = rec.parked || null;
  job.risky = !!rec.risky;
  job.resumedOnce = !!rec.resumedOnce;
  job.resumedAt = rec.resumedAt || null;
  job.summary = wasLive ? 'process restarted at step ' + (rec.step || 0) : (rec.summary || '');
  job.error = rec.error || '';
  return job;
}

// A JSON file of records, written whole and swapped in one move so a crash mid-write cannot leave half a
// file behind. The cap keeps the file from growing without limit.
export function store(file, { cap = 120 } = {}) {
  const read = () => { try { const all = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(all) ? all : []; } catch { return []; } };
  const write = (list) => {
    const out = (Array.isArray(list) ? list : []).slice(-cap);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(out));
      fs.renameSync(tmp, file);
      return { ok: true, count: out.length };
    } catch (e) { return { ok: false, error: String(e.message || e) }; }
  };
  return { file, read, write };
}

// One line for a status report, so all four runners describe a job the same way.
export function describeJob(job) {
  if (!job) return '(no job)';
  const parts = [String(job.id), '[' + job.status + ']', String(job.task || '').slice(0, 80)];
  if (job.step) parts.push('step ' + job.step);
  if (job.attempts > 1) parts.push('attempt ' + job.attempts);
  if (job.failure) parts.push(job.failure);
  if (job.parked) parts.push('waiting for him');
  if (job.summary && job.status !== STATUS.running) parts.push(String(job.summary).slice(0, 120));
  return parts.join(' | ');
}
