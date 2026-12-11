// Email sending, proven end to end against a stand-in SMTP server on localhost: the client really speaks
// the protocol, the server really accepts the message, and the refusals are checked too.
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sendEmail, buildMessage, mailConfig, mailReady, smtpSend } from '../mail.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-data-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = tmp;
process.env.HUB_PW = path.join(tmp, 'pw');
fs.mkdirSync(path.join(tmp, 'pw'), { recursive: true });

let n = 0;
const ok = (m) => console.log('  ok ' + (++n) + ' - ' + m);

// a small SMTP server: greeting, EHLO, AUTH LOGIN, MAIL, RCPT, DATA, QUIT
function fakeSmtp({ rejectAuth = false } = {}) {
  const got = { auth: [], from: '', rcpt: [], data: '', quit: false };
  const srv = net.createServer((sock) => {
    let stage = 'greet';
    let buf = '';
    sock.write('220 fake ESMTP ready\r\n');
    sock.on('data', (c) => {
      buf += c.toString('utf8');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (stage === 'authuser') { got.auth.push(Buffer.from(line, 'base64').toString()); sock.write('334 UGFzc3dvcmQ6\r\n'); stage = 'authpass'; continue; }
        if (stage === 'authpass') { got.auth.push(Buffer.from(line, 'base64').toString()); sock.write(rejectAuth ? '535 5.7.8 bad credentials\r\n' : '235 2.7.0 accepted\r\n'); stage = 'idle'; continue; }
        if (stage === 'data') {
          if (line === '.') { sock.write('250 2.0.0 queued\r\n'); stage = 'idle'; continue; }
          got.data += line + '\n';
          continue;
        }
        const up = line.toUpperCase();
        if (up.startsWith('EHLO') || up.startsWith('HELO')) { sock.write('250-fake\r\n250-AUTH LOGIN PLAIN\r\n250 8BITMIME\r\n'); continue; }
        if (up.startsWith('AUTH LOGIN')) { sock.write('334 VXNlcm5hbWU6\r\n'); stage = 'authuser'; continue; }
        if (up.startsWith('MAIL FROM:')) { got.from = line.slice(10); sock.write('250 ok\r\n'); continue; }
        if (up.startsWith('RCPT TO:')) { got.rcpt.push(line.slice(8)); sock.write('250 ok\r\n'); continue; }
        if (up === 'DATA') { sock.write('354 go ahead\r\n'); stage = 'data'; continue; }
        if (up === 'QUIT') { got.quit = true; sock.write('221 bye\r\n'); sock.end(); continue; }
        sock.write('250 ok\r\n');
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => res({ srv, got, port: srv.address().port })));
}

// 1. with no mailbox configured it says so and sends nothing
delete process.env.HUB_MAIL_HOST; delete process.env.HUB_MAIL_FROM; delete process.env.HUB_MAIL_PASS;
assert.equal(mailReady(), false);
const off = await sendEmail({ to: 'a@b.example', text: 'hi' });
assert.match(off, /^unavailable: the hub has no mailbox configured/);
ok('with no mailbox configured the tool reports unavailable and sends nothing');

// 2. a real conversation with the stand-in server
const { srv, got, port } = await fakeSmtp();
process.env.HUB_MAIL_HOST = '127.0.0.1';
process.env.HUB_MAIL_PORT = String(port);
process.env.HUB_MAIL_SECURE = '0';
process.env.HUB_MAIL_FROM = 'hub@arow.example';
process.env.HUB_MAIL_USER = 'hub@arow.example';
process.env.HUB_MAIL_PASS = 'app-password-123';
assert.equal(mailReady(), true);
const sent = await sendEmail({ to: 'friend@example.com', subject: 'Namaste', text: 'line one\nline two' });
assert.match(sent, /^sent from hub@arow\.example to friend@example\.com/);
assert.equal(got.from, '<hub@arow.example>');
assert.deepEqual(got.rcpt, ['<friend@example.com>']);
assert.equal(got.quit, true);
assert.match(got.data, /Subject: Namaste/);
assert.match(got.data, /line one\nline two/);
assert.match(got.data, /Content-Type: text\/plain; charset=utf-8/);
ok('a message is sent over a real SMTP conversation and the server receives subject and body');

// 3. the password reaches the server and is never echoed into the log the tool returns
assert.deepEqual(got.auth, ['hub@arow.example', 'app-password-123']);
assert.equal(sent.includes('app-password-123'), false, 'the password must not appear in the result text');
ok('auth uses the vault password and the result text carries no password');

// 4. a server that refuses the login produces a clear error, not a pretend success
const bad = await fakeSmtp({ rejectAuth: true });
process.env.HUB_MAIL_PORT = String(bad.port);
const refused = await sendEmail({ to: 'friend@example.com', subject: 'x', text: 'y' });
assert.match(refused, /^error: the mail server did not take it/);
assert.match(refused, /the password/);
assert.equal(refused.includes('app-password-123'), false);
ok('a refused login is reported by name, with no password in the message');
await new Promise((r) => bad.srv.close(r));
process.env.HUB_MAIL_PORT = String(port);

// 5. malformed recipients are refused before anything is sent
assert.match(await sendEmail({ to: 'not-an-address', text: 'x' }), /does not look like an email address/);
assert.match(await sendEmail({ to: 'a@b.example', text: '   ' }), /body is empty/);
const many = Array.from({ length: 11 }, (_, i) => 'p' + i + '@example.com').join(', ');
assert.match(await sendEmail({ to: many, text: 'x' }), /too many for one send/);
ok('bad addresses, an empty body and too many recipients are refused before sending');

// 6. a header with a line break in it cannot smuggle a second header
assert.throws(() => buildMessage({ from: 'a@b.example', to: ['c@d.example'], subject: 'hi\r\nBcc: sneaky@evil.example', text: 'x' }), /line break/);
assert.match(await sendEmail({ to: 'c@d.example', subject: 'hi\nBcc: sneaky@evil.example', text: 'x' }), /line break/);
assert.equal(got.rcpt.includes('<sneaky@evil.example>'), false);
ok('a line break in a header is refused, so no hidden recipient can be added');

// 7. several recipients are all given to the server
got.rcpt.length = 0;
const two = await sendEmail({ to: 'one@example.com, two@example.com', subject: 'both', text: 'hi' });
assert.match(two, /one@example\.com, two@example\.com/);
assert.deepEqual(got.rcpt, ['<one@example.com>', '<two@example.com>']);
ok('a comma separated recipient list is split and both are handed to the server');

// 8. a dead server is a clean failure rather than a hang
const dead = await smtpSend({ host: '127.0.0.1', port: 1, secure: false, from: 'a@b.example', to: ['c@d.example'], data: 'x', timeoutMs: 2000 });
assert.equal(dead.ok, false);
assert.match(dead.note, /connection failed|could not connect/);
ok('an unreachable server fails cleanly');

await new Promise((r) => srv.close(r));
console.log('mail: ' + n + ' checks passed');
