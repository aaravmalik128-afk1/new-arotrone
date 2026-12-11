// Email from the hub's own mailbox, over plain SMTP with no service in between.
// The address and server come from the hub's environment; the password lives in the vault and is read
// only at send time. Nothing here needs a paid API.
import net from 'node:net';
import tls from 'node:tls';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PWDIR } from './browser.js';

const ADDR = /^[^\s@<>,;:"']+@[^\s@<>,;:"']+\.[A-Za-z]{2,}$/;
const BAD_HDR = /[\r\n]/;

export function mailConfig() {
  const dir = PWDIR();
  const from = (process.env.HUB_MAIL_FROM || '').trim();
  const host = (process.env.HUB_MAIL_HOST || '').trim();
  const port = Number(process.env.HUB_MAIL_PORT || (process.env.HUB_MAIL_SECURE === '0' ? 587 : 465));
  const user = (process.env.HUB_MAIL_USER || from).trim();
  let pass = (process.env.HUB_MAIL_PASS || '').trim();
  if (!pass) { try { pass = fs.readFileSync(path.join(dir, 'mailpass'), 'utf8').trim(); } catch {} }
  const secure = process.env.HUB_MAIL_SECURE !== '0';
  return { from, host, port, user, pass, secure, dir };
}

export function mailReady(c = mailConfig()) {
  return Boolean(c.host && c.from && c.user && c.pass);
}

// One SMTP conversation, written out step by step so a failure says which command was refused.
export function smtpSend({ host, port = 465, secure = true, user, pass, from, to, data, timeoutMs = 25000 }) {
  return new Promise((resolve) => {
    const log = [];
    const queue = [];
    let wake = null;
    let done = false;
    let sock;
    const finish = (ok, note) => {
      if (done) return;
      done = true;
      try { sock?.destroy(); } catch {}
      resolve({ ok, note, log });
    };
    const push = (line) => { log.push(line.slice(0, 90)); queue.push(line); if (wake) { const w = wake; wake = null; w(); } };
    const next = (ms = timeoutMs) => new Promise((res) => {
      if (queue.length) return res(queue.shift());
      let t;
      const fire = () => { clearTimeout(t); wake = null; res(queue.shift()); };
      wake = fire;
      t = setTimeout(() => { if (wake === fire) { wake = null; res('TIMEOUT'); } }, ms);
      t.unref?.(); // a wait that never happens must not keep the process alive
    });
    // label is what a failure names, so a credential line never reaches an error message
    const cmd = async (line, expect, label) => {
      sock.write(line + '\r\n');
      const r = await next();
      const code = Number(String(r).slice(0, 3));
      if (!expect.includes(code)) throw new Error('the server answered ' + String(r).slice(0, 120) + ' to ' + (label || line.split(' ')[0]));
      return r;
    };
    const converse = async () => {
      const greet = await next();
      if (!/^220/.test(String(greet))) throw new Error('no greeting from the server: ' + String(greet).slice(0, 100));
      await cmd('EHLO arow', [250]);
      if (user) {
        await cmd('AUTH LOGIN', [334]);
        await cmd(Buffer.from(user).toString('base64'), [334], 'the username');
        await cmd(Buffer.from(pass || '').toString('base64'), [235], 'the password');
      }
      await cmd('MAIL FROM:<' + from + '>', [250]);
      for (const r of to) await cmd('RCPT TO:<' + r + '>', [250, 251]);
      await cmd('DATA', [354]);
      sock.write(data.replace(/\r?\n\./g, '\r\n..') + '\r\n.\r\n');
      const acc = await next();
      if (!/^250/.test(String(acc))) throw new Error('the server refused the message: ' + String(acc).slice(0, 120));
      sock.write('QUIT\r\n');
      await next(3000); // let the server say 221 and close, rather than cutting it off mid-goodbye
      finish(true, 'accepted by the server');
    };
    const boot = () => {
      sock.setEncoding('utf8');
      let buf = '';
      sock.setTimeout(timeoutMs, () => finish(false, 'the mail server did not answer within ' + Math.round(timeoutMs / 1000) + 's'));
      sock.on('close', () => { if (!done) finish(false, 'the server closed the connection early'); });
      sock.on('data', (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).replace(/\r$/, '');
          buf = buf.slice(i + 1);
          if (/^\d{3}-/.test(line)) { log.push(line.slice(0, 90)); continue; } // multiline reply, keep reading
          if (/^\d{3}/.test(line)) push(line);
        }
      });
      converse().catch((e) => finish(false, String(e.message || e).slice(0, 200)));
    };
    try {
      sock = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
      // attached before the connect so a refused or failed connection is reported, not thrown
      sock.on('error', (e) => finish(false, 'connection failed: ' + String(e.message).slice(0, 120)));
      sock.once(secure ? 'secureConnect' : 'connect', boot);
    } catch (e) { return finish(false, 'could not connect: ' + e.message); }
  });
}

