// One place that decides whether a URL is allowed to be fetched.
//
// The browser has always refused localhost and private addresses. The plain fetch tools did not, and
// that is a hole: a page or a prompt could point them at the hub's own loopback services, at another
// box on the private network, or at a cloud metadata endpoint. Everything that fetches now asks here
// first, and a name that resolves to a private address is refused too, not just a literal one.
import dns from 'node:dns/promises';
import net from 'node:net';

const v4ToInt = (ip) => ip.split('.').reduce((n, part) => (n << 8) + Number(part), 0) >>> 0;

const BLOCKED_V4 = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
];

export function isPrivateAddress(ip) {
  const fam = net.isIP(String(ip || ''));
  if (fam === 4) {
    const n = v4ToInt(ip);
    return BLOCKED_V4.some(([base, bits]) => {
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      return (n & mask) === (v4ToInt(base) & mask);
    });
  }
  if (fam === 6) {
    const a = String(ip).toLowerCase().replace(/^\[|\]$/g, '');
    if (a === '::1' || a === '::') return true;
    if (/^f[cd]/.test(a)) return true;            // unique local
    if (/^fe[89ab]/.test(a)) return true;         // link local
    // an IPv4 address written inside IPv6 (::ffff:127.0.0.1) is still that address
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
    if (mapped) return isPrivateAddress(mapped[1]);
    return false;
  }
  return false;
}

const BLOCKED_NAMES = /^(localhost|localhost\.|.*\.localhost|.*\.local|.*\.internal|.*\.home\.arpa|metadata\.google\.internal|instance-data.*)$/i;

// Some URLs hide an address in a number: http://2130706433/ is 127.0.0.1, 0x7f000001 too.
function numericHost(host) {
  if (/^\d+$/.test(host)) {
    const n = Number(host);
    if (Number.isFinite(n) && n <= 0xffffffff) return [0, 1, 2, 3].map((i) => (n >>> (8 * (3 - i))) & 255).join('.');
  }
  if (/^0x[0-9a-f]+$/i.test(host)) {
    const n = parseInt(host, 16);
    if (Number.isFinite(n) && n <= 0xffffffff) return [0, 1, 2, 3].map((i) => (n >>> (8 * (3 - i))) & 255).join('.');
  }
  return null;
}

// checkUrl(url, {lookup}) -> {ok:true, url} or {ok:false, reason}
export async function checkUrl(input, { lookup = dns.lookup } = {}) {
  let u;
  try { u = new URL(String(input || '').includes('://') ? String(input) : 'https://' + String(input)); } catch { return { ok: false, reason: 'that is not a URL' }; }
  if (!/^https?:$/.test(u.protocol)) return { ok: false, reason: 'only http and https are fetched, not ' + u.protocol };
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) return { ok: false, reason: 'that URL has no host' };
  if (BLOCKED_NAMES.test(host)) return { ok: false, reason: 'refused: ' + host + ' is this machine or a private network name' };
  const numeric = numericHost(host);
  if (numeric && isPrivateAddress(numeric)) return { ok: false, reason: 'refused: ' + host + ' is a private address written as a number' };
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) return { ok: false, reason: 'refused: ' + host + ' is a private, loopback or link-local address' };
    return { ok: true, url: u.href };
  }
  // A public name can still point at a private address, so resolve it first.
  try {
    const found = await lookup(host, { all: true });
    const list = Array.isArray(found) ? found : [found];
    const bad = list.find((a) => isPrivateAddress(a && a.address));
    if (bad) return { ok: false, reason: 'refused: ' + host + ' resolves to a private address (' + bad.address + ')' };
  } catch (e) {
    return { ok: false, reason: 'could not resolve ' + host + ' (' + String(e.code || e.message).slice(0, 60) + ')' };
  }
  return { ok: true, url: u.href };
}

// The same check for a fetch that is about to happen: returns the url or a refusal string.
export async function guardFetch(input, opts) {
  const r = await checkUrl(input, opts);
  if (!r.ok) throw new Error(r.reason);
  return r.url;
}
