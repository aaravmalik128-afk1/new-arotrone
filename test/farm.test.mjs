// The farm dispatcher: dispatch, wait, download the artifact, unpack it. No network: fetch is stubbed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipCreate } from '../officefiles.js';
import { farmTask, farmReady, WORKFLOWS, FARM_REPO } from '../farm.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'farm-test-'));
const root = path.join(tmp, 'work'); fs.mkdirSync(root, { recursive: true });
process.env.HUB_DATA = path.join(tmp, 'data'); fs.mkdirSync(process.env.HUB_DATA, { recursive: true });
process.env.HUB_WORK = root;

let n = 0;
const ok = (m) => console.log('  ok ' + (++n) + ' - ' + m);

{
  globalThis.__HUBKEYS = {};
  assert.equal(farmReady(), false);
  assert.match(await farmTask(root, { job: 'ocr', url: 'https://example.com/a.png' }), /^unavailable: no GitHub token/);
  ok('without a farm token the job is refused with the reason');
}

globalThis.__HUBKEYS = { farmgh: 'test-token' };

{
  const fetchImpl = async () => ({ status: 404, ok: false, text: async () => 'Not Found' });
  const out = await farmTask(root, { job: 'ocr', url: 'https://example.com/a.png' }, { fetchImpl });
  assert.match(out, /not in nkh-farm-02\/browser-farm yet/);
  assert.match(out, /farm\/workflows/);
  ok('a workflow that has not been pushed to the farm repo is named, with where its file lives');
}

{
  let called = 0;
  const fetchImpl = async () => { called++; return { status: 204, ok: true, text: async () => '' }; };
  const out = await farmTask(root, { job: 'office2pdf', url: 'report.docx' }, { fetchImpl });
  assert.match(out, /public http\(s\) url/);
  assert.equal(called, 0);
  ok('a local file path is refused up front, because the runner can only fetch a public URL');
}

{
  const artifactZip = zipCreate([{ name: 'text.txt', data: 'नमस्ते OCR text' }, { name: 'page-1.png', data: Buffer.from([1, 2, 3]) }]);
  let dispatched = null;
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/dispatches')) { dispatched = JSON.parse(init.body || '{}'); return { status: 204, ok: true, text: async () => '' }; }
    if (u.includes('/actions/runs?')) return { status: 200, ok: true, json: async () => ({ workflow_runs: [{ id: 7, name: 'ocr ' + dispatched.inputs.tag, status: 'completed', conclusion: 'success', html_url: 'https://github.com/x/y/actions/runs/7' }] }) };
    if (u.endsWith('/runs/7/artifacts')) return { status: 200, ok: true, json: async () => ({ artifacts: [{ name: dispatched.inputs.tag, archive_download_url: 'https://api.github.com/art.zip', size_in_bytes: artifactZip.length }] }) };
    if (u === 'https://api.github.com/art.zip') return { status: 200, ok: true, arrayBuffer: async () => artifactZip };
    throw new Error('unexpected ' + u);
  };
  const out = await farmTask(root, { job: 'ocr', url: 'https://example.com/scan.png', langs: 'eng+hin' }, { fetchImpl, poll: 1, waitSeconds: 5 });
  assert.match(out, /farm ocr finished on a free runner/, out);
  assert.equal(dispatched.ref, 'main');
  assert.equal(dispatched.inputs.url, 'https://example.com/scan.png');
  assert.equal(dispatched.inputs.langs, 'eng+hin');
  const dir = fs.readdirSync(root).find((d) => d.startsWith('farm-'));
  assert.ok(dir, 'a folder was made in the work dir');
  assert.equal(fs.readFileSync(path.join(root, dir, 'text.txt'), 'utf8'), 'नमस्ते OCR text');
  assert.deepEqual([...fs.readFileSync(path.join(root, dir, 'page-1.png'))], [1, 2, 3]);
  ok('a job dispatches, waits, downloads the artifact and unpacks the real files into the work dir');
}

{
  let tag = '';
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/dispatches')) { tag = JSON.parse(init.body || '{}').inputs.tag; return { status: 204, ok: true, text: async () => '' }; }
    if (u.includes('/actions/runs?')) return { status: 200, ok: true, json: async () => ({ workflow_runs: [{ id: 9, name: 'pdf ' + tag, status: 'completed', conclusion: 'failure', html_url: 'https://github.com/x/y/actions/runs/9' }] }) };
    return { status: 200, ok: true, json: async () => ({ artifacts: [] }) };
  };
  const out = await farmTask(root, { job: 'pdf', url: 'https://example.com/a.pdf', action: 'compress' }, { fetchImpl, poll: 1, waitSeconds: 5 });
  assert.match(out, /finished as failure/, out);
  assert.match(out, /actions\/runs\/9/);
  ok('a failed run is reported with its conclusion and its link');
}

{
  const dir = path.join(process.cwd(), 'farm', 'workflows');
  for (const [name, wf] of Object.entries(WORKFLOWS)) {
    const f = path.join(dir, wf.file);
    assert.ok(fs.existsSync(f), name + ' has a workflow file');
    const text = fs.readFileSync(f, 'utf8');
    assert.match(text, /workflow_dispatch/, name + ' is dispatchable');
    assert.match(text, /upload-artifact/, name + ' uploads its result');
    assert.match(text, /name: \$\{\{ inputs\.tag \}\}/, name + ' names the artifact after the tag');
  }
  const m = await import('../agent.js');
  assert.ok(m.TOOLS.some((t) => t.function.name === 'farm_task'));
  console.log('tools ready: ' + m.TOOLS.length);
  ok('all five workflows exist, are dispatchable, upload a tagged artifact, and farm_task is registered');
}

console.log('\nfarm: ' + n + ' checks passed');
