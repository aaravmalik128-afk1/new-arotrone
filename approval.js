// The approval gate: what a tool call may do without asking him first.
//
// Hermes has this shape (approval/gate.py and approval/floors.py): a hardline list that is never run, a
// destructive list that waits for the owner, a floor per risk level, and session state so a repeated call
// does not nag. This is our own version of that shape, written on the approval machinery the hub already
// had: control.hold() with /approve and /deny, the exact-text allowlist in control.js, and the approvals
// setting (ask, auto, deny) with yolo on top. Nothing here is copied from their code; the patterns below
// are ours.
//
// It runs at the boundary (toolregistry.beforeToolCall), so a tool cannot skip it by being written later.
// Anything that is not dangerous comes back as "allow" and behaves exactly as it did before.
import * as control from './control.js';

// Never run, whatever the settings say. These destroy the box or the disk, and there is no "yes" in a chat
// message that makes them right. A block is final: it is not held, so /approve has nothing to approve.
export const HARDLINE = [
  [/\brm\s+(-[^\s]+\s+)*\/(\s*$|\s*\*)/i, 'delete the filesystem root'],
  [/\bmkfs(\.[a-z0-9]+)?\b/i, 'format a filesystem'],
  [/\bdd\b[^\n]*\bof=\s*\/dev\//i, 'write straight to a raw device'],
  [/>\s*\/dev\/(sd|nvme|hd|vd|xvd|disk)/i, 'redirect output onto a raw device'],
  [/:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, 'fork bomb'],
  [/\b(shutdown|reboot|poweroff|halt)\b/i, 'shut the machine down'],
  [/\bwipefs\b/i, 'wipe a device signature'],
  [/\bshred\b[^\n]*\/dev\//i, 'shred a raw device'],
  [/\bchmod\s+(-[a-z]+\s+)*777\s+\/(\s|$)/i, 'make the filesystem root world-writable'],
  [/\bchown\s+(-[a-z]+\s+)*[^\s]+\s+\/(\s|$)/i, 'hand the filesystem root to another user'],
];

// Destructive but sometimes legitimate: the owner decides, once, per exact command.
export const DANGEROUS = [
  [/\brm\s+(-[^\s]+\s+)*(-[a-z]*[rf][a-z]*|--recursive|--force)\b/i, 'recursive or forced delete'],
  [/\brm\b[^\n]*\s(~|\$HOME)(\/|\s|$)/i, 'delete inside the home directory'],
  [/\bgit\s+push\b/i, 'push to a remote'],
  [/\bgit\s+reset\s+--hard\b/i, 'throw away local commits'],
  [/\bgit\s+clean\s+-[a-z]*[fdx]/i, 'delete untracked files'],
  [/\bgh\s+(repo|pr|release|api)\b/i, 'change a GitHub repository'],
  [/\bnpm\s+publish\b/i, 'publish a package'],
  [/\b(vercel|netlify\s+deploy|surge)\b/i, 'publish a site'],
  [/\bsudo\b/i, 'run as root'],
  [/\b(curl|wget|fetch)\b[^\n]*\|\s*(ba|z|k)?sh\b/i, 'pipe downloaded content into a shell'],
  [/\bsystemctl\b|\bservice\s+\S+\s+(stop|restart|start)\b|\bcrontab\b|\binitctl\b/i, 'change a system service or cron'],
  [/\bkill\s+(-9\s+)?-1\b|\bpkill\s+-9\b|\bkillall\b/i, 'kill every process'],
  [/\bdrop\s+(database|table|schema)\b|\btruncate\s+table\b/i, 'drop or empty a database table'],
  [/\bchmod\s+(-[a-z]+\s+)*(0?[0-7]{3,4}|[ugoa]*[+-][rwx]+)\s+-R\b|\bchmod\s+-R\b/i, 'change permissions recursively'],
  [/\bchown\s+-R\b|\bchgrp\s+-R\b/i, 'change ownership recursively'],
  [/>>?\s*(\/etc\/|\/boot\/|\/root\/|~\/\.ssh\/|\$HOME\/\.ssh\/)/i, 'write into a system or SSH path'],
  [/\bhistory\s+-c\b/i, 'wipe the shell history'],
  [/\btruncate\s+-s\s*0\b/i, 'empty a file in place'],
  [/\bdd\b[^\n]*\bof=/i, 'write a raw image to a file or device'],
  [/\bgit\s+branch\s+-D\b|\bgit\s+push\b[^\n]*--force/i, 'force-delete or force-push a branch'],
];

// Tools whose arguments carry a command or a piece of code, judged by the patterns above.
export const SHELL_TOOLS = new Set(['run_shell', 'run_code', 'code_run', 'remote_shell', 'remote_gpu', 'cli_anything']);

// Tools that change the hub's own configuration, trust or credentials: they ask every time, because a
// wrong one is not something the owner can see in a diff afterwards. Setting a persona or saving a
// session is not in this list on purpose.
export const CONTROL_TOOLS = new Set([
  'hook_add', 'hook_remove', 'webhook_add', 'webhook_remove', 'mcp_add', 'mcp_remove',
  'pair_approve', 'pair_deny', 'secret_make', 'hub_restore', 'hub_config', 'ext_install',
  'ext_remove', 'add_tool', 'remove_tool', 'add_skill', 'browser_profile',
]);

const YES = /^(haan|han|ha|haa|yes|yep|y|ok|okay|oke|karo|kar\s*do|kardo|chalo|theek|thik|sure|go\s*ahead|approve|approved|allowed|chalega)\b/i;
const NO = /^(nahi|nahin|na|no|nope|mat\s*karo|mat|dont|don'?t|stop|cancel|deny|denied|ruk|ruko)\b/i;

// What this call would do, before anything runs.
export function judge(name, args = {}, ctx = {}) {
  const text = SHELL_TOOLS.has(name) ? String(args.cmd || args.code || args.command || args.script || args.source || '') : '';
  if (text) {
    for (const [re, why] of HARDLINE) if (re.test(text)) return { verdict: 'block', reason: why, key: name + ':hardline', kind: 'shell', cmd: text };
    for (const [re, why] of DANGEROUS) if (re.test(text)) return { verdict: 'hold', reason: why, key: name + ':pattern', kind: 'shell', cmd: text };
  }
  if (CONTROL_TOOLS.has(name)) return { verdict: 'hold', reason: 'changes the hub\'s own configuration or trust', key: 'tool:' + name, kind: 'tool' };
  return { verdict: 'allow' };
}

// The owner's own settings, read the same way the shell gate has always read them.
export const mode = () => (control.get('yolo') ? 'auto' : (control.get('approvals') || 'ask'));

// The key that a held non-shell call is approved under, for this session only.
const sessionKey = (ctx) => String(ctx.session?.key || ctx.host?.hub?.key || 'admin');

export function isApprovedFor(session, key) {
  try { return !!(session && session.approved && session.approved.has(key)); } catch { return false; }
}

// A tool that is not a shell command cannot be run by /approve, so it is asked in chat instead: the
// question is put on the session the same way clarify puts one, and his next message is the answer.
function askInChat(ctx, name, v) {
  const session = ctx.session;
  const line = v.reason + ' (' + name + '). Chalega?';
  if (session) {
    session.clarify = { question: line, options: ['Haan, karo', 'Nahi, mat karo'], asked_at: new Date().toISOString() };
    session.pendingApproval = { key: v.key, tool: name, at: new Date().toISOString() };
  }
  return 'waiting for his approval: ' + v.reason + ' (' + name + '). Nothing ran. He has been asked; stop here and wait for his answer. If he says yes, call ' + name + ' again with the same arguments.';
}

// null means go ahead; a string is what the model gets instead of the tool result.
export function approvalGate(name, args, ctx = {}) {
  const v = judge(name, args, ctx);
  if (v.verdict === 'allow') return null;
  if (v.verdict === 'block') {
    return 'refused: ' + v.reason + '. This one is never run from here, whatever the settings say. Nothing ran; do not retry it or rephrase it.';
  }
  if (v.kind === 'shell' && control.isAllowed(String(v.cmd || '').trim())) return null;
  if (v.kind === 'tool' && isApprovedFor(ctx.session, v.key)) return null;
  const m = mode();
  if (m === 'auto') return null;
  if (m === 'deny') return 'refused: ' + v.reason + ' (approvals are set to deny; /approvals ask holds these instead). Nothing ran.';
  if (v.kind === 'shell') {
    const rec = control.hold(sessionKey(ctx), v.cmd);
    return 'held for approval #' + rec.id + ': ' + v.reason + ' - "' + String(v.cmd).slice(0, 140) + '". Nothing ran. Tell him plainly that it is waiting, and that /approve ' + rec.id + ' runs it or /deny ' + rec.id + ' throws it away.';
  }
  return askInChat(ctx, name, v);
}

// His next message answers a question the gate asked. Returns 'approved', 'denied' or null.
export function noteReply(session, text) {
  const pending = session?.pendingApproval;
  if (!pending) return null;
  const t = String(text || '').trim();
  if (!t) return null;
  if (YES.test(t)) {
    session.approved = session.approved instanceof Set ? session.approved : new Set();
    session.approved.add(pending.key);
    delete session.pendingApproval;
    return 'approved';
  }
  if (NO.test(t)) { delete session.pendingApproval; return 'denied'; }
  return null;
}

// For the report and for tests: what the gate says about one call, without running it.
export const describe = (name, args, ctx = {}) => ({ ...judge(name, args, ctx), mode: mode() });
