// Capability gates: built tools that say why they cannot run here.
// Run: node test/capabilities.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

process.env.HUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-caps-data-'));
process.env.HUB_WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-caps-work-'));
globalThis.__HUBKEYS = {};
delete process.env.DISPLAY; delete process.env.WAYLAND_DISPLAY; delete process.env.XAI_API_KEY;

const caps = await import('../capabilities.js');
let n = 0;
const ok = (m) => console.log('  ok ' + ++n + ' - ' + m);

// ---- the display gate ----
let d = caps.check('display');
assert.strictEqual(d.ok, false);
assert.match(d.reason, /headless server/);
assert.match(d.reason, /live_view/, 'it points at what does work here');
ok('with no display the gate refuses and says this is a headless server, pointing at live_view');

// with a display the check looks for the input tools and names whichever is missing
process.env.DISPLAY = ':99';
d = caps.check('display');
if (d.ok) assert.match(d.reason, /display :99/);
else assert.match(d.reason, /xdotool is not installed|no screenshot tool/);
delete process.env.DISPLAY;
ok('with a display set the check names the display, or the input tool that is missing');

// ---- computer_use refuses honestly ----
let out = caps.computerUse({ action: 'screenshot' });
assert.match(out, /^unavailable: this hub runs on a headless server/);
out = caps.computerUse({ action: 'click', x: 10, y: 10 });
assert.match(out, /^unavailable: /);
ok('computer_use returns the reason, not an error and not a fake success');

// ---- the desktop affordances ----
out = caps.desktopTool({ action: 'preview' });
assert.match(out, /^unavailable: /);
assert.match(out, /no window here/);
process.env.DISPLAY = ':99';
out = caps.desktopTool({ action: 'set_theme' });
assert.match(out, /no desktop app surface|unavailable: /, 'even with a display, there is no app to act on');
delete process.env.DISPLAY;
assert.match(caps.desktopTool({ action: 'nonsense' }), /^unavailable: /, 'the gate comes before argument checking');
ok('the desktop affordances report that there is no desktop app window, display or not');

// ---- the paid-key gate ----
let x = caps.check('paid_xai');
assert.strictEqual(x.ok, false);
assert.match(x.reason, /free-only/);
out = await caps.xSearch({ query: 'anything' });
assert.match(out, /^unavailable: no xAI key/);
globalThis.__HUBKEYS = { xai: 'k' };
assert.strictEqual(caps.check('paid_xai').ok, true);
assert.match((await caps.xSearch({})), /query is required/, 'with a key it validates the query');
globalThis.__HUBKEYS = {};
ok('the paid xAI tools stay off under the free-only rule, and the reason says so');

// ---- the report, and the tools ----
const report = caps.capabilityReport();
assert.ok(report.find((r) => r.capability === 'display'));
assert.ok(report.find((r) => r.capability === 'paid_xai'));
assert.ok(report.find((r) => r.capability === 'files').ok);
assert.match(caps.check('nope').reason, /unknown capability/);
ok('capabilityReport says what works here and what does not, and an unknown capability is refused');

const agent = await import('../agent.js');
for (const name of ['computer_use', 'desktop', 'x_search']) {
  assert.ok(agent.TOOLS.some((t) => t.function.name === name), name + ' is registered');
}
console.log('  ok ' + ++n + ' - all three gated tools are registered with the model (' + agent.TOOLS.length + ' tools)');

// they are deferred, so they do not cost request space until asked for
const d2 = await import('../deferral.js');
const active = d2.activeTools(agent.TOOLS, {}).map((t) => t.function.name);
assert.ok(!active.includes('computer_use') && !active.includes('x_search'));
assert.match(d2.toolSearch({ query: 'control the desktop' }, {}, agent.TOOLS), /computer_use/);
console.log('  ok ' + ++n + ' - they stay out of the request until the model asks for them');

console.log('\ncapabilities: ' + n + ' checks passed');
