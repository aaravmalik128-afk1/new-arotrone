// The Notion connector. The guards are the point: with no token it must not touch the network, it can
// only ever READ (no page, block or database can be created or changed), and an empty workspace answers
// honestly instead of pretending something went wrong.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notion-'));
process.env.HUB_DATA = dir;
const N = await import('../notion.js');

let pass = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log('ok', name); }
  catch (e) { console.log('FAIL', name, e.message); process.exitCode = 1; }
};

const TOKEN = 'ntn_test_token_value';
const writeToken = () => fs.writeFileSync(path.join(dir, 'notiontoken'), TOKEN + '\n');

let calls = [];
const stub = (handler) => {
  calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: (opts.method || 'GET').toUpperCase(), body: String(opts.body || ''), headers: opts.headers || {} });
    const body = handler(String(url), opts);
    return { ok: body.ok !== false, status: body.status || 200, json: async () => body.json };
  };
};

await t('with no token it says so and never touches the network', async () => {
  try { fs.unlinkSync(path.join(dir, 'notiontoken')); } catch {}
  stub(() => ({ json: {} }));
  const out = await N.run({ action: 'me' });
  assert.match(out, /not connected/);
  assert.equal(calls.length, 0);
});

await t('only four read routes exist; every write route is refused before the network', async () => {
  assert.equal(N.routeAllowed('PATCH', '/v1/blocks/abc/children'), false);
  assert.equal(N.routeAllowed('POST', '/v1/pages'), false);
  assert.equal(N.routeAllowed('DELETE', '/v1/blocks/abc'), false);
  assert.equal(N.routeAllowed('POST', '/v1/databases'), false);
  assert.equal(N.routeAllowed('GET', '/v1/users/me'), true);
  assert.equal(N.routeAllowed('POST', '/v1/search'), true);
  writeToken();
  stub(() => ({ json: {} }));
  const out = await N.run({ action: 'page', id: 'abc' });
  assert.match(out, /^notion page abc:/); // the allowed read path, not a refusal
  assert.equal(calls.length, 1);
});

await t('a search in an empty workspace says nothing is shared, and does not look like an error', async () => {
  writeToken();
  stub(() => ({ json: { ok: true, results: [] } }));
  const out = await N.run({ action: 'search', query: 'rojgar' });
  assert.match(out, /nothing is shared with this integration yet/);
  assert.doesNotMatch(out, /error/);
  assert.match(calls[0].url, /\/v1\/search$/);
  assert.equal(calls[0].method, 'POST');
  assert.match(calls[0].headers['notion-version'] || '', /^2022-06-28$/);
});

await t('users/me reports the bot name it really got back', async () => {
  writeToken();
  stub(() => ({ json: { ok: true, name: 'Arow', type: 'bot', bot: { owner: { type: 'workspace' } } } }));
  const out = await N.run({ action: 'me' });
  assert.match(out, /signed in as "Arow" \(bot\), owner workspace/);
  assert.equal(calls[0].method, 'GET');
});

await t("Notion's own error message is passed through, not swallowed", async () => {
  writeToken();
  stub(() => ({ status: 401, ok: false, json: { message: 'API token is invalid.', code: 'unauthorized' } }));
  const out = await N.run({ action: 'me' });
  assert.match(out, /API token is invalid/);
});

await t('an unknown action never reaches the network', async () => {
  writeToken();
  stub(() => ({ json: { ok: true } }));
  const out = await N.run({ action: 'delete-everything' });
  assert.match(out, /unknown action/);
  assert.equal(calls.length, 0);
});

await t('a page read renders block text and stops at 100 blocks', async () => {
  writeToken();
  stub(() => ({ json: { ok: true, results: [
    { type: 'heading_2', heading_2: { rich_text: [{ plain_text: 'Rojgarpro' }] } },
    { type: 'paragraph', paragraph: { rich_text: [{ plain_text: 'Live hai.' }] } },
  ] } }));
  const out = await N.run({ action: 'page', id: 'p1' });
  assert.match(out, /## Rojgarpro/);
  assert.match(out, /Live hai\./);
  assert.match(calls[0].url, /\/v1\/blocks\/p1\/children\?page_size=100$/);
  assert.ok(!out.includes(TOKEN), 'the token never appears in the reply');
});

console.log(pass + ' checks passed');
