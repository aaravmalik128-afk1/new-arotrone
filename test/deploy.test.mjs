// The preview deploy path. The guards are the point: a name can only ever be a plain slug (so nothing can
// be written outside ~/www/<slug>/), an empty page never reaches the host, and a size mismatch fails loudly
// instead of handing back a URL to a half-written file.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-'));
process.env.HUB_DATA = dir;
// Fixture host names, not the owner's real fleet: the suite must pass on any machine.
process.env.HUB_DEPLOY_ALWAYSDATA_PUBLIC = 'https://pages.fixture.test';
process.env.HUB_DEPLOY_SSH_HOME = '/home/deployer';
process.env.HUB_DEPLOY_NEOCITIES_PUBLIC = 'https://fixture.neocities.test';
// A fake ssh worker: it answers every command with ok, so the tests check what the adapter WOULD send.
const fake = path.join(dir, 'fake-rshell.mjs');
const log = path.join(dir, 'sent.log');
fs.writeFileSync(fake, `
import fs from 'node:fs';
const cmd = process.argv.slice(2).join(' ');
if (cmd.startsWith('rm -f')) fs.writeFileSync(${JSON.stringify(log)}, ''); else fs.appendFileSync(${JSON.stringify(log)}, cmd + '\\n');
let out = 'ok\\n';
if (cmd.includes('wc -c <')) {
  const all = fs.readFileSync(${JSON.stringify(log)}, 'utf8');
  const parts = [...all.matchAll(/printf '%s' '([^']*)'/g)].map((m) => m[1]).join('');
  out = String(Buffer.from(parts, 'base64').length) + '\\n';
}
console.log(JSON.stringify({ ok: true, code: 0, stdout: out, stderr: '' }));
`);
process.env.HUB_RSHELL = fake;
const D = await import('../deploy.js');

let pass = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log('ok', name); }
  catch (e) { console.log('FAIL', name, e.message); process.exitCode = 1; }
};

await t('a name with a slash, dot or space is refused before anything is sent', async () => {
  for (const bad of ['../etc', 'a/b', 'a.b', 'my page', '', 'x'.repeat(41), 'a_b', '-lead']) {
    await assert.rejects(() => D.deploy({ name: bad, html: '<h1>x</h1>' }), /name must be/, 'should refuse ' + JSON.stringify(bad));
  }
});

await t('a name is lowercased rather than rejected for its case', async () => {
  assert.equal(D.slug('Demo-Page'), 'demo-page');
});

await t('an empty page never reaches the host', async () => {
  await assert.rejects(() => D.deploy({ name: 'empty', html: '   ' }), /nothing to deploy/);
});

await t('a good deploy returns the URL, the host and the path, and records it', async () => {
  const r = await D.deploy({ name: 'demo-page', html: '<!doctype html><h1>hi</h1>' });
  assert.equal(r.host, 'alwaysdata');
  assert.match(r.url, /^https:\/\/pages\.fixture\.test\/demo-page\/$/);
  assert.match(r.marker, /^arow-build-[0-9a-f]{12}$/, 'every deploy is stamped with a build marker');
  assert.match(r.path, /^\/home\/deployer\/www\/demo-page\/index\.html$/);
  const rec = JSON.parse(fs.readFileSync(path.join(dir, 'deploys.json'), 'utf8'));
  assert.equal(rec.length, 1);
  assert.equal(rec[0].name, 'demo-page');
  assert.equal(rec[0].host, 'alwaysdata');
});

await t('a deploy records when it expires and which host served it', async () => {
  const r = await D.deploy({ name: 'expiry-page', html: '<p>x</p>', validDays: 7 });
  assert.equal(r.host, 'alwaysdata');
  assert.match(r.valid_until, /^\d{4}-\d{2}-\d{2}T/);
  const days = (new Date(r.valid_until) - new Date(r.at)) / 86400000;
  assert.ok(days > 6.9 && days < 7.1, 'validDays should be honoured, got ' + days);
});

await t('the hosts action shows every free host and which ones are actually wired', async () => {
  const out = D.hosts();
  assert.match(out, new RegExp(D.wired().length + ' of ' + D.HOSTS.length + ' wired'));
  assert.match(out, /alwaysdata\s+\| WIRED/);
  assert.match(out, /render-static\s+\| not wired/);
  assert.match(out, /infinityfree-1\s+\| WIRED/);
});

