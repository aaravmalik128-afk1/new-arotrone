// Tool deferral: keep the request small, and let the model fetch the tool it actually needs.
//
// Arow now ships 89 tools. Every one of them was serialized into every request, which is a large
// fixed cost per model call and a longer list for the model to choose from. This keeps a core set
// always visible and defers the rest behind tool_search: the model asks for what it wants to do, the
// matching tool's schema is added from the next request on, and the tool itself was always callable
// because dispatch is by name. Adapted from an MIT-licensed agent design; the copyright and
// permission text is kept in THIRD-PARTY-NOTICES.md.

// Always visible: the tools a normal turn actually uses. Everything else is one tool_search away.
export const CORE = new Set([
  'read_file', 'write_file', 'patch', 'list_dir', 'search_files', 'run_shell', 'run_code', 'finish',
  'web_search', 'read_page', 'http_get', 'browse_look', 'site_inspect',
  'browser_open', 'browser_read', 'browser_click', 'browser_type', 'browser_flow', 'browser_screenshot', 'browser_profile', 'submit_form', 'live_view',
  'download_file', 'send_file', 'read_document',
  'use_skill', 'skill_manage', 'memory', 'remember', 'forget',
  'schedule_job', 'start_job', 'list_jobs', 'stop_job',
  'delegate', 'ask_expert', 'clarify', 'todo', 'tool_help', 'tool_search', 'manage_catalog', 'remote_shell', 'remote_gpu',
  'describe_image', 'generate_image', 'speak', 'transcribe_audio', 'video_understand',
  'add_tool', 'remove_tool', 'list_capabilities', 'project_rules', 'notify_owner', 'hub_config', 'hub_logout', 'osv_audit', 'persona', 'hub_logs', 'hub_backups',
  // a flow that uses a browser or a media file needs these from the first step: a tool the model
  // cannot see is not a capability
  'tabs', 'upload_file_to_page', 'video_trim', 'make_video', 'media_download', 'ascii_video',
  // the answer tools and the code loop are used from the first step of the turn that needs them
  'weather', 'currency', 'pincode', 'wiki', 'ifsc', 'dictionary', 'news', 'calc', 'domain_check', 'sherlock',
  'code_run', 'code_events', 'git_status', 'git_diff', 'git_commit',
  'agent_spawn', 'agent_result', 'agent_say', 'agent_list', 'peer_dm', 'a2a_info', 'skill_bundle', 'slack_app', 'wa_cloud', 'lsp', 'meeting_notes', 'google', 'uptime', 'digest', 'deploy', 'notion', 'workstreams',
  'graph_run', 'graph_resume', 'graph_status',
  // observe -> act -> extract is one flow from the first step of a browser task
  'page_observe', 'page_act', 'page_extract',
  'crew_define', 'crew_run', 'crew_status',
]);

const MAX_UNLOCKED = 30;

export const deferEnabled = () => String(process.env.HUB_DEFER_TOOLS ?? '1') !== '0';

// The tool list for one request: core, plus whatever this session has unlocked, plus nothing else.
export function activeTools(all = [], session = null) {
  if (!deferEnabled()) return all;
  const unlocked = session?.toolsUnlocked;
  return all.filter((t) => CORE.has(t.function.name) || (unlocked && unlocked.has(t.function.name)));
}

// One compact line naming the deferred tools, for the system prompt: the model has to know they
// exist before it can ask tool_search for their schemas.
export function deferredIndex(all = []) {
  const names = all.map((t) => t.function.name).filter((n) => !CORE.has(n));
  return names.length ? `\n\nMORE TOOLS you can load: ${names.join(', ')}. To use one, call tool_search with what you want to do and its schema is attached from the next step; the tool itself is always callable by name.` : '';
}

