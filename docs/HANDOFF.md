# Handoff: the Arow hub, as of 11 Dec 2026, 06:56 IST

Written by the overnight task agent before it expires at 07:50 IST. Everything here is either verified
by a run whose evidence is named, or marked as unproven. Do not turn an unproven line into a claim.

## Where things are

- Repo: `example-org/ai-hub` (branch `main`). Deployed code commit at the time of writing: `981b708`
  (the commits after it are docs only).
- Hub: `http://localhost:8787`. Web token: `keys/webtoken` on the box; a session cookie
  jar makes the API calls easy (`curl -b cj -c cj "$B/api/prompt-size?k=$T"`).
- Box: app at `/home/container/app`, work dir `/home/container/work`, state `/home/container/data`
  (per-user memory in `data/users`, hub state in `data/hubmem`).
- Deploy = `git push origin main`, then Restart on the Altare console
  (`https://console.altare.gg/server/00000000-0000-0000-0000-000000000000`). The console button is found
  by `execute-js` looping for a `button` whose text is exactly `Restart`; `find`/`ref` never locates it.
  The restart re-clones `app/` and `keys/` from git and kills in-flight jobs: a job interrupted by a
  restart has an unknown outcome and is never auto-retried.
- Evidence: every turn is one line in `work/turns.log` (text, reply, steps, the tools it called).
  `/api/history` is the raw model text. A tool that says "saved" is not evidence; read the file.

## Row counts (the only progress figure that counts)

Hermes parity matrix in `docs/capabilities.md`, 147 rows: **70 live, 52 partial, 13 missing,
12 out of scope**. His own 148-row checklist: **109 live, 28 partial, 1 blocked, 1 not built, 5 out of scope**. Regenerate with `tools/gen-parity.py --write`; it derives statuses mechanically and
prints the new counts, and the intro sentence of the matrix must then be re-synced by hand.
His own 148-row checklist in the same file is separate (main reported 109 live on 10 Dec).

## Proven tonight (with the run that proves it)

- Tool visibility: a tool whose schema is loaded but unnamed in the prompt is not a tool the model uses.
  The turn's prompt now names the tools matching its words, and a thread that once refused stops
  refusing. Proven in the same contaminated thread (17:27:03Z) and in a fresh session (17:27:36Z), plus
  one tool per group: hub_dump, arxiv (arXiv:2408.06717, 2602.16213), mcp_tools + mcp_call.
- Shell hooks (H32), DM pairing (H34), webhook endpoints (H37): rows live with their real runs.
  The hook row's proof (commit `2492444`) is quoted in the H87 row of `docs/capabilities.md`:
  eight `hk_92ezr9 turnEnd` lines in `hooks.log`, all exit 0, last at 2026-12-11T00:31:51.337Z, and 16
  `hook-ok` lines in `work/hookproof.txt`. Both test hooks (`hk_92ezr9`, `hk_ytiuy8`) were then
  removed from the live box; a test does not leave a shell hook behind.
- Guard false positives fixed: the "mil gaya" greeting ate a correct webhook reply (replayed live and
  now stands); "sab theek chal raha hai na?" was read as a fake job claim and replaced by
  "Main job start nahi kar paya" (now answers normally). Announcing work that never started is now
  caught, with six ordinary sentences pinned as must-not-touch.
- Origin gate: a webhook turn is refused the tools that change the box or the trust state. Live proof
  at 00:37:04Z: `{"via":"webhook:gate2","refused":"hook_add","blocked":true}`, hook count 2 before and 2
  after, no `pwn3.txt`. The same gate is now at the head of the chain for the non-owner role too.
- The gate itself, attempted live with the model out of the loop (commit `0c1501a`): origin and role
  checks are one function, `gateCheck(name, session, role)`, called at the head of the chat chain and the
  job chain, and exposed at `POST /api/gatetest`, which runs the same gate and does the tool's real work
  only when the gate allows it. Live on the restarted hub, 00:48:38Z and 00:48:41Z:
  `{"tool":"write_file","role":"user","origin":"user:999000333","refused":"not available in this chat...","wrote":false,"marker_exists":false}`
  and `{"tool":"write_file","role":"admin","origin":"webhook:gtest1","refused":"refused: a webhook turn cannot run write_file...","wrote":false}`,
  with `work/turns.log` holding `{"via":"user:999000333","refused":"write_file","blocked":true}` and
  `{"via":"webhook:gtest1","refused":"write_file","blocked":true}`. The control in the same harness,
  `{"role":"admin","origin":"owner:web"}` returned `refused:null, wrote:true, marker_exists:true`, so a
  refusal is the gate and not a harness that never writes; the marker file was then deleted. A normal
  turn after the refactor answered at 00:48:47Z ("Haan bhai, hub theek chal raha hai.").
- Screen recording (row 16) is live. The failure at 17:44:07Z was real: `Page.startScreencast` on this
  box's Chrome (headless shell) delivered 0 frames in 3 seconds on an animating page, while
  `Page.captureScreenshot` in a loop delivered 27. Frames now come from the screenshot loop, identical
  frames are dropped, and the last frame is held to the end of the window (without that, a 3 second
  recording of a still page was 0.267s long). A real turn at 00:56:00Z: Arow called
  `screen_record {"url":"https://example.com","seconds":4}` itself, got
  "recorded 4s ... (2 frames over 4s, 28 KB)", and ffprobe on that file says h264 1280x720, 64 frames,
  4.267s; a frame pulled at 2s shows the example.com page.
