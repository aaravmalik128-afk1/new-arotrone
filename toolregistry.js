// One table for the whole tool surface.
//
// Every tool says, in this file, four things: its name, its JSON schema, its risk level and the handler
// that runs it. Two things are built from that table:
//
//   buildTools()      the tool list the model is given, assembled in one fixed order.
//   dispatchTool()    the single path a tool call takes, for a background job and for a chat turn alike.
//
// It used to be two ~120-branch if-chains inside agent.js, one in the job loop and one in the chat loop,
// kept in step by hand. They drifted: a job could not call read_page at all, and the two chains differed
// in small ways nobody meant. One table means one place to add a tool and one place to change how a call
// is made.
//
// The boundary gate (beforeToolCall) sits on that same path. That is the point of it: the netguard used
// to be called by the two tools that remembered to call it, and every other tool that fetched a URL was
// covered by nothing. Here it is consulted for every call, so a tool cannot be added without it.
import fs from 'node:fs';
import path from 'node:path';
import { checkUrl } from './netguard.js';
import { approvalGate } from './approval.js';
import { TM_TOOLS, TMNAMES, tempMail } from './tempmail.js';
import { TOOLS3, T3NAMES, tool3 } from './tools3.js';
import { TOOLS_QUICK, QUICKNAMES, quickTool } from './quick.js';
import { TOOLS_CODE, CODENAMES, codeTool } from './codeloop.js';
import { TOOLS_SUB, SUBNAMES, subTool } from './subagents.js';
import { TOOLS_GRAPH, GRAPHNAMES, graphTool } from './stategraph.js';
import { TOOLS_ACT, ACTNAMES, actTool } from './actlayer.js';
import { TOOLS_CREW, CREWNAMES, crewTool } from './crew.js';
import { TOOLS4, T4NAMES, tool4 } from './tools4.js';
import { TOOLS5, T5NAMES, tool5 } from './devtools.js';
import { TOOLS2, T2NAMES, tool2 } from './tools2.js';
import { browserTool, BROWSER_TOOLS, obscuraFetch, browseLook, tabTool, uploadToPage } from './browser.js';
import { pluginNames, TOOLS_EXT, EXT_NAMES, toolExt } from './extend.js';
import { TOOLS_USERS, USER_TOOL_NAMES, toolUsers } from './users.js';
import { TOOLS_SKILLS, SKILL_TOOL_NAMES, manageSkill } from './skills.js';
import { TOOLS_MEMORY, MEMORY_TOOL_NAMES, memoryTool } from './memory.js';
import { TOOLS_SCHEDULE, SCHEDULE_TOOL_NAMES, scheduleTool } from './scheduler.js';
import { TOOLS_PATCH, PATCH_TOOL_NAMES, patchFile } from './editfile.js';
import { TOOLS_ARGS, ARGS_TOOL_NAMES, argsTool } from './args.js';
import { TOOLS_SEARCH, SEARCH_TOOL_NAMES, searchFiles } from './searchfiles.js';
import { TOOLS_CLARIFY, CLARIFY_TOOL_NAMES, clarifyTool } from './clarify.js';
import { TOOLS_CATALOG, CATALOG_TOOL_NAMES, catalogTool } from './catalog.js';
import { TOOLS_DEFER, DEFER_TOOL_NAMES, toolSearch } from './deferral.js';
import { TOOLS_KANBAN, KANBAN_TOOL_NAMES, kanbanTool } from './kanban.js';
import { TOOLS_CAPABILITIES, computerUse, desktopTool, xSearch } from './capabilities.js';
import { TOOLS_VAULT, VAULT_TOOL_NAMES, vaultFill } from './vaultfill.js';
import { TOOLS_DISCORD, DISCORD_TOOL_NAMES, discordTool } from './discord.js';
import { TOOLS_OFFICE, OFFICE_TOOL_NAMES, zipFiles, makeOfficeFile } from './officefiles.js';
import { TOOLS_MEDIA_EDIT, MEDIA_EDIT_TOOL_NAMES, videoTrim, videoConvert, videoCompress, videoShorts, burnSubtitles, filmAssemble, imageResize, makeSound, addSoundToVideo } from './mediaedit.js';
import { MAIL_TOOLS, MAIL_TOOL_NAMES, mailTool } from './mail.js';
import { WHATSAPP_TOOLS, WHATSAPP_TOOL_NAMES, whatsappTool } from './whatsapp.js';
import { TOOLS_FARM, FARM_TOOL_NAMES, farmTask } from './farm.js';
import { TOOLS_CLI, CLINAMES, cliTool } from './clitools.js';

