// Discord: read and take part in a server, over the REST API with a bot token.
//
// The useful half of what a chat-platform tool needs, without a socket: what servers the bot is in,
// their channels, roles and members, recent messages and pins, and the small set of changes a person
// actually asks for (pin, delete, thread, role). Sending a message is the channel adapter's job, not
// a second tool. Everything here refuses with a reason rather than a stack trace, and every change
// to a server is off unless it was switched on deliberately.
// Adapted from an MIT-licensed agent design; the copyright and permission text is kept in
// THIRD-PARTY-NOTICES.md.
import fs from 'node:fs';

const API = 'https://discord.com/api/v10';

export function token() {
  const k = globalThis.__HUBKEYS && globalThis.__HUBKEYS.discord;
  if (k) return String(k).trim();
  const fromEnv = String(process.env.DISCORD_BOT_TOKEN || '').trim();
  if (fromEnv) return fromEnv;
  try { return fs.readFileSync(process.env.DISCORD_TOKEN_FILE || '', 'utf8').trim(); } catch { return ''; }
}

export const gate = () => {
  if (!token()) return { ok: false, reason: 'no Discord bot token is configured (DISCORD_BOT_TOKEN), so this hub cannot see any server. Add a token to use Discord.' };
  return { ok: true, reason: 'bot token present' };
};

// Server changes are the part a wrong call cannot undo. Off unless the hub was told to allow them.
export const mutationsAllowed = () => String(process.env.HUB_DISCORD_ALLOW_MUTATIONS ?? '0') === '1';

const SNOWFLAKE = /^[0-9]{1,20}$/;
const snow = (v, name) => {
  if (!SNOWFLAKE.test(String(v ?? ''))) throw new Error('invalid Discord ' + name + ' "' + String(v ?? '') + '": expected 1-20 digits');
  return String(v);
};

export const READ_ACTIONS = ['list_guilds', 'server_info', 'list_channels', 'channel_info', 'list_roles', 'member_info', 'search_members', 'fetch_messages', 'list_pins'];
export const WRITE_ACTIONS = ['pin_message', 'unpin_message', 'delete_message', 'create_thread', 'add_role', 'remove_role'];
export const ACTIONS = [...READ_ACTIONS, ...WRITE_ACTIONS];

// Per-action required parameters, so a missing one names itself instead of becoming a 404.
const REQUIRED = {
  server_info: ['guild_id'], list_channels: ['guild_id'], list_roles: ['guild_id'],
  channel_info: ['channel_id'], fetch_messages: ['channel_id'], list_pins: ['channel_id'],
  member_info: ['guild_id', 'user_id'], search_members: ['guild_id', 'query'],
  pin_message: ['channel_id', 'message_id'], unpin_message: ['channel_id', 'message_id'],
  delete_message: ['channel_id', 'message_id'], create_thread: ['channel_id', 'name'],
  add_role: ['guild_id', 'user_id', 'role_id'], remove_role: ['guild_id', 'user_id', 'role_id'],
};

