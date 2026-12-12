# A browser in a Codespace, with a live view you can open on your phone

A Codespace on this repo becomes a machine with a real Chromium on a virtual display, a live view of that
display served on a forwarded port, OCR that reads text off the live page, a monitor that reports page
changes, and a challenge path that stops the run and hands the page to you instead of trying to answer it.

Nothing here is a new way to solve a captcha. `captcha.js` already contains automated solving and is left
exactly as it is: nothing in this stack imports it or calls it.

## What runs

| Part | What it is | Where |
| --- | --- | --- |
| display | Xvfb on `:1`, 1366x900 | `.devcontainer/start-stack.sh` |
| VNC | x11vnc on the display, bound to `127.0.0.1:5900` | `.devcontainer/start-stack.sh` |
| live view | noVNC + websockify on `6080`, forwards to the VNC server | `.devcontainer/start-stack.sh` |
| browser | Chromium on `:1`, DevTools on `127.0.0.1:9222`, profile kept in `data/profile/main` | `.devcontainer/start-stack.sh --chrome` |
| OCR | tesseract reads a screenshot of the live page | `codespace/ocr.mjs` |
| page monitor | navigation, dialogs, frames, content changes, challenges | `codespace/dommon.mjs` |
| challenge handoff | detect, pause, show the live view, wait, resume | `codespace/challenge.mjs` |
| self-test | checks every part from inside the Codespace | `codespace/selftest.mjs` |

The hub's own browser code already runs headful when it finds a display, so the agent's browser and the
live view are the same screen: set `HUB_CHROME` to the Chromium on the box, keep `DISPLAY=:1`, and every
page the agent opens shows up in the live view.

## What it looks like

The browser running on the virtual display, and the same screen through the live view:

![Chromium on the virtual display](img/codespace-live-page.png)
![The same screen through the noVNC live view](img/codespace-novnc-live-view.png)

## Open it

1. On the repo page: **Code** -> **Codespaces** -> **Create codespace on main**. Pick the **2-core** machine
   (the container asks for 2 cores; the free size is enough).
2. Wait for the container to build. The last line of the setup log prints the live view address.
3. In the editor, open the **PORTS** tab, find port **6080** ("Live browser view (noVNC)"), right-click ->
   **Copy Local Address**, and open that link. On the phone, open the same address in Chrome and it works
   the same way.
4. To start the browser in the view: `bash .devcontainer/start-stack.sh --chrome https://example.com`, or
   just let the agent open a page.

The link looks like `https://<codespace-name>-6080.app.github.dev/vnc.html?autoconnect=1&resize=scale&path=websockify`.

Port 6080 is **private** by default, so opening it needs you signed in to GitHub. That is on purpose: the
view is the whole desktop, and anyone with the link can drive the browser. If you want a public port, set a
password first and then make the port public:

```bash
HUB_VNC_PASSWORD='something-only-you-know' bash .devcontainer/start-stack.sh --stop
HUB_VNC_PASSWORD='something-only-you-know' bash .devcontainer/start-stack.sh
```

## Plain Codespace, without rebuilding the container

If you already have a Codespace you do not want to recreate, one script does the same work in place:

```bash
bash scripts/codespace-bootstrap.sh
# or, with a page open in the browser straight away:
bash scripts/codespace-bootstrap.sh --chrome https://example.com
```

It installs whatever is missing, installs the node deps, writes the environment into `~/.bashrc` (between
two `# >>> codespace-browser` markers, so it is easy to remove), starts the display and the live view, and
prints the address.

## The three tools

OCR, the monitor and the challenge handoff all attach to the browser on port 9222 (`HUB_CDP_URL`), so they
read the page the agent is on rather than opening a second browser.

