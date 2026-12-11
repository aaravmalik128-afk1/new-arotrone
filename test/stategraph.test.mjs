// The state graph: nodes, edges, shared state, a checkpoint after every node, and a resume that survives a
// killed process. The kill test is a real child process that exits mid-flow.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { defineGraph, runGraph, loadCheckpoint, graphStatus, graphTool, listGraphs, GRAPHNAMES } from '../stategraph.js';

let n = 0; const ok = (m) => { n++; console.log('  ok ' + n + ' ' + m); };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-'));

// a graph that does three real steps and writes a file at each one
const build = (opts = {}) => defineGraph('signup', {
  entry: 'open',
  nodes: {
    open: { run: async (s) => { fs.writeFileSync(path.join(root, 'step-open.txt'), 'opened'); return { opened: true }; }, next: 'fill' },
    fill: { run: async (s) => { if (opts.explode) throw new Error('page died while filling'); fs.writeFileSync(path.join(root, 'step-fill.txt'), 'filled'); return { filled: true }; }, next: 'confirm' },
    confirm: { run: async (s) => { fs.writeFileSync(path.join(root, 'step-confirm.txt'), 'confirmed'); return { confirmed: true }; }, next: 'end' },
  },
});

// validation
assert.match(defineGraph('bad', { nodes: { a: { run: async () => ({}), next: 'nowhere' } } }).error, /points at nowhere/); ok('an edge to a node that does not exist is refused');
assert.match(defineGraph('bad2', { nodes: {} }).error, /at least one node/); ok('a graph with no nodes is refused');
build();
assert.ok(listGraphs().includes('signup')); ok('the flow is registered by name');

// a full run, with a checkpoint at the end
const r1 = await runGraph('signup', { input: { email: 'a@b.c' }, runId: 'run-ok', root });
assert.equal(r1.ok, true); assert.deepEqual(r1.trace, ['open', 'fill', 'confirm']); ok('a flow runs its nodes in order');
const cp1 = loadCheckpoint(root, 'run-ok');
assert.equal(cp1.done, true); assert.equal(cp1.state.email, 'a@b.c'); ok('the checkpoint keeps the input and the final state');
assert.match(graphStatus('run-ok', { root }), /done/); ok('graph_status reports a finished run');

// a node that throws stops the flow and keeps what already worked
build({ explode: true });
const r2 = await runGraph('signup', { runId: 'run-bad', root });
assert.equal(r2.ok, false); assert.match(r2.error, /node fill failed: page died while filling/); ok('a failing node names itself');
const cp2 = loadCheckpoint(root, 'run-bad');
assert.equal(cp2.at, 'fill'); assert.deepEqual(cp2.trace, ['open']); ok('the checkpoint keeps the last completed node, not the failed one');

// resume after a real killed process
defineGraph('slow', {
  entry: 'one',
  nodes: {
    one: { run: async (s, ctx) => { fs.writeFileSync(path.join(ctx.root, 'slow-one.txt'), 'one'); return { one: true }; }, next: 'two' },
    two: { run: async (s, ctx) => { if (fs.existsSync(path.join(ctx.root, 'DIE'))) process.exit(1); fs.writeFileSync(path.join(ctx.root, 'slow-two.txt'), 'two'); return { two: true }; }, next: 'three' },
    three: { run: async (s, ctx) => { fs.writeFileSync(path.join(ctx.root, 'slow-three.txt'), 'three'); return { three: true }; }, next: 'end' },
  },
});
fs.writeFileSync(path.join(root, 'DIE'), '1');
const child = `
import { defineGraph, runGraph } from '${process.cwd()}/stategraph.js';
import fs from 'node:fs';
import path from 'node:path';
const root = ${JSON.stringify(root)};
defineGraph('slow', { entry: 'one', nodes: {
  one: { run: async (s, ctx) => { fs.writeFileSync(path.join(ctx.root, 'slow-one.txt'), 'one'); return { one: true }; }, next: 'two' },
  two: { run: async (s, ctx) => { if (fs.existsSync(path.join(ctx.root, 'DIE'))) process.exit(1); return { two: true }; }, next: 'three' },
  three: { run: async (s, ctx) => { fs.writeFileSync(path.join(ctx.root, 'slow-three.txt'), 'three'); return { three: true }; }, next: 'end' },
} });
await runGraph('slow', { runId: 'run-killed', root });
`;
let killed = false;
try { execFileSync(process.execPath, ['--input-type=module', '-e', child], { stdio: 'pipe' }); } catch (e) { killed = true; }
assert.equal(killed, true); ok('the child process really died mid-flow (exit code ' + 1 + ')');
const cpK = loadCheckpoint(root, 'run-killed');
assert.equal(cpK.at, 'one'); assert.equal(cpK.done, false); ok('the dead process left a checkpoint at the last completed node');
assert.ok(fs.existsSync(path.join(root, 'slow-one.txt'))); ok('the work the dead process finished is still on disk');

fs.unlinkSync(path.join(root, 'DIE'));
const res = await graphTool('graph_resume', { run_id: 'run-killed' }, { root });
assert.match(res, /resumed and finished/); ok('the flow resumes and finishes from the checkpoint');
assert.ok(fs.existsSync(path.join(root, 'slow-three.txt'))); ok('the resumed run completed the nodes that were left');
assert.match(await graphTool('graph_resume', { run_id: 'run-killed' }, { root }), /already finished/); ok('resuming a finished run says there is nothing to do');
assert.match(await graphTool('graph_status', { run_id: 'nope' }, { root }), /^error: no run called/); ok('an unknown run is named');
assert.match(await graphTool('graph_list', {}, { root }), /signup|slow/); ok('defined flows are listed');
for (const t of ['graph_run', 'graph_resume', 'graph_status', 'graph_list']) assert.ok(GRAPHNAMES.has(t), t);
ok('all four graph tools are registered');

console.log('\nstategraph: ' + n + ' checks passed');
