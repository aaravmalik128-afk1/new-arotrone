// act / extract / observe over Arow's own browser: look at what a page offers, do one thing described in
// words, or pull structured data out with a schema. The behaviour is a port of the observe-act-extract
// pattern (MIT, see THIRD-PARTY-NOTICES.md); no SDK is vendored, it runs on the Chromium session Arow
// already has, and nothing here talks to a hosted service.

// ---- observe: what can be done on this page ----
const COLLECT = () => {
  const out = [];
  const seen = new Set();
  const vis = (e) => { try { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 3 && r.height > 3 && cs.visibility !== 'hidden' && cs.display !== 'none'; } catch { return false; } };
  const tidy = (x) => String(x || '').replace(/\s+/g, ' ').trim().slice(0, 90);
  // A form control's real name is its label: the text a person reads next to it. Only when there is no
  // label do we fall back to what the element itself carries.
  const label = (e) => {
    try {
      if (e.labels && e.labels.length) { const t = tidy(e.labels[0].innerText); if (t) return t; }
      const by = e.getAttribute && e.getAttribute('aria-labelledby');
      if (by) { const t = tidy(by.split(/\s+/).map((id) => { const n = document.getElementById(id); return n ? n.innerText : ''; }).join(' ')); if (t) return t; }
      const wrap = e.closest && e.closest('label');
      if (wrap) { const t = tidy(wrap.innerText); if (t) return t; }
    } catch {}
    return tidy(e.innerText || e.value || e.placeholder || (e.getAttribute && (e.getAttribute('aria-label') || e.getAttribute('title'))) || e.name || '');
  };
  const sel = (e) => {
    if (e.id) return '#' + e.id;
    const t = e.tagName.toLowerCase();
    if (e.name) return t + '[name="' + e.name + '"]';
    const cls = (e.className && typeof e.className === 'string') ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    return t + cls;
  };
  const push = (e, role) => {
    if (!vis(e) || e.disabled) return;
    const name = label(e); if (!name) return;
    const key = role + '|' + name + '|' + e.tagName;
    if (seen.has(key)) return; seen.add(key);
    out.push({ role, tag: e.tagName.toLowerCase(), name, type: e.type || '', href: role === 'link' ? String(e.getAttribute('href') || '').slice(0, 120) : '', selector: sel(e), required: !!e.required });
  };
  for (const e of document.querySelectorAll('input:not([type=hidden]), textarea, select')) push(e, 'field');
  for (const e of document.querySelectorAll('button, [role=button], input[type=submit], input[type=button]')) push(e, 'button');
  for (const e of document.querySelectorAll('a[href]')) push(e, 'link');
  for (const e of document.querySelectorAll('[role=tab], summary, label[for]')) push(e, 'control');
  return out.slice(0, 120);
};

export async function observePage(page) {
  if (!page) return { error: 'no page is open' };
  const items = await page.evaluate(COLLECT).catch((e) => ({ error: String(e.message || e).slice(0, 120) }));
  if (items && items.error) return items;
  const groups = { field: [], button: [], link: [], control: [] };
  for (const it of items || []) (groups[it.role] || groups.control).push(it);
  return { count: (items || []).length, groups, items: items || [] };
}

export function describeObserve(o) {
  if (!o || o.error) return 'error: ' + ((o && o.error) || 'could not read the page');
  if (!o.count) return 'nothing on this page can be acted on (no fields, buttons or links it can see)';
  const lines = ['this page offers ' + o.count + ' thing(s) to do:'];
  for (const role of ['field', 'button', 'control', 'link']) {
    const list = (o.groups && o.groups[role]) || [];
    if (!list.length) continue;
    lines.push(role + 's (' + list.length + '):');
    for (const it of list.slice(0, 8)) lines.push('  - ' + it.name + (it.type ? ' [' + it.type + ']' : '') + (it.href ? ' -> ' + it.href.slice(0, 60) : '') + '   (' + it.selector + ')');
  }
  return lines.join('\n');
}

