// browser_vault: fill a stored credential without the model ever seeing the value.
// Run: node test/vaultfill.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

process.env.HUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-vault-data-'));
process.env.HUB_WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-vault-work-'));
globalThis.__HUBKEYS = {};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-vault-pw-'));
fs.writeFileSync(path.join(dir, 'mysite'), 'SuperSecretValue123', { mode: 0o600 });
fs.writeFileSync(path.join(dir, 'other'), 'AnotherSecret', { mode: 0o600 });
fs.writeFileSync(path.join(dir, 'mailtm.addr'), 'a@b.c'); // not an entry

const v = await import('../vaultfill.js');
let n = 0;
const ok = (m) => console.log('  ok ' + ++n + ' - ' + m);

// ---- list and check: names only ----
let out = await v.vaultFill({ action: 'list' }, { dir });
assert.match(out, /mysite/);
assert.match(out, /other/);
assert.ok(!/SuperSecretValue123/.test(out), 'no value in the listing');
assert.ok(!/mailtm\.addr/.test(out), 'non-entry files are not listed');
ok('list shows entry names and never a value');

out = await v.vaultFill({ action: 'check', name: 'mysite' }, { dir });
assert.match(out, /exists \(value not shown\)/);
assert.ok(!/SuperSecretValue123/.test(out));
assert.match((await v.vaultFill({ action: 'check', name: 'nope' }, { dir })), /no vault entry "nope". Existing: mysite, other/);
ok('check confirms an entry without revealing it, and names what does exist');

// ---- fill: the value never comes back ----
const typed = [];
const fill = async (f) => { typed.push(f); return 'typed into ' + f.target; };
out = await v.vaultFill({ action: 'fill', name: 'mysite', target: '#password' }, { dir, fill });
assert.match(out, /^filled 1 field from the vault: #password <- "mysite"/);
assert.ok(!/SuperSecretValue123/.test(out), 'the returned text has no value');
assert.strictEqual(typed[0].text, '{{pw:mysite}}', 'only the placeholder reaches the fill');
ok('a fill types the placeholder and reports where it went, never the value');

// several fields, with submit on the last one only
typed.length = 0;
out = await v.vaultFill({ action: 'fill', fields: [{ target: '#user', name: 'other' }, { target: '#pass', name: 'mysite' }], submit: true }, { dir, fill });
assert.match(out, /filled 2 fields/);
assert.strictEqual(typed.length, 2);
assert.strictEqual(typed[1].submit, true);
assert.strictEqual(typed[0].submit, false);
ok('several fields fill in order, and Enter is pressed only after the last');

// ---- refusals ----
assert.match((await v.vaultFill({ action: 'fill', name: 'nope', target: '#x' }, { dir, fill })), /no vault entry "nope"/);
assert.match((await v.vaultFill({ action: 'fill', name: 'mysite' }, { dir, fill })), /needs a target/);
assert.match((await v.vaultFill({ action: 'fill', target: '#x' }, { dir, fill })), /needs a vault entry name/);
assert.match((await v.vaultFill({ action: 'fill', name: '../etc', target: '#x' }, { dir, fill })), /needs a vault entry name/);
assert.match((await v.vaultFill({ action: 'nonsense' }, { dir, fill })), /unknown action/);
assert.match((await v.vaultFill({ action: 'fill', name: 'mysite', target: '#x' }, { dir })), /browser fill path is not available/);
ok('a missing entry, a missing target, a missing name, a traversal attempt and an unknown action are all refused');

// ---- a fill that fails, or that leaks the placeholder, is an error ----
out = await v.vaultFill({ action: 'fill', name: 'mysite', target: '#x' }, { dir, fill: async () => 'error: no such input' });
assert.match(out, /^error: filling #x from "mysite" failed/);
out = await v.vaultFill({ action: 'fill', name: 'mysite', target: '#x' }, { dir, fill: async () => 'typed {{pw:mysite}}' });
assert.match(out, /did not resolve the vault entry/);
ok('a failed fill and an unresolved placeholder are reported instead of counted as success');

// ---- the tool is live ----
const agent = await import('../agent.js');
assert.ok(agent.TOOLS.some((t) => t.function.name === 'browser_vault'), 'browser_vault is registered');
console.log('  ok ' + ++n + ' - browser_vault is registered with the model (' + agent.TOOLS.length + ' tools)');

console.log('\nvaultfill: ' + n + ' checks passed');
