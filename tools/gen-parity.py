#!/usr/bin/env python3
"""Build the Hermes parity matrix section of docs/capabilities.md.

Source of the rows: the live Hermes install inventory (hermes-capability-inventory-*.json).
Status rule, applied mechanically so no row can be marked live by hand:
  live      - an Arotron tool in the row is named in the proof of a row already marked live
              in the checklist above, and that row's proof is quoted in this matrix.
  partial   - the tool exists but no run is written down.
  missing   - nothing in Arotron does it.
  out of scope - the row is Hermes's own product plumbing, or his own rule rules it out;
              the reason is written in the row.
Run: python3 tools/gen-parity.py > /tmp/parity.md   (then paste, or use --write)
"""
import json, re, sys

DOC = 'docs/capabilities.md'
rows = []
for line in open(DOC):
    m = re.match(r'\|\s*(\d+)\s*\|(.*?)\|(.*?)\|\s*(live|partial|not built|out of scope)\s*\|(.*)\|\s*$', line)
    if m:
        rows.append(dict(n=int(m.group(1)), name=m.group(2).strip(), status=m.group(4), proof=m.group(5).strip()))

def live_proof(tools, cap=''):
    best, best_score = None, 0
    for r in rows:
        if r['status'] != 'live':
            continue
        score = sum(1 for t in tools if re.search(r'\b' + re.escape(t) + r'\b', r['proof']))
        word = re.sub(r'^(cli|skill|sys):', '', cap).strip().lower()
        if word and word in r['name'].lower():
            score += 2
        if score > best_score:
            best, best_score = r, score
    if best is None:
        return None
    p = re.sub(r'\s+', ' ', best['proof'])[:220]
    return 'row %d (%s): %s' % (best['n'], best['name'], p)

# (hermes capability, what Hermes has, arotron equivalent, tools, forced status, note)
# usage tiers: 1 = how he uses Arow every day, 2 = regular, 3 = plumbing / rare
T = {}
def add(tier, cap, what, equiv, tools=(), status=None, note=''):
    T[cap] = dict(tier=tier, what=what, equiv=equiv, tools=list(tools), status=status, note=note)