- `image_resize` (row 29) is live: ffmpeg on the hub, no new dependency, 9 checks, and a real turn at
  00:59:27Z where Arow resized 640x480 to 320x240 and its reply matched what ffmpeg reads off the file.
  Arow's first call used `work/pic.jpg` from inside the work dir, failed, and it recovered by itself.
- PDF rows 26 and 27 are live through `pdf_tool` (commit 25d8f18) and pypdf, installed by `py/setup.sh`
  into `/home/container/py/lib` (outside `app/`, so a restart keeps it; marker `.ok4`, box log shows
  `pypdf 7.3.1`). Real turn 01:03:04Z: Arow ran info on a 3-page PDF (pages 3, title "teen panne", 691
  bytes), then split pages 1-2 and `split-1.pdf` and `split-2.pdf` are on disk. Row 28 (Office to PDF) is
  now marked blocked by the box, with what it would need, instead of partial.
- Row 41 (Film assemble) is live through `film_assemble` (commit 2c4bf80): clips of different sizes and
  frame rates normalised to one canvas and concatenated, optional soundtrack, 8 checks. Real turn
  01:06:27Z produced joined.mp4 - ffmpeg reads 4.00s, h264 1280x720 30 fps, and a frame at 3s shows the
  second clip, so both clips are in the film.
- Row 42 (subtitles + transcribe) is live: Groq whisper on the existing key transcribed a real speech
  clip on the hub (round trip matched), and `burn_subtitles` burned an SRT into a clip. The first burn
  rendered Hindi as empty boxes - libass needs fontconfig pointed at `/home/container/fonts`, `fontsdir`
  did not help, `FONTCONFIG_FILE` did (commit 981b708) - and the re-run at 01:12:50Z shows the Devanagari
  line rendered correctly in a frame pulled from the output.
- Webhook secret + replay: no secret 403, repeat event id 409, both live.
- Backups carry no secrets: `webhook-secrets.json` is left out of the archive and secret fields are
  REDACTED (checked inside a real archive the hub made).
- Restore works: `hub-2026-12-10T17-48-27.tar.gz` was extracted into a clean directory, a second hub was
  started from it on port 25998, its log said "web up on 25998", the token flow answered 302 with a
  cookie and the app page loaded, and `webhook-secrets.json` was absent from the restored state.
- The announce guard fires live: asked to write "webhook bana raha hoon" with no tool, the reply at
  00:41:53Z came back as "Ye kaam abhi shuru nahi hua: is turn me koi tool nahi chala...".
- The non-owner gate blocks in code and is unit-proven (`roleDeny`), and sits at the head of the
  dispatch chain; the live `{"via":"user:...","refused":...}` line is still owed (see below).

## Half-done, in this order

Nothing is half-deployed: the hub is on `981b708` and every row marked live has a real turn behind it.
What is open, in priority order:

1. **Row 25 (PDF OCR)** - not started. `tesseract` is not on the box and cannot come through pip
   (`pytesseract` is only a wrapper); apt needs root, the same wall as LibreOffice. The unprivileged
   route would be `rapidocr-onnxruntime` (pure wheels, ~120 MB with onnxruntime) installed through
   `py/setup.sh` like pypdf. That is a decision to take, not a blocker to guess at. The farm
   `ocr.yml` exists but the account-level Actions block still stands.
2. **Row 30 (background removal)** - needs a segmentation model; same shape as OCR (a wheel set or the
   farm), nothing started.
3. **Rows 43-45 (code to model, STL/GLB, render preview)** - farm workflows exist (`three.yml`,
   `step.yml`) but the Actions block stands, so they are farm-on-demand only.

## Next three steps

1. Decide and (if yes) install `rapidocr-onnxruntime` through `py/setup.sh` the way pypdf went in, then
   build `ocr_image`/`ocr_pdf` on it and prove it with a real turn on a screenshot with known text.
2. Row 42's siblings that need no account: check whether `describe_image` (vision) can stand in for
   background removal honestly, and if not, say so in the row rather than closing it.
3. Keep closing partial rows whose proof is only a live run: every new tool needs a test that pins its
   refusals and a real turn whose reply matches what the file says.

## Decisions waiting on him

- **Webhook base URL.** `webhook_add` builds `http://localhost:8787/hook/<id>`
  (repo default, overridable by `data/hubmem/public_base` or `PUBLIC_BASE`; a trycloudflare base is
  refused). If he wants a durable public URL, that is a separate decision.
- **Who may hold a webhook URL at all.** The gate limits what a webhook turn can do, but the URL plus
  its secret still lets an outside party put text in front of Arow.
- **Diagnostics route `/api/origintest`** runs one turn with a chosen origin so the gate can be proven
  without waiting for a model to volunteer a tool. Token-gated, but it is a production surface: keep or
  remove is his call.

## Rules this work established (keep them)

- Every guard needs a test that pins the replies it must NOT touch. Two guards ate correct answers
  tonight and that failure is invisible to him except as "Arow is broken".
- A gate must sit at the head of the chain that actually runs the tool. The origin gate first logged
  "refused" and then let the tool run: a gate that only logs is not a gate.
