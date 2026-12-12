// A small state graph: named nodes, edges, shared state, and a checkpoint after every node so a flow that
// dies can resume where it stopped instead of starting over. The behaviour is a port of the state-graph
// pattern (MIT, see THIRD-PARTY-NOTICES.md); no package is vendored and the upstream name appears nowhere
// in the product.
//
// What a checkpoint guarantees: the last completed node and the state after it are on disk. A node that was
// running when the process died is re-run on resume, so nodes must be safe to run twice (that is stated in
// the tool description too, so the model knows).
import fs from 'node:fs';
import * as J from './jobstate.js';
import path from 'node:path';

const dirOf = (root, runId) => path.join(root, '.graphs', String(runId || '').replace(/[^\w.-]/g, '_'));
const statePath = (root, runId) => path.join(dirOf(root, runId), 'state.json');

export function saveCheckpoint(root, runId, cp) {
  fs.mkdirSync(dirOf(root, runId), { recursive: true });
  fs.writeFileSync(statePath(root, runId), JSON.stringify(cp, null, 2));
  return cp;
}

export function loadCheckpoint(root, runId) {
  try { return JSON.parse(fs.readFileSync(statePath(root, runId), 'utf8')); } catch { return null; }
}

const graphs = new Map();
export function defineGraph(name, def) {
  const nodes = def && def.nodes ? def.nodes : {};
  const names = Object.keys(nodes);
  if (!names.length) return { error: 'a graph needs at least one node' };
  if (def.entry && !nodes[def.entry]) return { error: 'entry node ' + def.entry + ' does not exist' };
  for (const [n, node] of Object.entries(nodes)) {
    const next = node.next;
    if (next && typeof next === 'string' && !nodes[next] && next !== 'end') return { error: 'node ' + n + ' points at ' + next + ', which does not exist' };
    if (next && typeof next !== 'string' && typeof next !== 'function') return { error: 'node ' + n + ' has a next that is neither a node name nor a function' };
  }
  const g = { name, nodes, entry: def.entry || names[0], ...def };
  graphs.set(name, g);
  return { graph: g, names };
}
export const listGraphs = () => [...graphs.keys()];
export const getGraph = (name) => graphs.get(String(name)) || null;

// One node, then decide where to go. The node gets (state, {node, runId, root}) and returns a partial state.
async function stepNode(g, name, state, ctx) {
  const node = g.nodes[name];
  if (!node || typeof node.run !== 'function') throw new Error('node ' + name + ' has no run function');
  const partial = await node.run(state, ctx);
  const nextState = { ...state, ...(partial && typeof partial === 'object' ? partial : {}) };
  let next = node.next;
  if (typeof next === 'function') next = await next(nextState, ctx);
  if (next === undefined || next === null) next = 'end';
  return { state: nextState, next };
}

// Run (or resume) until the graph ends or a node throws. Every completed node is checkpointed first.
export async function runGraph(name, { input = {}, runId, root = process.cwd(), resume = false, maxNodes = 40 } = {}) {
  const g = getGraph(name);
  if (!g) return { ok: false, error: 'no graph called ' + name + ' (have: ' + (listGraphs().join(', ') || 'none') + ')' };
  const id = runId || (name + '-' + Date.now().toString(36));
  let cp = resume ? loadCheckpoint(root, id) : null;
  let state = cp ? cp.state : { ...input };
  let at = cp ? cp.next : g.entry;
  const trace = [];
  let guard = 0;
  while (at && at !== 'end') {
    if (++guard > maxNodes) { const e = { ok: false, error: 'stopped after ' + maxNodes + ' nodes', runId: id, state, at }; return e; }
    try {
      const { state: nextState, next } = await stepNode(g, at, state, { node: at, runId: id, root });
      state = nextState;
      // The checkpoint keeps its own shape (resume reads it), and now carries the shared status so a
      // caller can tell a finished run from one still going.
      cp = saveCheckpoint(root, id, { runId: id, graph: name, done: next === 'end', status: next === 'end' ? J.STATUS.done : J.STATUS.running, at, next, state, at_time: new Date().toISOString(), trace: [...(cp ? cp.trace || [] : []), at].slice(-50) });
      trace.push(at);
      at = next;
    } catch (e) {
      // the checkpoint keeps the last completed node, so a resume does not repeat what already worked
      const err = String(e && e.message ? e.message : e).slice(0, 400);
      // The failure is classified with the shared rules, so a transient node failure (the network, the
      // provider) is not read the same way as a permanent one (bad input, a missing file).
      const failure = J.classifyError(err);
      saveCheckpoint(root, id, { ...(cp || { runId: id, graph: name, state, trace }), at, status: J.STATUS.failed, failure, error: err, at_time: new Date().toISOString() });
      return { ok: false, error: 'node ' + at + ' failed: ' + err, runId: id, state, at, failure };
    }
  }
  saveCheckpoint(root, id, { runId: id, graph: name, done: true, next: 'end', state, at_time: new Date().toISOString(), trace });
  return { ok: true, runId: id, state, trace };
}

