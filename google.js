// Google Workspace connector: his own Google account over OAuth (gmail.readonly + gmail.send +
// calendar.readonly + calendar.events + drive.file). The refresh token lives in data/googleoauth.json,
// which is outside the git checkout so a deploy cannot delete it. Reading is the default; the only
// writes this file can make are the ones he asked for: send one mail, create or change one calendar
// event, and touch only Drive files this app itself created.
import fs from 'node:fs';
import path from 'node:path';

const DATA = () => process.env.HUB_DATA || '/home/container/data';
const TOKEN_FILE = () => path.join(DATA(), 'googleoauth.json');

export function creds() {
  try { return JSON.parse(fs.readFileSync(TOKEN_FILE(), 'utf8')); } catch { return null; }
}

export const connected = () => Boolean(creds()?.refresh_token);
export const account = () => creds()?.account || '';

let cache = { at: 0, token: '' };

export async function accessToken() {
  const c = creds();
  if (!c?.refresh_token) throw new Error('google is not connected: data/googleoauth.json is missing a refresh token');
  if (cache.token && Date.now() - cache.at < 45 * 60 * 1000) return cache.token;
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: c.client_id,
      client_secret: c.client_secret,
      refresh_token: c.refresh_token,
      grant_type: 'refresh_token',
    }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error('google token refresh failed: ' + (j.error_description || j.error || r.status));
  cache = { at: Date.now(), token: j.access_token };
  return j.access_token;
}

async function gapiPost(url, body, ctype = 'application/json') {
  const t = await accessToken();
  const r = await fetch(url, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + t, 'content-type': ctype },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  let j = {};
  try { j = await r.json(); } catch { j = {}; }
  if (!r.ok) throw new Error('google api ' + r.status + ': ' + (j?.error?.message || j?.error || 'unknown error'));
  return j;
}

async function gapi(url) {
  const t = await accessToken();
  const r = await fetch(url, { headers: { authorization: 'Bearer ' + t } });
  const j = await r.json();
  if (!r.ok) throw new Error('google api ' + r.status + ': ' + (j?.error?.message || 'unknown error'));
  return j;
}

