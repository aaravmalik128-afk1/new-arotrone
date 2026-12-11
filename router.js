// Free-only LLM router: ordered fallback across providers, described by the provider registry.
// The registry (providers.js) says what each provider is - wire format, key, aliases, capabilities,
// static fallback models, request hooks. This file decides which provider answers, in what order,
// and keeps the health state.
import { registerBuiltins, listProviders, getProvider, planFor, explainSlots, parseModelRef, buildBody, readMessage, fallbackModelsFor, allowRequest } from './providers.js';
import { CORE } from './deferral.js';

import fs from 'node:fs'; import path from 'node:path';
// The hub's own stdout goes to the server console, which nobody can grep later. Routing decisions are
// also written to a file, so 'which key served this turn' is a line he (and I) can read afterwards.
const rlog = (line) => { try { fs.appendFileSync(path.join(process.env.HUB_WORK || '/home/container/work', 'router.log'), new Date().toISOString() + ' ' + line + '\n'); } catch {} };
registerBuiltins();
export const PROVIDERS = listProviders();
const state = {}; // id -> {model, cooldownUntil, ok, fail, last429, lat:[]}
const st = (id) => (state[id] ??= { model: null, cooldownUntil: 0, ok: 0, fail: 0, e429: 0, lat: [], consec: 0, lastOk: 0, lastErr: null, lastErrAt: 0 });
export const stats = () => Object.fromEntries(Object.entries(state).map(([k, v]) => [k, { model: v.model, ok: v.ok, fail: v.fail, e429: v.e429, consec: v.consec, p50ms: v.lat.length ? [...v.lat].sort((a, b) => a - b)[Math.floor(v.lat.length / 2)] : null, cooldown_s: Math.max(0, Math.round((v.cooldownUntil - Date.now()) / 1000)), cooldown_until: v.cooldownUntil ? new Date(v.cooldownUntil).toISOString() : null, last_ok: v.lastOk ? new Date(v.lastOk).toISOString() : null, last_err: v.lastErr, last_err_at: v.lastErrAt ? new Date(v.lastErrAt).toISOString() : null }]));

// One look at every provider: is it alive, when did it last answer, why did it last fail, is it cooling.
export const health = () => PROVIDERS.map((p) => { const v = st(p.id); return { id: p.id, has_key: !!p.key(), model: v.model, ok: v.ok, fail: v.fail, consec: v.consec, cooling_s: Math.max(0, Math.round((v.cooldownUntil - Date.now()) / 1000)), last_ok: v.lastOk ? new Date(v.lastOk).toISOString() : null, last_err: v.lastErr, last_err_at: v.lastErrAt ? new Date(v.lastErrAt).toISOString() : null, cap: p.ctx || null, last_req: (globalThis.__REQS || {})[p.id] || null }; });

