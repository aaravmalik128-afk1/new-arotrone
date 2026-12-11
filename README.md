# new-arotrone

This is a fork of [arotron](https://github.com/scolerbitesorg-lgtm/arotron), made to review and fix a
handful of things without changing what the hub does. Upstream is untouched. The changes, and the two
bigger jobs that were deliberately left for later, are listed under "What changed in this fork".

Arotron is a self-hosted AI hub: a single Node process that runs an assistant with real tools. It
answers on the web, on Telegram and on Discord, and it can browse pages, run code, edit files,
deploy sites, send mail, keep memory and workstreams, and schedule its own jobs.

Everything runs on your own machine or server. There is no hosted backend to sign up for.

## Branch: hermes-parity

`main` is the feature-free fork: review fixes only. This branch is where new behaviour goes, so the fork
stays reviewable and the two do not get mixed.

First piece on this branch: an approval gate at the tool boundary (`approval.js`, called from
`beforeToolCall` in `toolregistry.js`). It judges every call before the handler runs:

- a hardline list is never run, whatever the settings say, and is not even held: deleting the filesystem
  root, formatting a disk, writing to a raw device, a fork bomb, shutting the machine down;
- a destructive command is held for the owner with the machinery the hub already had: `control.hold()`
  gives it an id, he runs `/approve <id>` or `/deny <id>`, and the exact-text allowlist and the
  `approvals` setting (ask, auto, deny) with `yolo` on top still decide, in that order;
- a tool that changes the hub's own configuration or trust is asked in chat instead, with two buttons,
  and remembered for that session once he says yes;
- anything that is not dangerous comes back as `allow` and behaves exactly as it did before.

The patterns and the floors are ours; the shape (hardline, then floors, then a human decision) follows
`approval/gate.py` and `approval/floors.py` in hermes-agent, read for the shape only.


Known and unsolved, on purpose: a hold inside a background job. `/approve` runs the held command itself,
but the job that asked for it has already moved on and never sees the result. The job state machine below
fixes this by parking a job on the question and resuming it from its checkpoint, and until that lands this
is a real gap, not an oversight.

Next on this branch, in progress: one job state machine behind the background job runner, the subagent
runner, the state graph and the crew runner, which each keep their own today. `jobstate.js` holds the
statuses (including `parked`), the record shape, a checkpoint per step, failure classes (transient,
permanent, needs-user), retry with doubling backoff and a three-attempt cap, the restart rule, cancellation
and parking. The background job runner is on it; the other three are not yet.

## Self-extension: acceptance criteria

Phase 6 of this branch is agent-authored skills and tools. These are the rules it has to satisfy. They are
written down here before that work starts, and they are not enforced yet because nothing self-installing
exists yet; the code that enforces them and the tests that prove the blocked paths ship with it.

Default posture: network access, arbitrary execution and package installs stay OFF for anything the agent
generates. A generated skill or tool:

- cannot change its own permissions, and cannot widen them;
- cannot reach secrets, keys or production sessions;
- cannot install anything on the host;
- cannot approve, enable or promote itself for real use.

Any capability expansion needs his explicit approval. There is no self-promotion path in code: the gate
asks, and a generated thing has no way to answer its own question.

What it may do on its own: propose a versioned skill, run it against fixtures in a disposable workspace,
and keep it only if the fixture test passes. Rollback of any generated skill or tool is one command.

The blocked paths are the ones that must be proven, with benign fixtures, before this phase counts as
done: a generated tool trying to widen its own permissions, a generated skill trying to read a secret, and
a generated tool trying to install a package on the host. Each fails in its own named test.

## What is in the box

- `start.mjs` boots the hub and loads keys from `keys/` and `data/keys/` into memory.
- `agent.js`, `router.js`, `providers.js` run the model loop and the provider routing.
- `tools*.js`, `clitools.js`, `browser.js`, `devtools.js` hold the tool surface (browser, shell,
  files, deploys, mail, calendar, memory, workstreams and more).
- `policy.js` holds the assistant's behaviour rules (refusal policy, browser behaviour, task loop,
  answer style).