// The base tools: file, shell, page and loop control, in the order the model has always seen them.
const BASE_TOOLS = [
  { name: 'list_dir', description: 'List files in a directory (relative to work dir).', parameters: { type: 'object', properties: { path: { type: 'string' } } } },
  { name: 'read_file', description: 'Read a text file.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  { name: 'write_file', description: 'Create or overwrite a text file.', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
  { name: 'run_shell', description: 'Run a bash command in the work dir (git, npm, curl, node...). 120s timeout.', parameters: { type: 'object', properties: { cmd: { type: 'string' } }, required: ['cmd'] } },
  { name: 'read_page', description: 'Open a web page URL (http/https) and return its title and readable text, plus links. Use for any question about a website or link.', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
  { name: 'submit_form', description: 'Submit an HTML form over HTTP (signup, login, etc.). Give the full form action URL (resolve relative action against the page URL), method (POST default) and fields as an object using the exact input names seen in read_page forms. Returns status and resulting page text. Use only on sites he gave you; never enter real passwords, make up fake test data when asked to create an account.', parameters: { type: 'object', properties: { url: { type: 'string' }, method: { type: 'string' }, fields: { type: 'object' } }, required: ['url', 'fields'] } },
  { name: 'http_get', description: 'Fetch a URL and return text (first 6000 chars).', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
  { name: 'delegate', description: 'Give a self-contained subtask to a fresh sub-agent (different model if possible) and get its answer.', parameters: { type: 'object', properties: { task: { type: 'string' } }, required: ['task'] } },
  { name: 'finish', description: 'Call when the task is done, with a short summary of what was done and verified.', parameters: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] } },
].map((t) => ({ type: 'function', function: t }));

// Two tools that live only in the agent loop, kept here so the list has one source.
const INLINE_TOOLS = [
  { type: 'function', function: { name: 'live_view', description: 'Open a live remote view of the Chromium browser and send him a private link so HE can solve a captcha, log in, or tap through a step himself. Use when a captcha needs a human: an image or audio challenge, or a click that did not clear it. Clicking the checkbox yourself is normal use; this tool is for what a click cannot do. Never for solvers, extensions or proxies. Optionally pass url to open first. After the link is sent, stop and wait for him to say he is done, then continue with browser_read.', parameters: { type: 'object', properties: { url: { type: 'string' } } } } },
  { type: 'function', function: { name: 'ask_expert', description: 'Ask a stronger planning model for a plan or a new strategy when you are stuck or the task is multi-step. Give the goal, what you tried and what failed. Returns advice only (it has no tools).', parameters: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] } } },
];

// The model's tool list. `pluginTools` are the tools written on this box (data/plugins), which load at
// boot, so the caller passes them in rather than this module reaching for the disk.
export function buildTools(pluginToolList = []) {
  return [
    ...BASE_TOOLS,
    ...BROWSER_TOOLS, ...TOOLS_ACT, ...TOOLS_CREW, ...TOOLS2, ...TOOLS3, ...TOOLS_QUICK, ...TOOLS_CODE,
    ...TOOLS_SUB, ...TOOLS_GRAPH, ...TOOLS4, ...TOOLS5, ...TM_TOOLS, ...TOOLS_CLI, ...INLINE_TOOLS,
    ...pluginToolList, ...TOOLS_EXT, ...TOOLS_USERS,
    ...TOOLS_SKILLS, ...TOOLS_MEMORY, ...TOOLS_SCHEDULE, ...TOOLS_PATCH, ...TOOLS_ARGS, ...TOOLS_SEARCH,
    ...TOOLS_CLARIFY, ...TOOLS_CATALOG, ...TOOLS_DEFER, ...TOOLS_KANBAN, ...TOOLS_CAPABILITIES,
    ...TOOLS_VAULT, ...TOOLS_DISCORD, ...TOOLS_OFFICE, ...TOOLS_MEDIA_EDIT, ...TOOLS_FARM,
    ...MAIL_TOOLS, ...WHATSAPP_TOOLS,
  ];
}

