// Notion connector: his own workspace "Aarav Malik's Space" through the "Arow" internal integration.
// The token lives in data/notiontoken, outside the git checkout, so a deploy cannot delete it.
// A Notion internal integration only sees pages that were explicitly shared with it, so an empty
// search here is the correct answer, not a bug. Read only: this file can never write to his Notion.
import fs from 'node:fs';
import path from 'node:path';

const DATA = () => process.env.HUB_DATA || '/home/container/data';
const TOKEN_FILE = () => path.join(DATA(), 'notiontoken');
const VERSION = '2022-06-28';

export function token() {
  try { const t = fs.readFileSync(TOKEN_FILE(), 'utf8').trim(); return t || ''; } catch { return ''; }
}
export const connected = () => Boolean(token());

// Every call this connector may make. Reads only: no page, block or database is ever created or changed.
export function routeAllowed(method, route) {
  const r = String(route || '').split('?')[0];
  if (method === 'GET' && r === '/v1/users/me') return true;
  if (method === 'POST' && r === '/v1/search') return true;
  if (method === 'GET' && /^\/v1\/blocks\/[^/]+\/children$/.test(r)) return true;
  if (method === 'GET' && /^\/v1\/pages\/[^/]+$/.test(r)) return true;
  return false;
}

export const ALLOWED = ['GET /v1/users/me', 'POST /v1/search', 'GET /v1/blocks/<id>/children', 'GET /v1/pages/<id>'];

async function call(method, route, body) {
  if (!routeAllowed(method, route)) {
    throw new Error('notion route ' + method + ' ' + route + ' is not allowed by this connector');
  }
  const t = token();
  if (!t) throw new Error('notion is not connected: data/notiontoken is missing');
  const r = await fetch('https://api.notion.com' + route, {
    method,
    headers: {
      authorization: 'Bearer ' + t,
      'notion-version': VERSION,
      'content-type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let j = {};
  try { j = await r.json(); } catch { j = {}; }
  if (!r.ok) throw new Error('notion ' + route + ' failed: ' + (j.message || j.code || ('http ' + r.status)));
  return j;
}

const plain = (rich) => (rich || []).map((x) => x?.plain_text || '').join('');

export async function me() {
  const j = await call('GET', '/v1/users/me');
  const owner = j.bot?.owner?.type || 'unknown';
  return 'notion: signed in as "' + (j.name || 'unnamed') + '" (' + (j.type || 'bot') + '), owner ' + owner + '. It only sees pages that were shared with it.';
}

export async function search(query = '', count = 10) {
  const n = Math.max(1, Math.min(50, Number(count) || 10));
  const j = await call('POST', '/v1/search', { query: String(query || ''), page_size: n });
  const items = j.results || [];
  if (!items.length) {
    return 'notion: nothing is shared with this integration yet' + (query ? ' for "' + query + '"' : '') +
      '. That is the correct answer for an internal integration: a page has to be shared with "Arow" in Notion before it can be seen here.';
  }
  return 'notion, ' + items.length + ' result' + (items.length === 1 ? '' : 's') + ':\n' + items.map((it) => {
    const title = plain(it.title) || plain(it.properties?.title?.title) || (it.properties?.Name?.title ? plain(it.properties.Name.title) : '') || '(untitled)';
    return [it.object, it.id, title, it.url || ''].join(' | ');
  }).join('\n');
}

export async function page(id) {
  const pid = String(id || '').trim();
  if (!pid) throw new Error('page needs the page id from a search result');
  const j = await call('GET', '/v1/blocks/' + encodeURIComponent(pid) + '/children?page_size=100');
  const blocks = j.results || [];
  const text = blocks.map((b) => {
    const body = b[b.type];
    if (!body) return '';
    const rich = body.rich_text || body.text || [];
    const line = plain(rich);
    if (!line) return '';
    return b.type === 'heading_1' ? '# ' + line : b.type === 'heading_2' ? '## ' + line : b.type === 'heading_3' ? '### ' + line : line;
  }).filter(Boolean);
  if (!text.length) return 'notion page ' + pid + ': no readable text blocks (the page may be empty or not shared with the integration)';
  return 'notion page ' + pid + ':\n' + text.join('\n').slice(0, 8000);
}

export async function run(a = {}) {
  const act = String(a.action || 'me').toLowerCase();
  if (!connected()) return 'notion is not connected yet: no integration token in data/notiontoken';
  try {
    if (act === 'me' || act === 'whoami') return await me();
    if (act === 'search' || act === 'list') return await search(a.query, a.count);
    if (act === 'page' || act === 'read') return await page(a.id || a.page_id);
    return 'notion: unknown action ' + act + ' (use me, search or page)';
  } catch (e) {
    return 'notion error: ' + (e?.message || e);
  }
}