- `adapters/` speaks to the chat channels (HTTP, Telegram, Discord).
- `skills/` is the skill library, `skills.js` indexes it with a size and time cap.
- `docs/` has the capability checklist, the tool inventory and the handoff notes.
- `test/` holds the test suite.

## Requirements

- Node.js 20 or newer.
- Optional: a Chromium build for the browser tools, ffmpeg for media, Python 3 for the Python
  helper tools.
- A model provider key, or a local provider endpoint.

## Setup

```bash
git clone https://github.com/<you>/arotron.git
cd arotron
npm install
cp .env.example .env      # then fill in what you need
node start.mjs
```

The hub listens on `HUB_HTTP_PORT` (default 8787) and needs `HUB_HTTP_TOKEN` set before you expose
it to anything but localhost.

Keys can be dropped as plain files in `keys/` (read at boot, then loaded into memory) or in
`data/keys/` (read at boot and on reload). Both directories are git-ignored.

## Two profiles

The same code runs in two shapes, and only environment variables differ:

- **Public / default** - short session, no shell route, nothing downloaded at boot. This is what you get with an
  empty environment: `HUB_HTTP_HOST=127.0.0.1`, `HUB_SESSION_TTL=43200` (12 hours), `/api/exec` off, and no
  cloudflared or package fetched at startup.
- **Personal (full power)** - a box only you reach, where convenience wins: `HUB_HTTP_HOST=0.0.0.0` so the panel
  is reachable, `HUB_SESSION_TTL=31536000` so the login survives a year, `HUB_EXEC_ON=1` so the owner shell route
  works. Nothing else changes; the token still gates every page and `/api/*` still refuses a token passed in a URL.

## Configuration

All configuration is environment variables. The ones that matter most:

| Variable | What it does |
| --- | --- |
| `HUB_HTTP_PORT` | Port the hub listens on (default 8787) |
| `HUB_HTTP_HOST` | Bind address for the HTTP server |
| `HUB_HTTP_TOKEN` | Bearer token for the HTTP API |
| `HUB_HTTP_HOST` | Bind address for the web panel (default 127.0.0.1; a hosted box needs 0.0.0.0) |
| `HUB_SESSION_TTL` | Login cookie lifetime in seconds (default 43200, 12 hours) |
| `HUB_EXEC_ON` | Set to 1 to enable the owner shell route `/api/exec` (off by default) |
| `HUB_URL` | Public base URL the hub uses when it builds links |
| `HUB_PUBLIC` | Public URL for pages the hub serves |
| `HUB_DATA` | Data directory (state, memory, keys); default `../data` |
| `HUB_WORK` | Work directory for jobs; default `../work` |
| `HUB_KEYDIR` | Key directory; default `../keys` |
| `HUB_PROVIDERS` | Provider configuration for the model router |
| `HUB_PROFILE` | Which assistant profile to load |
| `HUB_TZ` | Timezone used for scheduling and digests |
| `HUB_MAIL_HOST`, `HUB_MAIL_PORT`, `HUB_MAIL_USER`, `HUB_MAIL_PASS`, `HUB_MAIL_SECURE`, `HUB_MAIL_FROM` | SMTP settings for outgoing mail and the daily digest |
| `HUB_PYTHON` / `HUB_PY` | Python interpreter and helper directory |
| `HUB_CHROME` | Chromium binary used by the browser tools |
| `HUB_FFMPEG` | ffmpeg binary used by the media tools |
| `HUB_OWN_SITES` | Comma-separated list of sites the hub treats as its own |
| `HUB_OBS` | Observation store path |
| `HUB_STATE_FILE` | State file path |
| `HUB_SCHED_TICK` | Scheduler tick in milliseconds |
| `HUB_JOB_CAP` | Max concurrent jobs |
| `HUB_MEM_CAP` | Memory file cap |
| `OWNER_ID` | Owner id for the home channel |
| `XAI_API_KEY` | Example provider key |
| `DISCORD_BOT_TOKEN`, `DISCORD_TOKEN_FILE` | Discord channel |
| `TG_TOKEN_FILE` | Telegram bot token file |
| `WORKER_TOKEN`, `WORKER_LABEL`, `WORKER_WORK`, `WORKER_MAX_STEPS` | Remote worker settings |
| `RELAY_HOST`, `RELAY_PORT`, `RELAY_POOL` | Relay settings |
| `ACCESS_TOKEN` | Access token for the hosted file tool |

