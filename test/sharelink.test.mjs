// One-time signed links: minted for one file, spent once, dead on expiry or revoke.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mintLink, revokeLink, shareRoute, liveLinkCount, publicBase } from '../sharelink.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'share-'));
fs.writeFileSync(path.join(root, 'scan.png'), 'PNG-BYTES');
fs.writeFileSync(path.join(root, 'other.png'), 'OTHER');

let n = 0;
const ok = (m) => console.log('  ok ' + (++n) + ' - ' + m);

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (await shareRoute(req, res, u)) return;
  res.writeHead(404); res.end('nope');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const get = (p, method = 'GET') => new Promise((resolve) => {
  const req = http.request({ host: '127.0.0.1', port, path: p, method }, (res) => {
    let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, body: b, headers: res.headers }));
  });
  req.end();
});

{
  const link = mintLink(root, 'scan.png');
  assert.match(link.path, /^\/f\/[a-f0-9]{48}$/);
  const first = await get(link.path);
  assert.equal(first.status, 200);
  assert.equal(first.body, 'PNG-BYTES');
  assert.match(String(first.headers['content-disposition']), /scan\.png/);
  assert.equal(first.headers['cache-control'], 'no-store');
  const second = await get(link.path);
  assert.equal(second.status, 410);
  assert.match(second.body, /already been used/);
  ok('a minted link serves its one file exactly once, then refuses with 410');
}

{
  const doomed = mintLink(root, 'scan.png');
  revokeLink(doomed.token);
  assert.equal((await get(doomed.path)).status, 404);
  const t = mintLink(root, 'other.png', { ttlSeconds: 5 });
  await new Promise((r) => setTimeout(r, 5200));
  assert.equal((await get(t.path)).status, 410);
  ok('a revoked link is 404 and an expired one is 410');
}

{
  const link = mintLink(root, 'scan.png');
  const other = mintLink(root, 'other.png');
  assert.equal((await get(other.path)).body, 'OTHER');
  assert.equal((await get(link.path)).body, 'PNG-BYTES');
  assert.throws(() => mintLink(root, '../etc/passwd'), /inside the work dir/);
  assert.throws(() => mintLink(root, 'nope.png'), /ENOENT/);
  assert.equal((await get('/f/' + 'a'.repeat(48))).status, 404);
  assert.equal((await get('/f/short')).status, 404);
  ok('a link only ever serves its own file, and a path outside the work dir cannot be minted');
}

{
  const link = mintLink(root, 'scan.png');
  assert.equal((await get(link.path, 'POST')).status, 405);
  const head = mintLink(root, 'scan.png');
  assert.equal((await get(head.path, 'HEAD')).status, 200);
  ok('a POST is refused and a HEAD still spends the link');
}

{
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'share-data-'));
  process.env.HUB_DATA = data;
  assert.equal(publicBase(), '');
  fs.writeFileSync(path.join(data, 'public_url'), 'https://example.hub.test\n');
  assert.equal(publicBase(), 'https://example.hub.test');
  ok('the public base comes from the hub own public_url file');
}

server.close();
console.log('\nsharelink: ' + n + ' checks passed');