// ---- act: one thing, described in words ----
// Pure scoring, so the matching is tested without a browser.
const STOP = new Set(['the', 'a', 'an', 'on', 'in', 'into', 'to', 'and', 'of', 'for', 'please', 'click', 'type', 'press', 'enter', 'fill', 'button', 'field', 'link', 'box', 'text', 'this', 'that']);
const words = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w));

export function scoreMatch(desc, cand) {
  const want = words(desc);
  const nameWords = words(cand.name), selWords = words(cand.selector + ' ' + (cand.type || ''));
  if (!want.length) return 0;
  let score = 0;
  for (const w of want) {
    // what the element is called counts for more than the words inside its selector, so a class
    // name cannot make an unrelated field look like the one that was asked for
    if (nameWords.includes(w)) score += 3;
    else if (selWords.includes(w)) score += 1;
    else if (nameWords.some((h) => h.startsWith(w) || w.startsWith(h))) score += 2;
    else if (selWords.some((h) => h.startsWith(w) || w.startsWith(h))) score += 1;
  }
  // No shared word means this element is not what was asked for, whatever kind of element it is:
  // a role bonus alone would make every button on the page a candidate.
  if (!score) return 0;
  const d = String(desc).toLowerCase();
  // Naming the element exactly is the strongest signal there is: "type into Text input" means the
  // field whose label is "Text input", not every field with the word input in it.
  const nm = String(cand.name || '').toLowerCase().trim();
  if (score > 0 && nm.length >= 3 && d.includes(nm)) score += 6;
  const wantsType = /\b(type|fill|enter|write|paste)\b/.test(d);
  const wantsClick = /\b(click|press|tap|submit|choose|select)\b/.test(d);
  if (wantsType && cand.role === 'field') score += 2;
  if (wantsClick && (cand.role === 'button' || cand.role === 'control' || cand.role === 'link')) score += 2;
  if (wantsClick && cand.role === 'field') score -= 2;
  if (cand.name.toLowerCase() === String(desc).toLowerCase()) score += 4;
  return score;
}

