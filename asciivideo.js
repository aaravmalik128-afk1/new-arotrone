// ASCII-art video, made where the tools are: the container has no ffmpeg and no image decoder, so the
// work runs on the alwaysdata host (its own static ffmpeg, python3 and Pillow). Three steps there:
// ffmpeg pulls frames, a small Pillow script turns each frame into characters and draws them back onto a
// black canvas, ffmpeg encodes the result. The mp4 comes back base64 and lands in the work dir.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const RSH = '/home/container/data/rshell.mjs';
const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');

const PY = `import sys, os, glob
from PIL import Image, ImageDraw, ImageFont
cols = int(sys.argv[1]); rows = int(sys.argv[2])
CH = " .:-=+*#%@"
font = ImageFont.load_default(size=13)
cw, chh = 8, 15
canvas_w, canvas_h = cols * cw, rows * chh
files = sorted(glob.glob('/tmp/ar_ascii/frames/f_*.png'))
os.makedirs('/tmp/ar_ascii/out', exist_ok=True)
for i, f in enumerate(files, 1):
    im = Image.open(f).convert('L').resize((cols, rows))
    px = im.load()
    out = Image.new('RGB', (canvas_w, canvas_h), (0, 0, 0))
    d = ImageDraw.Draw(out)
    for y in range(rows):
        for x in range(cols):
            v = px[x, y]
            c = CH[min(len(CH) - 1, v * len(CH) // 256)]
            if c != ' ':
                d.text((x * cw, y * chh), c, fill=(v, v, v), font=font)
    out.save('/tmp/ar_ascii/out/o_%04d.png' % i)
print('frames', len(files))
`;

export function remoteCmd({ source = 'pattern', url = '', cols = 80, rows = 34, fps = 8, seconds = 4 }) {
  const src = String(source || 'pattern');
  const secs = Math.max(1, Math.min(Number(seconds) || 4, 20));
  const f = Math.max(2, Math.min(Number(fps) || 8, 24));
  const c = Math.max(20, Math.min(Number(cols) || 80, 160));
  const r = Math.max(10, Math.min(Number(rows) || 34, 80));
  // The static ffmpeg build on the remote host segfaults when it opens an https URL itself
  // (exit 139 on a real turn), so a url source is downloaded with python3 first and only the
  // local file is handed to ffmpeg.
  const u = String(url || '').replace(/["\\`$]/g, '');
  const fetchLine = (/^https?:\/\//i.test(u) && src === 'url')
    ? `python3 -c 'import sys,urllib.request as u; r=u.Request(sys.argv[1], headers={"User-Agent":"Mozilla/5.0"}); open("/tmp/ar_ascii/dl.bin","wb").write(u.urlopen(r, timeout=60).read())' "${u}" && ~/bin/ffmpeg -y -t ${secs} -i /tmp/ar_ascii/dl.bin -vf fps=${f},scale=${c}:${r} /tmp/ar_ascii/src.mp4 >/dev/null 2>&1`
    : `~/bin/ffmpeg -y -f lavfi -i testsrc2=size=640x360:rate=${f}:duration=${secs} -pix_fmt rgb24 /tmp/ar_ascii/src.mp4 >/dev/null 2>&1`;
  return [
    'set -e',
    'rm -rf /tmp/ar_ascii && mkdir -p /tmp/ar_ascii/frames /tmp/ar_ascii/out',
    fetchLine,
    '~/bin/ffmpeg -y -i /tmp/ar_ascii/src.mp4 /tmp/ar_ascii/frames/f_%04d.png >/dev/null 2>&1',
    `echo ${b64(PY)} | base64 -d > /tmp/ar_ascii.py`,
    `python3 /tmp/ar_ascii.py ${c} ${r}`,
    `~/bin/ffmpeg -y -framerate ${f} -i /tmp/ar_ascii/out/o_%04d.png -c:v libx264 -pix_fmt yuv420p /tmp/ar_ascii/ascii.mp4 >/dev/null 2>&1`,
    '~/bin/ffprobe -v error -show_entries format=duration,size -of csv=p=0 /tmp/ar_ascii/ascii.mp4',
    'echo ---B64---',
    'base64 -w0 /tmp/ar_ascii/ascii.mp4',
  ].join('\n');
}

export async function runAscii({ workDir, outName = 'ascii-art.mp4', ...opts } = {}) {
  const cmd = remoteCmd(opts);
  const out = await new Promise((res) => execFile('node', [RSH, cmd], { timeout: 300000, maxBuffer: 40 << 20 }, (e, so, se) => res(String(so || '') + String(se || ''))));
  let j = null; try { j = JSON.parse(out.trim().split('\n').pop()); } catch {}
  if (!j) return { error: 'remote host ne jawab nahi diya: ' + out.slice(0, 300) };
  if (j.error) return { error: 'remote: ' + j.error };
  if (j.code !== 0) return { error: 'remote exit ' + j.code + ': ' + String(j.stderr || '').slice(0, 300) };
  const text = String(j.stdout || '');
  const [stats, data] = text.split('---B64---');
  const dur = String(stats || '').trim().split('\n').pop() || '';
  const buf = Buffer.from(String(data || '').replace(/\s+/g, ''), 'base64');
  if (!buf.length) return { error: 'no video came back from the remote host' };
  const file = path.join(workDir || '/home/container/work', outName);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  return { file, bytes: buf.length, ffprobe: dur };
}
