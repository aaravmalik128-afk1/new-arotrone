// Provider registry: one place that says what a provider is, how its wire works, and what it can do.
//
// Arow's router already had a working ordered fallback (PROVIDERS + ROLE_SLOTS in router.js). What it
// did not have is a provider *description*: the wire format, the key it uses, its aliases, its
// capability flags, a static model fallback and a per-provider request hook all lived as scattered
// fields or were assumed. This module is that description, adapted from an MIT-licensed agent design
// (copyright and permission text in THIRD-PARTY-NOTICES.md). The router stays the thing that sends
// requests; this only tells it what it is sending to.
//
// A profile:
//   { id, name, wire, base, key, aliases, caps: {tools, vision}, prefer: [regex],
//     fallbackModels: [model], freeOnly, prepareMessages(messages) -> messages }
import fs from 'node:fs';

export const WIRES = new Set(['chat_completions']);

const registry = new Map();   // id -> profile
const aliases = new Map();    // alias -> id

function normalise(p) {
  const id = String(p.id || '').trim();
  if (!id) throw new Error('provider needs an id');
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(id)) throw new Error('provider id must be a simple slug: ' + id);
  if (!WIRES.has(p.wire || 'chat_completions')) throw new Error('unknown wire format "' + (p.wire || '') + '" for provider ' + id);
  if (typeof p.key !== 'function') throw new Error('provider ' + id + ' needs a key() function');
  return {
    id,
    name: p.name || id,
    wire: p.wire || 'chat_completions',
    base: String(p.base || '').replace(/\/+$/, ''),
    key: p.key,
    aliases: (p.aliases || []).map((a) => String(a).toLowerCase()),
    caps: { tools: true, vision: false, ...(p.caps || {}) },
    prefer: p.prefer || [],
    fallbackModels: p.fallbackModels || [],
    freeOnly: !!p.freeOnly,
    ctx: Number(p.ctx) || null, // characters of request body this provider can hold
    prepareMessages: typeof p.prepareMessages === 'function' ? p.prepareMessages : null,
  };
}

// Registering the same id again replaces it, which is how a hub can override a built-in.
export function registerProvider(p) {
  const profile = normalise(p);
  if (!profile.base) throw new Error('provider ' + profile.id + ' needs a base url');
  registry.set(profile.id, profile);
  for (const a of profile.aliases) {
    if (a === profile.id) continue;
    const owner = aliases.get(a);
    if (owner && owner !== profile.id && registry.has(owner)) throw new Error('alias "' + a + '" is already used by provider ' + owner);
    aliases.set(a, profile.id);
  }
  return profile;
}

export function getProvider(idOrAlias) {
  const k = String(idOrAlias || '').trim();
  if (!k) return null;
  return registry.get(k) || registry.get(aliases.get(k.toLowerCase())) || null;
}

export const listProviders = () => [...registry.values()];

// Only providers whose key is actually present; the router plans over this.
export const availableProviders = () => listProviders().filter((p) => { try { return !!p.key(); } catch { return false; } });

// "groq:openai/gpt-oss-120b" -> {provider, model}. A bare model name is not a ref: the caller
// decides which provider it belongs to.
export function parseModelRef(ref) {
  const s = String(ref || '').trim();
  const i = s.indexOf(':');
  if (i <= 0) return null;
  const head = s.slice(0, i); const model = s.slice(i + 1).trim();
  const p = getProvider(head);
  if (!p || !model) return null;
  return { provider: p, model };
}