export function graphStatus(runId, { root = process.cwd() } = {}) {
  const cp = loadCheckpoint(root, runId);
  if (!cp) return 'error: no run called ' + String(runId).slice(0, 40);
  return 'run ' + cp.runId + ' (' + cp.graph + '): ' + (cp.done ? 'done' : cp.error ? 'stopped at ' + cp.at + ' with: ' + cp.error : 'at node ' + cp.at + ', next ' + cp.next) + '\ncompleted nodes: ' + (cp.trace || []).join(' -> ');
}

// ---- the tools ----
export async function graphTool(name, a = {}, ctx = {}) {
  const root = ctx.root || process.cwd();
  try {
    if (name === 'graph_run') {
      const r = await runGraph(String(a.flow || a.graph || ''), { input: a.input || {}, runId: a.run_id, root });
      return r.ok ? 'flow ' + String(a.flow) + ' finished (' + (r.trace || []).length + ' nodes, run ' + r.runId + ')\n' + JSON.stringify(r.state).slice(0, 1500) : 'error: ' + r.error + (r.runId ? ' (run ' + r.runId + ', resume with graph_resume)' : '');
    }
    if (name === 'graph_resume') {
      const cp = loadCheckpoint(root, a.run_id);
      if (!cp) return 'error: no run called ' + String(a.run_id).slice(0, 40);
      if (cp.done) return 'that run already finished at ' + (cp.trace || []).length + ' nodes; nothing to resume';
      const r = await runGraph(cp.graph, { runId: a.run_id, root, resume: true });
      return r.ok ? 'resumed and finished (' + (r.trace || []).length + ' nodes, run ' + r.runId + ')\n' + JSON.stringify(r.state).slice(0, 1500) : 'error: ' + r.error;
    }
    if (name === 'graph_status') return graphStatus(a.run_id, { root });
    if (name === 'graph_list') { const l = listGraphs(); return l.length ? 'flows: ' + l.join(', ') : 'no flows defined yet'; }
    return 'error: unknown tool ' + name;
  } catch (e) { return 'error: ' + String(e.message || e).slice(0, 200); }
}

const g = (name, description, props = {}, required = []) => ({ name, description, parameters: { type: 'object', properties: props, required } });
export const TOOLS_GRAPH = [
  g('graph_run', 'Ek defined flow (nodes + edges) chalao. Har node ke baad checkpoint banta hai, isliye beech me rukne par bhi kaam dobara shuru nahi hota.', { flow: { type: 'string' }, input: { type: 'object' }, run_id: { type: 'string' } }, ['flow']),
  g('graph_resume', 'Ruka hua flow wahin se chalao jahan ruka tha. Node dobara chal sakta hai, isliye flow ke nodes idempotent hone chahiye.', { run_id: { type: 'string' } }, ['run_id']),
  g('graph_status', 'Kisi run ka checkpoint: kaunsa node, kya error, kaunse node ho gaye.', { run_id: { type: 'string' } }, ['run_id']),
  g('graph_list', 'Defined flows ki list.', {}),
].map((t) => ({ type: 'function', function: t }));
export const GRAPHNAMES = new Set(TOOLS_GRAPH.map((t) => t.function.name));