async function pickModel(p) {
  const s = st(p.id); if (s.model) return s.model;
  // The live catalog is preferred; a curated static list keeps the provider usable when /models is
  // down or rate limited, instead of dropping the whole provider out of the chain.
  let ids = [];
  try {
    const r = await fetch(p.base + '/models', { headers: { Authorization: 'Bearer ' + p.key() }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`models ${r.status}`);
    const j = await r.json(); ids = (j.data || j.models || []).map((m) => m.id || m.name);
    if (p.freeOnly) ids = ids.filter((i) => /:free$/.test(i));
    ids = ids.filter((i) => !/embed|whisper|tts|guard|vision-only|image|rerank|safety/i.test(i));
  } catch (e) {
    ids = fallbackModelsFor(p);
    if (!ids.length) throw e;
  }
  for (const re of p.prefer) { const m = ids.find((i) => re.test(i)); if (m) return (s.model = m); }
  if (!ids.length) throw new Error('no models');
  return (s.model = ids[0]);
}

export function setModel(id, model) { st(id).model = model; }
export const activeProviders = () => PROVIDERS.filter((p) => p.key());

// NVIDIA model catalog: every model below answered a real call (see catalog test). Chains per role.
export const NV_CHAINS = {
  chat: ['nvidia/nemotron-3.5-super-vl-120b-a12b', 'nvidia/nemotron-3-ultra-550b-a55b', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 'nvidia/nemotron-3.5-lightning-30b-a3b', 'nvidia/nemotron-3.5-bolt-e4b', 'poolside/laguna-xs-2.1'],
  agent: ['nvidia/nemotron-3-ultra-550b-a55b', 'nvidia/nemotron-3.5-super-vl-120b-a12b', 'minimaxai/minimax-m3.1-flash', 'thinkingmachines/inkling-2-small', 'moonshotai/kimi-k3.1-pro'],
  vision: ['nvidia/nemotron-3.5-bolt-e4b', 'nvidia/nemotron-3.5-super-vl-120b-a12b'],
};
const mcool = {}; // model -> cooldown until
// Which model to try, in which order, per role. The first two are raced against each other.
export const ROLE_SLOTS = {
  chat: [['groq', 'openai/gpt-oss-120b'], ['nvidia', 'nvidia/nemotron-3.5-super-vl-120b-a12b'], ['groq', 'qwen/qwen3.8-27b'], ['nvidia2', 'nvidia/nemotron-3.5-super-vl-120b-a12b'], ['nvidia', 'minimaxai/minimax-m3.1-flash'], ['cohere', null], ['nvidia', 'nvidia/nemotron-3-ultra-550b-a55b'], ['openrouter', null]],
  agent: [['nvidia', 'nvidia/nemotron-3.5-super-vl-120b-a12b'], ['nvidia2', 'nvidia/nemotron-3.5-super-vl-120b-a12b'], ['groq', 'openai/gpt-oss-120b'], ['nvidia', 'minimaxai/minimax-m3.1-flash'], ['cohere', null], ['nvidia', 'nvidia/nemotron-3-ultra-550b-a55b'], ['openrouter', null]],
  vision: [['nvidia', 'nvidia/nemotron-3.5-bolt-e4b'], ['nvidia', 'nvidia/nemotron-3.5-super-vl-120b-a12b']],
};
// Gemini keys join the chat and agent ladders right after the primary slot: a free key is worth a
// try before the slower fallbacks, and each key is its own slot so one exhausted key steps aside.
for (const p of PROVIDERS.filter((x) => /^gemini(_|$)/i.test(x.id))) {
  for (const r of ['chat', 'agent']) {
    const slot = [p.id, null];
    const list = ROLE_SLOTS[r];
    if (!list.some((s2) => s2[0] === p.id)) list.splice(Math.min(2, list.length), 0, slot);
  }
}
export const modelStats = {};

// chat(messages, {tools, only, exclude, role, model}) -> {message, provider, model, ms}
// The first two working models are raced (hedged) so one slow model never holds the answer.
export async function chat(messages, opts = {}) {
  // A caller with no tools (a command that only wants text, /plan, /moa, an internal ask) is a normal
  // call, not a broken one: the size ladder below maps over the tool list, so an absent list has to
  // become an empty one here instead of throwing for every provider in the chain.
  if (!Array.isArray(opts.tools)) opts.tools = [];
  const errs = []; const role = opts.role || 'chat';
  let slots = [];
  if (opts.preferModel && !opts.model) {
    // A preferred API goes first and the role chain follows it, so a dead pin cannot park a worker.
    const ref = parseModelRef(opts.preferModel);
    const chain = planFor(ROLE_SLOTS[role] || ROLE_SLOTS.chat, { exclude: opts.exclude, tools: opts.tools, vision: role === 'vision' });
    slots = ref && ref.provider.key() ? [[ref.provider, ref.model], ...chain.filter(([p2, m2]) => !(p2.id === ref.provider.id && (m2 || null) === (ref.model || null)))] : chain;
  } else if (opts.model) {
    // "groq:openai/gpt-oss-120b" names the provider itself; a bare model name keeps the old
    // behaviour and is looked up on the requested (or default) provider.
    const ref = parseModelRef(opts.model);
    // A named model whose provider has no key must not end the call: fall through to the role chain.
    if (ref) { if (ref.provider.key()) slots = [[ref.provider, ref.model]]; }
    else {
      const p = getProvider(opts.only || 'nvidia');
      if (p && p.key()) slots = [[p, opts.model]];
    }
    if (!slots.length) slots = planFor(ROLE_SLOTS[role] || ROLE_SLOTS.chat, { exclude: opts.exclude, tools: opts.tools, vision: role === 'vision' });
  } else {
    // A slot is dropped when its provider cannot do what this call needs (tool calls, images),
    // rather than failing at request time.
    slots = planFor(ROLE_SLOTS[role] || ROLE_SLOTS.chat, { only: opts.only, exclude: opts.exclude, tools: opts.tools, vision: role === 'vision' });
  }
  // `first` puts one provider's slots at the front of the ladder for this call only, which is how a
  // rotation is shown failing over: the pinned key goes first, and the turn still lands on the next one.
  if (opts.first) { const f = String(opts.first); const pre = slots.filter((x) => x[0].id === f); if (pre.length) slots = pre.concat(slots.filter((x) => x[0].id !== f)); }
  if (!slots.length) throw new Error('no provider with a key for role ' + role + ' (' + explainSlots(ROLE_SLOTS[role] || ROLE_SLOTS.chat, { only: opts.only, exclude: opts.exclude, tools: opts.tools, vision: role === 'vision' }) + ')');
  const cooled = ([p, fixed]) => (fixed ? (mcool[fixed] || 0) : st(p.id).cooldownUntil) > Date.now();
  const trySlot = async ([p, fixed], ac) => {
    // A config provider can carry a request ceiling so a free tier is not hammered; over the ceiling
    // this slot is skipped (and named) instead of being sent and rejected.
    if (!allowRequest(p.id)) { errs.push(p.id + ':ceiling'); throw new Error('provider request ceiling reached for ' + p.id); }
    const s = st(p.id); const t0 = Date.now(); let model = fixed;
    const fail = (why, sec) => {
      s.fail++; s.consec = (s.consec || 0) + 1; s.lastErr = why; s.lastErrAt = Date.now();
      // A dead key must cost one failure, not one per turn: the second consecutive failure opens a
      // cooldown window, and a single blip only pauses the provider for a moment.
      const wait = s.consec >= 2 ? sec : Math.min(sec, 30);
      if (fixed) { mcool[fixed] = Date.now() + wait * 1000; (modelStats[fixed] ??= { ok: 0, fail: 0 }).fail++; } else s.cooldownUntil = Date.now() + wait * 1000;
      // One line per failure, naming the key that failed and how long it is cooling: this is what a
      // rotation is judged by, and it is what the log shows when a turn survives a dead key.
      rlog(`${p.id} failed (${String(why).slice(0, 60)}), cooling ${wait}s${fixed ? ' model=' + fixed : ''}`);
      errs.push(`${p.id}${fixed ? ':' + fixed.split('/').pop() : ''}:${why}`); throw new Error(why);
    };
    const limit = AbortSignal.timeout(opts.timeoutMs || (role === 'chat' ? 16000 : 30000));
    const sig = ac ? AbortSignal.any([ac.signal, limit]) : limit;
    try {
      model = fixed || (await pickModel(p));
      // The wire format owns the request shape and the per-provider message preparation.
      // Size is measured before the call: a provider that cannot hold this request is skipped
      // instead of being charged a 413 we could have predicted.
      const bodyFor = (tl) => buildBody(p, { model, messages, tools: tl, toolChoice: opts.toolChoice, temperature: 0.2 });
      // Size is measured before the call: a provider that cannot hold this request is skipped
      // instead of being charged a 413 we could have predicted. One number per provider cannot predict
      // everything though (groq took 18137 bytes on gpt-oss-120b and rejected 15576 on qwen3.8-27b), so
      // the ladder is kept as an ordered list and a 413 steps it down one more rung.
      const firstLine = (d, n) => String(d || '').split(/[.\n]/)[0].slice(0, n);
      const thinParams = (params, n) => {
        const walk = (o) => {
          if (Array.isArray(o)) return o.map(walk);
          if (o && typeof o === 'object') {
            const out = {};
            for (const [k, v] of Object.entries(o)) {
              if (k === 'description' && typeof v === 'string') out[k] = v.slice(0, n);
              else out[k] = walk(v);
            }
            return out;
          }
          return o;
        };
        return walk(params);
      };
      const cap = p.ctx || 200000;
      const tinyMsgs = (() => {
        const rest = messages.filter((m) => m.role !== 'system').slice(-6).map((m) => ({ ...m, content: String(m.content ?? '').slice(0, 1200) }));
        while (rest.length && rest[0].role === 'tool') rest.shift();
        const sys = messages.find((m) => m.role === 'system');
        return (sys ? [{ ...sys, content: String(sys.content).slice(0, 1500) + '\n\n[rules shortened to fit this provider]' }] : []).concat(rest);
      })();
      const trimSys = (msgs, n) => {
        const sys = msgs.find((m) => m.role === 'system');
        if (!sys || String(sys.content).length <= n) return msgs;
        const cut = String(sys.content).slice(0, n) + '\n\n[rules shortened to fit this provider]';
        return msgs.map((m) => (m === sys ? { ...m, content: cut } : m));
      };
      const shortHistory = (() => { const sys = messages[0]?.role === 'system' ? [messages[0]] : []; return sys.concat(messages.filter((m) => m.role !== 'system').slice(-6)); })();
      // The last rungs stop sending every tool. 186 schemas cannot fit a small window however thin each
      // one is, and a provider sent them anyway is a route that does nothing. They send the always-visible
      // core set only, with no parameter chatter; tool_search is in that set, so anything not sent here
      // is still one call away from the model's first step.
      const namesOnly = opts.tools.map((t) => ({ type: 'function', function: { name: t.function.name, description: firstLine(t.function.description, 40), parameters: { type: 'object', properties: Object.fromEntries(Object.entries(t.function.parameters?.properties || {}).map(([k, v]) => [k, { type: v.type || 'string' }])), required: t.function.parameters?.required || [] } } }));
      const coreFlat = opts.tools.filter((t) => CORE.has(t.function.name)).map((t) => ({ type: 'function', function: { name: t.function.name, description: firstLine(t.function.description, 30), parameters: { type: 'object', properties: {} } } }));
      const rungs = [
        { name: 'full', tools: opts.tools, msgs: messages },
        { name: 'short-desc', tools: opts.tools.map((t) => ({ ...t, function: { ...t.function, description: firstLine(t.function.description, 90) } })), msgs: messages },
        { name: 'thin-params', tools: opts.tools.map((t) => ({ ...t, function: { ...t.function, description: firstLine(t.function.description, 70), parameters: thinParams(t.function.parameters, 40) } })), msgs: messages },
        { name: 'names-only', tools: namesOnly, msgs: messages },
        { name: 'core-names', tools: namesOnly.filter((t) => CORE.has(t.function.name)), msgs: messages },
        { name: 'core-flat', tools: coreFlat, msgs: messages },
        { name: 'core-flat-history', tools: coreFlat, msgs: shortHistory },
        // Last resort: the system prompt itself is what does not fit. A turn with a shortened rule sheet is
        // worse than the full one and better than a provider that is skipped and answers nothing.
        { name: 'core-shortsys', tools: coreFlat, msgs: trimSys(shortHistory, 6000) },
        { name: 'core-minimal', tools: coreFlat, msgs: trimSys(messages.filter((m) => m.role !== 'system').slice(-4), 2500) },
        // And the last one bounds every message too: a single old tool result can be bigger than the window,
        // and a turn that starts on a tool result with no call before it is not a valid request, so leading
        // tool messages are dropped.
        { name: 'core-tiny', tools: coreFlat, msgs: tinyMsgs },
      ].map((st) => ({ name: st.name, body: buildBody(p, { model, messages: st.msgs, tools: st.tools, toolChoice: opts.toolChoice, temperature: 0.2 }) }))
        .map((x) => ({ ...x, size: JSON.stringify(x.body).length }));
      let at = 0;
      if (rungs[0].size > cap * 0.85 && Array.isArray(opts.tools) && opts.tools.length) {
        const fit = rungs.findIndex((x) => x.size <= cap * 0.85);
        at = fit >= 0 ? fit : rungs.reduce((bi, x, i) => (x.size < rungs[bi].size ? i : bi), 0);
        globalThis.__LASTSHRINK = { from: rungs[0].size, to: rungs[at].size, stage: rungs[at].name, cap };
      }
      let body = rungs[at].body; let size = rungs[at].size;
      if (size > cap) { (globalThis.__REQS ??= {})[p.id] = { size, cap, role, model, skipped: true, ts: new Date().toISOString() }; const e = new Error('SIZE_SKIP'); e.sizeSkip = true; e.size = size; e.cap = cap; throw e; }
      console.log('llm size=' + size + ' provider=' + p.id + ' role=' + role + ' model=' + model);
      (globalThis.__REQS ??= {})[p.id] = { size, cap, role, model, ts: new Date().toISOString() };
      const post = () => fetch(p.base + '/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + p.key() }, body: JSON.stringify(body), signal: sig });
      // A 413 is a size answer from the provider, and the only way to prove the step-down without waiting
      // for a free tier to be busy is to inject one: __FAULT413 makes the first POST return groq's own 413
      // shape, and everything after it is a real request. Owner-only, set by /api/rtest?force413=1.
      const f413 = globalThis.__FAULT413;
      const fire413 = f413 && (!f413.model || f413.model === model);
      if (fire413) globalThis.__FAULT413 = null;
      let r = fire413 ? new Response(JSON.stringify({ error: { message: 'injected 413: request too large for model' } }), { status: 413, headers: { 'content-type': 'application/json' } }) : await post();
      if (r.status === 413 && at < rungs.length - 1) {
        // The provider is telling us the request is too big for the model it picked. Step down one rung
        // and send once more instead of failing a provider that may still answer a smaller request.
        const why = (await r.text()).slice(0, 80).replace(/\s+/g, ' ');
        at += 1; body = rungs[at].body; size = rungs[at].size;
        globalThis.__LASTSHRINK = { from: rungs[0].size, to: size, stage: rungs[at].name, cap, after413: why };
        console.log('llm 413, stepping down to ' + rungs[at].name + ' size=' + size);
        (globalThis.__REQS ??= {})[p.id] = { size, cap, role, model, ts: new Date().toISOString() };
        r = await post();
      }
      if (r.status === 429 || r.status >= 500) { if (r.status === 429) s.e429++; fail(String(r.status), Math.min(Number(r.headers.get('retry-after')) || 60, 300)); }
      if (!r.ok) { const t = (await r.text()).slice(0, 200); if (!fixed && (r.status === 404 || /model/i.test(t))) s.model = null; fail(r.status + ' ' + t.slice(0, 60), r.status === 401 || r.status === 403 ? 600 : 120); }
      const j = await r.json(); const msg = readMessage(p, j);
      if (!msg) fail('empty', 60);
      // A provider that answers but refuses the tool call it was asked for is a failed attempt, not a
      // success: the step falls to the next route instead of the caller getting prose it cannot use.
      const wantTool = opts.toolChoice && typeof opts.toolChoice === 'object' ? opts.toolChoice.function?.name : null;
      const gotTools = (msg.tool_calls || []).map((t) => t?.function?.name).filter(Boolean);
      if (wantTool && !gotTools.includes(wantTool)) fail('refused-tool ' + wantTool, 30);
      if (!wantTool && opts.toolChoice === 'required' && Array.isArray(opts.tools) && opts.tools.length && !gotTools.length) fail('no-tool-call', 30);
      if (!String(msg.content || '').trim() && !(msg.tool_calls && msg.tool_calls.length)) fail('empty answer', 300);
      const ms = Date.now() - t0; s.ok++; s.consec = 0; s.lastOk = Date.now(); s.lat.push(ms); if (s.lat.length > 50) s.lat.shift(); if (!s.model) s.model = model; (modelStats[model] ??= { ok: 0, fail: 0 }).ok++;
      rlog(`served by ${p.id}${p.id.startsWith('gemini') ? ' (key ' + p.id + ')' : ''} model=${model} ${ms}ms`);
      return { message: msg, provider: p.id, model, ms, size };
    } catch (e) {
      if (e.sizeSkip) { errs.push(`${p.id}:skipped-size ${e.size}>${e.cap}`); throw e; }
      if (ac?.signal.aborted) { errs.push(`${p.id}:lost-race`); throw e; }
      if (!errs.some((x) => x.startsWith(`${p.id}`))) fail(String(e.message || 'err').slice(0, 40), 60);
      throw e;
    }
  };
  const fresh = slots.filter((x) => !cooled(x));
  // Only when every slot is cooling do we try the one that comes back soonest, so a full outage
  // still gets an attempt instead of an instant error.
  const order = fresh.length ? fresh : slots.slice().sort((a, b) => ((a[1] ? (mcool[a[1]] || 0) : st(a[0].id).cooldownUntil) - (b[1] ? (mcool[b[1]] || 0) : st(b[0].id).cooldownUntil))).slice(0, 1);
  for (let i = 0; i < order.length; i += 2) {
    const group = order.slice(i, i + 2);
    const ac = new AbortController();
    const ps = group.map((slot, idx) => new Promise((res, rej) => setTimeout(() => trySlot(slot, ac).then(res, rej), idx * 500)));
    try { const win = await Promise.any(ps); ac.abort(); return win; } catch (e) { ac.abort(); }
  }
  throw new Error('all providers failed: ' + errs.join(' | '));
}