// Which providers a role may use, in order, filtered by what the call actually needs.
// `slots` is the declarative chain from router.js ([providerId, model] pairs); a slot whose provider
// cannot do what this call needs is dropped instead of failing at request time.
export function planFor(slots, opts = {}) {
  const needTools = !!(opts.tools && opts.tools.length);
  const needVision = !!opts.vision;
  const out = [];
  const dropped = [];
  const withKey = [];
  for (const [pid, model] of slots) {
    if (opts.only && pid !== opts.only) continue;
    if ((opts.exclude || []).includes(pid)) continue;
    const p = getProvider(pid);
    if (!p) { dropped.push(pid + ':unknown provider'); continue; }
    let key = null;
    try { key = p.key(); } catch { key = null; }
    if (!key) { dropped.push(pid + ':no key'); continue; }
    withKey.push([p, model || null]);
    if (needTools && !p.caps.tools) { dropped.push(pid + ':cannot take tools'); continue; }
    if (needVision && !p.caps.vision) { dropped.push(pid + ':cannot read images'); continue; }
    out.push([p, model || null]);
  }
  // A capability filter that removes every provider is worse than trying one that may not declare
  // the capability: a provider that answers without tools beats no answer at all. This is what made a
  // background job die with "no provider with a key" while the same box answered a chat turn.
  if (!out.length && withKey.length) return withKey;
  return out;
}

// Why the slot list came out empty, in words the next person can act on.
export function explainSlots(slots, opts = {}) {
  const needTools = !!(opts.tools && opts.tools.length);
  const needVision = !!opts.vision;
  return (slots || []).map(([pid, model]) => {
    if (opts.only && pid !== opts.only) return pid + ': not the requested provider';
    if ((opts.exclude || []).includes(pid)) return pid + ': excluded for this call';
    const p = getProvider(pid);
    if (!p) return pid + ': not registered';
    let key = null;
    try { key = p.key(); } catch { key = null; }
    if (!key) return pid + ': no key';
    if (needTools && !p.caps.tools) return pid + ': cannot take tools';
    if (needVision && !p.caps.vision) return pid + ': cannot read images';
    return pid + ': usable';
  }).join('; ');
}

// The static model list to fall back on when the provider's /models call fails. A curated list is
// better than "no models" in the middle of a conversation.
export function fallbackModelsFor(p) {
  return (p && p.fallbackModels) || [];
}

// ---- request building, per wire format ----
// Everything Arow sends today is chat_completions. A second wire (an anthropic-shaped or
// responses-shaped provider) is a new entry here plus a profile that names it; the router does not
// grow a branch for it.
export const buildRequest = {
  chat_completions: ({ profile, model, messages, tools, toolChoice, temperature }) => {
    const prepared = profile.prepareMessages ? profile.prepareMessages(messages) : messages;
    const body = { model, messages: prepared, temperature: temperature ?? 0.2 };
    if (tools && tools.length) { body.tools = tools; body.tool_choice = toolChoice || 'auto'; }
    return body;
  },
};

export function buildBody(profile, args) {
  const build = buildRequest[profile.wire];
  if (!build) throw new Error('no request builder for wire ' + profile.wire);
  return build({ profile, ...args });
}

// Response shape, per wire. Kept separate from the request so a wire can differ on both sides.
export const readResponse = {
  chat_completions: (json) => json?.choices?.[0]?.message || null,
};

export function readMessage(profile, json) {
  const read = readResponse[profile.wire];
  if (!read) throw new Error('no response reader for wire ' + profile.wire);
  return read(json);
}

// ---- built-in profiles ----
// Arow's five existing endpoints, described rather than assumed. The key function and base URL are
// unchanged, so this is the same routing with the gaps filled in.
const readKeyFrom = (dir) => (n) => {
  if (globalThis.__HUBKEYS && n in globalThis.__HUBKEYS) return globalThis.__HUBKEYS[n];
  try { return fs.readFileSync(`${dir}/${n}`, 'utf8').trim(); } catch { return null; }
};

