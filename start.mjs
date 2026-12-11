import path from 'node:path';
import fs from 'node:fs';
// .env is loaded here so the README's setup step is true: KEY=VALUE lines, real environment wins.
try {
  const envPath = path.resolve(process.cwd(), '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
      const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if (!m) continue;
      const k = m[1]; let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (process.env[k] === undefined) process.env[k] = v;
    }
  }
} catch (e) { console.log('.env not loaded: ' + String(e.message).slice(0, 120)); }


// A single rejected promise used to kill node, and the panel restarted the container,
// which wiped the in-memory chat and any running job. Log it and stay up instead.
const crashLog = (kind, e) => {
  const line = new Date().toISOString() + ' ' + kind + ': ' + ((e && (e.stack || e.message)) || e);
  console.log('!! ' + line.slice(0, 600));
  try { const d = path.join(process.env.HUB_DATA || path.resolve(process.cwd(), '..', 'data')); fs.mkdirSync(d, { recursive: true }); fs.appendFileSync(path.join(d, 'crash.log'), line + '\n'); } catch {}
};
process.on('unhandledRejection', (e) => crashLog('unhandledRejection', e));
process.on('uncaughtException', (e) => crashLog('uncaughtException', e));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => {
  // An exec command finishing can signal this process. Do not take in-flight jobs down with it.
  if (globalThis.__EXEC_GRACE_UNTIL && Date.now() < globalThis.__EXEC_GRACE_UNTIL) { console.log('signal ' + sig + ' ignored: exec grace window'); return; }
  crashLog('signal', sig); try { const a = await import('./agent.js'); for (const s of a.allSessions()) { try { await a.flushMemory(s); } catch {} } a.persistJobs(); } catch {} setTimeout(() => process.exit(0), 300); });