export function buildMessage({ from, to, subject, text, replyTo = '', inReplyTo = '' }) {
  if (BAD_HDR.test(subject || '') || BAD_HDR.test(from || '') || (to || []).some((t) => BAD_HDR.test(t))) throw new Error('a header value has a line break in it; refusing to send');
  const hdr = [
    'From: ' + from,
    'To: ' + to.join(', '),
    'Subject: ' + (subject || '(no subject)'),
    'Date: ' + new Date().toUTCString(),
    'Message-ID: <' + crypto.randomBytes(12).toString('hex') + '@' + (from.split('@')[1] || 'localhost') + '>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
  ];
  if (replyTo) hdr.push('Reply-To: ' + replyTo);
  if (inReplyTo) hdr.push('In-Reply-To: ' + inReplyTo);
  return hdr.join('\r\n') + '\r\n\r\n' + String(text || '').replace(/\r?\n/g, '\r\n') + '\r\n';
}

export async function sendEmail(args = {}) {
  const c = mailConfig();
  if (!mailReady(c)) {
    return 'unavailable: the hub has no mailbox configured yet (it needs HUB_MAIL_FROM, HUB_MAIL_HOST and a mailpass entry in the vault). Nothing was sent.';
  }
  const to = (Array.isArray(args.to) ? args.to : String(args.to || '').split(/[,;]/)).map((s) => String(s).trim()).filter(Boolean);
  if (!to.length) return 'error: no recipient';
  if (to.length > 10) return 'error: ' + to.length + ' recipients is too many for one send; send to at most 10';
  for (const a of to) if (!ADDR.test(a)) return 'error: "' + a.slice(0, 60) + '" does not look like an email address';
  if (!String(args.text || args.body || '').trim()) return 'error: the message body is empty';
  let data;
  try { data = buildMessage({ from: c.from, to, subject: String(args.subject || ''), text: args.text || args.body, replyTo: args.reply_to || '' }); }
  catch (e) { return 'error: ' + e.message; }
  const r = await smtpSend({ host: c.host, port: c.port, secure: c.secure, user: c.user, pass: c.pass, from: c.from, to, data });
  if (!r.ok) return 'error: the mail server did not take it: ' + r.note + ' | server said: ' + r.log.slice(-3).join(' / ').slice(0, 200);
  return 'sent from ' + c.from + ' to ' + to.join(', ') + ' (subject: ' + (args.subject || '(none)') + ')';
}

export const MAIL_TOOLS = [{
  type: 'function',
  function: {
    name: 'send_email',
    description: 'Send a plain-text email from the hub\'s own mailbox over SMTP. Needs the hub mailbox to be configured; if it is not, it says so instead of pretending.',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'one address, or several separated by commas (max 10)' },
        subject: { type: 'string' },
        text: { type: 'string', description: 'the body, plain text' },
        reply_to: { type: 'string' },
      },
      required: ['to', 'text'],
    },
  },
}];
export const MAIL_TOOL_NAMES = new Set(['send_email']);
export const mailTool = (name, a) => (name === 'send_email' ? sendEmail(a) : 'error: unknown mail tool');