export function bestMatch(desc, candidates) {
  const scored = (candidates || []).map((c) => ({ c, s: scoreMatch(desc, c) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
  if (!scored.length) return { match: null, reason: 'nothing on this page matches "' + String(desc).slice(0, 60) + '"' };
  if (scored.length > 1 && scored[0].s === scored[1].s && scored[0].c.selector !== scored[1].c.selector) {
    return { match: null, reason: 'that could be more than one thing: "' + scored[0].c.name.slice(0, 40) + '" or "' + scored[1].c.name.slice(0, 40) + '". Say which one.' };
  }
  return { match: scored[0].c, score: scored[0].s };
}

// The act itself: find the element, then click it or type into it. ctx carries the click/type callbacks so
// this module does not need to know how the browser session is driven.
export async function actOnPage(page, desc, opts = {}) {
  const o = await observePage(page);
  if (o.error) return 'error: ' + o.error;
  const { match, reason } = bestMatch(desc, o.items);
  if (!match) return 'error: ' + reason;
  if (/\b(type|fill|enter|write|paste)\b/i.test(String(desc))) {
    const text = opts.text === undefined ? '' : String(opts.text);
    if (!text) return 'error: you asked to type but gave no text';
    const r = opts.type ? await opts.type(match.selector, text) : null;
    return 'typed "' + text.slice(0, 40) + '" into ' + match.name.slice(0, 50) + ' (' + match.selector + ')' + (r ? ': ' + String(r).slice(0, 120) : '');
  }
  const r = opts.click ? await opts.click(match.selector) : null;
  return 'clicked ' + match.name.slice(0, 50) + ' (' + match.selector + ')' + (r ? ': ' + String(r).slice(0, 120) : '');
}

// ---- extract: structured data out of the page, by schema ----
export function normalizeSchema(schema) {
  const out = {};
  const src = schema && typeof schema === 'object' ? schema : {};
  for (const [k, v] of Object.entries(src)) {
    if (typeof v === 'string') out[k] = { selector: v, attr: 'text', all: false };
    else if (v && typeof v === 'object' && v.selector) out[k] = { selector: String(v.selector), attr: v.attr || 'text', all: !!v.all };
    else throw new Error('field "' + k + '" needs a selector (a string or {selector, attr, all})');
  }
  if (!Object.keys(out).length) throw new Error('the schema is empty; give at least one field');
  return out;
}

const EXTRACT = (plan) => {
  const read = (el, attr) => {
    if (!el) return null;
    if (attr === 'href') return el.getAttribute('href') || null;
    if (attr === 'src') return el.getAttribute('src') || null;
    if (attr === 'value') return el.value ?? null;
    if (attr && attr !== 'text') return el.getAttribute(attr);
    return (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim() || null;
  };
  const out = {};
  for (const [k, f] of Object.entries(plan)) {
    if (f.all) out[k] = [...document.querySelectorAll(f.selector)].map((e) => read(e, f.attr)).filter((x) => x !== null).slice(0, 50);
    else out[k] = read(document.querySelector(f.selector), f.attr);
  }
  return out;
};

export async function extractFromPage(page, schema) {
  let plan;
  try { plan = normalizeSchema(schema); } catch (e) { return { error: String(e.message || e).slice(0, 200) }; }
  if (!page) return { error: 'no page is open' };
  const data = await page.evaluate(EXTRACT, plan).catch((e) => ({ error: String(e.message || e).slice(0, 120) }));
  if (data && data.error) return data;
  const missing = Object.entries(data || {}).filter(([, v]) => v === null || (Array.isArray(v) && !v.length)).map(([k]) => k);
  return { data, missing };
}

// ---- the tools ----
async function pageOf(ctx) {
  const b = await import('./browser.js');
  const S = await b.sess(ctx.sid || 'chat');
  return S && S.page;
}

export async function actTool(name, a = {}, ctx = {}) {
  try {
    const page = await pageOf(ctx);
    if (!page) return 'error: no page is open. Open one with browser_open first.';
    if (name === 'page_observe') return describeObserve(await observePage(page));
    if (name === 'page_act') {
      const b = await import('./browser.js');
      return await actOnPage(page, a.description, {
        text: a.text,
        click: (sel) => b.browserTool('browser_click', { target: sel }, ctx),
        type: (sel, text) => b.browserTool('browser_type', { target: sel, text }, ctx),
      });
    }
    if (name === 'page_extract') {
      const r = await extractFromPage(page, a.schema);
      if (r.error) return 'error: ' + r.error;
      return JSON.stringify(r.data, null, 1).slice(0, 3000) + (r.missing.length ? '\n(nothing found for: ' + r.missing.join(', ') + ')' : '');
    }
    return 'error: unknown tool ' + name;
  } catch (e) { return 'error: ' + String(e.message || e).slice(0, 200); }
}

const g = (name, description, props = {}, required = []) => ({ name, description, parameters: { type: 'object', properties: props, required } });
export const TOOLS_ACT = [
  g('page_observe', 'Page par kya kya kiya ja sakta hai: fields, buttons, controls aur links, naam aur selector ke saath. Ek baar dekho, phir act karo.', {}),
  g('page_act', 'Ek kaam description se karo: "click Sign in", "type a@b.c into Email". Ek hi cheez, aur agar do cheezein barabar match karein to naam maangta hai.', { description: { type: 'string' }, text: { type: 'string', description: 'typing ke liye' } }, ['description']),
  g('page_extract', 'Schema ke hisaab se page se structured data nikalo: har field me selector (aur optional attr, all).', { schema: { type: 'object' } }, ['schema']),
].map((t) => ({ type: 'function', function: t }));
export const ACTNAMES = new Set(TOOLS_ACT.map((t) => t.function.name));