const base = path.resolve(process.cwd(), '..');
const keydir = path.join(base, 'keys');
// load keys into memory once at boot; the files stay on disk (owner-only) so a restart can load them again
globalThis.__HUBKEYS = {};
for (const f of fs.existsSync(keydir) ? fs.readdirSync(keydir) : []) globalThis.__HUBKEYS[f] = fs.readFileSync(path.join(keydir, f), 'utf8').trim();
// Keys the owner lands later (a free Gemini key, for example) live in the data dir, which the process can
// write. They are read here too, so a key survives a restart without a redeploy.
try { const extra = '/home/container/data/keys'; if (fs.existsSync(extra)) for (const f of fs.readdirSync(extra)) { try { const v = fs.readFileSync(path.join(extra, f), 'utf8').trim(); if (v) globalThis.__HUBKEYS[f] = v; } catch {} } } catch {}
process.env.TG_TOKEN_FILE = path.join(keydir, 'tg');
process.env.OWNER_ID = process.env.OWNER_ID || '';
process.env.HUB_WORK = path.join(base, 'work');
process.env.HUB_DATA = process.env.HUB_DATA || path.join(base, 'data');
fs.mkdirSync(process.env.HUB_DATA, { recursive: true });
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
// The GPU queue's worker token: kept outside the keys dir (which is wiped at boot) and loaded here.
try { const gp = path.join(process.env.HUB_DATA || '/home/container/data', 'gputoken'); if (fs.existsSync(gp)) globalThis.__HUBKEYS.gpuworker = fs.readFileSync(gp, 'utf8').trim(); } catch {}
globalThis.__HUBPAT = process.env.ACCESS_TOKEN || globalThis.__HUBKEYS.github || '';
for (const k of ['ACCESS_TOKEN', 'GIT_ADDRESS', 'USERNAME']) delete process.env[k];
// restore durable state (users, per-user memory, self-written tools, skills) BEFORE any session starts
(async () => {
  try { const st = await import('./state.js'); const r = await st.restore(); console.log('state restored', JSON.stringify(r)); st.startSync(); }
  catch (e) { console.log('state restore err', e.message.slice(0, 120)); }
  try { const ag = await import('./agent.js'); console.log('jobs restored', JSON.stringify(ag.restoreJobs())); } catch (e) { console.log('jobs restore err', e.message.slice(0, 120)); }
  // A job interrupted by the restart continues from its own checkpoint, unless a recorded step
  // changed something outside (submit, send, signup, purchase) - those wait for his go-ahead.
  try { const ag = await import('./agent.js'); console.log('jobs resumed', JSON.stringify(ag.resumeJobs(process.env, { cap: 2 }))); } catch (e) { console.log('jobs resume err', e.message.slice(0, 120)); }
  // Scheduled jobs start only after keys, data dirs and the restored state are in place.
  try {
    const ag = await import('./agent.js');
    const sch = await import('./scheduler.js');
    const sk = await import('./skills.js');
    const hc = await import('./homechannel.js');
    sch.startScheduler({
      startBg: (session, prompt) => ag.startBg(session, prompt, process.env),
      sessionFor: (owner) => ag.sessionFor(owner || 'admin', { role: (owner || 'admin') === 'admin' ? 'admin' : 'user' }),
      runningCount: () => ag.runningJobs(),
      readSkill: (name) => sk.readSkill(name),
      // An unattended run reports to the configured home channel, then to the last chat it saw.
      deliver: (text, opts) => hc.sendHome(text, opts),
      lastChat: (owner) => hc.lastActiveChat(owner),
      log: (m) => console.log(m),
    });
  } catch (e) { console.log('scheduler did not start: ' + String(e.message).slice(0, 200)); }
  // The morning digest mails itself at 8:00 IST; the recipient is fixed in digest.js, one mail a day.
  try {
    const dg = await import('./digest.js');
    dg.startDailyMailer({ log: (m) => console.log(m) });
  } catch (e) { console.log('digest mailer did not start: ' + String(e.message).slice(0, 200)); }
  // Chat channels: the Telegram adapter is registered for every delivery path, and the HTTP channel
  // starts only when a token is configured. Admin is decided here from the hub's own owner id, never
  // from a field in the incoming request.
  try {
    await import('./adapters/telegram.js');
    // Discord registers when a bot token exists; its gateway starts only when asked for, because an
    // open socket is a standing connection the hub should not open by itself.
    try {
      const { discord } = await import('./adapters/discord.js');
      if (discord.live() && String(process.env.HUB_DISCORD_GATEWAY || '0') === '1') {
        const { startDiscordGateway } = await import('./adapters/discord.js');
        startDiscordGateway({ deps: globalThis.__CHANNEL_DEPS || {} });
      }
    } catch (e) { console.log('discord channel did not start: ' + String(e.message).slice(0, 160)); }
    const token = process.env.HUB_HTTP_TOKEN;
    if (token) {
      const { startHttpAdapter } = await import('./adapters/http.js');
      const { roleFor } = await import('./channel.js');
      // No owner id means nobody can be the admin over this channel, and the hook is a public door:
      // leave it shut rather than run it with every sender as a normal user and no way to tell them apart.
      const ownerId = String(process.env.OWNER_ID || '').trim();
      if (!ownerId) { console.log('http channel off: OWNER_ID is not set, so no sender can be the admin'); return; }
      const { takeClarify, clarifyKeyboard } = await import('./clarify.js');
      const ag2 = await import('./agent.js');
      await startHttpAdapter({
        port: Number(process.env.HUB_HTTP_PORT || 0),
        host: process.env.HUB_HTTP_HOST || '127.0.0.1',
        token,
        deps: {
          sessionFor: (inb) => ag2.sessionFor(inb.user.id, { role: roleFor(inb.user.id, process.env.OWNER_ID) }),
          converse: (session, text, o) => ag2.converse(session, text, o),
          takeClarify,
          clarifyKeyboard,
        },
        log: (m) => console.log(m),
      });
    }
  } catch (e) { console.log('channels did not start: ' + String(e.message).slice(0, 160)); }
  import('./bot.js').catch((e) => console.log('bot err', e.message));
  if (globalThis.__HUBKEYS.webtoken) import('./web.js').catch((e) => console.log('web err', e.message)); else console.log('no webtoken, web off');
})();
// The keys dir is NOT deleted any more. Wiping it after boot was how the agent's shell lost sight of the
// tokens, but it also destroyed the owner's key files, so a restart came up with nothing to load (the
// Telegram token was lost exactly that way). Keys are still read into memory once, the files are made
// owner-only, and the boot says plainly that the directory is still on disk.
try {
  for (const f of fs.readdirSync(keydir)) { try { fs.chmodSync(path.join(keydir, f), 0o600); } catch {} }
  console.log('keys loaded from ' + keydir + ' and kept on disk (mode 600): the agent shell runs as the same user, so treat that directory as agent-readable');
} catch (e) { console.log('keys dir note: ' + String(e.message).slice(0, 120)); }
import('node:child_process').then(({execSync})=>{try{console.log('diag',execSync('node -v; which chromium chromium-browser google-chrome 2>&1|head -3; ls ~/.cache/ms-playwright 2>&1|head -2; id -u; df -h . | tail -1',{encoding:'utf8'}).replace(/\n/g,' | '))}catch(e){console.log('diag err',e.message.slice(0,100))}});