const b64 = (s) => Buffer.from(String(s || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');

function headerOf(msg, name) {
  const h = msg?.payload?.headers || [];
  const hit = h.find((x) => String(x.name).toLowerCase() === name.toLowerCase());
  return hit ? hit.value : '';
}

// Walk the MIME tree and collect the first text/plain body (falls back to text/html stripped to text).
function bodyOf(payload) {
  if (!payload) return '';
  const out = [];
  const walk = (p) => {
    if (!p) return;
    const mime = String(p.mimeType || '');
    if (p.body?.data && (mime === 'text/plain' || mime === '')) out.push({ kind: mime || 'text/plain', text: b64(p.body.data) });
    else if (p.body?.data && mime === 'text/html') out.push({ kind: 'text/html', text: b64(p.body.data) });
    for (const part of p.parts || []) walk(part);
  };
  walk(payload);
  const plain = out.find((x) => x.kind === 'text/plain');
  if (plain) return plain.text;
  const html = out.find((x) => x.kind === 'text/html');
  if (!html) return '';
  return html.text
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function inbox(count = 5, query = '') {
  const n = Math.max(1, Math.min(25, Number(count) || 5));
  const q = String(query || '').trim();
  const list = await gapi(
    'https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=' + n +
    (q ? '&q=' + encodeURIComponent(q) : '')
  );
  const ids = (list.messages || []).map((m) => m.id);
  const rows = [];
  for (const id of ids) {
    const m = await gapi(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/' + id +
      '?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date'
    );
    rows.push([m.id, headerOf(m, 'Subject') || '(no subject)', headerOf(m, 'From'), headerOf(m, 'Date')].join(' | '));
  }
  if (!rows.length) return 'gmail (' + account() + '): no messages' + (q ? ' matched "' + q + '"' : ' in the inbox');
  return 'gmail (' + account() + '), newest ' + rows.length + ':\n' + rows.join('\n');
}

export async function read(id) {
  const mid = String(id || '').trim();
  if (!mid) throw new Error('read needs the message id from the inbox listing');
  const m = await gapi('https://gmail.googleapis.com/gmail/v1/users/me/messages/' + encodeURIComponent(mid) + '?format=full');
  const text = bodyOf(m.payload);
  const head = ['id: ' + m.id, 'from: ' + headerOf(m, 'From'), 'to: ' + headerOf(m, 'To'), 'date: ' + headerOf(m, 'Date'), 'subject: ' + (headerOf(m, 'Subject') || '(no subject)')].join('\n');
  return head + '\n\n' + (text || '(no text part found in this message)').slice(0, 8000);
}

export async function calendar(count = 5) {
  const n = Math.max(1, Math.min(25, Number(count) || 5));
  const t = new Date().toISOString();
  const j = await gapi(
    'https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=' + n +
    '&singleEvents=true&orderBy=startTime&timeMin=' + encodeURIComponent(t)
  );
  const items = j.items || [];
  if (!items.length) return 'calendar (' + account() + '): no upcoming events on the primary calendar right now';
  return 'calendar (' + account() + '), next ' + items.length + ':\n' + items.map((e) => {
    const when = e.start?.dateTime || e.start?.date || '';
    return [when, e.summary || '(no title)', e.location || ''].filter(Boolean).join(' | ');
  }).join('\n');
}


const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

export function checkSend({ to, subject, body }) {
  const rcpt = String(to || '').trim();
  if (!rcpt) throw new Error('send needs a recipient address');
  if (!EMAIL_RE.test(rcpt)) throw new Error('"' + rcpt + '" is not an email address');
  const subj = String(subject || '').trim();
  if (!subj) throw new Error('send needs a subject');
  if (subj.length > 200) throw new Error('subject is too long');
  const text = String(body || '').trim();
  if (!text) throw new Error('send needs a message body');
  if (text.length > 20000) throw new Error('body is ' + text.length + ' characters, keep it under 20000');
  return { rcpt, subj, text };
}

export async function send({ to, subject, body }) {
  const { rcpt, subj, text } = checkSend({ to, subject, body });
  const c = creds();
  const raw = [
    'From: ' + (c?.account || 'me'),
    'To: ' + rcpt,
    'Subject: ' + subj,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    text,
  ].join('\r\n');
  const encoded = Buffer.from(raw, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const j = await gapiPost('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', { raw: encoded });
  return 'sent to ' + rcpt + ' (id ' + j.id + ', thread ' + j.threadId + ')\nsubject: ' + subj;
}

export async function createEvent({ summary, start, end, location, description }) {
  const title = String(summary || '').trim();
  if (!title) throw new Error('createEvent needs a title');
  const s = String(start || '').trim();
  const e = String(end || '').trim();
  if (!s || !e) throw new Error('createEvent needs start and end (ISO like 2026-12-12T10:00:00+05:30)');
  const body = {
    summary: title.slice(0, 200),
    start: s.includes('T') ? { dateTime: s, timeZone: 'Asia/Kolkata' } : { date: s },
    end: e.includes('T') ? { dateTime: e, timeZone: 'Asia/Kolkata' } : { date: e },
  };
  if (location) body.location = String(location).slice(0, 200);
  if (description) body.description = String(description).slice(0, 4000);
  const j = await gapiPost('https://www.googleapis.com/calendar/v3/calendars/primary/events', body);
  return 'event created: ' + (j.summary || title) + '\nstarts ' + (j.start?.dateTime || j.start?.date) + ' ends ' + (j.end?.dateTime || j.end?.date) + '\nid: ' + j.id + (j.htmlLink ? '\n' + j.htmlLink : '');
}

export async function drive(count = 10) {
  const n = Math.max(1, Math.min(50, Number(count) || 10));
  const j = await gapi('https://www.googleapis.com/drive/v3/files?pageSize=' + n + '&fields=' + encodeURIComponent('files(id,name,mimeType,modifiedTime,webViewLink)'));
  const files = j.files || [];
  if (!files.length) return 'drive: no files yet that this app created (the drive.file scope only sees those, not his whole Drive)';
  return 'drive, ' + files.length + ' file' + (files.length === 1 ? '' : 's') + ':\n' + files.map((f) => [f.id, f.name, f.mimeType, f.modifiedTime, f.webViewLink || ''].join(' | ')).join('\n');
}

export async function driveRead(id) {
  const fid = String(id || '').trim();
  if (!fid) throw new Error('driveRead needs a file id from the drive listing');
  const t = await accessToken();
  const r = await fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fid) + '?alt=media', { headers: { authorization: 'Bearer ' + t } });
  const text = await r.text();
  if (!r.ok) throw new Error('drive read ' + r.status + ': ' + text.slice(0, 200));
  return 'drive file ' + fid + ' (' + text.length + ' bytes):\n' + text.slice(0, 8000);
}

// One entry point for the tool layer.
export async function run(a = {}) {
  const act = String(a.action || 'inbox').toLowerCase();
  if (!connected()) return 'google is not connected yet: no refresh token in data/googleoauth.json';
  if (act === 'inbox' || act === 'list') return inbox(a.count, a.query);
  if (act === 'search') return inbox(a.count || 5, a.query || a.q);
  if (act === 'read' || act === 'message') return read(a.id);
  if (act === 'calendar' || act === 'events') return calendar(a.count);
  try {
    if (act === 'send') return await send({ ...a, body: a.body ?? a.text });
    if (act === 'create_event' || act === 'event') return await createEvent(a);
    if (act === 'drive' || act === 'files') return await drive(a.count);
    if (act === 'drive_read') return await driveRead(a.id);
  } catch (e) {
    return 'google error: ' + (e?.message || e);
  }
  return 'google: unknown action ' + act + ' (use inbox, search, read, calendar, send, create_event, drive or drive_read)';
}
