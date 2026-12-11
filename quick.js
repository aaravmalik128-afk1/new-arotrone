// Four small answer tools, each on a free keyless source: weather, currency, pincode, wiki.
// No key, no account, no paid endpoint. Every call says where the answer came from, and a source that
// answers with something unexpected is reported as such instead of being dressed up as a result.
const UA = 'arow-hub/1.0 (+https://github.com/example-org/ai-hub)';
const j = async (url, ms = 12000) => {
  const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error('source answered ' + r.status);
  return await r.json();
};
const round = (x, d = 1) => (Number.isFinite(Number(x)) ? Math.round(Number(x) * 10 ** d) / 10 ** d : x);

const WMO = { 0: 'clear', 1: 'mostly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'rime fog', 51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 61: 'light rain', 63: 'rain', 65: 'heavy rain', 66: 'freezing rain', 67: 'freezing rain', 71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow grains', 80: 'rain showers', 81: 'rain showers', 82: 'violent rain showers', 85: 'snow showers', 86: 'snow showers', 95: 'thunderstorm', 96: 'thunderstorm with hail', 99: 'thunderstorm with hail' };

export async function weather(a = {}) {
  const place = String(a.place || a.city || '').trim();
  if (!place) return 'error: which place? Give a city name.';
  const g = await j('https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json&name=' + encodeURIComponent(place));
  const hit = (g.results || [])[0];
  if (!hit) return 'error: could not find a place called ' + place.slice(0, 60);
  const f = await j('https://api.open-meteo.com/v1/forecast?latitude=' + hit.latitude + '&longitude=' + hit.longitude + '&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code&timezone=auto&forecast_days=2');
  const c = f.current || {}; const d = f.daily || {};
  const where = [hit.name, hit.admin1, hit.country].filter(Boolean).join(', ');
  const now = 'right now: ' + round(c.temperature_2m) + '°C (feels ' + round(c.apparent_temperature) + '°C), ' + (WMO[c.weather_code] || 'code ' + c.weather_code) + ', humidity ' + round(c.relative_humidity_2m, 0) + '%, wind ' + round(c.wind_speed_10m) + ' km/h';
  const t = 'today: ' + round((d.temperature_2m_max || [])[0]) + '° max / ' + round((d.temperature_2m_min || [])[0]) + '° min, ' + (WMO[(d.weather_code || [])[0]] || '') + ', rain chance ' + round((d.precipitation_probability_max || [])[0], 0) + '%';
  const tm = 'tomorrow: ' + round((d.temperature_2m_max || [])[1]) + '° max / ' + round((d.temperature_2m_min || [])[1]) + '° min, ' + (WMO[(d.weather_code || [])[1]] || '') + ', rain chance ' + round((d.precipitation_probability_max || [])[1], 0) + '%';
  return where + '\n' + now + '\n' + t + '\n' + tm + '\n(source: open-meteo.com, keyless)';
}

export async function currency(a = {}) {
  const from = String(a.from || a.base || 'USD').toUpperCase().slice(0, 3);
  const to = String(a.to || 'INR').toUpperCase().slice(0, 3);
  const amount = Number(a.amount ?? 1);
  if (!Number.isFinite(amount) || amount <= 0) return 'error: amount has to be a positive number';
  if (from === to) return round(amount, 2) + ' ' + to + ' (same currency)';
  const d = await j('https://api.frankfurter.dev/v1/latest?base=' + from + '&symbols=' + to);
  const rate = d && d.rates && d.rates[to];
  if (!rate) return 'error: no rate for ' + from + ' to ' + to + ' (frankfurter covers the big currencies, not crypto)';
  return round(amount, 2) + ' ' + from + ' = ' + round(amount * rate, 2) + ' ' + to + ' (1 ' + from + ' = ' + round(rate, 4) + ' ' + to + ', rate of ' + (d.date || 'today') + ', source: frankfurter.dev, ECB data, keyless)';
}