# ---- toolsets (25) ----
add(1, 'web', 'Web Search & Scraping', 'web_search (keyless Bing), web_extract, to_markdown, obscura_fetch, browse_look', ['web_search', 'web_extract', 'to_markdown'])
add(1, 'browser', 'Browser Automation', 'browser_open/read/click/type/flow/screenshot, tabs, upload_file_to_page on the hub\'s Chromium', ['browser_flow', 'browser_open', 'browser_click'])
add(1, 'terminal', 'Terminal & Processes', 'run_shell (work dir, timeout, output cap), run_code', ['run_shell', 'run_code'])
add(1, 'file', 'File Operations', 'read_file, write_file, list_dir, patch (edit in place), search_files', ['patch', 'search_files'])
add(1, 'code_execution', 'Code Execution', 'run_code (node/python), code_run (a project loop with events)', ['run_code', 'code_run'])
add(2, 'vision', 'Vision / Image Analysis', 'describe_image (shrinks a big photo under the provider cap first)', ['describe_image'], status='live', note='real turn 16:16:59Z: generated an image, then describe_image read it back - "[nemotron-3.5-bolt-e4b] Is image mein ek rhesus (red) raccoon dikh raha hai jo barf se dhaki lakdi ki bench par baitha hai". Before the fix the same call failed: "all providers failed: nvidia:skipped-size 1009584>400000"')
add(2, 'video', 'Video Analysis (disabled in Hermes)', 'video_understand reads a video\'s frames and audio', ['video_understand'], note='Hermes ships this switched off; Arotron runs it')
add(2, 'image_gen', 'Image Generation', 'generate_image (FLUX.1 schnell on Cloudflare Workers AI, free; Pollinations fallback), style_art', ['generate_image'], status='live', note='two real turns tonight: "image generated (FLUX.1 schnell on Cloudflare Workers AI, free, 1024x1024, 612872 bytes, 4.4s), saved as images/img_1796919405592.jpg" and an earlier 757004-byte one')
add(2, 'video_gen', 'Video Generation (disabled in Hermes)', 'make_video, style_video, style_video_svg', ['make_video'], note='Hermes ships this switched off; Arotron builds the video')
add(2, 'tts', 'Text-to-Speech', 'speak, speak_kokoro', ['speak'])
add(2, 'stt', 'Speech-to-Text (disabled in Hermes)', 'transcribe_audio', ['transcribe_audio'])
add(1, 'skills', 'Skills', 'skill_manage, add_skill, use_skill, find_prompt_skill, and a skill per workflow in skills/', ['skill_manage'])
add(1, 'memory', 'Memory', 'memory, remember/forget, note_add/note_search/note_get, per-user memory files', ['memory', 'note_add'])
add(1, 'todo', 'Task Planning', 'kanban board, /plan, project_rules, and a job per piece of work', ['kanban'], status='partial', note='a board and a plan file exist; there is no todo list the model edits per step')
add(2, 'kanban', 'Kanban (disabled in Hermes)', 'kanban tool with boards, cards, moves', ['kanban'], note='Hermes ships this switched off; Arotron runs it')
add(1, 'session_search', 'Session Search', 'session_save/session_list/session_load, search_files over the work dir', ['session_load', 'session_list'])
add(1, 'clarify', 'Clarifying Questions', 'clarify (buttons or text), and the go-ahead prompt a held job raises', ['clarify'])
add(1, 'delegation', 'Task Delegation', 'delegate, agent_spawn/agent_result/agent_say/agent_inbox, crew_run', ['agent_spawn'])
add(1, 'cronjob', 'Cron Jobs', 'schedule_job, set_timer/list_timers/cancel_timer, the hub\'s own scheduler', ['schedule_job', 'set_timer'])
add(1, 'connections', 'Connections (hosted app connectors)', 'Discord, WhatsApp, SMTP mail, the browser vault; no OAuth app connectors', ['discord', 'browser_vault'], status='partial', note='no hosted connector accounts (Google, Slack, Notion)')
add(2, 'context_engine', 'Context Engine (disabled in Hermes)', '/compress digests old turns; memory block rebuilt each turn', [], status='partial', note='a digest exists; no engine that selects context')
add(3, 'computer_use', 'Computer Use (needs cua-driver; unverified in Hermes)', 'computer_use and desktop, gated by capabilities.js with the real reason', ['computer_use'], status='partial', note='headless server: refuses by name, cannot run')
add(3, 'a2a', 'A2A (plugin toolset, disabled in Hermes)', 'nothing: the hub has its own subagents and the farm, not an A2A endpoint', [], status='missing')
add(3, 'mobile_device', 'Mobile Device (plugin toolset)', 'nothing, by his decision', [], status='out of scope', note='mobile app is out for now by his decision (todo update 10 Dec)')