// The live view link has to survive a Chrome https upgrade, so the hub keeps a public https tunnel of
// its own: start cloudflared from the persistent cf/ dir and publish the URL for the live_view link.
(async () => {
  try {
    const cfDir = path.join(base, 'cf'); const bin = path.join(cfDir, 'cloudflared'); const log = path.join(cfDir, 'cf.log');
    if (!fs.existsSync(bin)) return console.log('no cloudflared, live view stays on the plain http url');
    const port = String(process.env.SERVER_PORT || process.env.PORT || 25619);
    const { spawn } = await import('node:child_process');
    const out = fs.openSync(log, 'a');
    spawn(bin, ['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:' + port], { cwd: cfDir, detached: true, stdio: ['ignore', out, out] }).unref();
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      let txt = ''; try { txt = fs.readFileSync(log, 'utf8'); } catch {}
      const m = txt.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/g);
      if (m && m.length) { const url = m[m.length - 1]; fs.writeFileSync(path.join(process.env.HUB_DATA, 'public_url'), url); return console.log('public url', url); }
    }
    console.log('tunnel url not found in cf.log yet');
  } catch (e) { console.log('tunnel err', String(e.message).slice(0, 120)); }
})();

// browser deps live outside the app dir (bundled Chromium + puppeteer-core); install in background if missing
import('node:child_process').then(({ spawn }) => { const br = path.join(base, 'br'); process.env.HUB_BR = br; if (fs.existsSync(path.join(br, 'node_modules', '@sparticuz', 'chromium'))) return console.log('browser deps present'); fs.mkdirSync(br, { recursive: true }); fs.writeFileSync(path.join(br, 'package.json'), '{"name":"br","type":"commonjs"}'); const p = spawn('npm', ['i', '@sparticuz/chromium', 'puppeteer-core'], { cwd: br, env: { ...process.env, TMPDIR: path.join(base, 'tmp') }, stdio: 'ignore' }); p.on('exit', (c) => console.log('browser deps install exit', c)); console.log('installing browser deps'); });

// Obscura (official GitHub release v0.2.8, Apache-2.0), checksum-verified, plain build (no stealth)
import('node:child_process').then(({ exec }) => { const d = path.join(base, 'obs'); if (fs.existsSync(path.join(d, 'obscura'))) return console.log('obscura present'); fs.mkdirSync(d, { recursive: true }); const U = 'https://github.com/h4ckf0r0day/obscura/releases/download/v0.2.8'; exec(`cd ${d} && curl -sfL -o o.tgz ${U}/obscura-x86_64-linux.tar.gz && curl -sfL -o SUMS ${U}/SHA256SUMS && [ "$(sha256sum o.tgz | cut -d' ' -f1)" = "$(grep ' obscura-x86_64-linux.tar.gz$' SUMS | cut -d' ' -f1)" ] && tar xzf o.tgz && rm o.tgz && echo OK`, { timeout: 240000 }, (e, so) => console.log('obscura install', e ? 'FAILED ' + e.message.slice(0, 80) : so.trim())); });