export async function pincode(a = {}) {
  const pin = String(a.pin || a.pincode || a.code || '').replace(/\D/g, '').slice(0, 6);
  if (pin.length !== 6) return 'error: an Indian PIN code is 6 digits';
  const d = await j('https://api.postalpincode.in/pincode/' + pin);
  const rec = Array.isArray(d) ? d[0] : null;
  if (!rec || rec.Status !== 'Success' || !(rec.PostOffice || []).length) return 'error: no area found for PIN ' + pin;
  const first = rec.PostOffice[0];
  const more = rec.PostOffice.length > 1 ? ' (and ' + (rec.PostOffice.length - 1) + ' more post offices)' : '';
  return 'PIN ' + pin + ': ' + first.Name + ', ' + (first.District || '') + ', ' + (first.State || '') + ', ' + (first.Country || 'India') + more + '\n(source: indiapost via postalpincode.in, keyless)';
}

export async function wiki(a = {}) {
  const q = String(a.query || a.q || a.topic || '').trim();
  if (!q) return 'error: what should I look up?';
  const s = await j('https://en.wikipedia.org/w/api.php?action=query&list=search&srlimit=1&format=json&srsearch=' + encodeURIComponent(q));
  const title = (((s.query || {}).search || [])[0] || {}).title;
  if (!title) return 'error: nothing on Wikipedia for ' + q.slice(0, 60);
  const p = await j('https://en.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(title.replace(/ /g, '_')));
  const text = String(p.extract || '').trim();
  if (!text) return 'error: Wikipedia has no summary for ' + title;
  return title + '\n' + text.slice(0, 1200) + '\n' + (p.content_urls && p.content_urls.desktop ? p.content_urls.desktop.page : 'https://en.wikipedia.org/wiki/' + encodeURIComponent(title)) + '\n(source: Wikipedia REST, keyless)';
}


// IFSC: bank and branch from a code (Razorpay's public IFSC directory, keyless).
export async function ifsc(a = {}) {
  const code = String(a.code || a.ifsc || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 11);
  if (code.length !== 11) return 'error: an IFSC code is 11 characters (4 letters, 0, then 6)';
  const d = await j('https://ifsc.razorpay.com/' + code);
  if (!d || !d.BANK) return 'error: no bank found for IFSC ' + code;
  return code + ': ' + d.BANK + (d.BRANCH ? ', ' + d.BRANCH + ' branch' : '') + (d.CITY ? ', ' + d.CITY : '') + (d.STATE ? ', ' + d.STATE : '') + (d.ADDRESS ? '\n' + String(d.ADDRESS).slice(0, 200) : '') + (d.MICR ? '\nMICR ' + d.MICR : '') + '\n(source: Razorpay IFSC directory, keyless)';
}

// Dictionary: meaning of an English word from Wiktionary's REST API (keyless, no account, no key).
export async function dictionary(a = {}) {
  const word = String(a.word || a.query || '').trim().toLowerCase().slice(0, 40);
  if (!word) return 'error: which word?';
  const d = await j('https://en.wiktionary.org/api/rest_v1/page/definition/' + encodeURIComponent(word));
  const en = d && d.en;
  if (!Array.isArray(en) || !en.length) return 'error: no entry for "' + word + '"';
  const lines = [];
  for (const m of en.slice(0, 2)) {
    for (const def of (m.definitions || []).slice(0, 2)) {
      const text = String(def.definition || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
      if (text) lines.push('- (' + (m.partOfSpeech || 'word') + ') ' + text.slice(0, 240));
    }
  }
  if (!lines.length) return 'error: no usable definition for "' + word + '"';
  return word + '\n' + lines.join('\n') + '\n(source: Wiktionary REST, keyless)';
}

// News: the top headlines for a topic from a keyless RSS feed, with the source named per line.
const stripTags = (s) => String(s || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
export async function news(a = {}) {
  const q = String(a.query || a.topic || '').trim();
  const url = 'https://news.google.com/rss/search?hl=en-IN&gl=IN&ceid=IN:en&q=' + encodeURIComponent(q || 'India');
  const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error('news source answered ' + r.status);
  const xml = await r.text();
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, Number(a.count) || 6).map((m) => {
    const t = stripTags((/<title>([\s\S]*?)<\/title>/.exec(m[1]) || [])[1]);
    const src = stripTags((/<source[^>]*>([\s\S]*?)<\/source>/.exec(m[1]) || [])[1]);
    const when = stripTags((/<pubDate>([\s\S]*?)<\/pubDate>/.exec(m[1]) || [])[1]);
    return '- ' + t + (src ? ' [' + src + ']' : '') + (when ? ' ' + when : '');
  });
  if (!items.length) return 'error: the news feed returned no headlines for ' + (q || 'India');
  return 'headlines' + (q ? ' for "' + q + '"' : '') + ':\n' + items.join('\n') + '\n(source: Google News RSS, keyless)';
}


// ---- calc: arithmetic, unit conversion, date gaps (pure, no network) ----
const UNITS = {
  length: { mm: 0.001, cm: 0.01, m: 1, km: 1000, in: 0.0254, ft: 0.3048, yd: 0.9144, mi: 1609.344 },
  mass: { mg: 1e-6, g: 0.001, kg: 1, t: 1000, oz: 0.028349523125, lb: 0.45359237 },
  volume: { ml: 0.001, l: 1, gal: 3.785411784, floz: 0.0295735295625 },
  area: { sqm: 1, sqft: 0.09290304, acre: 4046.8564224, hectare: 10000 },
  speed: { mps: 1, kmh: 0.2777777778, mph: 0.44704, knot: 0.5144444444 },
  data: { b: 1, kb: 1000, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1048576, gib: 1073741824 },
  time: { s: 1, min: 60, h: 3600, day: 86400, week: 604800 },
};
const UNIT_ALIAS = { metre: 'm', meter: 'm', metres: 'm', meters: 'm', kilometre: 'km', kilometer: 'km', km: 'km', centimetre: 'cm', centimeter: 'cm', inch: 'in', inches: 'in', feet: 'ft', foot: 'ft', mile: 'mi', miles: 'mi', pound: 'lb', pounds: 'lb', lbs: 'lb', ounce: 'oz', ounces: 'oz', gram: 'g', grams: 'g', kilogram: 'kg', kilograms: 'kg', kilos: 'kg', litre: 'l', liter: 'l', litres: 'l', liters: 'l', gallon: 'gal', gallons: 'gal', sqft: 'sqft', 'square feet': 'sqft', 'sq ft': 'sqft', hectare: 'hectare', hectares: 'hectare', kmph: 'kmh', kph: 'kmh', 'km/h': 'kmh', 'm/s': 'mps', 'mi/h': 'mph', bytes: 'b', byte: 'b', kbps: 'kb', seconds: 's', sec: 's', minutes: 'min', minute: 'min', hours: 'h', hour: 'h', days: 'day', weeks: 'week' };
const unitOf = (u) => {
  const k = String(u || '').trim().toLowerCase();
  const alias = UNIT_ALIAS[k] || k;
  for (const [kind, table] of Object.entries(UNITS)) if (alias in table) return { kind, unit: alias, factor: table[alias] };
  return null;
};

// A tiny arithmetic evaluator: numbers, + - * / % ^, parentheses and a few functions. No eval, no Function.
export function arith(expr) {
  // only a comma between digit groups is a thousands separator; the others separate function arguments
  const src = String(expr || '').replace(/(?<=\d),(?=\d{3}(?!\d))/g, '').replace(/\s+/g, '').toLowerCase();
  if (!src) throw new Error('nothing to calculate');
  if (!/^[0-9+\-*/%^().]+$|^(?:sqrt|abs|round|floor|ceil|min|max|pi|e)[0-9+\-*/%^().,a-z]*$/.test(src)) throw new Error('only numbers, + - * / % ^ ( ) and sqrt/abs/round/floor/ceil/min/max are allowed');
  let i = 0;
  const peek = () => src[i];
  const eat = (c) => { if (src[i] === c) { i++; return true; } return false; };
  const num = () => {
    const m = /^\d+(?:\.\d+)?/.exec(src.slice(i));
    if (!m) throw new Error('expected a number at position ' + i);
    i += m[0].length; return parseFloat(m[0]);
  };
  const fn = () => {
    if (src.startsWith('pi', i)) { i += 2; return Math.PI; }
    if (src.startsWith('e', i) && !/[a-z]/.test(src[i + 1] || '')) { i += 1; return Math.E; }
    for (const name of ['sqrt', 'abs', 'round', 'floor', 'ceil', 'min', 'max']) {
      if (src.startsWith(name, i)) {
        i += name.length;
        if (!eat('(')) throw new Error(name + ' needs ( and )');
        const args = [expr2()];
        while (eat(',')) args.push(expr2());
        if (!eat(')')) throw new Error('missing ) after ' + name);
        if (name === 'min') return Math.min(...args);
        if (name === 'max') return Math.max(...args);
        return Math[name](args[0]);
      }
    }
    if (eat('(')) { const v = expr2(); if (!eat(')')) throw new Error('missing )'); return v; }
    if (eat('-')) return -fn();
    if (eat('+')) return fn();
    return num();
  };
  const power = () => {
    let base = fn();
    while (peek() === '^') { i++; base = Math.pow(base, fn()); }
    return base;
  };
  const term = () => {
    let v = power();
    for (;;) {
      if (eat('*')) v *= power();
      else if (eat('/')) { const d = power(); if (d === 0) throw new Error('division by zero'); v /= d; }
      else if (eat('%')) { const d = power(); if (d === 0) throw new Error('modulo by zero'); v %= d; }
      else return v;
    }
  };
  const expr2 = () => {
    let v = term();
    for (;;) {
      if (eat('+')) v += term();
      else if (eat('-')) v -= term();
      else return v;
    }
  };
  const out = expr2();
  if (i < src.length) throw new Error('could not read "' + src.slice(i, i + 12) + '"');
  if (!Number.isFinite(out)) throw new Error('that does not come out as a number');
  return out;
}

const DAY = 86400000;
const parseDate = (x) => {
  const s = String(x || '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) { const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); if (d.getUTCDate() !== +m[3]) throw new Error('"' + s + '" is not a real date'); return d; }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new Error('"' + s + '" is not a date I can read (use YYYY-MM-DD)');
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
};

export function calc(a = {}) {
  try {
    if (a.expression || a.expr) {
      const v = arith(a.expression || a.expr);
      return String(a.expression || a.expr).trim() + ' = ' + round(v, 6);
    }
    if (a.value !== undefined && (a.from || a.to)) {
      const value = Number(a.value);
      if (!Number.isFinite(value)) return 'error: "' + a.value + '" is not a number';
      const c2f = (c) => c * 9 / 5 + 32, f2c = (f) => (f - 32) * 5 / 9;
      const TEMP = { c: 'c', celsius: 'c', 'degree c': 'c', f: 'f', fahrenheit: 'f', k: 'k', kelvin: 'k' };
      const fu = TEMP[String(a.from).trim().toLowerCase()] || String(a.from).trim().toLowerCase();
      const tu = TEMP[String(a.to).trim().toLowerCase()] || String(a.to).trim().toLowerCase();
      const isTemp = (u) => ['c', 'f', 'k'].includes(u);
      if (isTemp(fu) || isTemp(tu)) {
        const toC = fu === 'c' ? value : fu === 'f' ? f2c(value) : fu === 'k' ? value - 273.15 : null;
        if (toC === null || !isTemp(tu)) return 'error: temperature converts only between c, f and k';
        const out = tu === 'c' ? toC : tu === 'f' ? c2f(toC) : toC + 273.15;
        return value + ' ' + fu.toUpperCase() + ' = ' + round(out, 4) + ' ' + tu.toUpperCase();
      }
      const from = unitOf(a.from), to = unitOf(a.to);
      if (!from) return 'error: I do not know the unit "' + a.from + '"';
      if (!to) return 'error: I do not know the unit "' + a.to + '"';
      if (from.kind !== to.kind) return 'error: "' + a.from + '" is a ' + from.kind + ' unit and "' + a.to + '" is a ' + to.kind + ' unit, so they do not convert';
      const out = (value * from.factor) / to.factor;
      return value + ' ' + from.unit + ' = ' + round(out, 6) + ' ' + to.unit;
    }
    const from = a.date_from || a.from_date || a.start;
    const to = a.date_to || a.to_date || a.end;
    if (from && to) {
      const d1 = parseDate(from), d2 = parseDate(to);
      const days = Math.round((d2 - d1) / DAY);
      const abs = Math.abs(days);
      const weeks = Math.floor(abs / 7);
      const months = (d2.getUTCFullYear() - d1.getUTCFullYear()) * 12 + (d2.getUTCMonth() - d1.getUTCMonth()) - (d2.getUTCDate() < d1.getUTCDate() ? 1 : 0);
      return days + ' day(s) from ' + from + ' to ' + to + ' (' + abs + ' days either way, ' + weeks + ' week(s) and ' + (abs - weeks * 7) + ' day(s), about ' + Math.abs(months) + ' month(s))';
    }
    if (from && (a.add_days !== undefined || a.add)) {
      const d1 = parseDate(from);
      const n = Number(a.add_days !== undefined ? a.add_days : a.add);
      if (!Number.isFinite(n)) return 'error: add_days has to be a number';
      const d2 = new Date(d1.getTime() + Math.round(n) * DAY);
      return from + (n >= 0 ? ' + ' : ' - ') + Math.abs(Math.round(n)) + ' day(s) = ' + d2.toISOString().slice(0, 10) + ' (' + ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d2.getUTCDay()] + ')';
    }
    return 'error: give an expression, a value with from/to units, or two dates';
  } catch (e) { return 'error: ' + String(e.message || e).slice(0, 200); }
}

// ---- domain_check: who owns it, how old, and its live DNS (keyless) ----
export async function domainCheck(a = {}) {
  const raw = String(a.domain || a.name || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
  const domain = raw.replace(/[^a-z0-9.-]/g, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) return 'error: "' + raw.slice(0, 60) + '" does not look like a domain name';
  const lines = ['domain: ' + domain];
  let created = null;
  try {
    const d = await j('https://rdap.org/domain/' + domain, 15000);
    if (d && (d.ldhName || d.events || d.entities)) {
      const ev = Object.fromEntries((d.events || []).map((e) => [String(e.eventAction || '').toLowerCase(), e.eventDate]));
      const registrar = (d.entities || []).find((e) => (e.roles || []).includes('registrar'));
      const regName = registrar && registrar.vcardArray && registrar.vcardArray[1] ? (registrar.vcardArray[1].find((v) => v[0] === 'fn') || [])[3] : null;
      created = ev.registration || null;
      if (created) {
        const ageDays = Math.round((Date.now() - new Date(created).getTime()) / DAY);
        lines.push('registered: ' + created + ' (' + (ageDays < 0 ? 'in the future?' : ageDays + ' days old') + ')');
        if (ageDays >= 0 && ageDays < 90) lines.push('WARNING: this domain is less than 90 days old, which is a real risk sign for a shop or a login page');
      }
      if (ev.expiration) lines.push('expires: ' + ev.expiration);
      if (ev['last changed']) lines.push('last changed: ' + ev['last changed']);
      if (regName) lines.push('registrar: ' + String(regName).slice(0, 80));
      const ns = (d.nameservers || []).map((n) => String(n.ldhName || '').toLowerCase()).filter(Boolean);
      if (ns.length) lines.push('nameservers: ' + ns.slice(0, 6).join(', '));
      const st = (d.status || []).slice(0, 6);
      if (st.length) lines.push('status: ' + st.join(', '));
      lines.push('(registration data: RDAP, keyless)');
    } else lines.push('registration data: not published for this domain (some registries do not serve RDAP)');
  } catch (e) {
    lines.push('registration data: RDAP lookup failed (' + String(e.message || e).slice(0, 80) + ')');
  }
  for (const [type, label] of [['A', 'address'], ['AAAA', 'IPv6'], ['NS', 'NS records'], ['MX', 'mail'], ['TXT', 'TXT']]) {
    try {
      const r = await j('https://dns.google/resolve?name=' + encodeURIComponent(domain) + '&type=' + type);
      const answers = (r && r.Answer) || [];
      const vals = answers.map((x) => String(x.data || '').replace(/^"|"$/g, '').slice(0, 100)).filter(Boolean);
      if (vals.length) lines.push(label + ': ' + vals.slice(0, 5).join(' | '));
      else if (type === 'A') lines.push('address: no A record, so the domain does not point anywhere right now');
    } catch { if (type === 'A') lines.push('address: DNS lookup failed'); }
  }
  lines.push('(DNS: Google DNS-over-HTTPS, keyless)');
  return lines.join('\n');
}


// ---- arXiv, and places (both keyless) ----
const UA2 = 'arow-hub/1.0 (+https://github.com/example-org/ai-hub)';
export async function arxiv(a = {}) {
  const q = String(a.query || '').trim();
  if (!q) return 'error: need a query';
  const n = Math.min(Math.max(Number(a.limit) || 5, 1), 15);
  const url = 'https://export.arxiv.org/api/query?search_query=all:' + encodeURIComponent(q) + '&start=0&max_results=' + n + '&sortBy=relevance';
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA2 }, signal: AbortSignal.timeout(25000) });
    if (!r.ok) return 'error: arXiv answered ' + r.status;
    const xml = await r.text();
    const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map((m) => m[1]);
    if (!entries.length) return 'arXiv: no paper matched "' + q + '"';
    return entries.map((e, i) => {
      const g = (tag) => { const m = new RegExp('<' + tag + '[^>]*>([\\s\\S]*?)<\\/' + tag + '>').exec(e); return m ? m[1].replace(/\s+/g, ' ').trim() : ''; };
      const authors = [...e.matchAll(/<name>([^<]+)<\/name>/g)].map((m) => m[1]).slice(0, 4).join(', ');
      return (i + 1) + '. ' + g('title') + '\n   ' + authors + (authors ? ' · ' : '') + g('published').slice(0, 10) + '\n   ' + g('summary').slice(0, 260) + '…\n   ' + g('id');
    }).join('\n');
  } catch (e) { return 'error: arXiv lookup failed: ' + String(e.message).slice(0, 120); }
}

