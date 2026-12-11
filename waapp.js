// WhatsApp Cloud API app side: the subscription handshake Meta calls once, the signature check on every
// webhook it sends, and the parse of a real message. Sending needs the phone number id and a token from
// his Meta app; this file is everything else, so only those two values are missing.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DATA = () => process.env.HUB_DATA || '/home/container/data';

const secretFile = (name) => {
  const f = path.join(DATA(), name);
  try { const v = fs.readFileSync(f, 'utf8').trim(); if (v) return v; } catch {}
  const t = crypto.randomBytes(24).toString('hex');
  try { fs.mkdirSync(DATA(), { recursive: true }); fs.writeFileSync(f, t, { mode: 0o600 }); } catch {}
  return t;
};

// The token he types into Meta's "Verify token" box, and the app secret Meta signs with.
export const verifyToken = () => secretFile('waverifytoken');
export const appSecret = () => secretFile('waappsecret');

// GET /api/wa/webhook: Meta asks once, and only the matching token gets the challenge back.
export function handshake(q) {
  const mode = String(q?.get?.('hub.mode') || q?.['hub.mode'] || '');
  const tok = String(q?.get?.('hub.verify_token') || q?.['hub.verify_token'] || '');
  const chal = String(q?.get?.('hub.challenge') || q?.['hub.challenge'] || '');
  if (mode !== 'subscribe') return { ok: false, code: 400, body: 'mode must be subscribe' };
  if (!tok || tok !== verifyToken()) return { ok: false, code: 403, body: 'verify token mismatch' };
  return { ok: true, code: 200, body: chal };
}

// X-Hub-Signature-256: sha256=HMAC(app secret, raw body).
export function verify({ raw, signature }) {
  const sig = String(signature || '');
  if (!raw || !sig.startsWith('sha256=')) return { ok: false, reason: 'missing signature' };
  const want = 'sha256=' + crypto.createHmac('sha256', appSecret()).update(raw).digest('hex');
  const a = Buffer.from(want); const b = Buffer.from(sig);
  if (a.length !== b.length) return { ok: false, reason: 'bad signature' };
  return crypto.timingSafeEqual(a, b) ? { ok: true } : { ok: false, reason: 'bad signature' };
}

// A Cloud API webhook carries entry[].changes[].value.messages[]. Take only the text messages.
export function parse(payload) {
  const out = [];
  for (const e of payload?.entry || []) {
    for (const c of e.changes || []) {
      const v = c.value || {};
      const names = new Map((v.contacts || []).map((x) => [x.wa_id, x.profile?.name || '']));
      for (const m of v.messages || []) {
        const text = m.type === 'text' ? String(m.text?.body || '') : '';
        out.push({ id: String(m.id || ''), from: String(m.from || ''), name: names.get(m.from) || '', type: String(m.type || ''), text, ts: String(m.timestamp || '') });
      }
    }
  }
  return out;
}
