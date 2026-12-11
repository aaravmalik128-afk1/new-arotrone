#!/usr/bin/env node
// A tiny MCP server over stdio, used by the test: initialize, tools/list, tools/call.
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
rl.on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return; // notification
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'echo-test', version: '0.1' } } });
  if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools: [
    { name: 'echo', description: 'Repeat the text back', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
    { name: 'add', description: 'Add two numbers', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] } },
  ] } });
  if (m.method === 'tools/call') {
    const { name, arguments: args = {} } = m.params || {};
    if (name === 'echo') return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'echo: ' + String(args.text ?? '') }] } });
    if (name === 'add') return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: String(Number(args.a) + Number(args.b)) }] } });
    return send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no tool called ' + name } });
  }
  return send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'unknown method ' + m.method } });
});