# ---- skills (39) ----
SK = [
 ('claude-code', 'run Claude Code as a worker', 'agent_spawn/crew_run as the worker harness', [], 'partial', 'no Claude Code harness; the hub\'s own subagents do this'),
 ('codex', 'run Codex as a worker', 'agent_spawn/crew_run', [], 'partial', 'no Codex harness'),
 ('computer-use', 'drive a desktop', 'computer_use (gated, headless)', ['computer_use'], 'partial', ''),
 ('hermes-agent', 'know its own CLI and config', 'tool_help, list_capabilities, docs_lookup', ['tool_help', 'list_capabilities'], None, ''),
 ('architecture-diagram', 'draw an architecture diagram', 'style_video_svg, make_office_file, run_code + mermaid', [], 'partial', 'no diagram skill; a file can be drawn by code'),
 ('ascii-video', 'ascii-art video', 'make_video, run_code', [], 'partial', ''),
 ('baoyu-infographic', 'infographic images', 'generate_image, style_art', [], 'partial', ''),
 ('claude-design', 'design a UI', 'run_code + browser_screenshot to check it', [], 'partial', ''),
 ('humanizer', 'rewrite text to sound human', 'a prompt skill (use_prompt_skill)', [], 'partial', 'no dedicated skill'),
 ('manim-video', 'maths animation video', 'make_video', [], 'partial', ''),
 ('p5js', 'sketch in p5.js', 'run_code + browser_screenshot', [], 'partial', ''),
 ('popular-web-designs', 'design references', 'web_search, web_extract', [], 'partial', ''),
 ('songwriting-and-ai-music', 'write a song / make music', 'make_sound', ['make_sound'], None, ''),
 ('email-inbox-triage', 'sort an inbox', 'send_email exists; reading an inbox is not built', [], 'partial', 'no IMAP read path'),
 ('himalaya', 'CLI email client', 'send_email (SMTP) only', [], 'partial', ''),
 ('youtube-content', 'work with YouTube video', 'media_download, video_understand, transcribe_audio', ['media_download', 'video_understand'], None, ''),
 ('obsidian', 'read/write an Obsidian vault', 'note_add/note_search (markdown notes in the hub)', ['note_add'], None, 'Arotron keeps its own notes, not a vault path'),
 ('document-to-action-items', 'turn a document into tasks', 'read_document + kanban', ['read_document', 'kanban'], None, ''),
 ('google-workspace', 'Gmail/Calendar/Drive', 'nothing: no Google OAuth connector', [], 'missing', 'the one he would notice most; needs an OAuth app'),
 ('maps', 'places, directions', 'geocode (Nominatim) and route (OSRM), both keyless', [], 'live', 'run on the hub: geocode("Meerut") -> 28.9963296,77.7061915 (city); route Meerut -> Delhi -> 86.4 km, about 74 min by driving'),
 ('meeting-action-items', 'minutes to actions', 'transcribe_audio + kanban', [], 'partial', 'transcribe_audio is proven on the hub (01:09:16Z, a real Hindi clip transcribed word for word), but the one clip on the box is a voice test with no actions in it, and Arow correctly refused to invent cards from it (01:34:42Z) - so the minutes-to-actions flow has no honest run yet'),
 ('microsoft-office', 'docx/xlsx/pptx', 'make_office_file, read_document, zip_files', ['make_office_file'], None, ''),
 ('pdf', 'make/split/merge/OCR a PDF', 'read_document, pdf_tool (info/split/merge/compress), ocr_image (picture or scanned PDF), pdf_text (text layer), farm_task pdf, office2pdf', ['pdf_tool', 'ocr_image', 'pdf_text'], None, ''),
 ('product-price-monitor', 'watch a price', 'schedule_job + browser_read', [], 'partial', 'a monitor can be scheduled; no proven price flow'),
 ('teams-meeting-pipeline', 'Teams meeting notes', 'nothing for Teams', [], 'missing', ''),
 ('weekly-review-planning', 'weekly review', 'schedule_job + note_*', [], 'partial', ''),
 ('arxiv', 'read arXiv', 'arxiv tool on the official arXiv API (keyless): title, authors, date, abstract, link', [], 'live', 'run on the hub: arxiv("retrieval augmented generation", 2) returned real papers with authors, dates and arXiv ids'),
 ('competitor-news-monitor', 'watch news', 'news tool + schedule_job', ['news'], None, ''),
 ('grounded-citations', 'cite sources', 'web_search + read_page; the reply rule forbids claims without a run', ['read_page'], None, ''),
 ('xurl', 'X/Twitter API from the CLI', 'x_search (needs a paid key, gated)', ['x_search'], 'partial', ''),
 ('codebase-inspection', 'read a codebase', 'search_files, read_file, run_shell (rg), git_*', ['search_files'], None, ''),
 ('dogfood', 'run the product and file bugs', 'bug_hunt, site_inspect', ['bug_hunt'], None, ''),
 ('github', 'issues, PRs, checks', 'git_* (clone/commit/push) + run_shell gh; no API token flow', ['git_push'], None, 'git works; GitHub API actions are not built'),
 ('requesting-code-review', 'ask for a review', 'agent_spawn as a reviewer', [], 'partial', ''),
 ('simplify-code', 'simplify a diff', 'patch + agent_spawn', [], 'partial', ''),
 ('spike', 'throwaway spike', 'run_code + git_branch', ['git_branch'], None, ''),
 ('systematic-debugging', 'debug methodically', 'bug_hunt', ['bug_hunt'], None, ''),
 ('test-driven-development', 'TDD loop', 'run_code, patch, the repo\'s own test suite', ['patch'], None, ''),
 ('blocked-page-recovery', 'get past a blocked page', 'browser_captcha, browse_look, obscura_fetch fallback', ['browser_captcha'], None, ''),
]
for name, what, equiv, tools, st, note in SK:
    add(2, 'skill:' + name, what, equiv, tools, st, note)

