// The Google connector. The guards are the point: with no token it must not touch the network, a failed
// refresh must say why instead of pretending, and every mail call must be a GET - this file can read
// mail, never send it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'google-'));
process.env.HUB_DATA = dir;
const G = await import('../google.js');

let pass = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log('ok', name); }
  catch (e) { console.log('FAIL', name, e.message); process.exitCode = 1; }
};

// The fixture account this file signs in as. Every assertion about the owner's address uses it, so the
// suite carries no real address of the owner's.
const ME = 'you@example.com';
const writeCreds = (o = {}) => fs.writeFileSync(path.join(dir, 'googleoauth.json'), JSON.stringify({
  client_id: 'cid', client_secret: 'csec', refresh_token: 'rt', account: ME, ...o,
}));

// Every call the module makes goes through this stub, and every call is recorded so a test can check
// the verb and the URL.
let calls = [];
const stub = (handler) => {
  calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ url: u, method: (opts.method || 'GET').toUpperCase(), body: String(opts.body || '') });
    const body = handler(u, opts);
    return { ok: body.ok !== false, status: body.status || 200, json: async () => body.json };
  };
};

const tokenOk = { json: { access_token: 'at', scope: 'gmail.readonly' } };

await t('with no token file it says so and never touches the network', async () => {
  stub(() => ({ json: {} }));
  const out = await G.run({ action: 'inbox' });
  assert.match(out, /not connected/i);
  assert.equal(calls.length, 0, 'a disconnected hub must not make a request');
});

