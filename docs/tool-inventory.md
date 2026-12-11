# Tool inventory: what Hermes has that Arow does not

## Status: everything is ported

This file was written before the scope widened to "all of it". The marks below are the original
analysis; what actually shipped on `feat/learning-loop`, in order:

| Port | Commit | Where |
| --- | --- | --- |
| skills loop (review prompt, patch-or-create, never-capture list) | `3435e63` | `skills.js` |
| memory across sessions (bounded notes + profile, frozen per session) | `7af5826` | `memory.js`, `mem.js` |
| scheduled jobs on Arow's own runner | `cec3822` | `scheduler.js` |
| delivery status, with a home-channel fallback when nobody is listening | `810bf10` | `homechannel.js`, `bot.js` |
| provider registry and switching | `5adf4e3` | `providers.js`, `router.js` |
| `patch` (fuzzy span replace, one unique match, read-before-write) | `b8ef7d4` | `editfile.js` |
| argument coercion and validation, `tool_help` | `4222687` | `args.js` |
| `search_files`, `manage_catalog`, `clarify` | `da31c67` | `searchfiles.js`, `catalog.js`, `clarify.js` |
| tool deferral / `tool_search` | `a118777` | `deferral.js` |
| chat channels as adapters (Telegram, HTTP) | `f443527` | `channel.js`, `adapters/` |
| kanban surface with its board state | `5b4337f` | `kanban.js` |
| `computer_use`, desktop affordances, `x_search`, all gated with a real reason | `e4148a7` | `capabilities.js` |
| `browser_vault` over the vault Arow already has | `379db26` | `vaultfill.js` |
| `discord` and `discord_admin` merged into one tool, plus a Discord channel adapter | this commit | `discord.js`, `adapters/discord.js` |

The two exceptions the scope allowed are kept: paid-API tools stay disabled under the free-only rule,
and display-dependent tools are built but report that there is no display.

Arow ships 84 model-facing tools. The Hermes clone has 189 files under `tools/`, but most of those are
infrastructure (approval gates, browser supervisors, argument coercion, delivery leases), not tools the
model can call. Its actual model-facing set comes from the toolset table in `tools/toolsets.py`
(`_HERMES_CORE_TOOLS` plus the per-toolset lists): about 50 tools, of which 13 are the kanban surface and
11 are desktop-GUI affordances.

So the honest comparison is 84 Arow tools against roughly 50 Hermes tools, not 84 against 196.

Marks:
- **port** - useful here, no paid service, and it does not duplicate something Arow already has.
- **redundant** - Arow already does this, possibly under another name.
- **n/a** - does not fit this hub (no desktop GUI, no kanban product, paid third-party API).

## Files and code editing

| Hermes tool | What it does | Mark | Note |
| --- | --- | --- | --- |
| `patch` | Edit a file by matching an old span and replacing it, with fuzzy matching for whitespace drift | **port** | Arow can only `write_file` a whole file. Rewriting a 400-line file to change one line is the single most common way a run burns tokens and breaks a file it did not read. Highest value, cheapest port. |
| `search_files` | Glob plus content search over the work dir with line numbers | **port** | Arow has `list_dir` and `run_shell`, so this is a convenience, but it is the search the model reaches for most and shell quoting is where runs go wrong. Cheap. |
| `read_file`, `write_file` | Read and write a file | redundant | Arow has both. |

## Tool-call plumbing (infrastructure, not tools)

| Hermes module | What it does | Mark | Note |
| --- | --- | --- | --- |
| `arg_coercion` | Repair string-typed values the model emitted so they match the tool's JSON schema | **port** | Arow validates loosely and fails the call. Coercion turns "2" into 2 and drops a stray `{}` wrapper, which removes a whole class of retry. Small, self-contained, testable without a provider. |
| `arg_validation` | Check argument *names* against the schema and name the mistake | **port** | Pairs with the above; a wrong argument name currently surfaces as a confusing tool error. |
| tool deferral (`tools/deferral.py`, `tool_search`) | Keep rarely used tool schemas out of the request and let the model fetch one on demand | **port later** | With 84 tools Arow sends a large schema block on every call. This is a real token win but it changes how the loop assembles the tool list, so it needs its own careful pass. |

## Web and browser

| Hermes tool | What it does | Mark | Note |
| --- | --- | --- | --- |
| `web_search`, `web_extract` | Search and extract page text | redundant | Arow has both. |
| `browser_exec`, `browser_cdp`, `browser_dialog` | Drive a real browser over CDP, raw CDP, JS dialogs | redundant | Arow has `browser_open`, `browser_read`, `browser_click`, `browser_type`, `browser_flow`, `browser_screenshot`, `submit_form`, `read_page`. Araw's set is the more usable one for this hub. |
| `browser_vault` | Model-blind autofill of saved logins into a page | **port later** | Arow has `secret_make` / `secret_list` (secrets the agent creates) but no way to type a stored credential into a page without the model seeing it. Worth doing, but it needs a decision about where the vault lives, so not in the cheap batch. |
| `x_search` | Search X through xAI's built-in tool | n/a | Needs a paid xAI key. Against the free-only rule. |

