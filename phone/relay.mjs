// Runs on the phone (Termux, node). Only dials OUT; keeps idle tunnels open; each request is a plain TCP hop from this phone. No browser, no inbound ports.
import http from 'node:http'; import net from 'node:net'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const HOST = process.env.RELAY_HOST || 'localhost', PORT = +(process.env.RELAY_PORT || 25619), N = +(process.env.RELAY_POOL || 6);
const SF = path.join(os.homedir(), '.relay-secret'); let secret = ''; try { secret = fs.readFileSync(SF, 'utf8').trim(); } catch {}
let open = 0, served = 0, bad = 0;
function park() {
  if (open >= N) return; open++;
  const req = http.request({ host: HOST, port: PORT, path: '/relay/pool', headers: { Connection: 'Upgrade', Upgrade: 'tcpool', 'X-Relay-Secret': secret }, timeout: 0 });
  let counted = true; const gone = () => { if (counted) { counted = false; open--; } setTimeout(park, 1500); };
  req.on('response', (r) => { if (r.statusCode === 403) { bad++; if (bad === 1 && secret) console.log('relay refused (already paired to another phone, ask for a reset)'); if (bad === 8 && !secret) console.log('not paired yet: pairing window is closed, ask for it to be opened'); } r.resume(); gone(); });
  req.on('error', gone);
  req.on('upgrade', (res, sock, head) => {
    const s = res.headers['x-relay-secret']; if (s && s !== secret) { secret = s; try { fs.writeFileSync(SF, s, { mode: 0o600 }); } catch {} console.log('paired'); }
    sock.setKeepAlive(true, 20000); const hb = setInterval(() => { try { sock.write('.'); } catch {} }, 20000); sock.on('close', () => clearInterval(hb)); sock.hb = hb; sock.on('error', () => {}); sock.on('close', () => { if (!started) gone(); }); let buf = Buffer.from(head || []); let started = false;
    const next = () => { if (counted) { counted = false; open--; } park(); };
    const onData = (d) => { if (started) return; buf = Buffer.concat([buf, d]); const i = buf.indexOf(10); if (i < 0) return; started = true; clearInterval(hb); sock.removeListener('data', onData);
      const m = /^CONNECT (\S+):(\d+)$/.exec(buf.slice(0, i).toString().trim()); const rest = buf.slice(i + 1); next();
      if (!m) return sock.destroy(); const t = net.connect(+m[2], m[1]); t.on('error', () => sock.destroy()); sock.on('close', () => t.destroy());
      t.on('connect', () => { served++; sock.write('OK\n'); if (rest.length) t.write(rest); sock.pipe(t); t.pipe(sock); }); };
    sock.on('data', onData); if (buf.length) onData(Buffer.alloc(0));
  });
  req.end();
}
for (let i = 0; i < N; i++) setTimeout(park, i * 300);
setInterval(() => console.log(new Date().toISOString().slice(11, 19), 'idle', open, 'served', served), 300000);
console.log('relay client started ->', HOST + ':' + PORT);