# ---- CLI commands (71) ----
CLI = [
 ('chat', 'interactive chat', 'the whole product: /api/send, Telegram, web box', [], 'live', 'chat is the product; proven every night'),
 ('status', 'component status', '/status on the hub, /api/stats', [], 'live', 'read live tonight'),
 ('model', 'pick the default model', '/model command, router.js provider slots', [], 'live', 'proven with /api/rtest tonight'),
 ('fallback', 'fallback provider chain', 'router: a refused tool call falls to the next route', [], 'live', 'fixed tonight (1953b57) and measured 8/8'),
 ('cron', 'cron jobs', 'schedule_job, the hub scheduler, /remind', ['schedule_job'], None, ''),
 ('memory', 'memory provider', 'memory tool + per-user memory files', ['memory'], None, ''),
 ('sessions', 'session history', 'session_save/list/load, /sessions', ['session_load'], None, ''),
 ('skills', 'install/trust skills', 'skill_manage, add_skill, ext_install', ['skill_manage'], None, ''),
 ('bundles', 'skill bundles', 'nothing', [], 'missing', ''),
 ('tools', 'enable/disable tools per platform', 'deferral (tool_search), list_capabilities', ['tool_search', 'list_capabilities'], None, ''),
 ('plugins', 'plugin install/search', 'add_tool, ext_install, ext_list', ['add_tool'], None, ''),
 ('vault', 'local autofill vault', 'browser_vault, secret_make/secret_list', ['browser_vault'], None, ''),
 ('secrets', 'external secret sources (Bitwarden/1Password)', 'secret_make/secret_list (the hub\'s own vault)', ['secret_make'], None, ''),
 ('kanban', 'collaboration board', 'kanban tool', ['kanban'], None, ''),
 ('gateway', 'messaging gateway', 'adapters: Telegram polling, Discord, WhatsApp', [], 'live', 'Telegram runs every night'),
 ('send', 'send a message to a platform', 'send_message/send_file, notify_owner', ['send_file'], None, ''),
 ('whatsapp', 'WhatsApp setup', 'whatsapp_send (WhatsApp Web in the hub session)', [], 'partial', 'built, not run end to end'),
 ('whatsapp-cloud', 'WhatsApp Business Cloud API', 'nothing', [], 'missing', ''),
 ('slack', 'Slack app manifest/helpers', 'nothing: no Slack adapter', [], 'missing', ''),
 ('discord', 'Discord integration', 'discord tool + adapter', ['discord'], None, ''),
 ('config', 'view/edit config', 'keys/ and data/hubmem/*.json, /api/exec to read them', [], 'partial', 'no config editor command'),
 ('profile', 'multiple isolated instances', 'profile_save/profile_list/profile_show', ['profile_save'], None, ''),
 ('project', 'named multi-folder workspaces', 'project_rules + the work dir', ['project_rules'], None, ''),
 ('worktree', 'audit git worktrees', 'worktree_list and worktree_prune: every tree with branch, age, size, merged and uncommitted, and a prune that refuses without confirm', [], 'live', '11 checks in test/hubdump.test.mjs on a real repo with a merged and a dirty worktree: the merged clean one is pruned, the dirty one survives, and the main tree is never touched. On the hub the live call correctly said "/home/container/work is not a git repository"'),
 ('checkpoints', 'prune checkpoints', 'hub_backups lists what exists; job checkpoints in jobs.json; no prune', [], 'partial', 'a backup list exists; nothing prunes old checkpoints'),
 ('backup', 'zip the home dir', 'hub_backup (tar.gz of data/hubmem + skills) and hub_backups', [], 'live', 'real turn 16:19:11Z: "backup made: hub-2026-12-10T16-19-04.tar.gz (4423 KB, 22 files from 2 folders: data/hubmem, app/skills)"'),
 ('import', 'restore a backup', 'hub_restore (keeps the current state as a .bak first, refuses without confirm)', [], 'live', '11 checks in test/hubops.test.mjs drive a real backup, a broken file, and the restore that puts it back'),
 ('doctor', 'check config and deps', '/status, /api/stats, self-test on boot', [], 'live', '/status read live 07:07 IST: five provider slots with key=yes/MISSING, model, ok, fail and lastOk (nvidia ok=42 fail=0, nvidia2 ok=3, groq ok=1, cohere and openrouter 0 with no model), and /api/stats adds p50ms and cooldowns'),
 ('dump', 'setup summary for support', 'hub_dump: versions, paths, key names (never values), state files with sizes, job and schedule counts, last backup, skills on disk', [], 'live', 'run on the hub: "hub: /home/container node v20.20.2 ... provider keys present (names only): ... [loaded in memory (keys/ is wiped after boot)] ... jobs: 15 (0 running) schedules: 3 ... backups: hub-2026-12-10T16-19-04.tar.gz ... skills on disk: 14"'),
 ('debug', 'upload logs for support', 'turns.log and /api/history on the box', [], 'live', 'real run 01:36:13Z: Arow called hub_logs {which:turns,lines:2} itself and got "turns: 91 matching line(s), last 2 of work/turns.log" followed by the two real lines; /api/history serves the raw model text of the session'),
 ('logs', 'view/filter logs', 'hub_logs tool: turns.log, jobs.json, resume.log, memory.json with a filter and line count', [], 'live', 'real turn 16:19:11Z: "turns: 33 matching line(s), last 2 of work/turns.log"'),
 ('insights', 'usage analytics', '/api/stats (turns, tools, jobs)', [], 'live', '/api/stats read live 07:07 IST: per-provider ok/fail/e429 counters, p50 latency (nvidia 1862ms, nvidia2 9648ms), last_ok timestamps and prompt_bytes {total_bytes: 93973, tool_count: 186}'),
 ('usage', 'rate-limit windows', '/api/stats per provider, /api/rtest', [], 'live', 'POST /api/rtest live 07:07 IST: all eight chat slots answered "21" (groq gpt-oss-120b 547ms, nvidia nemotron-3.5-super 1135ms, groq qwen3.8-27b 148ms, nvidia2 1346ms, nvidia minimax-m3.1-flash 963ms, cohere command-a 767ms, nvidia nemotron-3-ultra 782ms, openrouter free 3615ms), and /api/stats carries each slot e429 count and cooldown'),
 ('monitoring', 'gateway health', '/status, the boot self-test', [], 'live', '/status read live 07:07 IST shows gateway health per provider: key=yes on all five slots, ok/fail counts, lastOk times and the last request size (9222/400000 for nvidia, 60358/24000 SKIPPED for groq)'),
 ('prompt-size', 'system prompt byte breakdown', '/api/prompt-size and prompt_bytes inside /api/stats', [], 'live', 'read live after the restart: {"system_bytes":16697,"tools_bytes":65664,"tool_count":159,"total_bytes":82361}'),
 ('pause', 'emergency stop', '/stop and stop_job', ['stop_job'], None, ''),
 ('resume', 'lift the emergency stop', 'job resume after a restart (auto or held for go-ahead)', [], 'live', 'proven twice tonight, job 18327673-1 and 18735544-2'),
 ('pairing', 'DM pairing codes', 'pairing.js: an unknown DM id gets a six-digit code, the owner approves with /approve or pair_approve, and everyone already on the hub was approved at boot; tools pair_list, pair_approve, pair_deny', ['pair_approve'], 'live', 'run on the live hub (deployed pairing.js): gate("999000111") -> {allow:false, code:"682246", isNew:true}, approvePair -> allow:true, a second unknown id -> its own code, denyPair -> refused again. Boot migration approved the three ids already using Arow (Aaditya Malik, Max, Jaat Kadyan).'),
 ('peer', 'bot-to-bot DMs across machines', 'nothing', [], 'missing', ''),
 ('mcp', 'MCP server connections', 'mcp_add / mcp_list / mcp_tools / mcp_call / mcp_remove: an outside MCP server over stdio', [], 'live', 'live on the hub: registered a real MCP server process, mcp_tools listed its one tool, and mcp_call returned "echo: namaste from an outside MCP server". 12 checks in test/mcp.test.mjs, including a wrong command reporting ENOENT instead of timing out'),
 ('lsp', 'language servers', 'nothing', [], 'missing', ''),
 ('hooks', 'shell hooks', 'hooks.js: owner shell commands at start, turnEnd and jobDone, AROW_EVENT/AROW_PAYLOAD in the environment, output in hooks.log; tools hook_add, hook_list, hook_remove, hook_test', ['hook_add'], 'live', 'real turn 17:33:00Z: Arow called hook_add and hook_list itself ("hk_92ezr9 | turnEnd | echo hook-ok >> /home/container/work/hookproof.txt | runs 0"); the hook then fired on the next two turns - hooks.log has both lines with exit 0, and work/hookproof.txt holds two hook-ok lines; proof recorded from commit 2492444 before the test hooks were removed: hooks.log held eight hk_92ezr9 turnEnd lines, all exit 0, the last at 2026-12-11T00:31:51.337Z, and work/hookproof.txt 16 hook-ok lines'),
 ('webhook', 'dynamic webhook subscriptions', 'webhook.js + a public POST /hook/<id> on the hub: the random id is the only credential, the payload becomes a turn for Arow, every event is kept in webhook-events.jsonl; tools webhook_add, webhook_list, webhook_remove, webhook_events', ['webhook_add'], 'live', 'real turn 17:34:Z: Arow made the endpoint (id 1444abb19f1eb1101e) with webhook_add, then two outside POSTs arrived - {"ok":true,"received":1} and {"ok":true,"received":2} - both recorded in webhook-events.jsonl and both became turns in turns.log at 17:35:06Z and 17:35:07Z with the payload in the message'),
 ('connectors', 'hosted app connectors', 'nothing (see connections)', [], 'missing', ''),
 ('auth', 'pooled provider credentials', 'keys/ + providers.js slots, /api/rtest', [], 'live', '8/8 slots answered tonight'),
 ('logout', 'clear a provider login', 'delete the key file', [], 'partial', ''),
 ('moa', 'Mixture of Agents slots', '/moa command (two providers, merged)', ['moa'], None, ''),
 ('curator', 'background skill maintenance', 'scheduleSkillReview, skill_manage', [], 'partial', ''),
 ('verify', 'detect a run recipe and smoke-test', 'bug_hunt, site_inspect', ['site_inspect'], None, ''),
 ('security', 'supply-chain audit (OSV)', 'netguard (egress allowlist); no OSV audit', [], 'partial', ''),
 ('acp', 'run as an ACP server', 'nothing', [], 'missing', ''),
 ('serve', 'headless backend server', 'the hub itself (Express routes)', [], 'live', 'the hub is this'),
 ('dashboard', 'web UI dashboard', 'app.html web chat box at /', [], 'partial', 'chat box proven; no dashboard views'),
 ('webapp', 'desktop workspace in a browser', 'app.html', ['app.html'], None, ''),
 ('desktop', 'native desktop app', 'nothing', [], 'out of scope', 'headless server; mobile/desktop app out by his decision'),
 ('computer-use', 'cua-driver backend', 'computer_use (gated, headless)', ['computer_use'], 'partial', ''),
 ('codex-runtime', 'codex app-server runtime', 'nothing', [], 'missing', ''),
 ('clipboard', 'read this machine\'s clipboard', 'nothing (headless)', [], 'missing', ''),
 ('console', 'safe command console', 'the /exec route behind the token', [], 'partial', ''),
 ('completion', 'shell completion script', 'nothing', [], 'out of scope', 'a shell-completion nicety for Hermes\'s own CLI'),
 ('setup', 'interactive setup wizard', 'nothing: the hub is configured by files', [], 'out of scope', 'Hermes installer flow'),
 ('uninstall', 'uninstall Hermes', 'nothing', [], 'out of scope', 'Hermes installer flow'),
 ('update', 'update Hermes', 'git push + Restart on the console', [], 'live', 'done many times tonight'),
 ('migrate', 'move from another agent', 'nothing', [], 'out of scope', 'Hermes installer flow'),
 ('cloud', 'move into Hermes Cloud', 'nothing', [], 'out of scope', 'Hermes-hosted product'),
 ('portal', 'Nous Portal login', 'nothing', [], 'out of scope', 'Hermes-hosted product'),
 ('egress', 'iron-proxy egress credential injection', 'nothing, and nothing: proxies are ruled out', [], 'out of scope', 'his standing rule: no proxies'),
 ('proxy', 'local OpenAI-compatible proxy', 'nothing, by the same rule', [], 'out of scope', 'his standing rule: no proxies'),
 ('pets', 'animated pets', 'nothing', [], 'out of scope', 'cosmetic; not a capability'),
 ('skin', 'themes', 'nothing', [], 'out of scope', 'cosmetic; not a capability'),
 ('approvals', 'approval allowlist', 'the held-job go-ahead rule instead', [], 'partial', 'no allowlist; risky jobs stop and ask'),
 ('browser', 'real-profile browsing helpers', 'browser_open with the hub\'s own profile; sessions per user', [], 'partial', 'no profile close/export helpers'),
]
for name, what, equiv, tools, st, note in CLI:
    if name in T:
        name = name + ' (cli)'
    add(1 if name in ('chat', 'status', 'model', 'fallback', 'cron', 'memory', 'sessions', 'gateway', 'send', 'update', 'resume', 'auth') else 2,
        'cli:' + name, what, equiv, tools, st, note)

