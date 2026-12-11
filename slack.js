// Slack connector: his own workspace Arotron (team T0CRK7YUC94) through the "Arow" bot he installed.
// The bot token lives in data/slacktoken, outside the git checkout, so a deploy cannot delete it.
// This file can list channels, read a channel's messages, and post one message to a channel he names.
// It cannot delete, archive, invite, kick or change anything in the workspace: the method allowlist
// below is the whole surface, and a test pins it.
import fs from 'node:fs';
import path from 'node:path';

const DATA = () => process.env.HUB_DATA || '/home/container/data';
const TOKEN_FILE = () => path.join(DATA(), 'slacktoken');

export function token() {
  try { const t = fs.readFileSync(TOKEN_FILE(), 'utf8').trim(); return t || ''; } catch { return ''; }
}

export const connected = () => Boolean(token());
export const workspace = () => 'Arotron (T0CRK7YUC94)';

// The only Slack methods this connector may ever call.
export const ALLOWED = new Set([
  'auth.test',
  'conversations.list',
  'conversations.history',
  'conversations.replies',
  'conversations.join',
  'chat.postMessage',
  'chat.getPermalink',
]);

export async function api(method, params = {}) {
  const m = String(method || '');
  if (!ALLOWED.has(m)) throw new Error('slack method ' + m + ' is not allowed by this connector');
  const t = token();
  if (!t) throw new Error('slack is not connected: data/slacktoken is missing');
  const r = await fetch('https://slack.com/api/' + m, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + t, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  let j = {};
  try { j = await r.json(); } catch { j = {}; }
  if (!r.ok || j.ok === false) throw new Error('slack ' + m + ' failed: ' + (j.error || ('http ' + r.status)));
  return j;
}

let cache = { at: 0, list: [] };

export async function channels(fresh = false) {
  if (!fresh && cache.list.length && Date.now() - cache.at < 5 * 60 * 1000) return cache.list;
  const j = await api('conversations.list', { types: 'public_channel,private_channel', limit: '200', exclude_archived: 'true' });
  const list = (j.channels || []).map((c) => ({ id: c.id, name: c.name, member: Boolean(c.is_member) }));
  cache = { at: Date.now(), list };
  return list;
}

const nameOf = (s) => String(s || '').trim().replace(/^#/, '').toLowerCase();

// A channel is either an id we can see, or a name that exists in this workspace. Anything else is
// refused before any message call is made, so a typo can never post somewhere else.
export async function resolve(channel) {
  const want = String(channel || '').trim();
  if (!want) throw new Error('which channel? give a name like all-arotron or a channel id like C0CSFHY4CDN');
  const list = await channels();
  const byId = list.find((c) => c.id === want);
  if (byId) return byId;
  const byName = list.find((c) => c.name === nameOf(want));
  if (byName) return byName;
  throw new Error('no channel named "' + want + '" in ' + workspace() + ' (known: ' + (list.map((c) => c.name).join(', ') || 'none') + ')');
}

export async function list() {
  const chans = await channels(true);
  if (!chans.length) return 'slack (' + workspace() + '): no channels the bot can see yet';
  return 'slack (' + workspace() + '), ' + chans.length + ' channel' + (chans.length === 1 ? '' : 's') + ':\n' +
    chans.map((c) => '#' + c.name + ' (' + c.id + ')' + (c.member ? '' : ' - bot not in it yet')).join('\n');
}

export async function join(channel) {
  const ch = await resolve(channel);
  if (ch.member) return 'the bot is already in #' + ch.name;
  await api('conversations.join', { channel: ch.id });
  cache = { at: 0, list: [] };
  return 'joined #' + ch.name + ' (' + ch.id + ')';
}

const clean = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

export async function history(channel, count = 10) {
  const n = Math.max(1, Math.min(50, Number(count) || 10));
  const ch = await resolve(channel);
  if (!ch.member) return 'the bot is not in #' + ch.name + ' yet, so it cannot read it (run action=join first)';
  const j = await api('conversations.history', { channel: ch.id, limit: String(n) });
  const msgs = (j.messages || []).slice().reverse();
  if (!msgs.length) return '#' + ch.name + ': no messages yet';
  return '#' + ch.name + ', newest ' + msgs.length + ':\n' + msgs.map((m) => {
    const who = m.user || m.bot_id || 'unknown';
    const when = new Date(Number(m.ts) * 1000).toISOString();
    return when + ' | ' + who + ' | ' + clean(m.text, 400);
  }).join('\n');
}

export async function post(channel, text) {
  const body = String(text || '').trim();
  if (!body) throw new Error('post needs the message text');
  if (body.length > 3900) throw new Error('that message is ' + body.length + ' characters, Slack takes about 4000; split it');
  const ch = await resolve(channel);
  const j = await api('chat.postMessage', { channel: ch.id, text: body, unfurl_links: 'false' });
  let link = '';
  try { link = (await api('chat.getPermalink', { channel: ch.id, message_ts: j.ts })).permalink || ''; } catch {}
  return 'posted to #' + ch.name + ' (' + ch.id + ') at ts=' + j.ts + (link ? '\n' + link : '');
}

// One entry point for the tool layer.
export async function run(a = {}) {
  const act = String(a.action || 'channels').toLowerCase();
  if (!connected()) return 'slack is not connected yet: no bot token in data/slacktoken';
  try {
    if (act === 'channels' || act === 'list') return await list();
    if (act === 'join') return await join(a.channel);
    if (act === 'history' || act === 'read') return await history(a.channel, a.count);
    if (act === 'post' || act === 'send') return await post(a.channel, a.text);
    return 'slack: unknown action ' + act + ' (use channels, history, post or join)';
  } catch (e) {
    return 'slack error: ' + (e?.message || e);
  }
}
