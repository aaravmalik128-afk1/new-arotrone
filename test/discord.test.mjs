// Discord: the tool, its gates, and the adapter's message handling. No network: fetch is stubbed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-discord-'));
process.env.HUB_DATA = path.join(tmp, 'data'); fs.mkdirSync(process.env.HUB_DATA, { recursive: true });
process.env.HUB_WORK = path.join(tmp, 'work'); fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
delete process.env.DISCORD_BOT_TOKEN;
delete process.env.HUB_DISCORD_ALLOW_MUTATIONS;

const d = await import('../discord.js');
const { splitMessage, discord } = await import('../adapters/discord.js');

let n = 0;
const ok = (m) => console.log('  ok ' + (++n) + ' - ' + m);

// A fetch stub that records the call and answers with whatever the test sets.
const calls = [];
const stub = (status = 200, payload = {}) => async (url, init = {}) => {
  calls.push({ url: String(url), method: init.method, body: init.body, headers: init.headers });
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(payload) };
};

// 1. No token: the tool says what is missing instead of failing.
{
  const out = await d.discordTool({ action: 'list_guilds' });
  assert.match(out, /^unavailable: no Discord bot token/);
  ok('without a token it reports the missing token, not a stack trace');
}

process.env.DISCORD_BOT_TOKEN = 'test-token';

// 2. An unknown action and a missing required id both name themselves.
{
  assert.match(await d.discordTool({ action: 'nope' }), /unknown action "nope"/);
  assert.match(await d.discordTool({ action: 'channel_info' }), /needs channel_id/);
  ok('an unknown action and a missing id are named, before any request is made');
}

// 3. A bad id is refused rather than becoming a URL path.
{
  const out = await d.discordTool({ action: 'channel_info', channel_id: '123/../guilds' }, { fetchImpl: stub() });
  assert.match(out, /invalid Discord channel_id/);
  assert.equal(calls.length, 0);
  ok('a non-numeric id never reaches a URL');
}

// 4. Reading works and returns only the fields a person needs.
{
  const out = await d.discordTool({ action: 'list_guilds' }, { fetchImpl: stub(200, [{ id: '1', name: 'Test', owner: true, permissions: '9', extra: 'x' }]) });
  const rows = JSON.parse(out);
  assert.deepEqual(Object.keys(rows[0]).sort(), ['id', 'name', 'owner', 'permissions']);
  assert.match(calls.at(-1).url, /\/users\/@me\/guilds$/);
  assert.equal(calls.at(-1).headers.Authorization, 'Bot test-token');
  ok('list_guilds reads the bot token from the env and trims the answer to the useful fields');
}

// 5. fetch_messages carries the limit and the before/after window.
{
  calls.length = 0;
  const out = await d.discordTool({ action: 'fetch_messages', channel_id: '42', limit: 5, before: '99' }, { fetchImpl: stub(200, [{ id: '9', author: { id: '7', username: 'sam' }, content: 'hi', timestamp: 't', attachments: [] }]) });
  assert.match(calls[0].url, /\/channels\/42\/messages\?limit=5&before=99$/);
  assert.equal(JSON.parse(out)[0].content, 'hi');
  ok('fetch_messages passes the window through and keeps author and content');
}

// 6. Server changes are off by default, and one 403 explains itself.
{
  calls.length = 0;
  const out = await d.discordTool({ action: 'delete_message', channel_id: '42', message_id: '9' }, { fetchImpl: stub() });
  assert.match(out, /changes the server, and server changes are off/);
  assert.equal(calls.length, 0);
  process.env.HUB_DISCORD_ALLOW_MUTATIONS = '1';
  const denied = await d.discordTool({ action: 'delete_message', channel_id: '42', message_id: '9' }, { fetchImpl: stub(403, { message: 'Missing Permissions' }) });
  assert.match(denied, /403.*lacks permission/);
  delete process.env.HUB_DISCORD_ALLOW_MUTATIONS;
  ok('a write is refused by default, and a real 403 becomes "the bot lacks permission"');
}

// 7. Rate limits and a bad token say which they are.
{
  assert.match(await d.discordTool({ action: 'list_guilds' }, { fetchImpl: stub(401, {}) }), /rejected the bot token/);
  assert.match(await d.discordTool({ action: 'list_guilds' }, { fetchImpl: stub(429, {}) }), /rate-limited/);
  ok('401 and 429 are told apart from a plain failure');
}

// 8. Inbound shaping: a bot is ignored, our own message is ignored, a DM-less payload is refused.
{
  assert.equal(d.discordInbound({ d: { author: { id: '2', bot: true }, content: 'x', channel_id: '1' } }).error, 'ignored: bot message');
  assert.equal(d.discordInbound({ d: { author: { id: '5' }, content: 'x', channel_id: '1' } }, { selfId: '5' }).error, 'ignored: bot message');
  assert.match(d.discordInbound({ d: { author: { id: '6' }, content: '  ', channel_id: '1' } }).error, /no text/);
  const good = d.discordInbound({ d: { author: { id: '6', username: 'sam' }, content: 'hello', channel_id: '1', guild_id: '2', id: '3' } });
  assert.equal(good.platform, 'discord');
  assert.equal(good.chat.id, '1');
  assert.equal(good.user.name, 'sam');
  assert.equal(good.guild, '2');
  ok('an inbound message becomes the shared channel shape, and bots and empty messages are dropped');
}

// 9. A long reply is split on a boundary instead of being truncated.
{
  const long = ('line of text\n').repeat(400);
  const parts = splitMessage(long);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.length <= 1900));
  assert.equal(parts.join('\n').replace(/\n+/g, '\n'), long.replace(/\n+/g, '\n'));
  assert.deepEqual(splitMessage('short'), ['short']);
  assert.deepEqual(splitMessage(''), []);
  ok('a long reply is split at a line break and nothing is lost');
}

// 10. The adapter reports its capabilities and only claims to be live with a token.
{
  assert.equal(discord.id, 'discord');
  assert.equal(discord.caps.text, true);
  assert.equal(discord.caps.images, true);
  assert.equal(discord.live(), true);
  const saved = process.env.DISCORD_BOT_TOKEN;
  delete process.env.DISCORD_BOT_TOKEN;
  assert.equal(discord.live(), false);
  process.env.DISCORD_BOT_TOKEN = saved;
  ok('the adapter registers with its real capabilities and goes dark without a token');
}

// 11. It is registered with the model, and the schema lists every action.
{
  const m = await import('../agent.js');
  const names = m.TOOLS.map((t) => t.function.name);
  assert.ok(names.includes('discord'));
  const schema = m.TOOLS.find((t) => t.function.name === 'discord');
  for (const a of d.ACTIONS) assert.match(schema.function.parameters.properties.action.description, new RegExp(a));
  console.log('tools ready: ' + m.TOOLS.length + ' plugins: ' + (m.pluginNames ? m.pluginNames().size : 0));
  ok('discord is registered with the model and its schema names all ' + d.ACTIONS.length + ' actions');
}

console.log('\ndiscord: ' + n + ' checks passed');