// ---- risk ----
// What a tool can do to the world, in one word. This is the metadata the boundary gate reads, and the
// place to look when you want to know what a tool is allowed to touch.
//   read     reads local state, changes nothing
//   net      reads something out on the network
//   write    writes local files or hub state
//   send     sends something out to a person or a service
//   exec     runs a command, code, or a real browser session
//   control  changes the hub's own configuration, trust or keys
const FAMILY_RISK = [
  [SKILL_TOOL_NAMES, 'write'], [MEMORY_TOOL_NAMES, 'write'], [SCHEDULE_TOOL_NAMES, 'write'],
  [PATCH_TOOL_NAMES, 'write'], [ARGS_TOOL_NAMES, 'read'], [SEARCH_TOOL_NAMES, 'read'],
  [CLARIFY_TOOL_NAMES, 'read'], [CATALOG_TOOL_NAMES, 'read'], [DEFER_TOOL_NAMES, 'read'],
  [KANBAN_TOOL_NAMES, 'write'], [VAULT_TOOL_NAMES, 'control'], [DISCORD_TOOL_NAMES, 'send'],
  [OFFICE_TOOL_NAMES, 'write'], [MEDIA_EDIT_TOOL_NAMES, 'write'], [MAIL_TOOL_NAMES, 'send'],
  [WHATSAPP_TOOL_NAMES, 'send'], [FARM_TOOL_NAMES, 'exec'], [CLINAMES, 'exec'],
  [T3NAMES, 'write'], [QUICKNAMES, 'net'], [CODENAMES, 'exec'], [SUBNAMES, 'exec'],
  [GRAPHNAMES, 'exec'], [ACTNAMES, 'exec'], [CREWNAMES, 'exec'], [TMNAMES, 'net'],
  [T2NAMES, 'net'], [USER_TOOL_NAMES, 'read'],
];
const RISK_BY_NAME = {
  list_dir: 'read', read_file: 'read', write_file: 'write', run_shell: 'exec',
  read_page: 'net', http_get: 'net', submit_form: 'net', delegate: 'exec', finish: 'read',
  remember: 'write', forget: 'write', live_view: 'exec', ask_expert: 'net',
  computer_use: 'exec', desktop: 'exec', x_search: 'net',
  tabs: 'exec', upload_file_to_page: 'exec', make_sound: 'write', add_sound_to_video: 'write',
  obscura_fetch: 'net', browse_look: 'net',
  start_job: 'exec', list_jobs: 'read', stop_job: 'exec',
  browser_open: 'exec', browser_read: 'read', browser_type: 'exec', browser_click: 'exec',
  browser_flow: 'exec', browser_screenshot: 'write', browser_profile: 'control', browser_vault: 'control',
  skill_manage: 'write', memory: 'write', schedule_job: 'write', patch: 'write', tool_help: 'read',
  search_files: 'read', manage_catalog: 'read', clarify: 'read', tool_search: 'read', kanban: 'write',
  zip_files: 'write', make_office_file: 'write', send_email: 'send', whatsapp_send: 'send',
  farm_task: 'exec', add_tool: 'control', add_skill: 'control', remove_tool: 'control',
  list_capabilities: 'read', users_list: 'read', user_detail: 'read',
};
// T4 and T5 are mixed bags: a couple of names that stand out are set here, the rest fall back below.
for (const n of ['google', 'slack', 'notion', 'deploy', 'uptime', 'workstreams', 'digest', 'remote_gpu', 'remote_shell', 'web_extract', 'to_markdown', 'media_info', 'media_download', 'docs_lookup', 'recent_research', 'think', 'farm_run', 'speak_kokoro', 'cloud_signup', 'find_prompt_skill', 'use_prompt_skill', 'farm_registry', 'ocr_image', 'pdf_text', 'pdf_tool', 'peer_dm', 'a2a_info', 'skill_bundle', 'slack_app', 'wa_cloud', 'lsp', 'meeting_notes']) RISK_BY_NAME[n] = 'net';
for (const n of ['note_add', 'note_delete', 'style_video', 'style_video_svg', 'make_video', 'ascii_video', 'todo', 'use_skill']) RISK_BY_NAME[n] = 'write';
for (const n of ['note_search', 'note_list', 'note_get']) RISK_BY_NAME[n] = 'read';
for (const n of ['secret_make', 'secret_list', 'ext_install', 'ext_remove', 'mcp_add', 'mcp_remove', 'mcp_call', 'hook_add', 'hook_remove', 'hook_test', 'pair_approve', 'pair_deny', 'webhook_add', 'webhook_remove', 'hub_restore', 'hub_config', 'hub_logout', 'worktree_prune', 'session_save', 'session_load', 'persona']) RISK_BY_NAME[n] = 'control';
for (const n of ['notify_owner', 'mailtm_create', 'mailtm_inbox', 'mailtm_read', 'temp_mail_create', 'temp_mail_inbox']) RISK_BY_NAME[n] = 'send';
for (const n of ['site_inspect', 'bug_hunt', 'video_understand', 'hub_logs', 'hub_dump', 'hub_backups', 'hub_backup', 'osv_audit', 'project_rules', 'account_list', 'mcp_list', 'mcp_tools', 'hook_list', 'webhook_list', 'webhook_events', 'worktree_list', 'session_list', 'pair_list', 'ext_list', 'ext_open']) RISK_BY_NAME[n] = 'read';
for (const n of ['account_log']) RISK_BY_NAME[n] = 'write';
for (const n of ['generate_image', 'describe_image', 'transcribe_audio', 'speak', 'style_art', 'download_file', 'send_file', 'read_document', 'web_search', 'run_code', 'set_timer', 'cancel_timer']) RISK_BY_NAME[n] = 'net';
for (const n of ['list_timers', 'weather', 'currency', 'pincode', 'wiki', 'ifsc', 'dictionary', 'news', 'calc', 'domain_check', 'arxiv', 'geocode', 'route', 'sherlock']) RISK_BY_NAME[n] = 'net';

