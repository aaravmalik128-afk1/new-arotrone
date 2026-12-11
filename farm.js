// Heavy or binary-dependent jobs on free GitHub Actions runners: the same route make_video already uses.
//
// The hub has ffmpeg and nothing else, so OCR, PDF work, Office conversion, image work and 3D go to a
// runner that has the packages. A job is: dispatch a workflow with a tag and the input URL, wait for
// the run, download its artifact, unpack it into the work dir. No inbound webhook, no new account, no
// paid runner - the same repo and token the video tools already use.
// Adapted from an MIT-licensed agent design; the copyright and permission text is kept in
// THIRD-PARTY-NOTICES.md.
import fs from 'node:fs';
import path from 'node:path';
import { zipRead } from './officefiles.js';
import { mintLink, revokeLink, publicBase } from './sharelink.js';

export const FARM_REPO = 'nkh-farm-02/browser-farm';

// name -> the workflow file, what it needs, and what it hands back
export const WORKFLOWS = {
  ocr: { file: 'ocr.yml', needs: ['url'], optional: ['langs'], gives: 'text.txt, plus the page images' },
  pdf: { file: 'pdf.yml', needs: ['url', 'action'], optional: ['pages', 'quality'], gives: 'info.txt, compressed.pdf or the split pages' },
  office2pdf: { file: 'office2pdf.yml', needs: ['url'], optional: [], gives: 'the converted .pdf' },
  image: { file: 'image.yml', needs: ['url', 'action'], optional: ['width', 'height', 'format'], gives: 'resized.png, converted.<format> or cutout.png' },
  three: { file: 'three.yml', needs: [], optional: ['script', 'url'], gives: 'model.stl, model.png, model.3mf' },
  step: { file: 'step.yml', needs: [], optional: ['script', 'url'], gives: 'model.step (a real STEP file), model.stl, model.svg' },
};

const token = () => (globalThis.__HUBKEYS && globalThis.__HUBKEYS.farmgh) || '';
const headers = () => ({ Authorization: 'Bearer ' + token(), Accept: 'application/vnd.github+json', 'User-Agent': 'arow-hub', 'X-GitHub-Api-Version': '2022-11-28' });

export const farmReady = () => !!token();

const inside = (root, p) => {
  const abs = path.resolve(root, String(p || ''));
  if (!abs.startsWith(path.resolve(root) + path.sep) && abs !== path.resolve(root)) throw new Error('path must stay inside the work dir');
  return abs;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// dispatch, wait for the run, and hand back its artifact id
export async function dispatchAndWait(name, inputs = {}, { fetchImpl = fetch, waitSeconds = 240, poll = 6000, log = () => {} } = {}) {
  const wf = WORKFLOWS[name];
  if (!wf) throw new Error('unknown farm job "' + name + '". Use: ' + Object.keys(WORKFLOWS).join(', '));
  const tag = 'j' + Math.random().toString(36).slice(2, 10);
  const d = await fetchImpl('https://api.github.com/repos/' + FARM_REPO + '/actions/workflows/' + wf.file + '/dispatches', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ ref: 'main', inputs: { tag, ...inputs } }),
  });
  if (d.status === 404) throw new Error('the ' + wf.file + ' workflow is not in ' + FARM_REPO + ' yet. It is committed in this repo under farm/workflows/ and has to be pushed there before this job can run.');
  if (d.status === 422) throw new Error('the runner rejected the inputs for ' + wf.file + ': ' + String(await d.text()).slice(0, 200));
  if (d.status !== 204) throw new Error('dispatch failed: ' + d.status + ' ' + String(await d.text()).slice(0, 200));
  const t0 = Date.now();
  let run = null;
  while (Date.now() - t0 < waitSeconds * 1000) {
    await sleep(poll);
    const rs = await fetchImpl('https://api.github.com/repos/' + FARM_REPO + '/actions/runs?event=workflow_dispatch&per_page=20', { headers: headers() });
    if (!rs.ok) continue;
    const list = (await rs.json()).workflow_runs || [];
    run = list.find((r) => (r.name === name + ' ' + tag) || (r.display_title && r.display_title.includes(tag)) || (r.name === name && r.head_branch === 'main' && Date.now() - new Date(r.created_at).getTime() < 300000));
    if (run && run.status === 'completed') break;
    log('farm ' + name + ': ' + (run ? run.status : 'queued'));
  }
  if (!run) throw new Error('the ' + name + ' run did not appear within ' + waitSeconds + 's');
  if (run.status !== 'completed') throw new Error('the ' + name + ' run is still ' + run.status + ' after ' + waitSeconds + 's' + (run.html_url ? ' (' + run.html_url + ')' : ''));
  if (run.conclusion !== 'success') throw new Error('the ' + name + ' run finished as ' + run.conclusion + (run.html_url ? ' (' + run.html_url + ')' : ''));
  const arts = await fetchImpl('https://api.github.com/repos/' + FARM_REPO + '/actions/runs/' + run.id + '/artifacts', { headers: headers() });
  const list = arts.ok ? ((await arts.json()).artifacts || []) : [];
  const art = list.find((a) => a.name === tag) || list[0];
  if (!art) throw new Error('the ' + name + ' run produced no artifact' + (run.html_url ? ' (' + run.html_url + ')' : ''));
  return { tag, run, artifact: art };
}

