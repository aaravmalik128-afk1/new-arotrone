// Slack app helpers: the manifest that defines the app, and the signed event endpoint that proves a
// request really came from Slack. This is the whole app side of a Slack integration; only the tokens
// (bot token, signing secret) have to come from his Slack workspace.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DATA = () => process.env.HUB_DATA || '/home/container/data';

export function secret() {
  const f = path.join(DATA(), 'slacksecret');
  try { const v = fs.readFileSync(f, 'utf8').trim(); if (v) return v; } catch {}
  const t = crypto.randomBytes(24).toString('hex');
  try { fs.mkdirSync(DATA(), { recursive: true }); fs.writeFileSync(f, t, { mode: 0o600 }); } catch {}
  return t;
}

// A Slack app manifest (schema 1.0). Scopes are the ones these helpers actually use: read a channel
// and post to it, plus the events Slack needs to send a message to the app.
export function manifest({ name = 'Arow', description = 'Aarav ka AI hub, Slack me.', requestUrl = '', commands = ['arow'] } = {}) {
  const base = String(requestUrl || '').replace(/\/+$/, '');
  return {
    display_information: { name: String(name).slice(0, 35), description: String(description).slice(0, 140), background_color: '#1f2937' },
    features: {
      bot_user: { display_name: String(name).slice(0, 35), always_online: true },
      slash_commands: (Array.isArray(commands) ? commands : []).filter(Boolean).map((c) => ({
        command: '/' + String(c).replace(/[^a-z0-9_-]/gi, '').toLowerCase(),
        url: base + '/api/slack/events',
        description: 'Ask Arow',
        should_escape: false,
      })),
    },
    oauth_config: { scopes: { bot: ['app_mentions:read', 'chat:write', 'channels:history', 'channels:read', 'commands', 'im:history', 'im:write'] } },
    settings: {
      event_subscriptions: { request_url: base + '/api/slack/events', bot_events: ['app_mention', 'message.im'] },
      interactivity: { is_enabled: false },
      org_deploy_enabled: false,
      socket_mode_enabled: false,
      token_rotation_enabled: false,
    },
  };
}

// Slack signs every request: X-Slack-Signature is v0=HMAC_SHA256(signing secret, "v0:<ts>:<raw body>").
// A request older than five minutes is refused too, so a captured request cannot be replayed later.
export function verify({ raw, timestamp, signature, now = Date.now() }) {
  const ts = String(timestamp || '');
  const sig = String(signature || '');
  if (!raw || !ts || !sig) return { ok: false, reason: 'missing signature headers' };
  const age = Math.abs(now - Number(ts) * 1000);
  if (!Number.isFinite(age) || age > 5 * 60 * 1000) return { ok: false, reason: 'timestamp too old' };
  const want = 'v0=' + crypto.createHmac('sha256', secret()).update('v0:' + ts + ':' + raw).digest('hex');
  const a = Buffer.from(want); const b = Buffer.from(sig);
  if (a.length !== b.length) return { ok: false, reason: 'bad signature' };
  return crypto.timingSafeEqual(a, b) ? { ok: true } : { ok: false, reason: 'bad signature' };
}

// The one request Slack sends before it will deliver anything: it echoes the challenge back.
export const challenge = (payload) => (payload?.type === 'url_verification' ? String(payload.challenge || '') : null);