export function registerBuiltins(keydir = process.env.HUB_KEYDIR || '/home/sandbox/hub/keys') {
  const readKey = readKeyFrom(keydir);
  const builtins = [
    { id: 'nvidia', name: 'NVIDIA NIM', base: 'https://integrate.api.nvidia.com/v1', ctx: 400000, key: () => readKey('nvidia'), aliases: ['nim', 'nemotron'], caps: { tools: true, vision: true }, prefer: [/nemotron.*super/i, /nemotron.*ultra/i, /llama-3\.3-70b/i, /nemotron/i], fallbackModels: ['nvidia/nemotron-3.5-super-vl-120b-a12b', 'nvidia/nemotron-3-ultra-550b-a55b'],
      // NIM validates tool messages more strictly than most OpenAI-compatible APIs: a tool message
      // that carries a name field is rejected. Strip it, copying only the messages that change.
      prepareMessages: (messages) => {
        const needs = (m) => m && m.role === 'tool' && ('name' in m || 'tool_name' in m);
        if (!Array.isArray(messages) || !messages.some(needs)) return messages;
        return messages.map((m) => (needs(m) ? Object.fromEntries(Object.entries(m).filter(([k]) => k !== 'name' && k !== 'tool_name')) : m));
      } },
    { id: 'nvidia2', name: 'NVIDIA NIM (second key)', base: 'https://integrate.api.nvidia.com/v1', ctx: 400000, key: () => readKey('nvidia2'), caps: { tools: true, vision: true }, prefer: [/nemotron.*super/i, /nemotron.*ultra/i, /nemotron/i], fallbackModels: ['nvidia/nemotron-3.5-super-vl-120b-a12b'] },
    { id: 'groq', name: 'Groq', base: 'https://api.groq.com/openai/v1', ctx: 24000, key: () => readKey('groq'), caps: { tools: true, vision: false }, prefer: [/gpt-oss-120b/i, /qwen3/i, /llama-3\.3-70b/i], fallbackModels: ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b'] },
    { id: 'cohere', name: 'Cohere', base: 'https://api.cohere.ai/compatibility/v1', ctx: 120000, key: () => readKey('cohere'), caps: { tools: true, vision: false }, prefer: [/^command-a-03/i, /command-r-plus/i, /command-r/i], fallbackModels: ['command-a-03-2025'] },
    { id: 'openrouter', name: 'OpenRouter', base: 'https://openrouter.ai/api/v1', ctx: 120000, key: () => readKey('openrouter'), freeOnly: true, caps: { tools: true, vision: false }, prefer: [/nemotron.*:free/i, /gpt-oss-120b:free/i, /:free$/i], fallbackModels: [] },
  ];
  for (const b of builtins) { try { registerProvider(b); } catch (e) { console.log('provider ' + b.id + ' not registered: ' + e.message); } }
  // Gemini keys, one provider per key, so each key has its own cooldown and its own failover slot.
  // A key is picked up by name: `gemini` today, `gemini_arow` / `gemini_tobu` when the owner's two
  // AI Studio keys are stored. No code change is needed to add a key, only the key.
  // Google blocks this hub's egress location (400 FAILED_PRECONDITION, "User location is not supported"),
  // so Gemini calls go through our own Cloudflare Worker relay (deploy.js 'cf' adapter pattern) which
  // forwards the same path to generativelanguage.googleapis.com. HUB_GEMINI_BASE overrides it.
  const GEMINI_BASE = String(process.env.HUB_GEMINI_BASE || 'https://arow-gemini-relay.example-cf.workers.dev/v1beta/openai').replace(/\/+$/, '');
  const gemNames = Object.keys(globalThis.__HUBKEYS || {}).filter((n) => /^gemini(_|$)/i.test(n));
  for (const n of gemNames) {
    try {
      registerProvider({ id: n.toLowerCase(), name: 'Google Gemini (' + n + ')', base: GEMINI_BASE, ctx: 120000, freeOnly: true,
        key: () => readKey(n), caps: { tools: true, vision: true }, prefer: [/gemini-3\.5-flash-lite/i, /gemini-3/i, /gemini-2\.5-flash/i],
        fallbackModels: ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-2.5-flash'] });
    } catch (e) { console.log('gemini key ' + n + ' not registered: ' + e.message); }
  }
  // any OpenAI-compatible endpoint the owner has a key for, added by config file only
  setKeyReader(readKey);
  const loaded = loadProviderConfigs(process.env.HUB_PROVIDERS || (keydir ? keydir + '/providers.d' : ''));
  if (loaded.failed.length) for (const f of loaded.failed) console.log('provider config skipped: ' + f);
  return listProviders();
}


// ---- any OpenAI-compatible endpoint, by config alone ----
// A new free API is a config entry, not a code change: {id, name, base, key_env, models, ceiling_per_min}.
// The key is read from the environment or the hub's key directory; no account is ever created here.
const ceilings = new Map();   // id -> {limit, used: number[], windowMs}
const keyReader = { fn: null };
export const setKeyReader = (fn) => { if (typeof fn === 'function') keyReader.fn = fn; };

export function registerFromConfig(cfg = {}, { env = process.env } = {}) {
  const id = String(cfg.id || cfg.name || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  if (!id) return { error: 'a provider config needs an id' };
  if (!cfg.base) return { error: 'provider ' + id + ' needs a base url' };
  if (!/^https?:\/\//i.test(String(cfg.base))) return { error: 'provider ' + id + ' base url must be http(s)' };
  const models = Array.isArray(cfg.models) ? cfg.models.map(String).filter(Boolean) : (cfg.model ? [String(cfg.model)] : []);
  if (!models.length) return { error: 'provider ' + id + ' needs at least one model name' };
  const keyEnv = String(cfg.key_env || cfg.keyEnv || '').trim();
  const keyName = String(cfg.key_name || cfg.keyName || id).trim();
  const readKey = () => {
    if (keyEnv && env[keyEnv]) return String(env[keyEnv]).trim();
    if (keyReader.fn) return keyReader.fn(keyName);
    return '';
  };
  try {
    const prof = registerProvider({
      id, name: cfg.name || id, base: cfg.base, wire: cfg.wire || 'chat_completions',
      ctx: Number(cfg.ctx || cfg.context || 32000), key: readKey, aliases: Array.isArray(cfg.aliases) ? cfg.aliases : [],
      caps: { tools: cfg.tools !== false, vision: !!cfg.vision }, prefer: [], fallbackModels: models,
      freeOnly: cfg.free_only !== false,
    });
    const limit = Number(cfg.ceiling_per_min || cfg.ceiling || 0);
    if (limit > 0) ceilings.set(id, { limit, used: [], windowMs: 60000 });
    return { provider: prof, models, ceiling: limit || 0, has_key: !!readKey() };
  } catch (e) { return { error: String(e.message || e).slice(0, 200) }; }
}

// Load every *.json in a directory (default: <keydir>/providers.d). Bad files are reported, not fatal.
export function loadProviderConfigs(dir) {
  const out = { loaded: [], failed: [] };
  if (!dir) return out;
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return out; }
  for (const f of files) {
    try {
      const cfg = JSON.parse(fs.readFileSync(dir + '/' + f, 'utf8'));
      const list = Array.isArray(cfg) ? cfg : [cfg];
      for (const c of list) {
        const r = registerFromConfig(c);
        if (r.error) out.failed.push(f + ': ' + r.error); else out.loaded.push(r.provider.id);
      }
    } catch (e) { out.failed.push(f + ': ' + String(e.message || e).slice(0, 120)); }
  }
  return out;
}

// The per-provider request ceiling: a config provider can be capped so a free tier is not hammered.
export function allowRequest(id, now = Date.now()) {
  const c = ceilings.get(String(id || ''));
  if (!c) return true;
  c.used = c.used.filter((t) => now - t < c.windowMs);
  if (c.used.length >= c.limit) return false;
  c.used.push(now);
  return true;
}
export const ceilingOf = (id) => { const c = ceilings.get(String(id || '')); return c ? c.limit : 0; };

export const providerStatus = () => listProviders().map((p) => ({ id: p.id, name: p.name, wire: p.wire, aliases: p.aliases, caps: p.caps, has_key: (() => { try { return !!p.key(); } catch { return false; } })() }));