// document libs (PDF, Excel) in the same deps dir, installed once
setTimeout(() => import('node:child_process').then(({ spawn }) => { const br = path.join(base, 'br'); fs.mkdirSync(br, { recursive: true }); if (fs.existsSync(path.join(br, 'node_modules', 'pdf-parse')) && fs.existsSync(path.join(br, 'node_modules', 'xlsx')) && fs.existsSync(path.join(br, 'node_modules', 'node-edge-tts'))) return console.log('doc libs present'); const go = () => { const p = spawn('npm', ['i', 'pdf-parse@1.1.1', 'xlsx@0.18.5', 'node-edge-tts'], { cwd: br, env: { ...process.env, TMPDIR: path.join(base, 'tmp') }, stdio: 'ignore' }); p.on('exit', (c) => console.log('doc libs install exit', c)); }; if (!fs.existsSync(path.join(br, 'package.json'))) fs.writeFileSync(path.join(br, 'package.json'), '{"name":"br","type":"commonjs"}'); console.log('installing doc libs'); setTimeout(go, 60000); }), 3000);

// python libs + yt-dlp, installed once in the background into /home/container/py (log: py/setup.log, summary lines echoed here)
import('node:child_process').then(({ spawn, execSync }) => { const sh = path.join(path.dirname(new URL(import.meta.url).pathname), 'py', 'setup.sh'); const p = spawn('bash', [sh], { stdio: 'ignore', detached: false }); p.on('exit', (c) => { let t = ''; try { t = execSync("grep -E ' ok|FAILED|done|retry' /home/container/py/setup.log | tail -8 | tr '\\n' '|'", { encoding: 'utf8' }); } catch {} console.log('pysetup exit', c, t); }); console.log('pysetup started'); });

// free HTTPS front for the owner-only web/live view: Cloudflare quick tunnel (official cloudflared release, no account). The web token still protects every page.
if (process.env.HUB_TUNNEL === '1') import('node:child_process').then(({ spawn }) => {
  // The binary is provided, never downloaded at boot: a boot-time fetch of "latest" is an unpinned
  // dependency from the network running as this user. Drop a pinned cloudflared in cf/ yourself.
  const d = path.join(base, 'cf'); fs.mkdirSync(d, { recursive: true }); const bin = path.join(d, 'cloudflared');
  if (!fs.existsSync(bin)) return console.log('HUB_TUNNEL=1 but no cloudflared in ' + d + '; put a pinned binary there, nothing is downloaded');
  const p = spawn(bin, ['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:' + (process.env.SERVER_PORT || process.env.PORT || 25619)], { stdio: ['ignore', 'pipe', 'pipe'] });
  const on = (b) => { const m = String(b).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/); if (m && process.env.LIVE_BASE !== m[0]) { process.env.LIVE_BASE = m[0]; console.log('tunnel up', m[0]); } };
  p.stdout.on('data', on); p.stderr.on('data', on); p.on('exit', (c) => console.log('tunnel exit', c));
});

// one-time: after the web token was rotated, DM the new owner link to the owner's Telegram only (never to anyone else)
setTimeout(async () => { try { const f = path.join(process.env.HUB_WORK, '.tokrot2'); if (fs.existsSync(f) || !globalThis.__HUBKEYS.webtoken || !globalThis.__HUBKEYS.tg) return; const link = 'http://localhost:8787/?k=' + globalThis.__HUBKEYS.webtoken; const r = await fetch(`https://api.telegram.org/bot${globalThis.__HUBKEYS.tg}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: process.env.OWNER_ID, text: 'Hub web token badal diya gaya (purana link band). Naya private link (sirf tumhare liye, kisi ko mat bhejna):\n' + link, disable_web_page_preview: true }) }); if (r.ok) { fs.writeFileSync(f, '1'); console.log('owner link DM sent'); } else console.log('owner link DM failed', r.status); } catch (e) { console.log('owner link DM err', e.message); } }, 6000);

// bot display name (Telegram setMyName), once per boot
setTimeout(() => { const t = globalThis.__HUBKEYS.tg; if (!t) return; fetch(`https://api.telegram.org/bot${t}/setMyName`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Abb Arow' }) }).then((r) => r.json()).then((j) => console.log('setMyName', j.ok, j.description || '')).catch(() => {}); }, 7000);