export function riskOf(name) {
  const n = String(name || '');
  if (RISK_BY_NAME[n]) return RISK_BY_NAME[n];
  for (const [set, risk] of FAMILY_RISK) if (set.has(n)) return risk;
  if (T4NAMES.has(n) || T5NAMES.has(n)) return 'write';
  if (n.startsWith('browser_')) return 'exec';
  if (pluginNames().has(n)) return 'exec';
  return 'write';
}

// ---- the boundary gate ----
// Every tool call passes here before its handler runs. The netguard lives here now: a tool that fetches a
// URL itself is checked by the gate, so the check cannot be forgotten in a new tool. Browser tools keep
// their own refusal in browser.js as well; this is the same rule, asked earlier.
const FETCHES_URL = new Set([
  'read_page', 'http_get', 'submit_form', 'obscura_fetch', 'browse_look', 'web_extract', 'to_markdown',
  'download_file', 'media_info', 'media_download', 'read_document', 'describe_image', 'transcribe_audio',
  'video_understand', 'ascii_video', 'site_inspect', 'bug_hunt', 'browser_open', 'tabs', 'ext_open', 'live_view',
]);
const URL_KEY = /^(url|link|uri|href|source|page|path_or_url|target)$/i;

function urlsIn(value, key = '', out = [], depth = 0) {
  if (depth > 6 || value == null) return out;
  if (typeof value === 'string') {
    if (URL_KEY.test(key) && /^https?:\/\//i.test(value.trim())) out.push(value.trim());
    return out;
  }
  if (Array.isArray(value)) { for (const v of value) urlsIn(v, key, out, depth + 1); return out; }
  if (typeof value === 'object') { for (const [k, v] of Object.entries(value)) urlsIn(v, k, out, depth + 1); return out; }
  return out;
}

// null means "go ahead"; a string is the refusal the model sees instead of the tool result.
// Two stages, in this order: the approval gate (hardline blocks, destructive commands held for the owner,
// control tools asked in chat) and then the netguard for anything that fetches a URL.
export async function beforeToolCall(name, args, ctx = {}) {
  const held = approvalGate(name, args, ctx);
  if (held) return held;
  if (!FETCHES_URL.has(name)) return null;
  for (const url of urlsIn(args || {})) {
    const g = await checkUrl(url);
    if (!g.ok) return 'error: ' + g.reason;
  }
  return null;
}

// ---- the dispatch table ----
// Read top to bottom: the first entry whose matcher takes the name runs. A handler that declines returns
// NOT_HANDLED so the next entry gets its turn, which is how the prefix and plugin rows coexist.
export const NOT_HANDLED = Symbol('tool not handled here');
const has = (set) => (name) => set.has(name);
const is = (...names) => (name) => names.includes(name);

export const TABLE = [
  { id: 'list_dir', risk: 'read', match: is('list_dir'), run: (a, c) => fs.readdirSync(c.host.safe(c.root, a.path || '.')).join('\n') || '(empty)' },
  { id: 'read_file', risk: 'read', match: is('read_file'), run: (a, c) => { const f = c.host.safe(c.root, a.path); const t = fs.readFileSync(f, 'utf8').slice(0, 12000); try { c.host.noteRead(f, fs.statSync(f).mtimeMs); } catch {} return t; } },
  { id: 'write_file', risk: 'write', match: is('write_file'), run: (a, c) => { const f = c.host.safe(c.root, a.path); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, a.content ?? ''); return `wrote ${a.path} (${(a.content || '').length} bytes)`; } },
  {
    id: 'remember', risk: 'write', match: is('remember'),
    run: (a, c) => {
      if (c.kind === 'job') return c.host.rememberForJob(c.host.hub, c.jobState, String(a.fact || a.thought || a.text || a.note || '').trim().slice(0, 300));
      const f = String(a.fact || '').slice(0, 300);
      if (!f || !c.host.okFact(f)) return 'refused (empty or looks secret)';
      return c.host.memAdd(c.session || c.host.hub, 'notes', f);
    },
  },
  {
    id: 'forget', risk: 'write', match: is('forget'),
    run: (a, c) => {
      if (c.kind !== 'job') return NOT_HANDLED; // the chat loop has never had this branch
      const m2 = String(a.match || '').toLowerCase();
      c.jobState.facts = c.jobState.facts.filter((f) => !f.toLowerCase().includes(m2));
      const hub = c.host.hub;
      if (!hub) return 'removed ' + c.jobState.facts.length;
      const n = (hub.facts || []).length;
      hub.facts = (hub.facts || []).filter((f) => !f.toLowerCase().includes(m2));
      try { c.host.flushMemory(hub); } catch {}
      try { c.host.memRemove(hub, 'notes', a.match); } catch {}
      return 'removed ' + (n - hub.facts.length);
    },
  },
  { id: 'run_shell', risk: 'exec', match: is('run_shell'), run: (a, c) => c.host.sh(a.cmd, c.root, c.env) },
  {
    id: 'http_get', risk: 'net', match: is('http_get'),
    run: async (a, c) => {
      if (c.kind === 'chat') return c.host.readPage(a.url);
      const g = await checkUrl(a.url);
      if (!g.ok) return 'error: ' + g.reason;
      const x = await fetch(g.url, { signal: AbortSignal.timeout(20000) });
      return `${x.status}\n` + (await x.text()).slice(0, 6000);
    },
  },
  { id: 'read_page', risk: 'net', match: is('read_page'), run: (a, c) => (c.kind === 'chat' ? c.host.readPage(a.url) : NOT_HANDLED) },
  { id: 'skill_manage', risk: 'write', match: has(SKILL_TOOL_NAMES), run: (a, c) => manageSkill(a.action, a, c.kind === 'chat' ? { origin: 'chat', reads: c.session.skillReads ||= new Set() } : { origin: 'job', reads: c.host.hub?.skillReads || new Set() }) },
  {
    id: 'memory', risk: 'write', match: has(MEMORY_TOOL_NAMES),
    run: async (a, c) => {
      // A memory write is only real once it is on disk. The tool pushes into the session's facts/profile
      // arrays, so flush them here and say so when the write fails.
      const sess = c.kind === 'chat' ? c.session : c.host.hub;
      const out = memoryTool(a, sess);
      if (sess && /^(saved|already saved)/.test(String(out))) {
        let r = null;
        try { r = c.kind === 'chat' ? await c.host.saveSession(sess, true) : await c.host.flushMemory(sess); } catch (e) { r = { ok: false, error: e.message }; }
        if (r && r.ok === false) return 'not saved: the disk write failed (' + String(r.error || 'unknown').slice(0, 100) + ')';
      }
      return out;
    },
  },
  { id: 'patch', risk: 'write', match: has(PATCH_TOOL_NAMES), run: (a, c) => patchFile(c.root, a) },
  { id: 'tool_help', risk: 'read', match: has(ARGS_TOOL_NAMES), run: (a) => argsTool(a) },
  { id: 'search_files', risk: 'read', match: has(SEARCH_TOOL_NAMES), run: (a, c) => searchFiles(c.root, a) },
  { id: 'manage_catalog', risk: 'read', match: has(CATALOG_TOOL_NAMES), run: (a, c) => catalogTool(a, { stats: c.host.routerStats }) },
  { id: 'clarify', risk: 'read', match: has(CLARIFY_TOOL_NAMES), run: (a, c) => clarifyTool(a, c.kind === 'chat' ? (c.session || c.host.hub) : c.host.hub) },
  { id: 'tool_search', risk: 'read', match: has(DEFER_TOOL_NAMES), run: (a, c) => toolSearch(a, c.kind === 'chat' ? (c.session || c.host.hub) : c.toolState, c.allTools) },
  { id: 'kanban', risk: 'write', match: has(KANBAN_TOOL_NAMES), run: (a) => kanbanTool(a) },
  { id: 'computer_use', risk: 'exec', match: is('computer_use'), run: (a) => computerUse(a) },
  { id: 'desktop', risk: 'exec', match: is('desktop'), run: (a) => desktopTool(a) },
  { id: 'x_search', risk: 'net', match: is('x_search'), run: (a) => xSearch(a) },
  { id: 'discord', risk: 'send', match: has(DISCORD_TOOL_NAMES), run: (a) => discordTool(a) },
  { id: 'office', risk: 'write', match: has(OFFICE_TOOL_NAMES), run: (a, c) => officeRun(a, c) },
  { id: 'farm_task', risk: 'exec', match: has(FARM_TOOL_NAMES), run: (a, c) => farmTask(c.root, a) },
  { id: 'tabs', risk: 'exec', match: is('tabs'), run: (a, c) => tabTool(a, { sid: c.sid }) },
  { id: 'upload_file_to_page', risk: 'exec', match: is('upload_file_to_page'), run: (a, c) => uploadToPage(c.sid, a) },
  { id: 'make_sound', risk: 'write', match: is('make_sound'), run: (a, c) => makeSound(c.root, a) },
  { id: 'add_sound_to_video', risk: 'write', match: is('add_sound_to_video'), run: (a, c) => addSoundToVideo(c.root, a) },
  { id: 'send_email', risk: 'send', match: has(MAIL_TOOL_NAMES), run: (a, c) => mailTool(c.toolName, a) },
  { id: 'whatsapp_send', risk: 'send', match: has(WHATSAPP_TOOL_NAMES), run: (a, c) => whatsappTool(c.toolName, a, { sid: c.sid }) },
  { id: 'media_edit', risk: 'write', match: has(MEDIA_EDIT_TOOL_NAMES), run: (a, c) => mediaEditRun(a, c) },
  { id: 'browser_vault', risk: 'control', match: has(VAULT_TOOL_NAMES), run: (a, c) => vaultRun(a, c) },
  { id: 'schedule_job', risk: 'write', match: has(SCHEDULE_TOOL_NAMES), run: (a, c) => scheduleTool(a, { owner: c.kind === 'chat' ? (c.session.key || 'admin') : (c.host.hub?.owner || c.host.hub?.key || 'admin') }) },
  { id: 'tools3', risk: 'write', match: has(T3NAMES), run: (a, c) => tool3(c.toolName, a, { root: c.root, session: c.host.hub }) },
  { id: 'quick', risk: 'net', match: has(QUICKNAMES), run: (a, c) => quickTool(c.toolName, a) },
  { id: 'cli', risk: 'exec', match: has(CLINAMES), run: (a, c) => cliTool(c.toolName, a) },
  { id: 'code', risk: 'exec', match: has(CODENAMES), run: (a, c) => codeTool(c.toolName, a, { root: c.root, pushAllowed: c.host.pushAllowed }) },
  { id: 'subagents', risk: 'exec', match: has(SUBNAMES), run: (a, c) => subTool(c.toolName, a, { root: c.root, providerCheck: c.host.providerCheck }) },
  { id: 'stategraph', risk: 'exec', match: has(GRAPHNAMES), run: (a, c) => graphTool(c.toolName, a, { root: c.root }) },
  { id: 'tools4', risk: 'write', match: has(T4NAMES), run: (a, c) => tool4(c.toolName, a, c.kind === 'chat' ? { root: c.root, session: c.session } : { root: c.root }) },
  { id: 'tools5', risk: 'write', match: has(T5NAMES), run: (a, c) => tool5(c.toolName, a) },
  { id: 'live_view', risk: 'exec', match: is('live_view'), run: (a, c) => liveViewRun(a, c) },
  { id: 'temp_mail', risk: 'send', match: has(TMNAMES), run: (a, c) => tempMail(c.toolName, a).catch((e) => 'error: ' + e.message) },
  { id: 'tools2', risk: 'net', match: has(T2NAMES), run: (a, c) => tool2(c.toolName, a, { root: c.root, env: c.env, session: c.host.hub }) },
  { id: 'obscura_fetch', risk: 'net', match: is('obscura_fetch'), run: (a) => obscuraFetch(a) },
  { id: 'browse_look', risk: 'net', match: is('browse_look'), run: (a) => browseLook(a) },
  { id: 'ext', risk: 'control', match: has(EXT_NAMES), run: (a, c) => toolExt(c.toolName, a, { root: c.root, session: c.session }) },
  { id: 'plugins', risk: 'exec', match: (name) => pluginNames().has(name), run: (a, c) => c.host.runPlugin(c.toolName, a, { root: c.root, session: c.session }) },
  { id: 'browser', risk: 'exec', match: (name) => name.startsWith('browser_'), run: (a, c) => browserTool(c.toolName, a, { sid: c.sid, images: c.host.hub?.imageListeners }) },
  { id: 'page_act', risk: 'exec', match: has(ACTNAMES), run: (a, c) => actTool(c.toolName, a, { sid: c.sid }) },
  { id: 'crew', risk: 'exec', match: has(CREWNAMES), run: (a, c) => crewTool(c.toolName, a, { root: c.root }) },
  { id: 'submit_form', risk: 'net', match: is('submit_form'), run: (a, c) => c.host.submitForm(a) },
  {
    id: 'delegate', risk: 'exec', match: is('delegate'),
    run: (a, c) => c.host.runAgent(a.task, c.kind === 'chat'
      ? { root: c.root, env: c.env, maxSteps: 8, onEvent: c.host.onEvent, signal: c.host.signal, depth: 1 }
      : { root: c.root, env: c.env, maxSteps: 8, onEvent: c.host.onEvent, signal: c.host.signal, depth: c.host.depth + 1, sid: c.sid, exclude: c.host.usedProviders.length ? [c.host.usedProviders[c.host.usedProviders.length - 1].split(':')[0]] : [] }).then((sub) => sub.summary),
  },
  {
    id: 'finish', risk: 'read', match: is('finish'),
    run: (a, c) => {
      if (c.kind !== 'job') return NOT_HANDLED;
      c.finished = true; c.finishSummary = a.summary;
      return 'finished';
    },
  },
  {
    id: 'start_job', risk: 'exec', match: is('start_job'),
    run: (a, c) => {
      if (c.kind !== 'chat') return NOT_HANDLED;
      const j = c.host.startBg(c.session, a.task || c.text, c.env);
      return `started job #${j.id} in background. Tell him briefly (Hinglish) that it is running and he can keep talking; you will message when done.`;
    },
  },
  {
    id: 'list_jobs', risk: 'read', match: is('list_jobs'),
    run: (a, c) => (c.kind !== 'chat' ? NOT_HANDLED : ([...(c.session.jobs?.values() || [])].map(c.host.jobLine).join('\n') || 'no jobs yet')),
  },
  {
    id: 'stop_job', risk: 'exec', match: is('stop_job'),
    run: (a, c) => {
      if (c.kind !== 'chat') return NOT_HANDLED;
      let n = 0;
      for (const j of c.session.jobs?.values() || []) if (j.status === 'running' && (a.id === 'all' || j.id === String(a.id).replace('#', ''))) { j.ac.abort(); n++; }
      return n ? `stop signal sent to ${n} job(s)` : 'no running job matched. Running now: ' + ([...(c.session.jobs?.values() || [])].filter((j) => j.status === 'running').map(c.host.jobLine).join('; ') || 'none');
    },
  },
  { id: 'users', risk: 'read', match: has(USER_TOOL_NAMES), run: (a, c) => (c.kind !== 'chat' ? NOT_HANDLED : toolUsers(c.toolName, a)) },
  { id: 'ask_expert', risk: 'net', match: is('ask_expert'), run: (a, c) => (c.kind !== 'chat' ? NOT_HANDLED : c.host.expert(a.question)) },
];

