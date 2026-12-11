// The todo list the model keeps itself: one small file, edited a step at a time, so a multi-step job
// survives across turns and nothing gets dropped between them. Deliberately dumb: text, a state and a
// time, no nesting and no owners, because the model is the only reader.
import fs from 'node:fs';
import path from 'node:path';

const FILE = () => path.join(process.env.HUB_DATA || '/home/container/data', 'todos.json');
const read = () => { try { const j = JSON.parse(fs.readFileSync(FILE(), 'utf8')); return Array.isArray(j) ? j : []; } catch { return []; } };
const write = (a) => { try { fs.mkdirSync(path.dirname(FILE()), { recursive: true }); fs.writeFileSync(FILE() + '.tmp', JSON.stringify(a, null, 1)); fs.renameSync(FILE() + '.tmp', FILE()); return true; } catch { return false; } };
const nextId = (a) => (a.reduce((m, t) => Math.max(m, Number(t.id) || 0), 0) + 1);
const line = (t) => '#' + t.id + ' [' + t.state + '] ' + t.text + (t.at ? ' (' + String(t.at).slice(0, 16).replace('T', ' ') + ')' : '');

export function add(text) {
  const t = String(text || '').trim();
  if (!t) return { error: 'text required' };
  const a = read();
  const item = { id: nextId(a), text: t.slice(0, 500), state: 'open', at: new Date().toISOString() };
  a.push(item); write(a);
  return { item };
}
export function list(all = false) {
  const a = read();
  const use = all ? a : a.filter((t) => t.state !== 'done');
  return { todos: use, open: a.filter((t) => t.state !== 'done').length, done: a.filter((t) => t.state === 'done').length };
}
export function done(id) {
  const a = read(); const t = a.find((x) => Number(x.id) === Number(id));
  if (!t) return { error: 'no todo #' + id };
  t.state = 'done'; t.done_at = new Date().toISOString(); write(a);
  return { item: t };
}
export function remove(id) {
  const a = read(); const i = a.findIndex((x) => Number(x.id) === Number(id));
  if (i < 0) return { error: 'no todo #' + id };
  const [t] = a.splice(i, 1); write(a);
  return { item: t };
}
export function clear() { const n = read().filter((t) => t.state === 'done').length; write(read().filter((t) => t.state !== 'done')); return { removed: n }; }
export const fmt = line;
