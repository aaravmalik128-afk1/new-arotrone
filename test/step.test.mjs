// STEP export: its own farm workflow, because openscad cannot write STEP.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { WORKFLOWS, farmTask } from '../farm.js';
let n = 0; const ok = (m) => { n++; console.log('  ok ' + n + ' ' + m); };

assert.ok(WORKFLOWS.step, 'step is a farm job'); ok('step is registered as a farm job');
assert.equal(WORKFLOWS.step.file, 'step.yml'); ok('step points at step.yml');
assert.match(WORKFLOWS.step.gives, /model\.step/); ok('the job says it hands back a STEP file');

const yml = fs.readFileSync('farm/workflows/step.yml', 'utf8');
assert.match(yml, /cadquery/); ok('the workflow installs CadQuery on the runner');
assert.match(yml, /model\.step/); ok('the workflow writes model.step');
assert.match(yml, /runpy\.run_path/); ok('it runs the given script and exports what it built');
assert.match(yml, /did not assign result/); ok('a script that builds nothing is refused by name');
assert.ok(!/openscad -o|install -y -qq openscad/.test(yml)); ok('it does not pretend openscad can do this');

const noTok = await farmTask('/tmp', { job: 'step', script: 'x' }, { fetchImpl: async () => { throw new Error('should not be called'); } });
assert.match(String(noTok), /^unavailable: no GitHub token/); ok('without a farm token it refuses by name instead of failing at use');
console.log('\nstep: ' + n + ' checks passed');
