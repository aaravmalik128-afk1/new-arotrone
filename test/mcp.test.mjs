// The MCP client against a real MCP server process (test/fixtures/mcp-echo.mjs), over real stdio.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-'));
process.env.HUB_ROOT = root;
const server = path.join(import.meta.dirname, 'fixtures', 'mcp-echo.mjs');
const m = await import('../mcp.js');
const { tool5 } = await import('../devtools.js');
let pass = 0;
const ok = (c, msg) => { assert.ok(c, msg); pass++; console.log('  ok', pass, msg); };

const added = await tool5('mcp_add', { name: 'echo-test', cmd: process.execPath, args: [server], note: 'fixture' });
ok(/registered MCP server "echo-test"/.test(added), 'mcp_add registers it: ' + added.slice(0, 70));
ok(fs.existsSync(path.join(root, 'data', 'hubmem', 'mcp.json')), 'the registry file is written');
const listed = await tool5('mcp_list', {});
ok(listed.includes('echo-test'), 'mcp_list shows it');

const tools = await tool5('mcp_tools', { server: 'echo-test' });
ok(/has 2 tool\(s\)/.test(tools) && tools.includes('echo') && tools.includes('add'), 'mcp_tools asks the real server what it has');
ok(/fields: text/.test(tools), 'it reports the input fields');

const echo = await tool5('mcp_call', { server: 'echo-test', tool: 'echo', args: { text: 'hello arow' } });
ok(echo === 'echo: hello arow', 'mcp_call runs a tool on the server: ' + echo);
const sum = await tool5('mcp_call', { server: 'echo-test', tool: 'add', args: { a: 2, b: 40 } });
ok(sum === '42', 'a second call gets the server\'s own answer: ' + sum);
const bad = await tool5('mcp_call', { server: 'echo-test', tool: 'nope', args: {} });
ok(/no tool called nope/.test(bad) && /error/.test(bad), 'a missing tool is reported with the server\'s own words: ' + bad.slice(0, 60));
const noServer = await tool5('mcp_call', { server: 'ghost', tool: 'x' });
ok(/no MCP server called "ghost"/.test(noServer), 'an unknown server is named');

const removed = await tool5('mcp_remove', { server: 'echo-test' });
ok(/removed/.test(removed) && !JSON.stringify(m.loadRegistry()).includes('echo-test'), 'mcp_remove forgets it');
const dead = await tool5('mcp_add', { name: 'dead', cmd: '/usr/bin/definitely-not-here' });
ok(/registered/.test(dead), 'a server with a bad command can still be registered');
const deadOut = await tool5('mcp_tools', { server: 'dead' });
ok(/server did not start \(\/usr\/bin\/definitely-not-here\)/.test(deadOut) && /ENOENT/.test(deadOut), 'a bad command gives the real reason instead of a timeout: ' + deadOut.slice(0, 80));
await tool5('mcp_remove', { server: 'dead' });
console.log('mcp:', pass, 'checks passed');
fs.rmSync(root, { recursive: true, force: true });
