import assert from 'node:assert/strict';
process.env.HUB_DATA = process.env.HUB_DATA || '/tmp/hdclitools';
const { TOOLS_CLI, CLINAMES, cliTool } = await import('../clitools.js');
const { TOOLS } = await import('../agent.js');
const { activeTools, deferredIndex } = await import('../deferral.js');
let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; };

ok(TOOLS_CLI.length === 2, 'two tools registered');
ok(CLINAMES.has('sherlock') && CLINAMES.has('cli_anything'), 'names registered');
const names = TOOLS.map((t) => t.function.name);
ok(names.filter((n) => n === 'sherlock').length === 1, 'sherlock appears exactly once in TOOLS');
ok(names.filter((n) => n === 'cli_anything').length === 1, 'cli_anything appears exactly once in TOOLS');
ok(names.length === new Set(names).size, 'no duplicate tool names');

ok(/username has to be/.test(await cliTool('sherlock', { username: 'not a name!' })), 'bad username refused');
ok(/action has to be one of/.test(await cliTool('cli_anything', { action: 'rm-rf' })), 'unknown cli-hub action refused');
ok(/needs a name/.test(await cliTool('cli_anything', { action: 'info' })), 'info without a name refused');
ok(/unknown tool/.test(await cliTool('nope', {})), 'unknown tool refused');

const visible = activeTools(TOOLS, null).map((t) => t.function.name);
ok(visible.includes('sherlock'), 'sherlock is visible from step 1');
ok(!visible.includes('cli_anything'), 'cli_anything is deferred');
ok(/cli_anything/.test(deferredIndex(TOOLS)), 'the deferred index names cli_anything');
console.log('clitools: ' + pass + ' checks passed');
