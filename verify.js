// Result verification: a claim is not a result until something outside the tool's own words proves it.
// The point is that a tool cannot skip this. The dispatch wrapper calls it for every tool result, and the
// finish path calls guardSummary before a job is allowed to describe itself as done, so a tool added next
// month inherits the check without anyone remembering to wire it.
import fs from 'node:fs';
import path from 'node:path';

// Tools whose output claims something about the outside world. Kind decides which check runs.
export const CLAIM_KIND = {
  write_file: 'file', patch: 'file', edit_file: 'file', make_office_file: 'file', zip_files: 'file',
  download_file: 'file', media_download: 'file', video_trim: 'file', video_convert: 'file',
  video_compress: 'file', video_shorts: 'file', burn_subtitles: 'file', screen_record: 'file', image_resize: 'file', film_assemble: 'file',
  make_sound: 'file', generate_image: 'file', make_video: 'file', share_file: 'file',
  send_message: 'message', send_email: 'message', mail_send: 'message', whatsapp_send: 'message',
  discord_send: 'message', post_message: 'message',
  browser_flow: 'flow', submit_form: 'flow', browser_open: 'flow', browser_type: 'flow', browser_click: 'flow',
};

const FILE_WORD = /\b(saved|wrote|written|created|made|downloaded|exported|into|as)\b[^\n]{0,120}?([\w./-]+\.(?:mp4|mp3|wav|png|jpe?g|webp|gif|pdf|docx|xlsx|pptx|zip|txt|md|json|csv|srt|vtt|stl|step|svg|html))/i;
const MSG_ID = /(message_id|messageId|msg_?id|wamid|"ok"\s*:\s*true|sent \(id|id:\s*\w{6,})/i;
const CLAIM_WORDS = /\b(signed? ?up|sign-?up (done|complete)|account (has been |is )?(created|made|ready|bana)|registered|logged in|booked|ordered|sent|posted|delivered|success|successful|done)\b/i;
const CONFIRM_WORDS = /(welcome|verify your (email|address|account)|check your (inbox|email)|confirmation (email|link|code)|your account (is|has been) (ready|created|confirmed|activated)|successfully (created|signed|registered|sent|booked)|thanks for (signing|registering)|receipt|order (number|confirmed))/i;

export function classify(name) {
  return CLAIM_KIND[name] || null;
}

// Does the result name a file? If it does, the file has to be there, with bytes in it.
export function fileClaim(out) {
  const m = FILE_WORD.exec(String(out || ''));
  return m ? m[2] : '';
}

export function checkFile(out, root) {
  const rel = fileClaim(out);
  if (!rel) return null; // nothing claimed, nothing to prove
  const abs = path.isAbsolute(rel) ? rel : path.join(root || process.cwd(), rel);
  try {
    const st = fs.statSync(abs);
    if (!st.isFile()) return { ok: false, what: rel, reason: 'the result says ' + rel + ' but it is not a file' };
    if (!st.size) return { ok: false, what: rel, reason: rel + ' exists but is empty (0 bytes)' };
    return { ok: true, what: rel, reason: rel + ' is on disk, ' + st.size + ' bytes' };
  } catch { return { ok: false, what: rel, reason: 'the result says ' + rel + ' but there is no such file on disk' }; }
}

export function checkMessage(out) {
  const s = String(out || '');
  if (/^error:/i.test(s)) return { ok: false, what: 'message', reason: 'the send reported an error: ' + s.slice(0, 120) };
  if (MSG_ID.test(s)) return { ok: true, what: 'message', reason: 'the provider returned a record of it' };
  return { ok: false, what: 'message', reason: 'no provider record (message id, ok flag) came back, so the send is not proven' };
}

// A page result that says it succeeded, with nothing on the page that confirms it, is a guess.
export function checkFlow(out) {
  const s = String(out || '');
  if (/^error:/i.test(s)) return { ok: false, what: 'flow', reason: 'the flow stopped: ' + s.slice(0, 120) };
  if (!CLAIM_WORDS.test(s)) return null;
  if (CONFIRM_WORDS.test(s)) return { ok: true, what: 'flow', reason: 'the page itself confirms it' };
  return { ok: false, what: 'flow', reason: 'the result reads like success but the page shows no confirmation line, no welcome, no "check your inbox"' };
}

// The one call the wrapper makes. Returns null when the tool claims nothing.
export async function verifyToolResult(name, args, out, { root, deps = {} } = {}) {
  const kind = classify(name);
  if (!kind) return null;
  if (/^error:/i.test(String(out || ''))) return null; // a failure is already a failure, not a claim
  try {
    if (kind === 'file') return checkFile(out, root);
    if (kind === 'message') return typeof deps.messageCheck === 'function' ? await deps.messageCheck(name, args, out) : checkMessage(out);
    if (kind === 'flow') return checkFlow(out);
  } catch (e) { return { ok: false, what: kind, reason: 'could not check the claim: ' + String(e.message || e).slice(0, 120) }; }
  return null;
}


// ---- page and tab claims: only what a browser tool actually returned can be stated ----
// Every browser tool appends "[page] url=... title=... hash=... len=..." read from the live page. Those
// lines are the only source of truth for a page claim in a reply. The tab list a tool returned is the only
// source of truth for what tabs exist.
const facts = new Map();
const factsFor = (key) => { const k = String(key || 'job'); if (!facts.has(k)) facts.set(k, { pages: [], tabs: [] }); return facts.get(k); };

export function notePageFacts(key, name, out) {
  const s = String(out || '');
  const f = factsFor(key);
  const m = /\[page\] url=(\S+) title=(.*?) hash=([0-9a-f]+) len=(\d+)/.exec(s);
  if (m) f.pages.push({ url: m[1].slice(0, 200), title: m[2].slice(0, 120), hash: m[3], len: Number(m[4]), tool: name, at: Date.now() });
  // read_page answers in its own shape (`status 200`, `url ...`, `title ...`) with no [page] marker, and
  // that shape was never recorded, so a reply quoting the title it really read was flagged as a claim
  // that does not hold. Both shapes are recorded now; a title that is in neither is still flagged.
  else {
    // Any other fetch shape: a `title <text>` line plus a URL, and only when the output really is a page
    // fetch (a status line or a `look <url>` header), so a stray word "title" in some other tool's output
    // cannot become a page the reply may quote from.
    const isFetch = /^\s*status\s+\d+/m.test(s) || /^look\s+https?:\/\//m.test(s) || /^\s*url\s+https?:\/\//m.test(s);
    const t = /^\s*title\s+(.+)$/m.exec(s);
    const u = /https?:\/\/\S+/.exec(s);
    if (isFetch && u && t) f.pages.push({ url: u[0].slice(0, 200), title: t[1].trim().slice(0, 120), hash: '', len: s.length, tool: name, at: Date.now() });
  }
  if (String(name || '') === 'tabs' && !/^error:/.test(s)) {
    const rows = [...s.matchAll(/^([\w.-]{1,40})(?: \(active\))? (https?:\/\/\S+)/gm)].map((x) => x[1]);
    if (rows.length) f.tabs = [...new Set([...f.tabs, ...rows])];
    else if (/no extra tabs open/.test(s)) f.tabs = [...new Set([...f.tabs, 'main'])];
  }
  return f;
}

export const peekFacts = (key) => factsFor(key);
export const clearFacts = (key) => facts.delete(String(key || 'job'));

const TITLE_CLAIM = /(?:title|titled|title:)\s*["“'']([^"”'']{3,90})["”'']/gi;
const TITLE_CLAIM2 = /\bpage (?:ka )?title\s*(?:is|:)?\s*([A-Z][^.\n]{3,70})/gi;
const TAB_CLAIM = /\btabs?\b[^.\n]{0,20}?["“'']([\w.-]{1,30})["”'']/gi;

export function checkPageClaims(summary, key) {
  const f = factsFor(key);
  const bad = [];
  const titles = f.pages.map((p) => p.title.toLowerCase()).filter(Boolean);
  const claimTitles = [];
  // The second pattern can swallow the quotes around a title, which made a title the tool really
  // returned look like a different string; both patterns are stripped the same way now.
  const clean = (t) => String(t || '').trim().replace(/^[\s"\u201c'\u2018]+/, '').replace(/[\s"\u201d'\u2019.,;:]+$/, '');
  for (const re of [TITLE_CLAIM, TITLE_CLAIM2]) { let m; re.lastIndex = 0; while ((m = re.exec(String(summary || '')))) claimTitles.push(clean(m[1])); }
  for (const t of claimTitles) {
    const low = t.toLowerCase();
    if (!titles.some((x) => x.includes(low) || low.includes(x))) bad.push('the reply states the page title "' + t.slice(0, 60) + '" but no browser tool in this run returned that title');
  }
  const claimTabs = [];
  let m; TAB_CLAIM.lastIndex = 0;
  while ((m = TAB_CLAIM.exec(String(summary || '')))) claimTabs.push(m[1]);
  for (const t of claimTabs) {
    if (!f.tabs.length) { bad.push('the reply names the tab "' + t + '" but no tab tool ran in this run'); continue; }
    if (!f.tabs.includes(t)) bad.push('the reply names the tab "' + t + '" but the tab list a tool returned was: ' + f.tabs.join(', '));
  }
  return bad;
}

// ---- the flag that travels ----
const unproven = new Map();
export const noteUnproven = (key, entry) => {
  const k = String(key || 'job');
  if (!unproven.has(k)) unproven.set(k, []);
  const list = unproven.get(k);
  if (list.length < 20) list.push(String(entry || '').slice(0, 240));
  return list.length;
};
export const takeUnproven = (key) => { const k = String(key || 'job'); const l = unproven.get(k) || []; unproven.delete(k); return l; };
export const peekUnproven = (key) => (unproven.get(String(key || 'job')) || []).slice();

export const UNPROVEN_LINE = (list) => 'UNPROVEN: ' + (list || []).join('; ');

// Appended to the tool result the model sees, so it cannot narrate past it.
export function annotate(out, finding) {
  if (!finding || finding.ok) return String(out);
  return String(out) + '\n[NOT PROVEN: ' + finding.reason + '. Say so in plain words; do not present this as done.]';
}

// A summary that claims work the evidence does not support is stopped here.
export function guardSummary(summary, list) {
  const s = String(summary || '');
  if (!list || !list.length) return { summary: s, flagged: false };
  const line = 'Not proven, so not reported as done: ' + list.slice(0, 5).join('; ');
  if (s.includes('Not proven, so not reported as done')) return { summary: s, flagged: true };
  return { summary: (s ? s + '\n\n' : '') + line, flagged: true };
}

// ---- action claims: a reply sentence about a send, a file, a schedule or a job survives only if this
// run actually did it. The ledger is fed from the dispatch wrapper for every tool result, so no tool
// can skip it, and a sentence with no record behind it is dropped rather than annotated.
const ACT_KINDS = [
  ['send', /(^|_)(send|message|mail|email|whatsapp|discord|notify|reply|sms|live_view)(_|$)/i],
  ['file', /(^|_)(write_file|patch|edit_file|make_office_file|zip_files|download_file|media_download|video_trim|video_convert|video_compress|video_shorts|burn_subtitles|screen_record|image_resize|film_assemble|make_sound|generate_image|make_video|share_file)(_|$)/i],
  ['schedule', /(^|_)(schedule|cron|reminder|wake)(_|$)/i],
  ['job', /(^|_)(start_job|farm_task|job_start|delegate_job)(_|$)/i],
  ['found', /(^|_)(web_search|read_page|browse_look|obscura_fetch|web_extract|browser_open|browser_read|arxiv|news|wiki|read_document|site_inspect|pincode|ifsc|weather|currency|domain_check|dictionary|geocode|route|video_understand)(_|$)/i],
];
const ACT_CLAIMS = {
  send: /\b(bhej (diya|diya hai)|send kar diya|mail kar diya|email bhej diya|message bhej diya|msg bhej diya|sent (it|him|her|them|the)|i sent|mailed (it|him|her)|messaged him)\b/i,
  file: /\b(file (bana di|bana diya|likh di|likh diya|save kar di)|save kar diya|likh diya|file ready hai|created the file|wrote the file|saved the file)\b/i,
  schedule: /\b(schedule (bana diya|kar diya|set kar diya)|reminder (laga diya|set kar diya|set hai)|cron (laga diya|set kar diya)|scheduled it)\b/i,
  job: /\b(job (start kar diya|chala diya|chal raha hai|chal raha)|started (a |the )?(background )?job)\b/i,
  found: /(?!)/, // the real test for this kind is foundClaim(); this keeps the key in the list
};
// A fact the model says it found outside: a link, a paper id, a price, a count of results, a quoted
// title, or a written-out date. None of these may stay in a reply unless a tool in this same turn
// produced one. Shape-based on purpose, not a list of words: the failure this catches was
// "arxiv se 2 papers mil gaye" followed by two invented titles.
const FOUND_SHAPES = [
  /https?:\/\/[^\s)\]]+/i,
  /\barxiv:\s?\d{4}\.\d{4,5}/i,
  /\b10\.\d{4,9}\/[-._;()/:a-z0-9]+/i,
  /[\u20b9$\u20ac\u00a3]\s?\d[\d,.]*/,
  /\b\d+\s*(papers?|results?|records?|videos?|products?|items?|articles?|matches?|listings?|entries?|reviews?)\b/i,
  /\b(se|par|pe|from)\b[^.\n]{0,40}\b(mil gaye|mil gaya|mile|mila)\b/i,
  /\b(mil gaye|mil gaya|mile mujhe|maine dhoond|maine search|search kar liya|dhoondh liya|i found|i searched)\b/i,
  /\b\d{1,2}\s+(january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{4}\b/i,
  /\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2},?\s+\d{4}\b/i,
  /\b\d+(?:\.\d+)?\s?%\b[^.\n]{0,40}\b(off|discount|price|rate|increase|decrease)\b/i,
  /"\s?[A-Z0-9][^"\n]{23,}"/,
];
const foundClaim = (s) => FOUND_SHAPES.some((re) => re.test(String(s || '')));