// download the artifact zip and unpack it into the work dir
export async function downloadArtifact(artifact, root, subdir, { fetchImpl = fetch } = {}) {
  const r = await fetchImpl(artifact.archive_download_url, { headers: headers(), redirect: 'follow' });
  if (!r.ok) throw new Error('could not download the artifact: ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  const entries = zipRead(buf);
  const dir = inside(root, subdir || ('farm-' + artifact.name));
  fs.mkdirSync(dir, { recursive: true });
  const written = [];
  for (const e of entries) {
    if (e.name.endsWith('/')) continue;
    const dest = path.join(dir, e.name);
    if (!path.resolve(dest).startsWith(path.resolve(dir) + path.sep)) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, e.data);
    written.push(path.relative(root, dest) + ' (' + e.size + ' bytes)');
  }
  return { dir: path.relative(root, dir), files: written };
}

// The tool: one job, then the files are in the work dir.
export async function farmTask(root, args = {}, deps = {}) {
  if (!farmReady()) return 'unavailable: no GitHub token for the farm is loaded, so no free runner can be used right now.';
  const name = String(args.job || args.name || '').toLowerCase();
  const wf = WORKFLOWS[name];
  if (!wf) return 'error: unknown farm job "' + (name || '(none)') + '". Use: ' + Object.keys(WORKFLOWS).join(', ');
  const missing = wf.needs.filter((k) => !args[k] && !args.file);
  if (missing.length) return 'error: ' + name + ' needs ' + missing.join(', ');
  // A file in the work dir becomes a one-time signed link for the run, and dies when the job ends.
  let minted = null;
  const input = { ...args };
  if (args.file) {
    const base = publicBase();
    if (!base) return 'error: this hub does not know its own public URL, so a runner cannot fetch the file. Set HUB_DATA/public_url or LIVE_BASE.';
    try {
      minted = mintLink(root, args.file, { ttlSeconds: 900 });
    } catch (e) { return 'error: ' + String(e.message || 'could not share the file').slice(0, 200); }
    input.url = base + minted.path;
  }
  if (input.url && !/^https?:\/\//i.test(String(input.url))) return 'error: the farm fetches its input over the internet, so give a public http(s) url, not a local path (' + args.url + '). A file in the work dir has to be reachable first.';
  const inputs = {};
  for (const k of [...wf.needs, ...wf.optional]) if (input[k] !== undefined && input[k] !== '') inputs[k] = String(input[k]);
  try {
    const { tag, run, artifact } = await dispatchAndWait(name, inputs, deps);
    const got = await downloadArtifact(artifact, root, args.to || ('farm-' + tag), deps);
    return 'farm ' + name + ' finished on a free runner' + (run.html_url ? ' (' + run.html_url + ')' : '') + '. Files in ' + got.dir + ': ' + got.files.join(', ');
  } catch (e) {
    return 'error: ' + String(e.message || 'the farm job failed').slice(0, 400);
  } finally {
    // the link is single use anyway; revoking makes it dead the moment the job is over
    if (minted) revokeLink(minted.token);
  }
}

export const TOOLS_FARM = [
  {
    type: 'function',
    function: {
      name: 'farm_task',
      description: 'Run a heavy job on a free GitHub Actions runner: ocr (Hindi and English text from a scan or photo), pdf (info, compress, split), office2pdf (docx/xlsx/pptx to PDF), image (resize, convert, background removal), three (a 3D shape to STL and PNG). Give a public URL to the input; the results land in the work dir.',
      parameters: {
        type: 'object',
        properties: {
          job: { type: 'string', description: Object.keys(WORKFLOWS).join(', ') },
          url: { type: 'string', description: 'public http(s) URL of the input file' },
          file: { type: 'string', description: 'or a file in the work dir: it is shared over a one-time link that dies when the job ends' },
          action: { type: 'string', description: 'pdf: info, compress or split. image: resize, convert or removebg' },
          langs: { type: 'string', description: 'ocr languages, default eng+hin' },
          pages: { type: 'string', description: 'pdf split: ranges like 1-3,4-6' },
          quality: { type: 'string', description: 'pdf compress: screen, ebook or printer' },
          width: { type: 'integer', description: 'image resize width' },
          height: { type: 'integer', description: 'image resize height' },
          format: { type: 'string', description: 'image convert: jpg, png or webp' },
          script: { type: 'string', description: 'three: the openscad code' },
          to: { type: 'string', description: 'work-dir folder for the results' },
        },
        required: ['job'],
      },
    },
  },
];
export const FARM_TOOL_NAMES = new Set(['farm_task']);