```bash
node codespace/ocr.mjs --page                      # text from the live page
node codespace/ocr.mjs --page --clip 0,0,900,400   # text from one region
node codespace/ocr.mjs --file shot.png --json      # text from an image on disk

node codespace/dommon.mjs --seconds 60             # page events for a minute, one line each
node codespace/dommon.mjs --seconds 0 --out data/codespace/dom-events.jsonl

node codespace/challenge.mjs --detect --html '<div class="cf-turnstile"></div>'   # structure only
node codespace/challenge.mjs --wait 600            # pause on a challenge, wait up to 10 minutes
```

In the loop, the same three are functions:

```js
import { attachMonitor } from './codespace/dommon.mjs';
import { challengeOnPage, pauseForHuman, resumeNote } from './codespace/challenge.mjs';

const mon = attachMonitor(page, { onEvent: (e) => log(describeEvent(e)) });

const challenge = await challengeOnPage(page);
if (challenge) {
  const r = await pauseForHuman(page, { step, last, out, onPause: (p) => tellHim(p.liveUrl) });
  if (!r.resumed) return stop('parked: ' + r.reason);
  last = resumeNote(r.checkpoint);   // continue the same task, reading the page again first
}
```

While `pauseForHuman` is waiting, do not send other browser commands at that page: he is using it.

## How the challenge path behaves

1. It looks at the page's structure: the widget iframes and containers for Turnstile, reCAPTCHA, hCaptcha
   and FunCaptcha, and captcha-named fields or containers that actually take an answer. A container that is
   present but hidden does not count. An article that merely talks about captchas does not count, and
   neither does a picture with "captcha" in its URL unless it sits in a form or next to the field that
   takes the answer.
2. When it finds one it stops: it screenshots the page into `data/challenges/`, writes
   `data/checkpoints/<id>.json` with the fields the hub's job resume path already uses (`step`, `last`,
   `out`) plus the kind, the URL, the screenshot and the live view link, and gives you the live link.
3. You clear the challenge yourself in the live view, on the real page, the way you normally would.
4. It polls the page until the challenge is gone (15 minutes by default), then records the resume and hands
   the loop `resumeNote(checkpoint)`: what it had done, that the page moved on because you cleared it, and
   that it should read the page again before continuing.
5. If the challenge is still there when the wait ends, the run stays parked at that checkpoint and says so,
   with the file it is parked at.

What it will not do: click the widget, tick the box, read the picture, call a solver, or send a vision model
at a grid. There is no code in this path that touches the challenge itself.

## Check it yourself

```bash
node codespace/selftest.mjs        # PASS/FAIL for each part, exit 1 if anything is wrong
```

It checks the display, x11vnc, that noVNC serves its page and completes the RFB handshake, that Chrome
answers on DevTools, that a page renders, that tesseract reads that page, that the monitor reports
navigation, and that a challenge in the page stops a run and lets it go when it is cleared.

## When something is off

| Symptom | Fix |
| --- | --- |
| Live view page loads but the screen is black | no browser is running on it: `bash .devcontainer/start-stack.sh --chrome` |
| `no Chrome at http://127.0.0.1:9222` | the browser is not up, or it died: `bash .devcontainer/start-stack.sh --chrome`, then `--status` |
| Port 6080 does not forward | run `bash .devcontainer/start-stack.sh --status`; the PORTS tab should list 6080, otherwise forward it by hand |
| `Xvfb did not create /tmp/.X11-unix/X1` | a stale lock from a killed server: `bash .devcontainer/start-stack.sh --stop` then start again |
| OCR returns nothing | check `tesseract --version`; a page that is still loading has nothing to read yet |
| Everything looks stuck | `bash .devcontainer/start-stack.sh --stop` and start again; logs are in `~/.codespace-browser/logs` |

## What this does not cover

- It is a Codespace, not the deployed hub: the agent loop still has to be told to use these three modules,
  and the hub's own `live_view` tool sends its own link. This branch gives the box and the tools; wiring the
  loop to prefer them is the next step.
- The free 2-core machine runs one Chromium comfortably. Two heavy pages at once will be slow, and a 4-core
  machine is a paid size.
- Codespaces stop themselves after 30 minutes idle by default. A stopped Codespace keeps the files, not the
  display.