await t('a failed refresh reports the real reason instead of a fake inbox', async () => {
  writeCreds();
  stub(() => ({ ok: false, status: 400, json: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' } }));
  // run() throws and the tool layer turns that into "google error: ..." for the model.
  await assert.rejects(() => G.run({ action: 'inbox' }), /expired or revoked/i);
});

await t('inbox lists the newest mails with id, subject, sender and date', async () => {
  writeCreds();
  stub((u) => {
    if (u.includes('/token')) return tokenOk;
    if (u.includes('/messages?')) return { json: { messages: [{ id: 'm1' }] } };
    return { json: { id: 'm1', payload: { headers: [
      { name: 'Subject', value: 'Security alert' },
      { name: 'From', value: 'Google <no-reply@accounts.google.com>' },
      { name: 'Date', value: 'Fri, 11 Dec 2026 06:36:11 GMT' },
    ] } } };
  });
  const out = await G.run({ action: 'inbox', count: 1 });
  assert.match(out, new RegExp(ME.replace(/\./g, '\\.')));
  assert.match(out, /m1 \| Security alert \| Google <no-reply@accounts\.google\.com> \| Fri, 11 Dec 2026/);
});

await t('search passes the query through and says plainly when nothing matched', async () => {
  writeCreds();
  stub((u) => {
    if (u.includes('/token')) return tokenOk;
    return { json: { messages: [] } };
  });
  const out = await G.run({ action: 'search', query: 'from:slack.com', count: 3 });
  assert.match(out, /no messages matched "from:slack\.com"/);
  const list = calls.find((c) => c.url.includes('/messages?'));
  assert.match(list.url, /q=from%3Aslack\.com/);
});

await t('read needs an id and does not guess one', async () => {
  writeCreds();
  stub(() => tokenOk);
  await assert.rejects(() => G.run({ action: 'read' }), /needs the message id/i);
  assert.equal(calls.length, 0, 'a read with no id must not reach the network');
});

await t('read returns the message text, stripping html when there is no plain part', async () => {
  writeCreds();
  const html = Buffer.from('<p>Hello <b>there</b></p><script>bad()</script>').toString('base64url');
  stub((u) => {
    if (u.includes('/token')) return tokenOk;
    return { json: { id: 'm9', payload: { headers: [
      { name: 'From', value: 'a@b.c' }, { name: 'Subject', value: 'Hi' },
    ], mimeType: 'text/html', body: { data: html } } } };
  });
  const out = await G.run({ action: 'read', id: 'm9' });
  assert.match(out, /Hello there/);
  assert.doesNotMatch(out, /<p>|bad\(\)/);
});

await t('an unknown action names the ones that exist', async () => {
  writeCreds();
  stub(() => tokenOk);
  const out = await G.run({ action: 'wipe-inbox' });
  assert.match(out, /unknown action wipe-inbox/);
  assert.match(out, /inbox, search, read, calendar, send, create_event, drive or drive_read/);
  assert.equal(calls.length, 0, 'an unknown action must not reach the network');
});

await t('a send with no recipient, a bad address or no body never reaches the network', async () => {
  writeCreds();
  stub(() => tokenOk);
  for (const bad of [
    { subject: 'hi', body: 'x' },
    { to: 'not-an-address', subject: 'hi', body: 'x' },
    { to: 'a@b.co', body: 'x' },
    { to: 'a@b.co', subject: 'hi', body: '   ' },
  ]) {
    const out = await G.run({ action: 'send', ...bad });
    assert.match(out, /google error: send needs|is not an email address/, JSON.stringify(bad));
  }
  assert.equal(calls.length, 0);
});

await t('a real send posts one RFC822 message to gmail send and reports the id', async () => {
  writeCreds();
  stub((u) => (u.includes('/messages/send') ? { json: { id: 'm1', threadId: 't1' } } : tokenOk));
  const out = await G.run({ action: 'send', to: ME, subject: 'Test', body: 'hello' });
  assert.match(out, new RegExp('sent to ' + ME.replace(/\./g, '\\.') + ' \\(id m1, thread t1\\)'));
  const post = calls.find((c) => c.url.includes('/messages/send'));
  assert.equal(post.method, 'POST');
  const raw = JSON.parse(post.body).raw;
  const decoded = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  assert.match(decoded, new RegExp('To: ' + ME.replace(/\./g, '\\.')));
  assert.match(decoded, /Subject: Test/);
  assert.match(decoded, /hello/);
  assert.equal(calls.filter((c) => c.url.includes('/messages/send')).length, 1);
});

await t('create_event needs a title and both ends of the window', async () => {
  writeCreds();
  stub(() => tokenOk);
  for (const bad of [{}, { summary: 'x' }, { summary: 'x', start: '2026-12-12T10:00:00+05:30' }]) {
    const out = await G.run({ action: 'create_event', ...bad });
    assert.match(out, /google error: createEvent needs/);
  }
  assert.equal(calls.length, 0);
});

await t('a real create_event posts to the primary calendar and reports the id', async () => {
  writeCreds();
  stub((u) => (u.includes('/calendars/primary/events') ? { json: { id: 'ev1', summary: 'Test event', start: { dateTime: '2026-12-12T10:00:00+05:30' }, end: { dateTime: '2026-12-12T10:30:00+05:30' }, htmlLink: 'https://calendar.google.com/x' } } : tokenOk));
  const out = await G.run({ action: 'create_event', summary: 'Test event', start: '2026-12-12T10:00:00+05:30', end: '2026-12-12T10:30:00+05:30' });
  assert.match(out, /event created: Test event/);
  assert.match(out, /id: ev1/);
  const post = calls.find((c) => c.url.includes('/calendars/primary/events'));
  assert.equal(post.method, 'POST');
  assert.match(post.body, /"timeZone":"Asia\/Kolkata"/);
});

await t('drive lists only the files this app created and says so when empty', async () => {
  writeCreds();
  stub((u) => (u.includes('/drive/v3/files') ? { json: { files: [] } } : tokenOk));
  const out = await G.run({ action: 'drive' });
  assert.match(out, /no files yet that this app created/);
  const get = calls.find((c) => c.url.includes('/drive/v3/files'));
  assert.equal(get.method, 'GET');
  assert.match(get.url, /pageSize=10/);
});

await t('the read paths are still GET only: only send and create_event ever write', async () => {
  writeCreds();
  stub((u) => {
    if (u.includes('/token')) return tokenOk;
    if (u.includes('/messages?')) return { json: { messages: [] } };
    return { json: { items: [] } };
  });
  await G.run({ action: 'inbox', count: 2 });
  await G.run({ action: 'search', query: 'x' });
  await G.run({ action: 'calendar' });
  const mail = calls.filter((c) => !c.url.includes('/token'));
  assert.ok(mail.length >= 3, 'expected the mail and calendar calls to have happened');
  for (const c of mail) assert.equal(c.method, 'GET', 'non-GET call to ' + c.url);
  for (const c of mail) assert.doesNotMatch(c.url, /\/send|drafts|messages\/import|\/modify|\/delete|\/trash/);
});


// The tool schema calls the body field "text", so the model sends text; the adapter must accept that name
// and still refuse a message that has no body under either name.
await t('send accepts the schema field name text as the body', async () => {
  const seen = [];
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('/token')) return { ok: true, json: async () => ({ access_token: 'tok', expires_in: 3600 }) };
    seen.push({ url: String(url), method: opts?.method, body: opts?.body });
    return { ok: true, json: async () => ({ id: 'm1', threadId: 't1' }) };
  };
  const out = await G.run({ action: 'send', to: 'a@b.co', subject: 's', text: 'from the text field' });
  assert.match(out, /sent to a@b\.co/);
  const posted = seen.find((c) => c.url.includes('/send'));
  assert.ok(posted, 'expected a send call');
  const raw = JSON.parse(posted.body).raw.replace(/-/g, '+').replace(/_/g, '/');
  assert.match(Buffer.from(raw, 'base64').toString('utf8'), /from the text field/);
  const empty = await G.run({ action: 'send', to: 'a@b.co', subject: 's', text: '   ' });
  assert.match(String(empty), /message body/, 'an empty body must be refused, got: ' + empty);
});

console.log(pass + ' google checks passed');
