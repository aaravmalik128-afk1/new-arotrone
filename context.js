// The context engine: what actually goes into the prompt for THIS turn, instead of the same list every
// turn. Two things are chosen per turn - which skills are described in full and which are named only -
// and the choice is written down in work/context.log so it can be checked instead of believed.
//
// Deliberately simple and explainable: word overlap with the turn, with a floor so a turn that matches
// nothing still gets a few general skills. No model call, no embeddings, no cost.
import fs from 'node:fs';
import path from 'node:path';

const STOP = new Set(('a an the and or but if then than that this these those for with without from into onto about over under again also just only very more most some any all not can could should would will shall may might must do does did doing done have has had having i me my we our you your he she it its they them their is are was were be been being of in on at to as by so such what which who whom when where why how use using used make made get got new old').split(' '));
export const tokens = (s) => [...new Set(String(s || '').toLowerCase().match(/[a-z0-9]{3,}/g) || [])].filter((t) => !STOP.has(t));

// Score one skill's name+description against the turn. A name hit is worth more than a description hit.
export function scoreSkill(text, name, desc) {
  const t = tokens(text);
  if (!t.length) return 0;
  const n = new Set(tokens(name.replace(/[-_]/g, ' ')));
  const d = new Set(tokens(desc));
  let s = 0;
  for (const w of t) { if (n.has(w)) s += 3; else if (d.has(w)) s += 1; }
  return s;
}

// Pick the skills to describe in full. `k` of them, best first, and always at least `floor` when the
// turn matches nothing (so a general question still sees the library).
export function pick(text, lib, { k = 4, floor = 3 } = {}) {
  const rows = Object.entries(lib).map(([name, v]) => ({ name, desc: String(v.desc || ''), score: scoreSkill(text, name, v.desc) }));
  rows.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  const hit = rows.filter((r) => r.score > 0);
  const use = (hit.length >= floor ? hit : rows).slice(0, k);
  return { use, rest: rows.filter((r) => !use.includes(r)) };
}

// The block that goes into the prompt: full descriptions for the picks, names only for the rest.
export function render(text, lib, opts = {}) {
  const { use, rest } = pick(text, lib, opts);
  const lines = use.map((r) => '- ' + r.name + ': ' + r.desc);
  if (rest.length) lines.push('- also available, name only (use_skill <name> loads it): ' + rest.map((r) => r.name).join(', '));
  return { text: lines.join('\n'), picked: use.map((r) => r.name), total: use.length + rest.length };
}

// Written down so a claim about context can be checked: one line per turn.
export function log(root, entry) {
  try {
    const dir = process.env.HUB_WORK || '/home/container/work';
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'context.log'), JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
  } catch {}
  return entry;
}