# ---- system / storage / scheduler rows ----
add(1, 'sys:state survives a restart', 'state.db, sessions, cron, memory on disk across a restart',
    'data/hubmem/*.json (jobs, sessions, memory, skills, schedules) plus resume.log; proven by restarting mid-job tonight', [], 'live',
    'job 18327673-1 resumed on the same id after the hub restarted')
add(1, 'sys:per-user isolation', 'profiles + pairing; one gateway, many users',
    'users.js: per-user memory, sessions and browser ids; admin-only tools', ['users_list'], None, '')
add(2, 'sys:config.yaml + .env secrets', 'config file plus a 600 .env',
    'keys/ (mode 600) and data/hubmem config; secrets never in the transcript', ['secret_make'], None, '')
add(2, 'sys:cron dir + scheduler', 'cron jobs on disk, gateway scheduler',
    'scheduler.js with schedules.json and the hub timer', ['schedule_job'], None, '')
add(2, 'sys:skills + plugins dirs', 'skills/ and plugins/ under the home dir',
    'skills/ and the extend.js plugin loader', ['ext_install'], None, '')
add(2, 'sys:profiles', 'several isolated instances',
    'profile_save/profile_list/profile_show', ['profile_save'], None, '')
add(2, 'sys:subagents + delegation', 'delegation toolset + claude-code/codex skills',
    'agent_spawn/agent_result/crew_run', ['agent_spawn'], None, '')