A minimal local run needs only `HUB_HTTP_PORT`, `HUB_HTTP_TOKEN` and one provider key.

## Tests

```bash
npm install
npm test
```

The suite is plain Node test files in `test/`, one per area. `npm test` runs every one of them with no
runner to install and exits non-zero if any file fails. It needs no keys, no data folder and no
browser; the two live proofs (`test/prove-actlayer.mjs`, `test/prove-farm-artifact.mjs`) print SKIP
unless the box they are on sets `HUB_REAL_PROOF=1` (plus Chromium) or `FARM_TOKEN_FILE`.

GitHub Actions runs the same command on every push and every pull request
(`.github/workflows/test.yml`). It needs no secrets.

## What changed in this fork

Nothing here adds, removes or renames a tool, and no config key changed. Six things:

1. **The suite runs and passes on any machine.** `package.json` has a `test` script that runs every
   file in `test/` and exits non-zero on failure. Personal values the tests had baked in are now
   fixtures or environment variables (`HUB_DEPLOY_ALWAYSDATA_PUBLIC`, `HUB_DEPLOY_NEOCITIES_PUBLIC`,
   `HUB_DEPLOY_SSH_HOME`, `HUB_PA_USER` / `HUB_PA_DOMAIN` / `HUB_PA_ROOT`, and a fixture account in the
   Google and digest tests). One failure was a real bug and is fixed properly: the skill library's
   index is cached for 30 seconds, and installing a bundle did not drop that cache, so a skill that
   had just been installed was invisible to the library and an install could overwrite a skill created
   seconds earlier without asking. The rest were red because they asserted the owner's own hostnames,
   addresses and host counts; the assertions were kept and pointed at fixtures.
2. **CI.** `.github/workflows/test.yml` runs `npm test` on push and pull_request, with no secrets.
3. **One tool registry, one dispatch path.** `toolregistry.js` declares every tool once: name, JSON
   schema, risk level and handler. The model's tool list is generated from it, and the two ~120-branch
   dispatch chains in `agent.js` (one for background jobs, one for chat turns) are one table-driven
   call. Same tools, same names, same arguments; a parity check over all 207 names routes each one to
   the handler the old chain chose.
4. **A boundary guard.** `beforeToolCall` is the one gate every tool call passes, and it reads the
   registry's risk level. Outbound fetches are checked by the existing `netguard.js` at that gate, so a
   fetch tool is covered because it went through dispatch, not because it remembered to ask. What the
   tools do is unchanged; only where the check lives.
5. **No hardcoded fallback owner id.** `devtools.js` no longer falls back to a baked-in Telegram chat
   id for `notify_owner`; with `OWNER_ID` unset it says so and sends nothing.
6. **This section.**

### Planned, not done here

These are bigger and could change behaviour, so they are written down and left alone:

- **Collapse the duplicated job state.** The background job runner, the subagent runner, the
  state-graph runner and the crew runner each keep their own copy of job state, checkpoints and
  resume rules. One implementation would remove the drift between them, and that is exactly why it
  needs its own change.
- **Make MCP the extension point for new tools.** Tools are still added by writing a module and a row
  in the registry. The MCP client (`mcp.js`, `mcp_*` tools) exists but is a tool of its own rather
  than the way a new tool arrives.

## Deployment adapters

`deploy.js` can publish a static site to a host over SFTP, an SSH worker, a static host API, an edge
worker API or plain FTP. Each adapter has its own credentials file and its own record in the
`HOSTS` table; nothing is hardcoded.

## License

MIT, see `LICENSE`. Adapted portions from MIT-licensed projects are credited in `NOTICE`, and
third-party assets in `THIRD-PARTY-NOTICES.md`.