export async function geocode(a = {}) {
  const place = String(a.place || '').trim();
  if (!place) return 'error: need a place name';
  try {
    const r = await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=3&q=' + encodeURIComponent(place), { headers: { 'user-agent': UA2 }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) return 'error: the place lookup answered ' + r.status;
    const j = await r.json();
    if (!Array.isArray(j) || !j.length) return 'no place found for "' + place + '"';
    return j.map((x) => x.display_name + '\n   ' + x.lat + ',' + x.lon + ' (' + (x.type || '') + ')').join('\n');
  } catch (e) { return 'error: place lookup failed: ' + String(e.message).slice(0, 120); }
}

async function toLatLon(s) {
  const t = String(s || '').trim();
  const m = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(t);
  if (m) return { lat: Number(m[1]), lon: Number(m[2]), name: t };
  const r = await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=' + encodeURIComponent(t), { headers: { 'user-agent': UA2 }, signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => []);
  if (!Array.isArray(j) || !j.length) throw new Error('could not find "' + t + '"');
  return { lat: Number(j[0].lat), lon: Number(j[0].lon), name: j[0].display_name };
}

export async function route(a = {}) {
  const mode = ({ car: 'driving', driving: 'driving', bike: 'cycling', cycling: 'cycling', foot: 'walking', walking: 'walking' })[String(a.mode || 'car').toLowerCase()] || 'driving';
  try {
    const [f, t] = await Promise.all([toLatLon(a.from), toLatLon(a.to)]);
    const url = 'https://router.project-osrm.org/route/v1/' + mode + '/' + f.lon + ',' + f.lat + ';' + t.lon + ',' + t.lat + '?overview=false&steps=false';
    const r = await fetch(url, { headers: { 'user-agent': UA2 }, signal: AbortSignal.timeout(25000) });
    if (!r.ok) return 'error: the routing service answered ' + r.status;
    const j = await r.json();
    const rt = j?.routes?.[0];
    if (!rt) return 'no route found (' + (j?.code || 'unknown') + ')';
    const km = (rt.distance / 1000).toFixed(1);
    const min = Math.round(rt.duration / 60);
    return f.name + '\n  -> ' + t.name + '\n' + km + ' km, about ' + min + ' min by ' + mode;
  } catch (e) { return 'error: route failed: ' + String(e.message).slice(0, 140); }
}

