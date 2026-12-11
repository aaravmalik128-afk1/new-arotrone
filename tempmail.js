// Temp mail via mail.tm public API (free, no key). Throwaway inboxes only, for the owner's own test signups.
const B = 'https://api.mail.tm';
const boxes = new Map(); // address -> {token, id}
const j = async (path, o = {}) => { let e0; for (let i = 0; i < 4; i++) { try { return await j1(path, o); } catch (e) { e0 = e; if (!/^5\d\d/.test(e.message) && !/fetch failed|timeout/i.test(e.message)) throw e; await new Promise((r) => setTimeout(r, 2000)); } } throw e0; };
const j1 = async (path, o = {}) => { const r = await fetch(B + path, { ...o, headers: { 'content-type': 'application/json', ...(o.headers || {}) }, signal: AbortSignal.timeout(20000) }); const t = await r.text(); let d; try { d = JSON.parse(t); } catch { d = t; } if (!r.ok) throw new Error(r.status + ' ' + String(t).slice(0, 120)); return d; };
const rnd = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => 'abcdefghijkmnpqrstuvwxyz23456789'[x % 32]).join('');
const G = 'https://api.guerrillamail.com/ajax.php';
const gj = async (q) => { const r = await fetch(G + '?' + q, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error('guerrilla ' + r.status); return await r.json(); };
const stripH = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const linksOf = (t) => [...new Set((String(t || '').match(/https?:\/\/[^\s"'<>)]+/g) || []))].slice(0, 8);
async function createMailtm(a) {
  let lastErr; for (let i = 0; i < 3; i++) { try { return await createMailtm1(a); } catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 1500)); } } throw lastErr;
}
export async function tempMail(name, a) {
  if (name === 'temp_mail_create') {
    try { return await createMailtm(a); } catch (e1) {
      try { const g = await gj('f=get_email_address&lang=en'); boxes.set(g.email_addr, { guerrilla: g.sid_token }); return `temp inbox created: ${g.email_addr}\n(provider: guerrillamail, fallback because mail.tm failed: ${e1.message.slice(0, 40)}). Use this address in the signup form. Then call temp_mail_inbox with this address.`; } catch (e2) { return 'error: both temp mail providers failed: ' + e1.message.slice(0, 60) + ' | ' + e2.message.slice(0, 60); }
    }
  }
  return await tempMail2(name, a);
}
async function createMailtm1(a) {
  {
    const doms = await j('/domains'); const dom = doms['hydra:member']?.[0]?.domain; if (!dom) return 'error: no mail domain available';
    const address = `${(a.prefix || 'user').replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 10) || 'user'}${rnd(7)}@${dom}`; const password = rnd(16);
    const acc = await j('/accounts', { method: 'POST', body: JSON.stringify({ address, password }) });
    const tok = await j('/token', { method: 'POST', body: JSON.stringify({ address, password }) });
    boxes.set(address, { token: tok.token, id: acc.id });
    return `temp inbox created: ${address}\n(provider: mail.tm). Use this address in the signup form. Then call temp_mail_inbox with this address to read the mail (it waits up to 90 s for new mail).`;
  }
}
async function tempMail2(name, a) {
  const addr = a.address; const bx = boxes.get(addr); if (!bx) return 'error: unknown address (create one with temp_mail_create in this session)';
  if (bx.guerrilla) {
    const wait = Math.min(Number(a.wait_seconds ?? 90), 120); const t0 = Date.now(); let list = [];
    do { const r = await gj('f=check_email&seq=0&sid_token=' + bx.guerrilla); list = (r.list || []).filter((m) => !/guerrillamail\.com$/i.test(m.mail_from || '') || list.length); if (list.length) break; await new Promise((r2) => setTimeout(r2, 4000)); } while (Date.now() - t0 < wait * 1000);
    if (!list.length) return `inbox empty after ${Math.round((Date.now() - t0) / 1000)} s`;
    const out = []; for (const m of list.slice(0, 5)) { const f = await gj('f=fetch_email&email_id=' + m.mail_id + '&sid_token=' + bx.guerrilla); out.push(`From: ${m.mail_from} | Subject: ${m.mail_subject}\n${stripH(f.mail_body).slice(0, 1500)}\nLinks: ${linksOf(f.mail_body).join(' ')}`); }
    return out.join('\n---\n');
  }
  const H = { authorization: 'Bearer ' + bx.token };
  if (name === 'temp_mail_inbox') {
    const wait = Math.min(Number(a.wait_seconds ?? 90), 120); const t0 = Date.now(); let list = [];
    do { list = (await j('/messages', { headers: H }))['hydra:member'] || []; if (list.length) break; await new Promise((r) => setTimeout(r, 4000)); } while (Date.now() - t0 < wait * 1000);
    if (!list.length) return `inbox empty after ${Math.round((Date.now() - t0) / 1000)} s`;
    const out = [];
    for (const m of list.slice(0, 5)) { const full = await j('/messages/' + m.id, { headers: H }); const body = (full.text || String(full.html || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim(); const links = [...new Set((String(full.html || full.text || '').match(/https?:\/\/[^\s"'<>)]+/g) || []))].slice(0, 8); out.push(`From: ${m.from?.address} | Subject: ${m.subject} | ${m.createdAt}\n${body.slice(0, 1500)}\nLinks: ${links.join(' ')}`); }
    return out.join('\n---\n');
  }
}
export const TM_TOOLS = [
  { name: 'temp_mail_create', description: 'Create a free throwaway email inbox (mail.tm) for the owner\'s own test signups. Returns the address.', parameters: { type: 'object', properties: { prefix: { type: 'string' } } } },
  { name: 'temp_mail_inbox', description: 'Read mail received at a temp inbox created earlier (waits up to wait_seconds for mail). Returns sender, subject, text and links (verification codes/links).', parameters: { type: 'object', properties: { address: { type: 'string' }, wait_seconds: { type: 'integer' } }, required: ['address'] } },
].map((t) => ({ type: 'function', function: t }));
export const TMNAMES = new Set(TM_TOOLS.map((t) => t.function.name));
