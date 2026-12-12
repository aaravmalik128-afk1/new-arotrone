# HANDOFF: hermes-parity branch

Written so a fresh agent can pick this up without re-deriving anything. If you are reading this after an
expiry, start at "Where the work stands" and then "Remaining order".

## What this repo and branch are

- `new-arotrone` is a fork of [arotron](https://github.com/scolerbitesorg-lgtm/arotron) under
  `aaravmalik128-afk1`. `main` is the clean, feature-free fork (six review fixes, nothing else).
- `hermes-parity` is where new behaviour goes. `main` must stay as it is until Aarav merges a PR himself.
  Never merge to main. The deliverable for him is the PR diff.
- He approved adding features ("features daal sakte ho bhai, zaroor") and broad improvement ("you can do
  anything to improve this project"). Hard limits that do not change: no spending, no publishing or
  sending anything as him, never delete his work, never merge to main, suite and CI green at every commit,
  no secrets in the repo, no renames of tools or config keys.

## Where the work stands

Head when this file was written: `cd9d2aa` (this file lands in the commit on top of it).

Done and green on `hermes-parity`:

1. **Approval gate** (`approval.js`, commit 241d46e). Runs inside `beforeToolCall` in `toolregistry.js`,
   beside the netguard check. Hardline list = never run, not even held. Destructive list = held for the
   owner. Control tools = asked in chat with two buttons and remembered per session. Reuses the hub's own
   machinery: `control.hold()`, `/approve`, `/deny`, the exact-text allowlist, `approvals` (ask/auto/deny)
   and `yolo`. The old `shellGate` in agent.js is gone; its rule moved here and covers more tools.
2. **Shared job state** (`jobstate.js`, commits 12691fa and cd9d2aa). Statuses including `parked`, the
   record shape, a checkpoint per step, failure classes (transient/permanent/needs-user), retry with
   doubling backoff and a three-attempt cap, the restart rule (a record that was live comes back
   interrupted), cancellation, parking and resume. Converted so far: the background job runner (agent.js,
   including retry and parking), subagents.js, crew.js, and stategraph.js (its checkpoint keeps its own
   shape because resume reads it, and now carries the shared status and failure class).
3. **README on the branch** carries the branch section, the self-extension acceptance criteria, and the
   hold-in-a-job note (that note now needs updating: the gap is closed in code, see `answerParkedJobs`).

Not done yet, in the order Aarav and main set:

1. Execution sandbox: `execbackend.js` with a local and a docker mode, so a prompt-injected command never
   runs as him on the host with his keys. Must land before anything self-installing.
2. Session search: an FTS index over stored sessions plus a `session_search` tool.
3. Slack and WhatsApp adapters registered on `channel.js`, reusing `slackapp.js` and `waapp.js` signature
   code.
4. Typed tool contract: tool schemas move out of the twelve tool modules and into the registry, so the
   table defines rather than routes. Then a shell AST risk analyser feeding the gate's risk levels.
5. Self-extension, only after the sandbox: agent-authored skills with a fixture test that must pass before
   the skill is used, tool creation through the registry contract, package installs confined to the
   sandbox with a lockfile, one-command rollback. The acceptance criteria are already in the README and
   the three blocked-path tests must ship with it: a generated tool widening its own permissions, a
   generated skill reading a secret, a generated tool installing a package on the host.
6. God modules: `commands.js`, `browser.js`, silent catch blocks, `THREAT_MODEL.md`, coverage gate in CI.

## How to run things

```bash
npm ci            # once; package-lock.json is committed
npm test          # the whole suite, exits non-zero on failure
node test/jobstate.test.mjs          # one file
VERBOSE=1 node tools/run-tests.mjs   # one line per file
```

CI: workflow **test**, `.github/workflows/test.yml`, on every push and pull request, node 22, installs
ffmpeg, no secrets. Run `npm test` before every push; it takes about 95 seconds.

## Traps that cost time

- `tools/run-tests.mjs` runs **every** `.mjs` in `test/`. A file that needs something the box does not have
  must print `SKIP ...` and exit 0, or it fails the suite. Two live proofs do this
  (`prove-actlayer.mjs` needs `HUB_REAL_PROOF=1` plus Chromium; `prove-farm-artifact.mjs` needs
  `FARM_TOKEN_FILE`), and mediaedit/sfx/visionshrink skip without ffmpeg.
- `HUB_DATA` must be set to a real directory before importing `agent.js`, or `loadPlugins()` throws on
  `/home/container/data/plugins`. Every test sets it first.
- `test/gateorder.test.mjs` and `test/toolregistry.test.mjs` assert the **source shape** of `agent.js` and
  `toolregistry.js` (gate before dispatch, one dispatcher, no handler chain left in the loop). If you move
  handlers again, update them in the same commit or CI goes red for a reason that looks unrelated.
- `test/e2e-deferral.mjs` must not use a prompt that names a deferred tool: the turn's own words unlock a
  tool they name (`deferral.js unlockForText`).
- Pre-existing and left alone: a background job cannot call `read_page` (the old job chain had no branch
  for it, so it answers "unknown tool"). Changing that changes behaviour, so it needs its own decision.
- `docs/` still carries his real hostnames and the `arowaimodel` name. Not a secret, not mine to rewrite.
- Pushing: the token is the vault entry "GitHub token (aaravmalik128-afk1)" (`tools vault write-file`,
  `--key password`). Read it with an askpass helper that `cat`s the vault file, so it never lands in a
  remote URL, in argv or in a log; delete the vault copy and the helper afterwards. The token is only for
  this repo.
- Writing style for anything he reads: Roman Hinglish, short, plain, no em dashes, no AI filler. The gate
  and job messages he sees follow that; keep it.

## Where the pieces live

- `toolregistry.js`: the tool table (name, schema, risk, handler), `buildTools()`, `dispatchTool()`,
  `beforeToolCall()` (approval gate, then netguard), `riskOf()`.
- `approval.js`: hardline and destructive patterns, the control-tool list, `judge()`, `approvalGate()`,
  `noteReply()`.
- `jobstate.js`: statuses, records, checkpoints, failure classes, retry, restart, cancel, park/answer.
- `control.js`: `hold()`, the allowlist, `approvals` and `yolo` settings, `/approve`, `/deny`, `/allow`.
- `agent.js`: the two loops (job and chat) and the policy around dispatch; `answerParkedJobs()`,
  `isHoldResult()`, `parkedResumeNote()`.
- `test/approval.test.mjs`, `test/jobstate.test.mjs`, `test/jobpark.test.mjs`: the new behaviour, pinned.
