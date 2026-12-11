# Arotron

Arotron is a self-hosted AI hub: a single Node process that runs an assistant with real tools. It
answers on the web, on Telegram and on Discord, and it can browse pages, run code, edit files,
deploy sites, send mail, keep memory and workstreams, and schedule its own jobs.

Everything runs on your own machine or server. There is no hosted backend to sign up for.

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
npm test
```

The suite is plain Node test files in `test/`, one per area. It runs without network access for
most checks and marks the ones that need a live service.

## Deployment adapters

`deploy.js` can publish a static site to a host over SFTP, an SSH worker, a static host API, an edge
worker API or plain FTP. Each adapter has its own credentials file and its own record in the
`HOSTS` table; nothing is hardcoded.

## License

MIT, see `LICENSE`. Adapted portions from MIT-licensed projects are credited in `NOTICE`, and
third-party assets in `THIRD-PARTY-NOTICES.md`.