## Memory, sessions, skills

| Hermes tool | What it does | Mark | Note |
| --- | --- | --- | --- |
| `memory` | Capped notes plus profile, frozen per session | redundant | Ported in this branch (`memory.js`). |
| `skills_list`, `skill_view`, `skill_manage` | Index, load and write skills | redundant | Arow has `use_skill`, `skill_manage`, `add_skill`, `list_capabilities`. The learning loop that drives them was ported in this branch. |
| `session_search` | Search past sessions | redundant | Arow has `session_save`, `session_list`, `session_load`, `recent_research`. |

## Jobs and scheduling

| Hermes tool | What it does | Mark | Note |
| --- | --- | --- | --- |
| `cronjob_manage` | Create, list, pause, resume, trigger scheduled jobs | redundant | Ported in this branch as `schedule_job`, on Arow's own background runner. |
| `process_manage` | List and kill OS processes | redundant | Arow's `start_job` / `list_jobs` / `stop_job` cover the job side; a raw process list adds little and risks killing the hub. |

## Media

| Hermes tool | What it does | Mark | Note |
| --- | --- | --- | --- |
| `vision_analyze` | Describe an image | redundant | Arow has `describe_image`. |
| `image_generate` | Generate an image | redundant | Arow has `generate_image`, `style_art`, `style_video`. |
| `text_to_speech` | Speak text | redundant | Arow has `speak`, `speak_kokoro`. |
| `video_analyze` | Understand a video | redundant | Arow has `video_understand`. |
| `video_generate`, `xai_video_edit`, `xai_video_extend` | Generate and edit video through xAI | n/a | Paid provider, and Arow already has `make_video` / `style_video`. |

## Agent loop

| Hermes tool | What it does | Mark | Note |
| --- | --- | --- | --- |
| `execute_code` | Run code in a sandbox | redundant | Arow has `run_code`. |
| `delegate_task` | Hand a task to another agent | redundant | Arow has `delegate`, `ask_expert`. |
| `clarify` | Ask the user a structured multiple-choice question | **port later** | In Telegram this is an inline keyboard, which is a better answer than a plain question. Arow asks in chat today and that already works, so this is polish, not a gap. |
| `todo_list` | The agent's own task list with statuses | redundant | Arow's `note_*` tools plus jobs cover this; a second list would be a second source of truth. |
| `manage_connections` | Connector account status and auth links | redundant | Arow has `ext_install` / `ext_list` / `ext_open`. |
| `manage_catalog` | Browse the provider/model catalog | **port** | Small: it is the read side of the provider registry just ported, so the model can see which providers and models exist before picking one. Cheap and it fits. |

## Not applicable to this hub

| Hermes surface | Why not |
| --- | --- |
| `kanban_show`, `kanban_list`, `kanban_create`, `kanban_comment`, `kanban_complete`, `kanban_block`, `kanban_unblock`, `kanban_link`, `kanban_heartbeat`, `kanban_attach`, `kanban_attach_url`, `kanban_attachments`, `kanban_request_review`, `kanban_request_changes` (14 tools) | Hermes' kanban is a whole product surface with its own board state and review flow. Arow has no board and no second agent reviewing changes. Porting the tools without the board would be dead weight. |
| `computer_use` | Desktop control with a real cursor. Arow runs on a server with no display; its browser plus `live_view` is the right equivalent. |
| `annotate_preview`, `close_terminal`, `desktop_preview`, `drive_preview`, `focus_pane`, `gui_tour`, `react_to_message`, `read_terminal`, `read_window_below`, `set_theme`, `show_tip`, `desktop_project`, `setup_beat` (13 tools) | Affordances of the Hermes desktop app's own UI. There is no such UI here. |
| MCP and plugin tools | A mechanism, not a tool. Arow's `ext_install` / `add_tool` already covers "the hub can grow tools". |

## The port list, cheapest and most useful first

1. `patch` - span replace with fuzzy matching. Biggest token and file-safety win.
2. `arg_coercion` + `arg_validation` - repair and name tool-argument mistakes instead of failing.
3. `search_files` - glob plus content search with line numbers.
4. `manage_catalog` - the read side of the provider registry.
5. `clarify` - structured question with inline buttons on Telegram.
6. `browser_vault` - fill a saved credential without the model seeing it (needs a vault decision first).
7. Tool deferral / `tool_search` - keep the schema block small (needs its own pass over the loop).

Nothing in the n/a or redundant lists gets ported, whatever the tool count says.
