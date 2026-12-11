// Dynamic webhook subscriptions: an outside service posts to /hook/<id> and the payload becomes a turn
// for Arow. The id is the only thing in the URL and it is random, so an endpoint can be handed out
// without handing out the hub token.
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { touchState } from './state.js';
const DEFAULT_BASE = 'http://localhost:8787';
const DATA = () => process.env.HUB_DATA || '/home/container/data';
const HM = () => path.join(DATA(), 'hubmem');
const FILE = () => path.join(HM(), 'webhooks.json');
const EV = () => path.join(HM(), 'webhook-events.jsonl');
// The secret is a credential, so it does not live in webhooks.json: a backup archives that folder and a
// backup must never carry a working secret. It sits in its own file, which the backup leaves out.
const SEC = () => path.join(HM(), 'webhook-secrets.json');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const save = (o) => { try { fs.mkdirSync(HM(), { recursive: true }); fs.writeFileSync(FILE(), JSON.stringify(o, null, 1)); touchState(); } catch (e) { console.log('webhook save err', String(e.message).slice(0, 80)); } };
const load = () => readJson(FILE(), {});
const loadSec = () => readJson(SEC(), {});
const saveSec = (o) => { try { fs.mkdirSync(HM(), { recursive: true }); fs.writeFileSync(SEC(), JSON.stringify(o)); } catch (e) { console.log('webhook secret save err', String(e.message).slice(0, 80)); } };
export const listWebhooks = () => Object.entries(load()).map(([id, v]) => ({ id, ...v }));
export const getWebhook = (id) => {
  const k = String(id || ''); const all = load(); const h = all[k];
  if (!h) return null;
  const sec = loadSec();
  if (!sec[k] && h.secret) { sec[k] = h.secret; saveSec(sec); delete h.secret; save(all); }
  return { ...h, secret: sec[k] || '' };
};
export function addWebhook({ name = '', secret = '' } = {}) {
  const id = crypto.randomBytes(9).toString('hex');
  // The URL alone is not enough: it travels through logs and chat, so every endpoint also carries a
  // secret the sender must repeat in x-arow-secret.
  secret = String(secret || '').trim() || crypto.randomBytes(16).toString('hex');
  const all = load();
  all[id] = { name: String(name || 'webhook').slice(0, 40), created: new Date().toISOString(), count: 0, seen: [] };
  save(all);
  const sec = loadSec(); sec[id] = String(secret).slice(0, 80); saveSec(sec);
  return { id, name: all[id].name, secret: sec[id] };
}
export function removeWebhook(id) {
  const all = load(); const k = String(id || '');
  if (!all[k]) return false;
  delete all[k]; save(all);
  const sec = loadSec(); delete sec[k]; saveSec(sec);
  return true;
}
// A replayed event must not run twice: the sender names the event and the hub remembers the last 200.
export function eventSeen(id, eventId) {
  const all = load(); const h = all[String(id || '')];
  if (!h || !eventId) return false;
  return (h.seen || []).includes(String(eventId));
}
export function recordEvent(id, payload, headers = {}, eventId = '') {
  const all = load(); const k = String(id || '');
  if (!all[k]) return null;
  if (eventId) { all[k].seen = [...(all[k].seen || []), String(eventId)].slice(-200); }
  all[k].count = (all[k].count || 0) + 1; all[k].lastAt = new Date().toISOString();
  save(all);
  const rec = { ts: new Date().toISOString(), id: k, from: String(headers['user-agent'] || '').slice(0, 80), payload: JSON.stringify(payload).slice(0, 4000), n: all[k].count };
  try { fs.appendFileSync(EV(), JSON.stringify(rec) + '\n'); } catch {}
  return rec;
}
export function recentEvents(id, n = 5) {
  let lines = [];
  try { lines = fs.readFileSync(EV(), 'utf8').trim().split('\n').filter(Boolean); } catch {}
  return lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((x) => x && (!id || x.id === String(id))).slice(-n).reverse();
}
// The base a webhook URL is built on. A trycloudflare quick tunnel is not one: it can die, and a
// webhook URL that silently stops arriving is a broken promise. So: an explicit base file or env,
// never the tunnel.
export function publicBase() {
  const ok = (v) => /^https?:\/\//.test(v) && !/trycloudflare\.com/.test(v);
  let b = '';
  try { b = fs.readFileSync(path.join(HM(), 'public_base'), 'utf8').trim(); } catch {}
  if (ok(b)) return b.replace(/\/$/, '');
  b = String(process.env.PUBLIC_BASE || '').trim();
  if (ok(b)) return b.replace(/\/$/, '');
  // The default lives in the repo, not only in the box's data folder: a setting that disappears when a
  // box is recreated is the same trap as a tunnel URL. The box file or PUBLIC_BASE still wins, and a
  // trycloudflare base is never used because a quick tunnel can die under a promise.
  return DEFAULT_BASE;
}
export const hookLine = (h) => `${h.id}  ${h.name}  events ${h.count || 0}${h.lastAt ? '  last ' + String(h.lastAt).slice(0, 16) : ''}`;