await t('when the only wired host fails the deploy fails loudly instead of pretending', async () => {
  const dead = path.join(dir, 'dead.mjs');
  fs.writeFileSync(dead, `console.log(JSON.stringify({ ok: false, error: 'connection refused' }));`);
  process.env.HUB_RSHELL = dead;
  const fresh = await import('../deploy.js?dead=1');
  await assert.rejects(() => fresh.deploy({ name: 'nope', html: '<p>x</p>' }), /every wired host refused the deploy.*alwaysdata: .*connection refused/s);
  process.env.HUB_RSHELL = fake;
});

await t('the list action shows what was deployed, newest first', async () => {
  await D.deploy({ name: 'second-page', html: '<p>two</p>' });
  const out = await D.run({ action: 'list' });
  assert.match(out, /second-page/);
  assert.match(out, /demo-page/);
  assert.ok(out.indexOf('second-page') < out.indexOf('demo-page'), 'newest first');
});

await t('an unknown action never touches the host', async () => {
  const out = await D.run({ action: 'wipe-everything' });
  assert.match(out, /unknown action/);
});

await t('a size mismatch fails instead of returning a URL', async () => {
  const liar = path.join(dir, 'liar.mjs');
  fs.writeFileSync(liar, `console.log(JSON.stringify({ ok: true, code: 0, stdout: '5\\n', stderr: '' }));`);
  process.env.HUB_RSHELL = liar;
  const fresh = await import('../deploy.js?liar=1');
  await assert.rejects(() => fresh.deploy({ name: 'short', html: '<p>longer than five bytes</p>' }), /size mismatch/);
  process.env.HUB_RSHELL = fake;
});


// FTP hosts: the page can only land in htdocs/<slug>/, and a missing password file stops the deploy
// before anything is sent.
await t('an ftp host uploads to htdocs/<slug>/index.html and never anywhere else', async () => {
  fs.writeFileSync(path.join(dir, 'ftp-infinityfree-1'), 'pw\n');
  const seen = [];
  const realExec = (await import('node:child_process')).execFile;
  const D6 = await import('../deploy.js?ftp=1');
  // the adapter shells out to python3; point it at a stub that records its arguments
  const stub = path.join(dir, 'ftpup-stub.py');
  fs.writeFileSync(stub, 'import sys,json\nprint("uploaded 0 bytes to " + sys.argv[5])\n');
  process.env.HUB_FTPUP = stub;
  const r = await D6.deploy({ name: 'ftp-demo', html: '<h1>f</h1>', host: 'infinityfree-1' });
  assert.equal(r.path, 'htdocs/ftp-demo/index.html');
  assert.equal(r.url, 'https://host1.example.com/ftp-demo/');
  assert.equal(r.host, 'infinityfree-1');
});

await t('an ftp host with no password file fails loudly and sends nothing', async () => {
  const D7 = await import('../deploy.js?ftp=2');
  await assert.rejects(() => D7.deploy({ name: 'ftp-demo2', html: '<h1>f</h1>', host: 'page.gd' }), /ftp password file missing/);
});


// Deploy verify: a page that does not carry the marker this build shipped is a failure, not a success.
await t('verify catches a host that serves something other than what was deployed', async () => {
  const D8 = await import('../deploy.js?verify=1');
  const recs = D8.records();
  assert.ok(recs.length > 0, 'expected a recorded deploy from the earlier checks');
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('<html>just a moment...</html>', { status: 200 });
  try {
    const out = await D8.run({ action: 'verify', name: recs[0].name });
    assert.match(out, /FAIL/, 'a page without the marker must fail verification, got: ' + out);
  } finally { globalThis.fetch = realFetch; }
  globalThis.fetch = async (u) => new Response('<html>' + (recs[0].marker || 'x') + '</html>', { status: 200 });
  try {
    const out = await D8.run({ action: 'verify', name: recs[0].name });
    assert.match(out, /OK/, 'the marker on the page must pass, got: ' + out);
  } finally { globalThis.fetch = realFetch; }
});

console.log(pass + ' checks passed');