async function api(method, path, { tok, body, fetchImpl = fetch } = {}) {
  const r = await fetchImpl(API + path, {
    method,
    headers: { Authorization: 'Bot ' + tok, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const text = await r.text().catch(() => '');
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  if (!r.ok) {
    const e = new Error(discordError(r.status, json, text));
    e.status = r.status;
    throw e;
  }
  return json;
}

// A 403 from Discord means a permission, not a bug: say which one is missing.
function discordError(status, json, text) {
  const detail = String((json && (json.message || json.error)) || text || '').slice(0, 200);
  if (status === 401) return 'Discord rejected the bot token (401). Check the token.';
  if (status === 403) return 'Discord refused this (403): the bot lacks permission here. ' + detail;
  if (status === 404) return 'Discord found nothing at that id (404): wrong id, or the bot is not in that server. ' + detail;
  if (status === 429) return 'Discord rate-limited this call (429). Wait a moment and try again.';
  return 'Discord API error ' + status + ': ' + detail;
}

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o && o[k] !== undefined).map((k) => [k, o[k]]));

export async function discordTool(args = {}, deps = {}) {
  const g = gate();
  if (!g.ok) return 'unavailable: ' + g.reason;
  const action = String(args.action || '').trim();
  if (!ACTIONS.includes(action)) return 'error: unknown action "' + action + '". Use: ' + ACTIONS.join(', ');
  const missing = (REQUIRED[action] || []).filter((k) => args[k] === undefined || args[k] === '' || args[k] === null);
  if (missing.length) return 'error: ' + action + ' needs ' + missing.join(', ');
  if (WRITE_ACTIONS.includes(action) && !mutationsAllowed()) {
    return 'unavailable: "' + action + '" changes the server, and server changes are off on this hub by default (set HUB_DISCORD_ALLOW_MUTATIONS=1 to allow them). Read actions work now.';
  }
  const tok = token();
  const call = (method, path, body) => api(method, path, { tok, body, fetchImpl: deps.fetchImpl });
  const limit = Math.max(1, Math.min(100, Number(args.limit) || 30));
  try {
    switch (action) {
      case 'list_guilds': {
        const gs = await call('GET', '/users/@me/guilds');
        return JSON.stringify((gs || []).map((x) => pick(x, ['id', 'name', 'owner', 'permissions'])));
      }
      case 'server_info': {
        const s = await call('GET', '/guilds/' + snow(args.guild_id, 'guild_id') + '?with_counts=true');
        return JSON.stringify(pick(s, ['id', 'name', 'description', 'member_count', 'approximate_member_count', 'approximate_presence_count', 'owner_id', 'preferred_locale']));
      }
      case 'list_channels': {
        const cs = await call('GET', '/guilds/' + snow(args.guild_id, 'guild_id') + '/channels');
        return JSON.stringify((cs || []).map((c) => pick(c, ['id', 'name', 'type', 'parent_id', 'position', 'topic'])));
      }
      case 'channel_info': {
        const c = await call('GET', '/channels/' + snow(args.channel_id, 'channel_id'));
        return JSON.stringify(pick(c, ['id', 'name', 'type', 'guild_id', 'parent_id', 'topic', 'nsfw']));
      }
      case 'list_roles': {
        const rs = await call('GET', '/guilds/' + snow(args.guild_id, 'guild_id') + '/roles');
        return JSON.stringify((rs || []).sort((a, b) => (b.position || 0) - (a.position || 0)).map((r) => pick(r, ['id', 'name', 'color', 'position', 'managed', 'permissions'])));
      }
      case 'member_info': {
        const m = await call('GET', '/guilds/' + snow(args.guild_id, 'guild_id') + '/members/' + snow(args.user_id, 'user_id'));
        return JSON.stringify({ user: pick(m && m.user, ['id', 'username', 'global_name', 'bot']), nick: m && m.nick, roles: (m && m.roles) || [], joined_at: m && m.joined_at });
      }
      case 'search_members': {
        const q = String(args.query || '').trim();
        if (!q) return 'error: search_members needs query';
        const rs = await call('GET', '/guilds/' + snow(args.guild_id, 'guild_id') + '/members/search?limit=' + limit + '&query=' + encodeURIComponent(q));
        return JSON.stringify((rs || []).map((m) => ({ user: pick(m && m.user, ['id', 'username', 'global_name', 'bot']), nick: m && m.nick })));
      }
      case 'fetch_messages': {
        let path = '/channels/' + snow(args.channel_id, 'channel_id') + '/messages?limit=' + limit;
        if (args.before) path += '&before=' + snow(args.before, 'before');
        if (args.after) path += '&after=' + snow(args.after, 'after');
        const ms = await call('GET', path);
        return JSON.stringify((ms || []).map((m) => ({ id: m.id, author: pick(m.author, ['id', 'username', 'global_name', 'bot']), content: String(m.content || '').slice(0, 2000), timestamp: m.timestamp, pinned: !!m.pinned, attachments: (m.attachments || []).map((a) => a.filename) })));
      }
      case 'list_pins': {
        const ps = await call('GET', '/channels/' + snow(args.channel_id, 'channel_id') + '/pins');
        const items = (ps && ps.items) || [];
        return JSON.stringify(items.slice(0, limit).map((m) => ({ id: m.id, author: pick(m.author, ['id', 'username']), content: String(m.content || '').slice(0, 1000), timestamp: m.timestamp })));
      }
      case 'pin_message':
        await call('PUT', '/channels/' + snow(args.channel_id, 'channel_id') + '/pins/' + snow(args.message_id, 'message_id'));
        return 'pinned message ' + args.message_id + ' in channel ' + args.channel_id;
      case 'unpin_message':
        await call('DELETE', '/channels/' + snow(args.channel_id, 'channel_id') + '/pins/' + snow(args.message_id, 'message_id'));
        return 'unpinned message ' + args.message_id + ' in channel ' + args.channel_id;
      case 'delete_message':
        await call('DELETE', '/channels/' + snow(args.channel_id, 'channel_id') + '/messages/' + snow(args.message_id, 'message_id'));
        return 'deleted message ' + args.message_id + ' in channel ' + args.channel_id;
      case 'create_thread': {
        const ch = snow(args.channel_id, 'channel_id');
        const name = String(args.name || '').slice(0, 100);
        const body = { name, auto_archive_duration: Number(args.auto_archive_duration) || 1440 };
        const path = args.message_id ? '/channels/' + ch + '/messages/' + snow(args.message_id, 'message_id') + '/threads' : '/channels/' + ch + '/threads';
        if (!args.message_id) body.type = 11; // public thread
        const t = await call('POST', path, body);
        return JSON.stringify({ thread_id: t && t.id, name: t && t.name, parent_id: t && t.parent_id });
      }
      case 'add_role':
        await call('PUT', '/guilds/' + snow(args.guild_id, 'guild_id') + '/members/' + snow(args.user_id, 'user_id') + '/roles/' + snow(args.role_id, 'role_id'));
        return 'gave role ' + args.role_id + ' to user ' + args.user_id;
      case 'remove_role':
        await call('DELETE', '/guilds/' + snow(args.guild_id, 'guild_id') + '/members/' + snow(args.user_id, 'user_id') + '/roles/' + snow(args.role_id, 'role_id'));
        return 'took role ' + args.role_id + ' from user ' + args.user_id;
      default:
        return 'error: unhandled action ' + action;
    }
  } catch (e) {
    return 'error: ' + String(e.message || 'discord call failed').slice(0, 300);
  }
}

// One inbound Discord message, in the shape every channel shares. Pure, so it is testable.
export function discordInbound(payload = {}, { selfId = '' } = {}) {
  const d = payload.d || payload;
  const author = d.author || {};
  if (author.bot || (selfId && String(author.id) === String(selfId))) return { error: 'ignored: bot message' };
  const text = String(d.content || '').trim();
  if (!text) return { error: 'ignored: no text (attachments are not read here)' };
  return {
    platform: 'discord',
    chat: { id: String(d.channel_id || '') },
    user: { id: String(author.id || ''), name: author.global_name || author.username || null },
    text,
    guild: d.guild_id ? String(d.guild_id) : null,
    message_id: d.id ? String(d.id) : null,
    raw: d,
  };
}

export const TOOLS_DISCORD = [
  {
    type: 'function',
    function: {
      name: 'discord',
      description: 'Read and take part in a Discord server the bot is in: list servers, channels, roles and members, fetch recent messages and pins, and (only if enabled) pin, delete, open a thread or change a role. Needs a bot token; says so if there is none.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: ACTIONS.join(', ') },
          guild_id: { type: 'string', description: 'server id' },
          channel_id: { type: 'string', description: 'channel id' },
          user_id: { type: 'string', description: 'user id' },
          role_id: { type: 'string', description: 'role id' },
          message_id: { type: 'string', description: 'message id, also the anchor for a thread' },
          name: { type: 'string', description: 'thread name' },
          query: { type: 'string', description: 'member name prefix' },
          limit: { type: 'integer', description: 'how many to return (1-100, default 30)' },
          before: { type: 'string', description: 'messages before this id' },
          after: { type: 'string', description: 'messages after this id' },
          auto_archive_duration: { type: 'integer', description: 'thread archive minutes' },
        },
        required: ['action'],
      },
    },
  },
];
export const DISCORD_TOOL_NAMES = new Set(['discord']);
