// The LSP client, driven by a fake language server. What matters is what it does when a server is
// silent, when it says nothing is wrong, and when the name asked for is not a server we allow.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-'));
process.env.HUB_WORK = tmp;

// A fake server: answers initialize, then publishes exactly the diagnostics it was told to.
const fake = (mode) => {
  const f = path.join(tmp, 'fake-' + mode + '.mjs');
  fs.writeFileSync(f, `
let buf = '';
process.stdin.on('data', (d) => {
  buf += d;
  for (;;) {
    const i = buf.indexOf('\\r\\n\\r\\n');
    if (i < 0) return;
    const head = buf.slice(0, i); const len = Number(/Content-Length: (\\d+)/i.exec(head)[1]);
    if (buf.length < i + 4 + len) return;
    const msg = JSON.parse(buf.slice(i + 4, i + 4 + len)); buf = buf.slice(i + 4 + len);
    const send = (o) => { const s = JSON.stringify(o); process.stdout.write('Content-Length: ' + Buffer.byteLength(s) + '\\r\\n\\r\\n' + s); };
    if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { textDocumentSync: 1 }, serverInfo: { name: 'fake', version: '1' } } });
    else if (msg.method === 'textDocument/didOpen') {
      if ('${mode}' === 'silent') continue;
      const diags = '${mode}' === 'clean' ? [] : [{ range: { start: { line: 1, character: 11 } }, severity: 1, message: "Undefined variable 'c'", source: 'fake' }];
      send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: msg.params.textDocument.uri, diagnostics: diags } });
    } else if (msg.method === 'shutdown') send({ jsonrpc: '2.0', id: msg.id, result: null });
  }
});
`);
  return process.execPath + ' ' + f;
};

const runClient = (server, file) => new Promise((res) => {
  const p = spawn(process.execPath, [path.join(here, '..', 'lspclient.mjs'), server, file], { cwd: tmp });
  let out = '';
  p.stdout.on('data', (d) => (out += d));
  p.on('close', () => { let j = null; try { j = JSON.parse(out); } catch {} res({ j, out }); });
});

let pass = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('ok', name); } catch (e) { console.log('FAIL', name, e.message); process.exitCode = 1; } };

const file = path.join(tmp, 'probe.py');
fs.writeFileSync(file, 'def add(a, b):\n    return a + c\n');

await t('a server that reports a problem is reported, with its line number', async () => {
  const { j } = await runClient(fake('dirty'), file);
  assert.equal(j.diagnostics.length, 1);
  assert.equal(j.diagnostics[0].line, 2);
  assert.match(j.diagnostics[0].message, /Undefined variable/);
  assert.equal(j.server, 'fake 1');
});

await t('a clean file gives an empty list, not a made-up problem', async () => {
  const { j } = await runClient(fake('clean'), file);
  assert.deepEqual(j.diagnostics, []);
});

await t('a server that says nothing gives an empty list and does not hang forever', async () => {
  const { j } = await runClient(fake('silent'), file);
  assert.deepEqual(j.diagnostics, []);
});

await t('the client names the server it actually started', async () => {
  const { j } = await runClient(fake('clean'), file);
  assert.equal(j.server, 'fake 1');
  assert.ok(Array.isArray(j.capabilities));
});

const L = await import('../lsp.js');

await t('a server name that is not on the allowlist never becomes a command', async () => {
  await assert.rejects(() => L.diagnostics({ text: 'x=1', server: 'rm -rf /' }), /unknown language server/);
});

await t('a file outside the work dir is refused', async () => {
  await assert.rejects(() => L.diagnostics({ file: '../../etc/passwd' }), /inside the work dir/);
});

await t('no text and no file is an error, not an empty answer', async () => {
  await assert.rejects(() => L.diagnostics({}), /give text or a file/);
});

await t('a file that does not exist is an error', async () => {
  await assert.rejects(() => L.diagnostics({ file: 'nope.py' }), /no such file/);
});

console.log(pass + ' passed');

// The rshell wrapper: what comes back is the remote's stdout inside another JSON object. Reading the
// wrapper as if it were the answer is exactly the bug a live turn found, so it is pinned here.
const wrap = (obj) => ({ out: JSON.stringify({ ok: true, code: 0, stdout: JSON.stringify(obj), stderr: '' }), err: '', code: 0 });

await t('the diagnostics are read from inside the rshell wrapper', () => {
  const j = L.readResult(wrap({ server: 'pylsp 1', diagnostics: [{ line: 2, message: 'x' }], file: '/tmp/a.py' }));
  assert.ok(j);
  assert.equal(j.diagnostics.length, 1);
});

await t('a wrapper carrying no diagnostics is not mistaken for an answer', () => {
  assert.equal(L.readResult({ out: JSON.stringify({ ok: true, code: 0, stdout: '', stderr: '' }), err: '', code: 0 }), null);
});

await t('plain client output with no wrapper still reads', () => {
  const j = L.readResult({ out: JSON.stringify({ diagnostics: [], file: '/tmp/a.py' }), err: '', code: 0 });
  assert.ok(j);
  assert.deepEqual(j.diagnostics, []);
});

await t('a pretty-printed multi-line answer is read whole, not by its last line', () => {
  const obj = { server: 'pylsp 1.15.0', capabilities: ['a'], file: '/tmp/a.py', diagnostics: [{ line: 2, message: 'x' }] };
  const j = L.readResult({ out: JSON.stringify({ ok: true, code: 0, stdout: JSON.stringify(obj, null, 1), stderr: '' }), err: '', code: 0 });
  assert.ok(j, 'expected the answer to be read');
  assert.equal(j.server, 'pylsp 1.15.0');
  assert.equal(j.diagnostics.length, 1);
});

await t('a log line before a pretty-printed answer still reads', () => {
  const obj = { server: 's', diagnostics: [] };
  const stdout = 'starting server\n' + JSON.stringify(obj, null, 1);
  const j = L.readResult({ out: JSON.stringify({ ok: true, code: 0, stdout, stderr: '' }), err: '', code: 0 });
  assert.ok(j);
  assert.deepEqual(j.diagnostics, []);
});
