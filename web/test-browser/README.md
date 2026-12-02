# Testing the page in a real browser (headless Chromium)

These scripts drive headless Chromium through [Playwright](https://playwright.dev/). They were last run with Node 24 and Playwright's Chromium headless shell on Linux aarch64.

```sh
# once, in a working folder of your choice
npm init -y && npm install playwright && npx playwright install --with-deps chromium

# the served site is web/ itself (the kernel and the world are committed)
# start the server and the browser in the same command if your shell kills background processes between commands
(node serve.mjs .. 8080 &) && sleep 1 && node live.mjs 90 shots
```

If Chromium fails to start because of a missing system library (for example `libXdamage`), install it with your distribution's package manager. Without root access, you can extract it from the official package and point `LD_LIBRARY_PATH` at it.

`serve.mjs` serves the right MIME types (.mjs, .wasm), range requests and the COOP/COEP headers. `live.mjs` opens `/?live` (the default mode is live too; `replay.mjs` and `click.mjs` open `/?replay`), records the world's state and the console every 5 s, and takes two screenshots (at 30 s and at the end).

`replay.mjs` takes desktop and mobile screenshots of spectator (replay) mode.

## Clicks and interactions: `click.mjs`

```sh
(node serve.mjs .. 8080 &) && sleep 1 && node click.mjs 20 shots
```

Opens the page in replay mode, on desktop (mouse) and then on mobile (touch), waits 20 s, clicks the center of the largest territory and checks that the follow panel is visible and on screen, clicks empty space and checks for the help message, tries "Meteorite" (which explains that this is a replay), opens "under the hood", and checks that there are no JavaScript errors. Screenshots: `click-<desktop|mobile>-<follow|hood>.png`.