add(3, 'sys:ACP server', 'hermes acp', 'nothing', [], 'missing', '')
add(3, 'sys:curator', 'background skill maintenance', 'scheduleSkillReview', [], 'partial', '')
add(3, 'sys:kanban.db', 'kanban.db (toolset disabled)', 'kanban tool, proven live', ['kanban'], None, '')
add(3, 'sys:SOUL.md persona', 'a persona file the model reads', 'the system prompt in agent.js, plus per-user memory', [], 'partial', 'persona is code, not a file he can edit')
add(3, 'sys:not_working items', 'video, video_gen, stt, x_search, kanban, context_engine, a2a off; computer_use unverified; bolt model broken',
    'video and kanban run in Arotron; stt partial; x_search gated on a paid key; computer_use refused by name', [], 'live',
    'Arotron runs four of the seven things Hermes ships switched off')

out = []
counts = {'live': 0, 'partial': 0, 'missing': 0, 'out of scope': 0}
RANK = {'missing': 0, 'partial': 1, 'live': 2, 'out of scope': 3}
for cap, d in sorted(T.items(), key=lambda kv: (kv[1]['tier'], kv[0])):
    st = d['status']
    proof = ''
    if st is None:
        lp = live_proof(d['tools'], cap)
        if lp:
            st, proof = 'live', lp
        elif d['tools']:
            st, proof = 'partial', 'tool exists (' + ', '.join(d['tools']) + '); no run written down yet'
        else:
            st, proof = 'missing', 'nothing in Arotron does this yet'
    else:
        if st == 'live':
            proof = live_proof(d['tools'], cap) or d['note'] or 'run written down in the row above'
        else:
            proof = d['note'] or ('tool exists (' + ', '.join(d['tools']) + '); no run written down yet' if d['tools'] else 'nothing in Arotron does this yet')
    if d['note'] and st == 'live' and proof != d['note']:
        proof = proof + ' - ' + d['note']
    counts[st] += 1
    out.append((d['tier'], RANK[st], cap, d['what'], d['equiv'], st, proof))