export async function quickTool(name, a = {}) {
  try {
    if (name === 'weather') return await weather(a);
    if (name === 'currency') return await currency(a);
    if (name === 'pincode') return await pincode(a);
    if (name === 'wiki') return await wiki(a);
    if (name === 'ifsc') return await ifsc(a);
    if (name === 'dictionary') return await dictionary(a);
    if (name === 'news') return await news(a);
    if (name === 'arxiv') return await arxiv(a);
    if (name === 'geocode') return await geocode(a);
    if (name === 'route') return await route(a);
    if (name === 'calc') return calc(a);
    if (name === 'domain_check') return await domainCheck(a);
    return 'error: unknown tool ' + name;
  } catch (e) { return 'error: ' + String(e.message || e).slice(0, 200); }
}

export const TOOLS_QUICK = [
  { name: 'weather', description: 'Aaj ka mausam aur agla din, kisi bhi shehar ka: temperature, feels-like, condition, humidity, wind, rain chance. Keyless source (open-meteo).', parameters: { type: 'object', properties: { place: { type: 'string', description: 'city name, e.g. Meerut' } }, required: ['place'] } },
  { name: 'currency', description: 'Currency convert karna, ECB rates par (keyless, frankfurter). Crypto nahi.', parameters: { type: 'object', properties: { amount: { type: 'number' }, from: { type: 'string', description: '3-letter code, e.g. USD' }, to: { type: 'string', description: '3-letter code, e.g. INR' } }, required: ['from', 'to'] } },
  { name: 'pincode', description: 'Indian PIN code se area, district aur state (indiapost, keyless).', parameters: { type: 'object', properties: { pin: { type: 'string', description: '6-digit PIN' } }, required: ['pin'] } },
  { name: 'wiki', description: 'Wikipedia ka saar kisi bhi topic par, link ke saath (keyless REST).', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'ifsc', description: 'IFSC code se bank, branch, city aur MICR (keyless).', parameters: { type: 'object', properties: { code: { type: 'string', description: '11-character IFSC' } }, required: ['code'] } },
  { name: 'dictionary', description: 'English word ka matlab aur part of speech (keyless Wiktionary REST).', parameters: { type: 'object', properties: { word: { type: 'string' } }, required: ['word'] } },
  { name: 'news', description: 'Taaza headlines kisi topic par, source ke naam ke saath (keyless Google News RSS).', parameters: { type: 'object', properties: { query: { type: 'string' }, count: { type: 'number' } }, required: [] } },
  { name: 'calc', description: 'Hisab, unit conversion aur dates: expression ("(1200*1.18)+50"), value with from/to (kg to lb, c to f, sqft to sqm), ya do dates ka farak / date se din jodna. Koi network nahi.', parameters: { type: 'object', properties: { expression: { type: 'string' }, value: { type: 'number' }, from: { type: 'string' }, to: { type: 'string' }, date_from: { type: 'string', description: 'YYYY-MM-DD' }, date_to: { type: 'string' }, add_days: { type: 'number' } }, required: [] } },
  { name: 'domain_check', description: 'Domain kab bana, kisne liya, kab expire, aur uske live DNS records (RDAP + DNS over HTTPS, keyless). Ek naye shop ya login page ki jaanch ke liye.', parameters: { type: 'object', properties: { domain: { type: 'string', description: 'e.g. example.com' } }, required: ['domain'] } },
  { name: 'arxiv', description: 'arXiv par research papers dhoondo (keyless API): title, authors, date, abstract ka hissa aur link.', parameters: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer' } }, required: ['query'] } },
  { name: 'geocode', description: 'Jagah ka naam se address, latitude aur longitude (OpenStreetMap Nominatim, keyless). Maps ke liye pehla step.', parameters: { type: 'object', properties: { place: { type: 'string' } }, required: ['place'] } },
  { name: 'route', description: 'Do jagahon ke beech distance, time aur rasta (OSRM, keyless). Place names ya lat,lon dono chalte hain.', parameters: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, mode: { type: 'string', description: 'car, bike or foot' } }, required: ['from', 'to'] } },
].map((t) => ({ type: 'function', function: t }));
export const QUICKNAMES = new Set(TOOLS_QUICK.map((t) => t.function.name));
