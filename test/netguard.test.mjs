// The private-address guard, and the tools that fetch: both must refuse a loopback or private target.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'netguard-test-'));
process.env.HUB_DATA = path.join(tmp, 'data'); fs.mkdirSync(process.env.HUB_DATA, { recursive: true });
process.env.HUB_WORK = path.join(tmp, 'work'); fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
globalThis.__HUBKEYS = { nvidia: 'test-key', groq: 'test-key' };

const { checkUrl, isPrivateAddress } = await import('../netguard.js');

let n = 0;
const ok = (m) => console.log('  ok ' + (++n) + ' - ' + m);
const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

// 1. Every literal the parent named, and the neighbours, are refused.
{
  const bad = ['http://127.0.0.1/', 'http://127.0.0.1:8080/x', 'http://[::1]/', 'http://10.0.0.5/', 'http://10.255.255.254/',
    'http://192.168.1.1/', 'http://169.254.169.254/latest/meta-data/', 'http://172.16.0.1/', 'http://172.31.255.1/',
    'http://0.0.0.0/', 'http://100.64.0.1/', 'http://[fd00::1]/', 'http://[fe80::1]/'];
  for (const u of bad) {
    const r = await checkUrl(u, { lookup: publicLookup });
    assert.equal(r.ok, false, u + ' should be refused');
  }
  ok('127.0.0.1, ::1, 10.x, 192.168.x, 169.254.169.254 and their neighbours are all refused');
}

// 2. A name that means this machine, and a private address written as a number, are refused.
{
  for (const u of ['http://localhost/', 'http://localhost:3000/', 'http://foo.localhost/', 'http://box.local/', 'http://svc.internal/']) {
    assert.equal((await checkUrl(u, { lookup: publicLookup })).ok, false, u);
  }
  assert.equal((await checkUrl('http://2130706433/', { lookup: publicLookup })).ok, false);
  assert.equal((await checkUrl('http://0x7f000001/', { lookup: publicLookup })).ok, false);
  ok('localhost, .local, .internal and a loopback address written as a number are refused');
}

// 3. A public name that resolves to a private address is refused too: DNS is the way around a literal check.
{
  const sneaky = async () => [{ address: '127.0.0.1', family: 4 }];
  const r = await checkUrl('http://looks-public.example/', { lookup: sneaky });
  assert.equal(r.ok, false);
  assert.match(r.reason, /resolves to a private address/);
  const mixed = async () => [{ address: '93.184.216.34', family: 4 }, { address: '10.1.2.3', family: 4 }];
  assert.equal((await checkUrl('http://mixed.example/', { lookup: mixed })).ok, false, 'one private answer is enough to refuse');
  ok('a public hostname that resolves to a private address is refused, including in a mixed answer');
}

// 4. Real public targets still work, and a scheme that is not http(s) is refused.
{
  assert.equal((await checkUrl('https://example.com/a?b=1', { lookup: publicLookup })).ok, true);
  assert.equal((await checkUrl('http://93.184.216.34/', { lookup: publicLookup })).ok, true);
  assert.equal((await checkUrl('file:///etc/passwd', { lookup: publicLookup })).ok, false);
  assert.equal((await checkUrl('ftp://example.com/', { lookup: publicLookup })).ok, false);
  ok('public http and https work, and file and ftp are refused');
}

// 5. isPrivateAddress answers the ranges directly.
{
  for (const ip of ['127.0.0.1', '10.1.1.1', '192.168.0.1', '169.254.169.254', '172.20.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111']) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
  ok('the address ranges are right, including an IPv4 address mapped into IPv6');
}

// 6. The tools refuse in the real dispatch chain, before any fetch happens.
{
  let fetched = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { fetched.push(String(url)); return new Response('<title>should not happen</title>', { status: 200 }); };
  const agent = await import('../agent.js');
  const session = agent.sessionFor('admin', { role: 'admin', root: process.env.HUB_WORK });
  await session.ready;
  const reply = (message) => new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  const call = (name, args) => ({ content: '', tool_calls: [{ id: 'g' + Math.random().toString(36).slice(2, 6), type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
  const script = [
    call('http_get', { url: 'http://169.254.169.254/latest/meta-data/' }),
    call('read_page', { url: 'http://127.0.0.1:8080/admin' }),
    call('http_get', { url: 'http://10.0.0.9/' }),
    { content: 'teeno block ho gaye.' },
  ];
  const results = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.endsWith('/models')) return reply({});
    if (u.endsWith('/chat/completions')) {
      const body = JSON.parse(opts.body || '{}');
      const last = body.messages[body.messages.length - 1];
      if (last.role === 'tool') results.push(String(last.content));
      const next = script.shift();
      return next.tool_calls ? reply(next) : reply({ content: next.content });
    }
    fetched.push(u);
    return new Response('nope', { status: 200 });
  };
  await agent.converse(session, 'metadata aur localhost try karo');
  globalThis.fetch = realFetch;
  assert.equal(results.length, 3, 'three tool results came back: ' + JSON.stringify(results));
  for (const r of results) assert.match(r, /^error: refused/, 'each one refused: ' + r);
  assert.equal(fetched.length, 0, 'nothing was fetched: ' + JSON.stringify(fetched));
  ok('inside the loop, http_get and read_page both refuse a metadata address, localhost and a private range, and no request is made');
}

console.log('\nnetguard: ' + n + ' checks passed');