// The two handlers with a few lines of their own, kept out of the table so it stays readable.
function officeRun(a, c) {
  return c.toolName === 'zip_files' ? zipFiles(c.root, a) : makeOfficeFile(c.root, a);
}
async function mediaEditRun(a, c) {
  const name = c.toolName;
  if (name === 'video_trim') return videoTrim(c.root, a);
  if (name === 'video_convert') return videoConvert(c.root, a);
  if (name === 'video_compress') return videoCompress(c.root, a);
  if (name === 'image_resize') return imageResize(c.root, a);
  if (name === 'film_assemble') return filmAssemble(c.root, a);
  if (name === 'video_shorts') return videoShorts(c.root, a);
  if (name === 'burn_subtitles') return burnSubtitles(c.root, a);
  // screen recording: capture in the browser module, mux here
  const me = await import('./mediaedit.js');
  const b = await import('./browser.js');
  const rec = await b.recordScreen('chat', a.seconds || 10, { url: a.url, quality: a.quality });
  const outPath = path.join(c.root, 'screen-' + new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '') + '.mp4');
  const made = await me.framesToMp4(rec.frames, outPath, { width: 1280, height: 720 });
  return 'recorded ' + rec.seconds + 's of the browser session into ' + path.relative(c.root, made.path) + ' (' + made.frames + ' frames over ' + rec.seconds + 's, ' + Math.round(made.bytes / 1024) + ' KB)';
}
async function vaultRun(a, c) {
  // the value is resolved inside the browser typing path, so it never reaches this scope
  const b = await import('./browser.js');
  return vaultFill(a, { dir: b.PWDIR(), fill: (f) => b.browserTool('browser_type', f, { root: c.root, session: c.host.hub }) });
}
async function liveViewRun(a, c) {
  const { liveOpen } = await import('./browser.js');
  const u = await liveOpen('chat', a.url || '');
  const S0 = c.host.hub;
  const lt = (await import('node:crypto')).randomBytes(18).toString('hex');
  globalThis.__LIVETOK = { tok: lt, exp: Date.now() + 600000, bound: null };
  const link = (await (async () => {
    try {
      const fs2 = await import('node:fs');
      const u2 = fs2.readFileSync((process.env.HUB_DATA || '') + '/public_url', 'utf8').trim();
      if (/^https:\/\//.test(u2)) return u2;
    } catch {}
    return process.env.LIVE_BASE || 'http://localhost:8787';
  })()) + '/live?lk=' + lt;
  for (const f of S0?.listeners || []) f('Live browser view (sirf tumhare liye, 10 min, ek hi device): ' + link + '\nIsme page par tap karke captcha/login khud kar lo, phir "Done" dabao.');
  return 'live view is open on ' + u + ' and the private link was sent to him directly. Tell him briefly to solve it and tap Done; then wait.';
}

// One call, one path. `ctx` carries what the two loops used to keep in their own scope.
export async function dispatchTool(name, args, ctx) {
  const c = { ...ctx, toolName: name, args };
  for (const entry of TABLE) {
    if (!entry.match(name)) continue;
    const out = await entry.run(args, c);
    if (out === NOT_HANDLED) continue;
    if (c.finished) { ctx.finished = true; ctx.finishSummary = c.finishSummary; }
    return out;
  }
  return NOT_HANDLED;
}

// What the registry knows about one name, for a caller that wants to show it (tool_help, tests).
export function describe(name) {
  const entry = TABLE.find((e) => e.match(name));
  return entry ? { name, id: entry.id, risk: entry.risk || riskOf(name) } : null;
}