const ACT_HONEST = {
  send: 'Is turn me maine koi message nahi bheja.',
  file: 'Is turn me koi file nahi likhi gayi.',
  schedule: 'Is turn me koi schedule ya reminder nahi bana.',
  job: 'Is turn me koi background job nahi chala.',
  found: 'Is turn me maine koi search ya page nahi khola, isliye upar ka koi link, paper, price ya number maine khud nahi dekha.',
};
const ACT_LEDGER = new Map();

export function actionKind(name) {
  for (const [k, re] of ACT_KINDS) if (re.test(String(name || ''))) return k;
  return null;
}

// Called for every tool result. A failed or unproven result is not evidence that the action happened.
export function noteAction(key, name, out) {
  const k = actionKind(name);
  if (!k) return;
  const s = String(out || '');
  if (!s || /^\s*error/i.test(s) || /NOT PROVEN|not proven/i.test(s) || /^\s*unknown tool/i.test(s)) return;
  const cur = ACT_LEDGER.get(key) || new Map();
  cur.set(k, (cur.get(k) || 0) + 1);
  ACT_LEDGER.set(key, cur);
}

export function actionFacts(key) {
  const m = ACT_LEDGER.get(key) || new Map();
  return { send: m.get('send') || 0, file: m.get('file') || 0, schedule: m.get('schedule') || 0, job: m.get('job') || 0, found: m.get('found') || 0 };
}

