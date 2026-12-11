// Outbound-only phone relay: a phone dials OUT and parks idle tunnels here; HTTPS CONNECT requests (hub Chrome via loopback, Actions Chrome via the public port with a token) are sent through one idle tunnel and exit from the phone's own IP.
import crypto from 'node:crypto'; import net from 'node:net';
const pool = []; let phoneSecret = null, pairUntil = 0, lastSeen = 0, used = 0, failed = 0, bytes = 0;
export const relayStats = () => ({ paired: !!phoneSecret, idle: pool.length, lastSeenAgoS: lastSeen ? Math.round((Date.now() - lastSeen) / 1000) : null, used, failed, pairOpen: Date.now() < pairUntil });
export const openPair = (min = 15) => { pairUntil = Date.now() + min * 60000; return min; };
export const resetPair = () => { phoneSecret = null; pool.splice(0).forEach((s) => s.destroy()); };
const eq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
function tunnel(target, client, head, tries = 0) {
  let ph = null; while (pool.length) { const c = pool.pop(); if (c.destroyed || Date.now() - (c.__seen || 0) > 60000) { try { c.destroy(); } catch {} continue; } ph = c; break; }
  if (!ph) { failed++; client.end('HTTP/1.1 503 No phone tunnel\r\n\r\n'); return; }
  let buf = Buffer.alloc(0); let done = false;
  const bail = () => { if (done) return; done = true; try { ph.destroy(); } catch {} if (tries < 3 && !client.destroyed) return tunnel(target, client, head, tries + 1); failed++; try { client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch {} };
  const t = setTimeout(bail, 5000);
  ph.removeAllListeners('close'); ph.removeAllListeners('error'); ph.removeAllListeners('data'); ph.on('error', bail); ph.on('close', () => { if (!done) bail(); else client.destroy(); });
  ph.on('data', function first(d) {
    if (done) return; buf = Buffer.concat([buf, d]); const i = buf.indexOf(10); if (i < 0) return;
    ph.removeListener('data', first); clearTimeout(t); const line = buf.slice(0, i).toString().trim().replace(/^\.+/, ''); const rest = buf.slice(i + 1);
    if (line !== 'OK') return bail();
    done = true; used++; client.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (rest.length) client.write(rest); if (head && head.length) ph.write(head);
    ph.on('data', (x) => { bytes += x.length; }); client.on('data', (x) => { bytes += x.length; });
    ph.pipe(client); client.pipe(ph); client.on('error', () => ph.destroy()); client.on('close', () => ph.destroy());
  });
  ph.write('CONNECT ' + target + '\n');
}
export function attach(server, getToken) {
  server.on('upgrade', (req, socket) => {
    if (!req.url.startsWith('/relay/pool') || req.headers.upgrade !== 'tcpool') return socket.destroy();
    const given = String(req.headers['x-relay-secret'] || '');
    if (!phoneSecret) { if (Date.now() > pairUntil) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; } phoneSecret = crypto.randomBytes(24).toString('hex'); }
    else if (!eq(given, phoneSecret)) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: tcpool\r\nX-Relay-Secret: ' + phoneSecret + '\r\n\r\n');
    socket.setNoDelay(true); socket.setKeepAlive(true, 20000); lastSeen = Date.now(); pool.push(socket);
    const rm = () => { const i = pool.indexOf(socket); if (i >= 0) pool.splice(i, 1); }; socket.on('close', rm); socket.on('error', rm);
    socket.__seen = Date.now(); socket.on('data', () => { lastSeen = Date.now(); socket.__seen = Date.now(); });
  });
  server.on('connect', (req, client, head) => {
    const m = /^Basic (.+)$/.exec(req.headers['proxy-authorization'] || ''); const pw = m ? Buffer.from(m[1], 'base64').toString().split(':').slice(1).join(':') : '';
    const tk = getToken(); if (!tk || !eq(pw, tk)) { client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="relay"\r\n\r\n'); return; }
    client.on('error', () => {}); tunnel(req.url, client, head);
  });
}
// loopback-only plain proxy for the hub's own Chrome (no auth, 127.0.0.1 only)
export function localProxy(port) {
  const s = net.createServer((c) => { c.on('error', () => {}); let b = Buffer.alloc(0); c.on('data', function h(d) { b = Buffer.concat([b, d]); const i = b.indexOf('\r\n\r\n'); if (i < 0) return; c.removeListener('data', h); c.pause(); const first = b.slice(0, b.indexOf('\r\n')).toString(); const m = /^CONNECT (\S+) HTTP/.exec(first); if (!m) return c.end('HTTP/1.1 405 CONNECT only\r\n\r\n'); const head = b.slice(i + 4); tunnel(m[1], c, head); c.resume(); }); });
  s.listen(port, '127.0.0.1'); return s;
}