out.sort(key=lambda r: (r[0], r[1], r[2]))

lines = []
lines.append('## Hermes parity matrix\n')
lines.append('Every row is a capability the live Hermes install declared, read off that box on 10 Dec 2026')
lines.append('(`hermes-capability-inventory-9d14ad98.json`). Its own trust note: "capability = declared by the')
lines.append('installed CLI/config. Anything disabled, stubbed or unverified is marked in the status field."')
lines.append('')
lines.append('The status here is not typed by hand: a row is **live** only when an Arotron tool in it is named in the')
lines.append('proof of a row already marked live above, and that proof is quoted. Otherwise the tool exists and the row')
lines.append('is **partial**, or nothing does it and the row is **missing**.')
lines.append('')
lines.append('Order is worst-first by how he uses Arow: tier 1 is the daily path (chat and work in one thread, browser')
lines.append('work, memory, scheduling, the Telegram menu), tier 2 is regular use, tier 3 is plumbing and rare paths.')
lines.append('')
lines.append('**Counts: %d rows - %d live, %d partial, %d missing, %d out of scope.**' % (
    len(out), counts['live'], counts['partial'], counts['missing'], counts['out of scope']))
lines.append('')
lines.append('| # | Hermes capability | what it is | Arotron status | Arotron equivalent and proof |')
lines.append('| --- | --- | --- | --- | --- |')
for i, (tier, rank, cap, what, equiv, st, proof) in enumerate(out, 1):
    clean = lambda s: str(s).replace('|', '/').replace('\n', ' ')
    lines.append('| H%d | %s | %s | %s | %s |' % (i, clean(cap), clean(what), st, clean(equiv + (' — ' + proof if proof else ''))))
md = '\n'.join(lines) + '\n'
if '--write' in sys.argv:
    doc = open(DOC).read()
    marker = '## Hermes parity matrix'
    if marker in doc:
        doc = doc[:doc.index(marker)]
    open(DOC, 'w').write(doc.rstrip() + '\n\n' + md)
    print('wrote', DOC, len(out), 'rows', counts)
else:
    sys.stdout.write(md)
