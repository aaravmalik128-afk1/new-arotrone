// Throwaway test site: signup + login + public dashboard. FAKE accounts only.
import fs from 'node:fs';
const FILE = '/tmp/testsite-accounts.json';
let accts = []; try { accts = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}
const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(accts)); } catch {} };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ist = (t) => new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }) + ' IST';
const page = (title, body) => `<!doctype html><html><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>body{font-family:system-ui;max-width:760px;margin:30px auto;padding:0 14px}input,button{display:block;margin:8px 0;padding:9px;font-size:16px;width:100%;max-width:340px}button{width:auto}table{border-collapse:collapse;width:100%}td,th{border:1px solid #bbb;padding:5px;font-size:14px;text-align:left;vertical-align:top}.w{background:#fff3cd;padding:8px;border-radius:6px}</style></head><body><nav><a href="/t">Home</a> | <a href="/t/signup">Sign up</a> | <a href="/t/login">Log in</a> | <a href="/t/dashboard">Dashboard</a></nav><div class=w>Throwaway test site. Use FAKE test data only. Never enter a real password: everything is shown publicly on the dashboard.</div>${body}</body></html>`;
const send = (res, code, html, extra = {}) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', ...extra }); res.end(html); };
const readBody = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 5000) req.destroy(); }); req.on('end', () => r(Object.fromEntries(new URLSearchParams(b)))); req.on('error', () => r({})); });
export async function testsite(req, res, u) {
  if (u.pathname === '/t/slowdata') { const d = Math.min(Number(u.searchParams.get('d')) || 4, 15) * 1000; await new Promise((r) => setTimeout(r, d)); res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ items: ['Pehla item: Hindi test नमस्ते', 'Doosra item: loaded after delay', 'Teesra item: all good'] })); }
  if (u.pathname === '/t/slow') { const d = Number(u.searchParams.get('d')) || 4; res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Slow page</title><style>body{font-family:system-ui;margin:0;padding:20px}.sp{width:40px;height:40px;border:5px solid #ccc;border-top-color:#2f6fed;border-radius:50%;animation:r 1s linear infinite;margin:60px auto}@keyframes r{to{transform:rotate(360deg)}}</style><h1 id=h style="display:none">Dashboard loaded</h1><div id=l><div class=sp></div><p style="text-align:center;color:#888">Loading...</p></div><ul id=u></ul><script>fetch('/t/slowdata?d=${d}').then(r=>r.json()).then(j=>{document.getElementById('l').remove();document.getElementById('h').style.display='block';document.getElementById('u').innerHTML=j.items.map(x=>'<li>'+x+'</li>').join('')})</script>`); }

  const p = u.pathname.replace(/\/+$/, '') || '/t';
  if (p === '/t/sess/login') { const n = String(u.searchParams.get('u') || 'guest').replace(/[^\w-]/g, '').slice(0, 20); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': `farm_sess=${n}; Path=/t; Max-Age=86400; HttpOnly` }); return res.end(`<!doctype html><title>sess login</title><h1>Session set for ${n}</h1>`); }
  if (p === '/t/sess/me') { const m = /farm_sess=([\w-]+)/.exec(req.headers.cookie || ''); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(`<!doctype html><title>me</title><h1>${m ? 'LOGGED IN as ' + m[1] : 'NOT logged in'}</h1>`); }
  if (p === '/t') return send(res, 200, page('Test site', '<h1>Test site</h1><p>Create an account, log in, then see it on the dashboard.</p>'));
  if (p === '/t/signup' && req.method === 'GET') return send(res, 200, page('Sign up', '<h1>Sign up</h1><form method=post action="/t/signup"><label>Name<input name=name required></label><label>Email<input name=email type=email required></label><label>Password<input name=password type=text required></label><button type=submit>Create account</button></form>'));
  if (p === '/t/signup') {
    const b = await readBody(req); const name = String(b.name || '').trim().slice(0, 60), email = String(b.email || '').trim().toLowerCase().slice(0, 80), password = String(b.password || '').slice(0, 60);
    if (!name || !email || !password) return send(res, 400, page('Error', '<h1>Missing fields</h1><p>Name, email and password are required.</p>'));
    if (accts.find((a) => a.email === email)) return send(res, 409, page('Error', '<h1>Email already registered</h1><p><a href="/t/login">Log in</a></p>'));
    if (accts.length >= 300) accts.shift();
    accts.push({ name, email, password, created: Date.now(), logins: [] }); save();
    return send(res, 200, page('Account created', `<h1>Account created</h1><p>Welcome, ${esc(name)}. Now <a href="/t/login">log in</a>.</p>`));
  }
  if (p === '/t/login' && req.method === 'GET') return send(res, 200, page('Log in', '<h1>Log in</h1><form method=post action="/t/login"><label>Email<input name=email type=email required></label><label>Password<input name=password type=text required></label><button type=submit>Log in</button></form>'));
  if (p === '/t/login') {
    const b = await readBody(req); const a = accts.find((x) => x.email === String(b.email || '').trim().toLowerCase() && x.password === String(b.password || ''));
    if (!a) return send(res, 401, page('Error', '<h1>Wrong email or password</h1>'));
    a.logins.push(Date.now()); a.logins = a.logins.slice(-50); save();
    return send(res, 200, page('Logged in', `<h1>Logged in</h1><p>Welcome back, ${esc(a.name)}. This is your account page. Login number ${a.logins.length}.</p>`));
  }
  if (p === '/t/dashboard') {
    const rows = accts.map((a, i) => `<tr><td>${i + 1}</td><td>${esc(a.name)}</td><td>${esc(a.email)}</td><td>${esc(a.password)}</td><td>${ist(a.created)}</td><td>${a.logins.length}</td><td>${a.logins.map(ist).map(esc).join('<br>') || '-'}</td></tr>`).join('');
    return send(res, 200, page('Dashboard', `<h1>Dashboard</h1><p>Accounts: ${accts.length}, total logins: ${accts.reduce((n, a) => n + a.logins.length, 0)}</p><table><tr><th>#</th><th>Name</th><th>Email</th><th>Password</th><th>Created</th><th>Logins</th><th>Login times</th></tr>${rows}</table>`));
  }
  return send(res, 404, page('Not found', '<h1>Not found</h1>'));
}