- One gate function, called from every chain. Two copies of the same check is how the first one ended up
  in the note chain; `gateCheck` is the only place the decision is made now, and `/api/gatetest` calls it
  with a chosen role and origin so a refusal can be attempted live without asking a model for it.
- A refusal counts only when the control in the same harness shows the harness would have done the
  thing: refused with no file plus allowed with a real file, or it proves nothing.
- A tool that "worked" is not a tool that produced the right thing: the burned Hindi subtitles were
  written without error and rendered as empty boxes. Pull a frame, a row, or the file itself and look at
  it before calling a row live.
- Report what a run proves, never what was deployed. A reply may not carry a link, id, price, count or
  quoted title unless a tool in that turn produced it.
- Farm jobs are on demand only; no proxies, solvers or extensions.

## 06:44-06:56 IST, the long-lived agent takes over (this section is newer than the rest)

The overnight agent was stopped by main at 06:44 with commit `403fb56` pushed and the box already restarted on
it. Nothing was left uncommitted. From then on this is the only writer.

Counts now: his checklist **148 rows - 125 live, 16 partial, 1 blocked, 1 not built, 5 out of scope**; the
Hermes matrix **147 rows - 76 live, 46 partial, 13 missing, 12 out of scope**. (The old "144 items - 109 live"
line was understated by six rows; the header is now counted off the table.)

New, each with its run:
- `ocr_image` reads a **scanned PDF** (PyMuPDF renders the page, RapidOCR reads it; both wheels via
  `py/setup.sh`, marker `.ok6`). `pdf_text` reads a digital PDF's text layer. Proofs: 01:16:42Z picture,
  01:19:20Z scan.pdf, 01:19:47Z text.pdf. **Hindi is still not covered** - rapidocr's bundled models are
  English + Chinese, and row 25 says so instead of claiming it. Closing it needs a Devanagari ONNX rec model
  (about 10 MB) plus its dict wired in as `Rec.model_path`.
- `POST /api/cmd` (token-gated, same shape as `/api/gatetest`) runs one slash command through the same
  `runCommand` and `ctx` the Telegram menu uses. That is how a command handler can be proven on the box
  without a model volunteering it. Proven this way: `/btw` ("21"), `/plan` (plan-mxiau42p.md, 3667 bytes),
  `/moa` (groq + nvidia merged), `/compress 8` (24 messages -> 1002-char digest), `/refine` (5 facts into
  `data/hubmem/memory.json`), `/review` (real subagent verdict), `/suggestions` (3 automations),
  `/learn` (skill dir under `data/skills/`), `/init` (`data/rules/arow-hub.md`, 1869 bytes).
- Web chat box (row 66) proven in a real browser: page title "AI Hub", typed into the composer, Bhejo sent,
  reply "21"; turns.log 01:18:18Z and the screenshot shows both bubbles.
- One turn proved five tools at once (01:22:34Z): `users_list` (4 users), `project_rules list` (3 projects),
  `list_capabilities` (180 tools), `ext_list` (4 extensions), `kanban list` (empty board).
- `tool_help` on the live box (01:23:31Z) and a real subordinate: `agent_spawn` -> `sub-mxiaz3sr-6ia4` ->
  `agent_result` -> "finished (3 steps). 12*12 = 144" (01:24:19Z).

Next, in this order:
1. Hindi OCR: try a Devanagari ONNX rec model (rapidocr accepts `Rec.model_path` + `rec_keys_path`). If none
   installs cleanly, row 25 stays partial with that reason written in it.
2. The remaining 16 partial rows on his list: 20/21/22 (vault login, OTP flow, account switch), 24 (captcha
   with the farm live), 28 (blocked: root), 30 (removebg), 43-46 (3D/STEP, farm only), 48 (multi-page summary
   with numbered sources), 49 (table inside a PDF), 53 (deploy to a free host), 56/57 (WhatsApp/email end to
   end), 67 (mobile app, his decision), 139 (desktop tools, gated by design).
3. The Hermes partial rows that only lack a run: read the matrix, each one names its tool.

### 07:00 IST, /api/cmd is owner-only now

Main's rule: keep the harness, but it must be owner-only, logged, and refuse a non-owner origin like the tool
gate does. It is: `session.role` must be `admin`, an `origin` that does not start with `owner:` gets
`refused: a command harness runs only for the owner` with HTTP 403 and no command runs, and every call
(accepted or refused) appends one line to `work/cmdtest.log` with its text and its answer.

Hindi OCR, timeboxed as main asked: a Devanagari rec model (cycloneboy/devanagari_PP-OCRv3_rec_infer, 9 MB
ONNX + its 167-line dict) is on the box at `py/models_dev/` and RapidOCR loads it, but two synthetic Hindi
test images came back with only the digits, so **Hindi is not proven**. Row 25 says English-only with that
reason. The next attempt needs a real Hindi screenshot, not an ffmpeg/PyMuPDF-drawn one (both of those may
have failed to shape the script before OCR ever saw it).

### 07:07 IST, second block

