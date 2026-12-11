import assert from 'node:assert';
import { matchAnyTool } from '../deferral.js';
const TOOLS = [{ type: 'function', function: { name: 'hub_dump' } }, { type: 'function', function: { name: 'mcp_call' } }, { type: 'function', function: { name: 'read_file' } }];
assert.deepEqual(matchAnyTool('hub_dump tool chalao aur uska poora output dikhao', TOOLS), ['hub_dump']);
assert.deepEqual(matchAnyTool('mcp_call se echo chalao', TOOLS), ['mcp_call']);
assert.deepEqual(matchAnyTool('aaj mausam kaisa hai', TOOLS), []);
assert.deepEqual(matchAnyTool('', TOOLS), []);
console.log('matchAnyTool ok');