export function clearActions(key) { ACT_LEDGER.delete(key); }

// Drop every sentence that claims an action this run has no record of, and say plainly what did not happen.
// Some models print the tool call as text instead of making it. That block is not an answer, and what
// follows it is a result nothing produced, so it comes out before anything else is judged.
export function stripFakeToolCalls(text) {
  let s = String(text || '');
  const had = /<tool_call>|<tool name=|```tool/i.test(s);
  if (!had) return { text: s, had: false };
  s = s.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, ' ')
       .replace(/<tool_call>[\s\S]*$/i, ' ')
       .replace(/```(?:tool|tool_call)[\s\S]*?```/gi, ' ')
       .replace(/<tool\s+name=[^>]*>[\s\S]*?<\/tool>/gi, ' ')
       .replace(/<\/?(?:tool_call|tool|function_call)>/gi, ' ')
       .replace(/[ \t]{2,}/g, ' ')
       .replace(/\n{3,}/g, '\n\n')
       .trim();
  return { text: s, had: true };
}

export function stripActionClaims(text, key) {
  const s = String(text || '');
  if (!s) return s;
  const f = actionFacts(key);
  const claimTest = (k, x) => (k === 'found' ? foundClaim(x) : ACT_CLAIMS[k].test(x));
  const missing = Object.keys(ACT_CLAIMS).filter((k) => !f[k] && claimTest(k, s));
  if (!missing.length) return s;
  const kept = [];
  for (const line of s.split('\n')) {
    const sentences = line.split(/(?<=[.!?।])\s+/);
    const good = sentences.filter((x) => !missing.some((k) => claimTest(k, x)));
    if (good.join('').trim()) kept.push(good.join(' ').trim());
  }
  const body = kept.join('\n').trim();
  const honest = missing.map((k) => ACT_HONEST[k]).join(' ');
  return (body ? body + '\n\n' : '') + honest;
}