// A tool the model cannot see is a missing tool, and waiting for it to call tool_search is not enough:
// asked to run hub_dump it answered that no such tool existed. So the turn's own words unlock what they
// name: an exact tool name, its spaced form ("hub dump"), or a distinctive word of its name ("arxiv").
// Bounded to a handful per turn so the request cannot grow without limit.
export function unlockForText(session, text, all = [], max = 4) {
  if (!session) return [];
  const t = ' ' + String(text || '').toLowerCase().replace(/[^a-z0-9_]+/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
  if (t.trim().length < 3) return [];
  const pool = deferredTools(all, session);
  const scored = [];
  for (const tool of pool) {
    const name = tool.function.name;
    const spaced = name.replace(/_/g, ' ');
    let score = 0;
    if (t.includes(' ' + name + ' ')) score += 100;
    if (t.includes(' ' + spaced + ' ')) score += 60;
    const toks = name.split('_').filter((w) => w.length >= 4 && !STOP.has(w));
    for (const w of toks) if (t.includes(' ' + w + ' ')) score += 8;
    if (score > 0) scored.push({ name, score });
  }
  scored.sort((a, b) => b.score - a.score);
  const pick = scored.slice(0, max).map((x) => x.name);
  if (pick.length) unlock(session, pick);
  return pick;
}

// Same scoring as unlockForText, but over every tool, visible ones included. The point is naming the tool
// in the turn's prompt even when its schema was already loaded: a loaded schema is not the same as the
// model noticing it, and a thread that once refused keeps refusing.
export function matchAnyTool(text, all = [], max = 5) {
  const t = ' ' + String(text || '').toLowerCase().replace(/[^a-z0-9_]+/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
  if (t.trim().length < 3) return [];
  const scored = [];
  for (const tool of all) {
    const name = tool?.function?.name;
    if (!name) continue;
    let score = 0;
    if (t.includes(' ' + name + ' ')) score += 100;
    if (t.includes(' ' + name.replace(/_/g, ' ') + ' ')) score += 60;
    for (const w of name.split('_').filter((x) => x.length >= 4 && !STOP.has(x))) if (t.includes(' ' + w + ' ')) score += 8;
    if (score > 0) scored.push({ name, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, max).map((x) => x.name);
}

export const BROWSER_SIDE = ['tabs', 'upload_file_to_page', 'computer_use'];
// A live browser session makes the browser-side tools visible without a tool_search.
export function unlockBrowserSide(session) {
  if (!session) return;
  session.toolsUnlocked = session.toolsUnlocked instanceof Set ? session.toolsUnlocked : new Set();
  for (const n of BROWSER_SIDE) session.toolsUnlocked.add(n);
}

export const deferredTools = (all = [], session = null) => {
  const active = new Set(activeTools(all, session).map((t) => t.function.name));
  return all.filter((t) => !active.has(t.function.name));
};

function unlock(session, names) {
  if (!session) return;
  session.toolsUnlocked = session.toolsUnlocked instanceof Set ? session.toolsUnlocked : new Set();
  for (const n of names) {
    if (session.toolsUnlocked.has(n)) { session.toolsUnlocked.delete(n); continue; } // refresh recency
  }
  for (const n of names) session.toolsUnlocked.add(n);
  // bounded: drop the oldest unlocks so the request cannot grow without limit
  while (session.toolsUnlocked.size > MAX_UNLOCKED) {
    const first = session.toolsUnlocked.values().next().value;
    session.toolsUnlocked.delete(first);
  }
}

const STOP = new Set(['the', 'and', 'for', 'with', 'you', 'your', 'that', 'this', 'what', 'want', 'need', 'make', 'get', 'into', 'from', 'not', 'can', 'will', 'use', 'how', 'all', 'any', 'out', 'one', 'two', 'his', 'her', 'its', 'are', 'was', 'were', 'has', 'have', 'had', 'but', 'also', 'then', 'than', 'them', 'they', 'she', 'him', 'our', 'about', 'some', 'there', 'here', 'when', 'which', 'who', 'why', 'does', 'did', 'doing', 'done', 'just', 'now', 'new']);
const words = (s) => String(s || '').toLowerCase().split(/[^a-z0-9_]+/).filter((w) => w.length > 2 && !STOP.has(w));

// tool_search: find the tool that does what the model wants, and make it available from the next
// request on. Scores by name and description overlap, so "send an email" finds a mail tool even when
// the words are not in its name.
export function toolSearch(args = {}, session = null, all = []) {
  const query = String(args.query || args.q || args.need || '').trim();
  if (!query) {
    const d = deferredTools(all, session);
    return 'deferred tools (' + d.length + '): ' + d.map((t) => t.function.name).join(', ') + '\nAsk with a phrase like "send email" or name one to add it.';
  }
  const qw = words(query);
  const pool = deferredTools(all, session);
  const scored = pool.map((t) => {
    const name = t.function.name;
    const desc = String(t.function.description || '');
    let score = 0;
    if (name === query) score += 100;
    if (name.includes(query.toLowerCase().replace(/\s+/g, '_'))) score += 40;
    const nw = new Set([...words(name), ...words(desc)]);
    for (const w of qw) if (nw.has(w)) score += 6;
    if (words(desc).slice(0, 12).join(' ').includes(qw.join(' '))) score += 10;
    return { t, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, Number(args.limit) || 4);
  if (!scored.length) {
    const names = pool.slice(0, 40).map((t) => t.function.name).join(', ');
    // A miss here is the one moment Arow knows for certain that it has no tool for the job, so the
    // catalogue is named right where the model is looking, instead of hoping a system-prompt line wins
    // against a persona that wants short replies. This is the trigger for /skill.
    return 'no tool matched "' + query + '". Some deferred tools: ' + names
      + '\nYou can also write a new tool with add_tool.'
      + '\nNO TOOL FOR THIS: tell the owner in one line that /skill <query> se public skills catalogue dekh sakta hai (naam, repo, licence, last update) aur /skill get <n> se SKILL.md reference ke roop me aata hai - koi script nahi chalta.';
  }
  unlock(session, scored.map((x) => x.t.function.name));
  return scored.map((x) => '- ' + x.t.function.name + ': ' + String(x.t.function.description || '').slice(0, 140)).join('\n')
    + '\nAdded for your next step. Call it now with its real arguments (tool_help <name> shows them).';
}

export const TOOLS_DEFER = [
  {
    type: 'function',
    function: {
      name: 'tool_search',
      description: 'Find a tool you do not see in your list. Describe what you want to do ("send an email", "make a video", "install an extension") or name the tool; the matching tool is added for your next step. With no query it lists the tools not currently loaded.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'What you want to do, in a few words' },
          limit: { type: 'integer', description: 'How many tools to add, default 4' },
        },
        required: [],
      },
    },
  },
];
export const DEFER_TOOL_NAMES = new Set(['tool_search']);