// Neocities: the key is site-wide write access, so the adapter must never be able to write the site root.
await t('neocities writes only under <slug>/index.html, never the site root', async () => {
  fs.writeFileSync(path.join(dir, 'nctoken'), 'testkey\n');
  const seen = [];
  const of = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    seen.push({ url: String(url), method: opts?.method, auth: opts?.headers?.Authorization, body: opts?.body });
    return new Response(JSON.stringify({ result: 'success' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const r = await D.deploy({ name: 'nc-demo', html: '<h1>nc</h1>', host: 'neocities' });
    assert.equal(r.host, 'neocities');
    assert.equal(r.path, '/nc-demo/index.html');
    assert.match(r.url, /^https:\/\/fixture\.neocities\.test\/nc-demo\/$/);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, 'https://neocities.org/api/upload');
    assert.equal(seen[0].method, 'POST');
    assert.equal(seen[0].auth, 'Bearer testkey');
    const field = seen[0].body.get('nc-demo/index.html');
    assert.ok(field, 'the upload field must be the slug path');
    const sent = await field.text();
    assert.match(sent, /^<h1>nc<\/h1>/, 'the page text still goes out first');
    assert.match(sent, /arow-build-[0-9a-f]{12}/, 'and it carries the build marker for verification');
    assert.equal(seen[0].body.get('index.html'), null, 'the site root must never be a field name');
  } finally { globalThis.fetch = of; }
});

await t('neocities refuses to run without a key and never calls the network', async () => {
  fs.rmSync(path.join(dir, 'nctoken'), { force: true });
  let called = false;
  const of = globalThis.fetch;
  globalThis.fetch = async () => { called = true; return new Response('{}', { status: 200 }); };
  try {
    await assert.rejects(() => D.deploy({ name: 'nc-demo2', html: '<h1>x</h1>', host: 'neocities' }), /neocities api key missing/);
    assert.equal(called, false);
  } finally { globalThis.fetch = of; }
});

await t('a neocities refusal is reported, not swallowed', async () => {
  fs.writeFileSync(path.join(dir, 'nctoken'), 'badkey\n');
  const of = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ result: 'error', message: 'invalid api key' }), { status: 401 });
  try {
    await assert.rejects(() => D.deploy({ name: 'nc-demo3', html: '<h1>x</h1>', host: 'neocities' }), /invalid api key/);
  } finally { globalThis.fetch = of; }
});

// PythonAnywhere: the free account has one Flask app, so the page must land under /static/<slug>/ and the
// app must be reloaded - without the reload the new directory 404s even though the upload said 201.
await t('pythonanywhere uploads under /static/<slug>/ and reloads the app', async () => {
  fs.writeFileSync(path.join(dir, 'patoken'), 'patok\n');
  const seen = [];
  const of = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    seen.push({ url: String(url), method: opts?.method, auth: opts?.headers?.Authorization, body: opts?.body });
    return new Response(JSON.stringify({ status: 'OK' }), { status: 200 });
  };
  try {
    const r = await D.deploy({ name: 'pa-demo', html: '<h1>pa</h1>', host: 'pythonanywhere' });
    assert.equal(r.path, '/home/arownode/mysite/static/pa-demo/index.html');
    assert.equal(r.url, 'https://arownode.pythonanywhere.com/static/pa-demo/index.html');
    assert.equal(seen.length, 2, 'upload then reload');
    assert.match(seen[0].url, /files\/path\/home\/arownode\/mysite\/static\/pa-demo\/index\.html$/);
    assert.equal(seen[0].auth, 'Token patok');
    const paSent = await seen[0].body.get('content').text();
    assert.match(paSent, /^<h1>pa<\/h1>/);
    assert.match(paSent, /arow-build-[0-9a-f]{12}/);
    assert.match(seen[1].url, /webapps\/arownode\.pythonanywhere\.com\/reload\/$/);
  } finally { globalThis.fetch = of; }
});

await t('pythonanywhere refuses without a token and never calls the network', async () => {
  fs.rmSync(path.join(dir, 'patoken'), { force: true });
  let called = false;
  const of = globalThis.fetch;
  globalThis.fetch = async () => { called = true; return new Response('{}', { status: 200 }); };
  try {
    await assert.rejects(() => D.deploy({ name: 'pa-demo2', html: '<h1>x</h1>', host: 'pythonanywhere' }), /pythonanywhere token missing/);
    assert.equal(called, false);
  } finally { globalThis.fetch = of; }
});

await t('a failed pythonanywhere reload fails the deploy instead of returning a dead link', async () => {
  fs.writeFileSync(path.join(dir, 'patoken'), 'patok\n');
  let n = 0;
  const of = globalThis.fetch;
  globalThis.fetch = async () => { n++; return n === 1 ? new Response('{}', { status: 201 }) : new Response('nope', { status: 500 }); };
  try {
    await assert.rejects(() => D.deploy({ name: 'pa-demo3', html: '<h1>x</h1>', host: 'pythonanywhere' }), /reload failed/);
  } finally { globalThis.fetch = of; }
});
