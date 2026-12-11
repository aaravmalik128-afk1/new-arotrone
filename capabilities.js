// Capability checks: tools that exist, say why they cannot run here, and never pretend otherwise.
//
// Some of what the inventory found needs a screen (desktop control and the desktop-app affordances)
// and some needs a paid API key (xAI search and video editing). Both are built, both are gated, and
// both report the real reason instead of failing with a stack trace or, worse, silently doing
// nothing. Adapted from an MIT-licensed agent design; the copyright and permission text is kept in
// THIRD-PARTY-NOTICES.md.
import { execFileSync } from 'node:child_process';

const has = (bin) => { try { execFileSync('sh', ['-c', 'command -v ' + bin], { stdio: 'pipe' }); return true; } catch { return false; } };

// Each check answers {ok, reason}. The reason is what the model and the person see.
export const CHECKS = {
  display: () => {
    const disp = process.env.DISPLAY || process.env.WAYLAND_DISPLAY;
    if (!disp) return { ok: false, reason: 'this hub runs on a headless server: there is no display, so no screen, mouse or keyboard to drive. Use the browser tools and live_view instead.' };
    if (!has('xdotool')) return { ok: false, reason: 'a display is set (' + disp + ') but xdotool is not installed, so input cannot be sent.' };
    if (!has('scrot') && !has('import')) return { ok: false, reason: 'a display is set (' + disp + ') but no screenshot tool (scrot or import) is installed.' };
    return { ok: true, reason: 'display ' + disp };
  },
  paid_xai: () => {
    const key = (globalThis.__HUBKEYS && globalThis.__HUBKEYS.xai) || process.env.XAI_API_KEY;
    if (!key) return { ok: false, reason: 'no xAI key is configured. This hub runs free-only, so the paid xAI tools stay off until a key is added deliberately.' };
    return { ok: true, reason: 'xAI key present' };
  },
  files: () => ({ ok: true, reason: 'the work dir is always available' }),
};

export function check(name) {
  const fn = CHECKS[name];
  if (!fn) return { ok: false, reason: 'unknown capability ' + name };
  try { return fn(); } catch (e) { return { ok: false, reason: 'capability check failed: ' + String(e.message).slice(0, 120) }; }
}

export function capabilityReport() {
  return Object.keys(CHECKS).map((k) => ({ capability: k, ...check(k) }));
}

// ---- computer use, gated on a display ----
function run(cmd, args) { return execFileSync(cmd, args, { encoding: 'utf8', timeout: 20000, stdio: 'pipe' }); }

export function computerUse(args = {}) {
  const gate = check('display');
  if (!gate.ok) return 'unavailable: ' + gate.reason;
  const action = String(args.action || 'screenshot');
  try {
    if (action === 'screenshot') {
      const out = String(args.path || 'screen.png');
      if (has('scrot')) run('scrot', ['-o', out]); else run('import', ['-window', 'root', out]);
      return 'saved ' + out;
    }
    if (action === 'click') { run('xdotool', ['mousemove', String(Number(args.x) || 0), String(Number(args.y) || 0), 'click', String(Number(args.button) || 1)]); return 'clicked ' + (args.x || 0) + ',' + (args.y || 0); }
    if (action === 'type') { run('xdotool', ['type', '--', String(args.text || '')]); return 'typed ' + String(args.text || '').length + ' characters'; }
    if (action === 'key') { run('xdotool', ['key', '--', String(args.key || 'Return')]); return 'pressed ' + (args.key || 'Return'); }
    if (action === 'scroll') { run('xdotool', ['click', Number(args.dy) > 0 ? '5' : '4']); return 'scrolled'; }
    return 'error: unknown action "' + action + '". Use screenshot, click, type, key or scroll.';
  } catch (e) { return 'error: ' + String(e.message || 'input failed').slice(0, 160); }
}

// ---- the desktop-app affordances, gated the same way ----
// One tool with the actions the Hermes desktop tools offered, because thirteen separate tools that
// all refuse for the same reason would only cost schema space.
export const DESKTOP_ACTIONS = ['preview', 'focus_pane', 'close_terminal', 'read_terminal', 'read_window_below', 'annotate', 'tour', 'set_theme', 'show_tip', 'react', 'project', 'setup_beat'];

export function desktopTool(args = {}) {
  const gate = check('display');
  if (!gate.ok) return 'unavailable: ' + gate.reason + ' These are affordances of a desktop app window, and there is no window here.';
  const action = String(args.action || '').trim();
  if (!DESKTOP_ACTIONS.includes(action)) return 'error: unknown action "' + action + '". Use: ' + DESKTOP_ACTIONS.join(', ');
  return 'unavailable: this hub has no desktop app surface to ' + action + ' on, even with a display.';
}

// ---- paid xAI search, gated on the free-only rule ----
export async function xSearch(args = {}) {
  const gate = check('paid_xai');
  if (!gate.ok) return 'unavailable: ' + gate.reason;
  const q = String(args.query || '').trim();
  if (!q) return 'error: query is required';
  try {
    const r = await fetch('https://api.x.ai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ((globalThis.__HUBKEYS && globalThis.__HUBKEYS.xai) || process.env.XAI_API_KEY) },
      body: JSON.stringify({ model: String(args.model || 'grok-4'), messages: [{ role: 'user', content: q }], search_parameters: { mode: 'on', sources: [{ type: 'x' }] } }),
      signal: AbortSignal.timeout(60000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return 'error: xAI said ' + String(j.error?.message || r.status).slice(0, 140);
    return String(j.choices?.[0]?.message?.content || '(no answer)').slice(0, 6000);
  } catch (e) { return 'error: ' + String(e.message || 'search failed').slice(0, 160); }
}

export const TOOLS_CAPABILITIES = [
  {
    type: 'function',
    function: {
      name: 'computer_use',
      description: 'Control a desktop: screenshot, click, type, key, scroll. Only works where this hub has a real display; on a headless server it says so and you should use the browser tools instead.',
      parameters: { type: 'object', properties: { action: { type: 'string', description: 'screenshot, click, type, key or scroll' }, x: { type: 'integer' }, y: { type: 'integer' }, button: { type: 'integer' }, text: { type: 'string' }, key: { type: 'string' }, dy: { type: 'integer' }, path: { type: 'string' } }, required: ['action'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'desktop',
      description: 'Affordances of a desktop app window: preview, focus a pane, read or close a terminal, annotate, tour, theme, tips, react, project, setup beat. Only works where this hub actually has a desktop app; otherwise it says why not.',
      parameters: { type: 'object', properties: { action: { type: 'string', description: DESKTOP_ACTIONS.join(', ') }, target: { type: 'string' }, note: { type: 'string' } }, required: ['action'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'x_search',
      description: 'Search X (Twitter) posts through xAI. Needs a paid xAI key; this hub is free-only, so it reports that unless a key was added deliberately.',
      parameters: { type: 'object', properties: { query: { type: 'string' }, model: { type: 'string' } }, required: ['query'] },
    },
  },
];
export const CAPABILITY_TOOL_NAMES = new Set(['computer_use', 'desktop', 'x_search']);
