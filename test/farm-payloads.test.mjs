// What Arow actually sends to the farm, for every job. The network is stubbed; the payload, the workflow
// file and the unpacked artifact are the real code path, so when the hub dispatches, the inputs are known
// to be right. (Dispatching itself needs the farm key, which lives on the hub.)
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipCreate } from '../officefiles.js';
import { farmTask, WORKFLOWS, FARM_REPO } from '../farm.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'farm-payload-'));
globalThis.__HUBKEYS = { farmgh: 'test-token' };

const runner = (files, jobName = 'ocr') => {
  const state = { dispatchUrl: '', inputs: null };
  const zip = zipCreate(files);
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/dispatches')) { state.dispatchUrl = u; state.inputs = JSON.parse(init.body || '{}'); return { status: 204, ok: true, text: async () => '' }; }
    if (u.includes('/actions/runs?')) return { status: 200, ok: true, json: async () => ({ workflow_runs: [{ id: 1, name: jobName + ' ' + state.inputs.inputs.tag, status: 'completed', conclusion: 'success', html_url: 'https://github.com/x/y/actions/runs/1' }] }) };
    if (u.endsWith('/runs/1/artifacts')) return { status: 200, ok: true, json: async () => ({ artifacts: [{ name: state.inputs.inputs.tag, archive_download_url: 'https://api.github.com/art.zip' }] }) };
    if (u === 'https://api.github.com/art.zip') return { status: 200, ok: true, arrayBuffer: async () => zip };
    throw new Error('unexpected ' + u);
  };
  return { state, fetchImpl };
};

const CASES = [
  { job: 'ocr', args: { url: 'https://example.com/scan.pdf' }, file: 'ocr.yml', inputs: { url: 'https://example.com/scan.pdf' }, out: [{ name: 'text.txt', data: 'scanned words' }], want: 'text.txt' },
  { job: 'pdf', args: { url: 'https://example.com/a.pdf', action: 'compress', quality: 'ebook' }, file: 'pdf.yml', inputs: { url: 'https://example.com/a.pdf', action: 'compress', quality: 'ebook' }, out: [{ name: 'compressed.pdf', data: '%PDF-1.4 small' }], want: 'compressed.pdf' },
  { job: 'pdf', args: { url: 'https://example.com/a.pdf', action: 'split', pages: '1-2' }, file: 'pdf.yml', inputs: { url: 'https://example.com/a.pdf', action: 'split', pages: '1-2' }, out: [{ name: 'page-1.pdf', data: '%PDF-1.4 p1' }], want: 'page-1.pdf' },
  { job: 'office2pdf', args: { url: 'https://example.com/report.docx' }, file: 'office2pdf.yml', inputs: { url: 'https://example.com/report.docx' }, out: [{ name: 'report.pdf', data: '%PDF-1.4 conv' }], want: 'report.pdf' },
  { job: 'image', args: { url: 'https://example.com/p.jpg', action: 'resize', width: 200 }, file: 'image.yml', inputs: { url: 'https://example.com/p.jpg', action: 'resize', width: '200' }, out: [{ name: 'resized.png', data: 'PNG-small' }], want: 'resized.png' },
  { job: 'image', args: { url: 'https://example.com/p.jpg', action: 'convert', format: 'webp' }, file: 'image.yml', inputs: { url: 'https://example.com/p.jpg', action: 'convert', format: 'webp' }, out: [{ name: 'converted.webp', data: 'RIFFwebp' }], want: 'converted.webp' },
  { job: 'image', args: { url: 'https://example.com/p.jpg', action: 'removebg' }, file: 'image.yml', inputs: { url: 'https://example.com/p.jpg', action: 'removebg' }, out: [{ name: 'cutout.png', data: 'PNG-alpha' }], want: 'cutout.png' },
  { job: 'three', args: { script: 'cube([10,10,10]);' }, file: 'three.yml', inputs: { script: 'cube([10,10,10]);' }, out: [{ name: 'model.stl', data: 'solid cube' }, { name: 'model.png', data: 'PNG-preview' }], want: 'model.stl' },
  { job: 'step', args: { script: 'result = cq.Workplane("XY").box(1,1,1)' }, file: 'step.yml', inputs: { script: 'result = cq.Workplane("XY").box(1,1,1)' }, out: [{ name: 'model.step', data: 'ISO-10303-21;' }], want: 'model.step' },
];

for (const c of CASES) {
  test(c.job + ' dispatches ' + c.file + ' with exactly the inputs it needs', async () => {
    const root = tmp();
    const { state, fetchImpl } = runner(c.out, c.job);
    const out = await farmTask(root, { job: c.job, ...c.args, to: 'out' }, { fetchImpl, poll: 1, waitSeconds: 5 });
    assert.match(out, new RegExp('farm ' + c.job + ' finished on a free runner'), out);
    assert.ok(state.dispatchUrl.includes('/repos/' + FARM_REPO + '/actions/workflows/' + c.file + '/dispatches'), state.dispatchUrl);
    assert.equal(state.inputs.ref, 'main');
    const sent = { ...state.inputs.inputs };
    assert.ok(sent.tag && sent.tag.length >= 6, 'a tag names the artifact');
    delete sent.tag;
    assert.deepEqual(sent, c.inputs, 'the inputs are exactly what this job declares');
    const landed = fs.readdirSync(path.join(root, 'out'));
    assert.ok(landed.includes(c.want), 'the artifact landed: ' + landed.join(','));
    assert.equal(fs.readFileSync(path.join(root, 'out', c.want), 'utf8'), c.out.find((f) => f.name === c.want).data);
  });
}

test('every declared workflow is one of the six that are live on the farm', () => {
  assert.deepEqual(Object.keys(WORKFLOWS).sort(), ['image', 'ocr', 'office2pdf', 'pdf', 'step', 'three']);
  for (const wf of Object.values(WORKFLOWS)) {
    const file = path.join(process.cwd(), 'farm', 'workflows', wf.file);
    assert.ok(fs.existsSync(file), wf.file + ' is committed in this repo');
  }
});