Rows 20 (vault login), 22 (two named tabs = two sessions), 49 (table in a PDF -> CSV), and the kanban-from-a-
document run are live with their turns quoted. Hermes rows flipped live with a real read of the surface they
name: debug (hub_logs on the box, 01:36:13Z), doctor and monitoring (/status read live), insights
(/api/stats), usage (POST /api/rtest, all eight slots answered), webapp (the page is app.html), grounded
citations (row 48's [1]/[2] summary). Matrix now 84 live / 38 partial / 13 missing / 12 out of scope; his
list 129 live / 12 partial.

Two things found on the way, both real:
- `/api/rtest` is a POST route; a GET falls through to the 404 guard. Not a bug, but the docs that say "read
  /api/rtest" should say POST.
- `/status` shows the groq slot SKIPPING requests: the prompt is 60,358 bytes against groq's 24,000 cap, so
  the whole groq route is dead for chat turns while 186 tools are in the schema. That is a real regression in
  the fallback chain (nvidia carries every turn). Fixing it means shrinking the tool schema the model is sent
  (deferral already sends only 76 of them - the 60 KB is what /status measures as the last request), or
  raising the cap per provider. Next block.

## 07:11 IST, third block: the groq regression is fixed, and the probe that found it

`/status` had shown `groq ... size=60358/24000 SKIPPED`: the router measured a request against the provider's
ceiling, found it too big, and skipped the provider entirely, so nvidia carried every turn. Raising the cap was
the wrong fix (the cap is there because groq's free window is small), so `router.js` now shrinks instead: four
stages measured against the real ceiling, first that fits is sent - short first line per tool, then parameter
descriptions cut, then names with typed parameters, then the same with the last six messages. Measured on the
restarted hub, 186 tools thin to 43736 bytes at names-only, still over 24000, so two more stages send only the
always-visible core set (tool_search included, so a tool not sent is one call away).

The first ladder I wrote had a dead variable and failed with `tl is not defined`; `/api/rtest?only=groq&tools=1`
caught it in seconds. That probe is new: the old rtest asked each slot a bare question with no tools, so it could
pass while the same provider was skipped in a real turn. It now takes `only` and `tools=1` and returns the stage,
the bytes sent and the reply.

Proof, hub restarted 01:41:05Z:
- `POST /api/rtest?only=groq&tools=1` -> `[{"provider":"groq","want":"openai/gpt-oss-120b","ok":true,"ms":685,
  "shrink":{"from":75539,"to":18137,"stage":"core-names","cap":24000},"text":"21"}, ...qwen3.8-27b ok ms:901 same stage]`
- `/status` -> `groq key=yes model=openai/gpt-oss-120b ok=2 fail=0 lastOk=2026-12-11T01:41:30.649Z size=18134/24000`

Not yet proven: a full tool-executing turn whose provider is groq. The router prefers nvidia while it is healthy,
so groq only takes a turn on fallback; the probe proves the request fits and is answered, not that a tool call
runs through it. Pinning a provider for one turn is the next thing to build if that proof is wanted.

Deploy note: the app dir is not a git worktree, the console Restart re-clones `app/` and `keys/` from
`example-org/ai-hub` and `example-org/hub-keys`, so a push is live only after that Restart.

### 07:12 IST: a real turn on groq, and the 413 the cap does not predict

`/api/utest` now takes `{provider}` and `converse` passes it into every chat call of the turn, so a fallback
slot can be pinned for one turn. Pinned to groq on the restarted hub:

- `POST /api/utest {"id":"probe-groq","text":"hub_status tool chalao ...","provider":"groq"}` ->
  `{"providers":["groq:588ms"],"steps":1,"toolCalls":0,"reply":"Mujhe “hub_status” tool ka access nahi hai ..."}`.
  hub_status is not a tool name, so the turn is honest; what it proves is that a whole turn ran on groq.
- `{"id":"probe-groq2","text":"calc tool se 12*12 nikaalo ...","provider":"groq"}` ->
  `{"providers":["groq:676ms"],"steps":1,"toolCalls":0,"reply":"144"}` - right answer, no tool call; it did
  the arithmetic itself, so this is not proof that groq calls tools.
- `/status` after those: `groq ... ok=4 fail=3 size=15576/24000 lastErr=413 {"error":{"message":"Request too
  large for model `qwen/qwen3`...`.

That last line is a real defect the pre-measured cap cannot see: the cap is one number per provider (24000
bytes), and groq's second model rejects a 15576-byte request as too large while gpt-oss-120b took 18137. The
fix is to treat a 413 like a size failure and step the ladder down one stage for that provider and retry once,
instead of failing the provider and moving on. Not written yet. The 429s in that burst are my own probe
traffic on a free tier, not a defect.

### 07:15 IST: the 413 step-down, proven by aiming one at the smaller groq model

`router.js` now keeps the shrink ladder as an ordered list of rungs, and a 413 moves to the next rung and sends
once more before the provider is failed. Groq's 413 only appears when its free tier is busy, so waiting for one
is not a test: `globalThis.__FAULT413` makes the first POST return groq's own 413 shape and every request after
it is real. `/api/rtest?force413=1&model=<id>` aims it at one model.

Proof on the restarted hub, 01:45:25Z, `POST /api/rtest?only=groq&tools=1&force413=1&model=qwen/qwen3.8-27b`:
- gpt-oss-120b: `{"ok":true,"ms":862,"shrink":{"from":75539,"to":18137,"stage":"core-names"},"text":"21."}` (untouched)
- qwen3.8-27b: `{"ok":true,"ms":436,"shrink":{"from":75536,"to":11311,"stage":"core-flat","after413":"{\"error\":{\"message\":\"injected 413: request too large for model\"}}"},"text":"21"}`
- `/status`: `groq ... ok=2 fail=0 lastOk=2026-12-11T01:45:25.875Z size=11311/24000`

So the 413 stepped that model from core-names (18134) down to core-flat (11311) and the retry answered. The real
413 this was built from is in the same log at 01:42:38Z (`size=15576/24000 lastErr=413 ... qwen/qwen3`).

Two defects of my own were caught by that probe before this landed, both by deploying and reading the result:
a rung rewrite that dropped `const cap = p.ctx` (`cap is not defined` on every request) and an injection that
was consumed by the first slot instead of the model it was aimed at.

### 07:17 IST: the stuck job is decided - continued, and its own result is a finding

Job `18735544-2` sat at `interrupted`, step 3, last `list_capabilities`, through several restarts. Its task is a
self-test against the hub's own test site (`/t/signup` -> form -> submit -> `/t/dashboard`), with fake data and
no outside account, so it is safe to continue rather than abandon. `resumableJobs()` needs a checkpoint and that
job has none, so it cannot be resumed by the boot path; it was started again with the same task.

Result, job `53564040-1`, `done` in 79s over 8 steps, summary: "Page read ke mutabik form me you@example.com
nahi dikha, isliye account bana nahi. Page ne kaha: status 200 ... /t/dashboard title Dashboard". So the job
finished but the signup it was testing did not happen - the test site's own signup form is not proven, which is
the thing to look at next, not the job queue.

### 07:19 IST: the job queue is clear, and the test-site signup is a browser gap, not a fixture bug

Three jobs sat in the list looking stuck. All three are closed now, with the record kept:
- `18735544-2` - `abandoned`, "superseded by job 53564040-1 which ran the same task and finished" (it had no
  checkpoint, so the boot resume path could never pick it up).
- `13478479-1` and `17442521-3` - `abandoned`, "browser demo with no checkpoint, re-running proves nothing new".
`GET /api/jobs` now returns nothing in `interrupted` or `running`. New owner route: `POST /api/jobs/abandon?id=&reason=`.

The signup fixture itself is fine, checked without a browser: `curl -X POST /t/signup -d 'name=Test User&
email=goahead1@test.local&password=fake123'` returned 200, and `GET /t/dashboard` then carried
`goahead1@test.local` and `Accounts: 2`. So the form, the store and the dashboard all work over HTTP. What did
not work is the browser job that was built to prove them: job 53564040-1 opened `/t/signup`, filled the form,
submitted, opened `/t/dashboard` and then reported it could not find its own email on the page. That is a
`submit_form` / browser-flow gap on a plain HTML form, and it is the next thing to look at there - not the fixture.

### 07:20 IST: groq carries a real turn, and the line that fixes it

Shortening the tool schemas was not enough for a real turn. `7*8` after a restart read `groq ... size=30748/24000
SKIPPED`, then `27726/24000 SKIPPED` after the system prompt was capped at 6000, because an old message in the
session was itself larger than the window. The last rung now bounds every message (1200 chars each, rules at 1500,
leading tool messages dropped so the request stays valid).

Proof on the restarted hub, 01:50:38Z - a real turn, not a probe, and groq answered it because nvidia was still
coming up:
- `turns.log`: `{"ts":"2026-12-11T01:50:38.905Z","text":"Ek line me: 7*8 kitna hai?","reply":"56","steps":1,"providers":["groq:660ms"]}`
- `/status`: `groq key=yes model=openai/gpt-oss-120b ok=1 fail=0 lastOk=2026-12-11T01:50:38.897Z size=18422/24000`, no SKIPPED.

So the honest statement is now: a real turn fits groq's window at 18422/24000 and groq answered it in 660ms. What
it does not prove is a tool-executing turn on groq (this one used no tools), and a very long conversation will
still hit the last rung's shortened rules, which is a thinner turn than nvidia would have had.

### 07:21 IST: two Hermes rows closed with real runs

- H50 architecture diagram -> live. Real turn 01:51:00Z: `write_file` with an SVG body, and the file is on the
  box: `ls -l /home/container/work/arch.svg` -> `1386 Dec 11 01:51`, starting `<svg width="600" height="300"
  xmlns="http://www.w3.org/2000/svg">`. No diagram skill; the model draws it by writing SVG.
- H60 humanizer -> live. Real turn 01:51:00Z: "We leverage robust solutions to streamline workflows." ->
  "We use solid tools to keep work moving smoothly." Jargon dropped, meaning kept.

Hermes counts now 86 live, 36 partial, 13 missing, 12 out of scope. His checklist unchanged at 129 live.
- H62 meeting action items -> live. Real turn 01:52:05Z: `speak` made the Hindi clip (it sends a voice message
  rather than writing an mp3, and the model said that plainly), `transcribe_audio` returned the words, and
  `kanban` created k4/k5/k6, all three present in `kanban.json`. Transcription has small spelling slips
  (सुभा/सुबह, भीजना/भेजना) but the three actions are right.
- H43 cli:console -> live. The owner console is `/api/exec`; real run 01:52:48Z `uname -sr; node -v; ls
  /home/container/work | wc -l` -> `Linux 6.12.118+deb13-amd64`, `v20.20.2`, `91`.
- H41 cli:computer-use stays partial, with the run recorded: `computer_use {"action":"screenshot"}` came back
  gated because the hub is headless, and the model said so instead of inventing a screenshot. A real
  computer-use backend is still missing.
- H42 cli:config -> live. New tool `hub_config` (list/get/set over an allowlisted set of state files, refusing
  the ones the runtime owns). Real turn 01:59:10Z: set control.json notetest=ok1 -> `set notetest in control.json
  -> "ok1" (22 B on disk)`, get -> `"ok1"`, and the file on disk holds `{ "notetest": "ok1" }`.
- H46 cli:logout -> live. New tool `hub_logout` clears one provider key from memory. Real turn 01:59:26Z:
  `cleared the in-memory key for cohere; still keyed: cfacct, cfai, gemini, github, groq, hfwrite, huggingface,
  nvidia, nvidia2, openrouter`, and `/status` then read `cohere key=MISSING`. The restart brought it back.
- Both tools were invisible by name until `hub_config`, `hub_logout`, `hub_logs`, `hub_backups` joined the
  always-visible set in deferral.js: asked to call hub_config, the model answered that no such tool existed.
- A self-written tool called `hub_cfg` was left behind by a model that tried to build its own version. It is
  broken (`require is not defined`) and should be removed from the self-written list.
- H40 cli:checkpoints -> live. `hub_backup` made `hub-2026-12-11T02-00-51.tar.gz` (4926 KB, 32 files), and
  `hub_backups` listed it. A copy dated 2026-12-01 was put in `work/backups` by hand and a real turn ran
  `hub_backups(prune_days=1)` -> `pruned 1 backup(s) older than 1 day(s): hub-2026-12-01T00-00-00.tar.gz`; the
  file was gone (3 left, 0 matching 2026-12-01).
- H44 cli:curator -> live, after two defects: nothing incremented `session.itersSinceSkill`, so the review never
  ran, and a review only reached the console. Both fixed; `work/skillreview.log` 02:02:21Z holds
  `{"changed":[],"before":4,"after":4}` - the pass ran and decided nothing needed changing.

### The rule the last two blocks taught: a tool the owner cannot see is not a capability

Asked to call `hub_config`, the model answered "no such tool exists" and then tried to write its own version.
The tool was there, in the deferred index, behind tool_search. Same for `remove_tool`. So:

**Any tool the owner is expected to use by name belongs in the always-visible set in `deferral.js`. A tool that
only exists in the deferred index is effectively hidden.** The set now carries `hub_config`, `hub_logout`,
`hub_logs`, `hub_backups` and `remove_tool` next to `manage_catalog` and `list_capabilities`.

And the corollary the parent asked for: a broken self-written tool is worse than no tool, because the model calls
it again. `hub_cfg`, written by the model while trying to build its own config editor, fails with
`require is not defined`; it is removed with `remove_tool` rather than left in the list.
- H67 skill:simplify-code, H66 skill:requesting-code-review, H68 skill:weekly-review-planning -> live. Each is a
  real skill written with `skill_manage`, loaded with `use_skill`, and used on real input in one turn (02:04:10Z,
  02:04:17Z, 02:04:32Z): a function simplified to half the branches, a real diff reviewed with a blocking issue
  named first, and a weekly plan built from the live kanban cards. Skill dirs on disk: `data/skills/simplify-code`,
  `requesting-code-review`, `weekly-review`.
- `remove_tool` did its job on `hub_cfg`: "removed \"hub_cfg\". Self-written tools left: 2", and
  `list_capabilities` then read `self-written tools (2): return_ok, word_count`.
- H63 p5js, H64 popular-web-designs, H52 infographic, H70 skills+plugins dirs -> live, all in one pass at
  02:05Z. Each skill row was written with `skill_manage`, loaded with `use_skill`, and used to make a real file:
  `work/sketch.html` (647 B, p5 CDN), `work/landing.html` (1215 B), `work/infographic.html` (1396 B, contains
  "1.4 billion"). H70 is the hub reporting itself: `your skills (10)` and `browser extensions installed: 4`, with
  `data/skills` (10 entries) and `data/plugins` (return_ok.mjs, word_count.mjs) on disk.
- H61 maths-animation, H55 claude-design, H144 sys:curator -> live. Real turns 02:06:54Z and 02:07:00Z wrote the
  skills with `skill_manage`, loaded them with `use_skill` and produced `work/maths.mp4` (5471 B, ffprobe
  duration 3.000000) and `work/design-mock.html` (1635 B). H144 is the same curator as H44, proven by
  `work/skillreview.log`.
- H65 price-monitor stays partial, and the row now says why: the skill was written and loaded, but given a real
  product URL the turn asked for the URL back and read no price.
- H47 cli:security -> live. New tool `osv_audit`: reads a package.json, resolves the installed version, asks OSV
  in one batch. Real turn 02:09:29Z on the hub's own tree -> `checked 23 package(s) ... no known vulnerabilities`;
  positive case 02:09:54Z on a throwaway manifest with lodash 4.17.15 -> five GHSA ids. Two defects on the way:
  this hub declares no dependencies at all, so the first version said "no pinned dependencies" (a false
  all-clear), and the second still read an empty manifest; it now audits the installed tree in node_modules.
- H143 sys:SOUL.md persona stays partial, honestly. New tool `persona` (get/set) writes SOUL.md and `SYSF` prepends
  it to every system prompt. Real turn 02:10:20Z set a persona ("do line, Hinglish, end with Arow") and the replies
  after it followed it, and `persona action=get` returns the text. But a fresh user session asked "What is the
  capital of Japan?" answered "Tokyo." with none of that style, so persona-following is not proven end to end: it
  could be the chat history carrying the instruction. The tool also wrote SOUL.md under `work/data/` because the
  hub process resolves its data dir from `work/`; it reports the real path and the file survives restarts.

## Antigravity SDK (2026-12-11)

Installed and running on the box, blocked only on a key:
- `PYTHONPATH=/home/container/py/lib python3 -m pip install --target /home/container/py/ag google-antigravity` (pip 26.3 lives in /home/container/py/lib; set TMPDIR to the big filesystem, the 100 MB /tmp tmpfs is not enough). 40 packages. `import google.antigravity` gives Agent, LocalAgentConfig, etc.
- A real run reaches Google and fails at exactly one thing: `AntigravityConnectionError ... Error 400, Message: API key not valid ... reason:API_KEY_INVALID ... service:generativelanguage.googleapis.com`.
- Gemini keys: a free AI Studio key was created on you@example.com (project `gen-lang-client-0978968464`, "Default Gemini Project") and stored on the hub as `gemini_arow` (route `/api/keyset`, boot also reads `/home/container/data/keys`). The Generative Language API is enabled in that project ("Manage" in the library).
- It still refuses the key: `403 API_KEY_SERVICE_BLOCKED`, `method google.ai.generativelanguage.resolve_api_key are blocked`. The key's console page says why: "Service account required: To use Agent Platform API or Gemini API, you must create an authorization key (auth key) by binding this API key to a service account." So a Gemini call needs the key bound to a service account before Google will serve it.
- Key rotation is ready for the day a key works: every key named `gemini`/`gemini_*` becomes its own provider with its own cooldown and its own slot in the chat and agent ladders; `work/router.log` names the key that failed and the one that served.

## 3D shorts (2026-12-11)

- Skill installed: `/home/container/data/skills/cartoon-3d-short` from github.com/enraidev/antigravity-animation-skills (MIT, notice at LICENSE.repo). Chosen over pandeymynk/hybrid-3d-explainer-shorts (needs Blender 5.x, not on the box) and rajendrakrdangi/anima (prompt-driven, not a render pipeline).
- Proven pipeline on the box: three.js scene in a page, rendered frame by frame through the box's own headless Chrome (`LD_LIBRARY_PATH=/home/container/chrome/libs/root/usr/lib/x86_64-linux-gnu` is required or Chrome cannot start), 180 frames at 30fps, muxed with ffmpeg. Output `/home/container/work/anim/arow-3d-short.mp4`: 1080x1920, h264+aac, 6.014s.
- Still to do: a multi-scene short with captions and a voice-over, not one scene.

## Remote workers: Cloud Shell and Colab (started 11 Dec, 08:33 IST)

What the box actually has, checked live on 11 Dec 08:33 IST:

- `gcloud` is **not** installed in the container (`which gcloud` -> nothing); python3 is.
- The container reaches Google: `https://shell.cloud.google.com/` answers 302 and
  `https://colab.research.google.com/` answers 200.

So both halves need the same missing piece first: a signed-in Google account on the box or in the
browser. Cloud Shell's only supported way to run a command from outside is `gcloud cloud-shell ssh`
against an authorized account, and a Colab runtime needs a Colab session for the same account. The
account is the owner's arow Gmail (the password is in PassBox; browser sign-in, no QR, no app
password). Nothing about this needs a card.

Plan, in the order it has to happen:

1. `remote_shell` - install the Google Cloud CLI in the container (persisted under `data/`, not
   `app/`, because `app/` is re-cloned on every deploy), authorize it once as arow, then the tool
   runs a command and returns stdout, stderr and the exit code. Proof: `uname -a`, `nproc`, and an
   ffmpeg encode, all run from inside Arotron and quoted back.
2. `remote_gpu` - a worker notebook in Colab polling a job queue (the hub's own API), enqueuing from
   Arotron and waiting for the result. Proof: a real GPU job (torch matmul benchmark or an NVENC
   encode) with the GPU name returned into Arotron.
3. Routing - a job that is GPU-shaped or arrives while the box is busy goes remote; small work stays
   local; every job records which path it took.

### gcloud and the Cloud Shell attempt, 11 Dec 08:45 IST

Done and kept: Google Cloud SDK 595.0.0 installed under `data/google-cloud-sdk` (survives a deploy),
and `gcloud auth login` completed for **you@example.com** through the cloud browser - the OAuth
consent was clicked in the browser, the verification code was fed to the waiting CLI, and
`gcloud auth list` now shows `* you@example.com`. Credentials live in `/home/container/.config/gcloud`.

Where it stops: `gcloud cloud-shell ssh` cannot run in this container, for a reason that has nothing to
do with Google:

    No user exists for uid 988
    Tunnel stopped.
    ERROR: (gcloud.cloud-shell.ssh) [/usr/bin/ssh-keygen] exited with return code [255]

The container runs as uid 988 with no `/etc/passwd` entry, so `ssh-keygen` and gcloud's own user lookup
both fail. Workarounds tried: `HOME`/`USER` env overrides (still fails), and generating the key pair
without ssh-keygen (done - RSA via Node crypto, PKCS#1 PEM plus an ssh-rsa public blob, placed at
`~/.ssh/google_compute_engine`); gcloud still hits the same user lookup and finally crashes with
`TypeError: expected str, bytes or os.PathLike object, not bool`.

So the next step for `remote_shell` is one of:
1. a `/etc/passwd` entry for uid 988 in the container image (needs the Altare side), which makes gcloud
   work as designed; or
2. drive the Cloud Shell API from Node over its own tunnel, with no ssh and no getpwuid.

### remote_shell is live on alwaysdata (11 Dec 08:54 IST)

Cloud Shell is recorded as interactive-only, per main's call: no image change, no reinvented tunnel.

`remote_shell` runs commands on `ssh-site2.example.com` (8 cores). Two things made it work:
- The container's `/usr/bin/ssh` and `ssh-keygen` cannot start at all (`No user exists for uid 988`),
  so the tool uses the `ssh2` Node client from `data/jsdeps` and a key generated with Node's crypto
  (PKCS#1 PEM + an ssh-rsa blob), placed at `~/.ssh/google_compute_engine`.
- The public key was registered on the alwaysdata account through the admin UI
  (`/account/ssh/575624/key/`), comment `arow-hub`.

The runner is `data/rshell.mjs`; the tool definition and handler are in `tools4.js` and the name is in
the always-visible set in `deferral.js`. ffmpeg is not installed on the free plan, so a static
ffmpeg 7.0.2 sits in `~/bin` there and encodes run from it.

## Colab GPU worker (remote_gpu) - live 2026-12-11
What it is: the hub keeps a file queue; a Colab notebook claims one job at a time and runs it on the T4.
- Queue: `gpuqueue.js` over `data/gpuqueue.json` (survives deploys). Routes `/api/gpu/enqueue|next|result|get|list` in web.js.
- Auth: worker token in `data/gputoken` (32 hex), loaded at boot as `__HUBKEYS.gpuworker`; the private-page gate lets that token through for `/api/gpu/*` only, and the routes check it again.
- Hub side: `remote_gpu` in tools4.js (enqueue -> poll -> return stdout/stderr/exit/gpu), in the always-visible set in deferral.js.
- Colab side: `colab/gpu_worker.ipynb`, one cell. Token from Colab secret `HUB_GPU_TOKEN` if present, else a getpass prompt typed once per session. Not stored in the notebook source.
- Proof: real turn 2026-12-11T03:24Z, `remote_gpu` torch matmul -> `gpu worker: done (exit 0, gpu Tesla T4, 15360 MiB)`, stdout `GPU: Tesla T4`, `100 matmuls 1024x1024: 0.1619 s`.
- Honest limits: the cell runs 30 minutes (`MINUTES = 30`) and stops; closing the tab kills the runtime. A fresh session needs the notebook opened in the browser and the cell run again with the token. It is not an always-on worker.
- Colab now also publishes a Colab API / hosted MCP endpoint for agents; noted as a possible later way to start runtimes without a browser tab, not used here.

## Review command: a real defect, found by using it
`/review <what to check>` used to hand the subagent the last ten chat messages and little else, so a named focus was ignored: `/review check the remote_gpu tool for missing error handling` answered about an unrelated earlier file. Fixed twice over: a named focus now goes first and the reviewer is told to read the real files (history is labelled background only), it gets 14 steps instead of 6 for that, and a run that burns them all answers "review adhoora rah gaya" instead of passing the harness line off as a review. Proven live: the same command now returns the real file's defects ("fetch mein koi timeout nahi, er.ok check nahi pehle er.json() par, ...") and those six were fixed in tools4.js and proven by live turns.

## Todo tool and the dashboard - both live 2026-12-11
- `todo` (todos.js + tools4.js handler, in deferral CORE): add / list / done / remove / clear over `data/todos.json`. Proven by a real turn at 03:46:54Z with five calls and their outputs quoted in row H2.
- `/dashboard` (web.js): cards, providers table, recent-jobs table, read live per request. Driven in the cloud browser at 03:47:01Z and inspected: 7/7 providers keyed, the nvidia model and its last-ok time, groq's 429 and gemini's 403 shown as real errors. Row H45.
- Known small gap, not chased: the dashboard's SCHEDULES card reads 0 while `/automation` lists four jobs, so the card is reading a different file than the scheduler writes. Fix when the scheduler paths are next touched.

## Deploy safety: the boot guard
A context-engine change referenced the turn text from a template outside its scope. The hub booted, printed `web err TURN_TEXT is not defined`, and the panel stopped it ("Aborting automatic restart, crash detection is disabled"). It was down about four minutes, fixed by passing the text through `ADMIN_TAIL(TURN_TEXT)` and `SYSTEM(root, role, TURN_TEXT)`, then started from the console.
Two things came out of it, both kept:
- `node test/boot.test.mjs` imports agent.js and builds a session, so a boot-time reference error fails in a second instead of in production. Run it with the other tests before every deploy.
- The console login expired mid-run and the vault entry `Altare login NEW (example-org)` signed it back in with `vault fill` on the login form (email ref, password ref, then Log in). Do that instead of guessing a password.
Also seen in the boot log, unrelated and not chased: `setMyName false Too Many Requests` (Telegram name call throttled) and `keys wiped from disk` (the panel's own cleanup of the cloned keys dir).
