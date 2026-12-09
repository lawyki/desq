# Browser tests

Playwright scripts that drive the real app in Chromium. Most print `PASS` or `FAIL` per check and exit 1 when a check fails. They are separate from `npm test` (the unit tests in `test/`).

## Setup

Start Desq once with `./start.sh` (it installs the Node packages and the Python step checker), then:

```bash
npm install --no-save playwright axe-core
npx playwright install chromium
```

`axe-core` is only for the accessibility checks (`b9-axe`, `b9-look`, `c-lean`); without it those checks are skipped.

## Run

All local suites, each on a fresh notebook (about 20 minutes):

```bash
npm run test:browser
```

One suite: start Desq with `start.sh` in the mode the suite needs, then run the script:

```bash
tests/browser/start.sh worker
node tests/browser/grade-switch.mjs
```

`start.sh worker | out | p2 | signin | lean | lean-out | local | local-lean | stop` runs the Worker under `wrangler dev` on :8787 (configs in `config/`) or the local server on :5594. Claude, the grader and Google are mocks (`mocks/`, and the local server with `GRADER_MOCK=1` on :5590), so nothing is billed and no secret is needed. The Lean modes also need the real Lean checker: build it once with `docker build -t desq-lean:test checker/lean`. Screenshots and result files go to `tests/browser/shots/` (or `SHOTS_DIR`), logs and test data to `tests/browser/.state/`; both are git-ignored.

Settings for a run: `APP` (the address, default the suite's own), `NAME` (a label for the screenshot folder), `SIGNED_OUT=1` (the visitor's IndexedDB notebook: use with `start.sh out`), `DARK=1` (`c-lean`), `WAIT` (ms to wait for a grading, `grade-switch`).

## Suites

| Script | Start with | What it checks |
| --- | --- | --- |
| `parts-ui.mjs` | `worker` | tasks in parts, drill and scored tasks |
| `sets-ui.mjs` | `worker` | sets in the sidebar, set view, prev/next, course filter, multi-select |
| `exam-ui.mjs` | `worker` | exam mode |
| `drive-sync.mjs` | `worker` | Drive sync in the browser against a fake Drive (`LIVE=1`: the deployed front end) |
| `p2-api.mjs`, `p2-ui.mjs` | `p2` | Drive sync phase 2: code flow, Worker tokens, the scheduled pass, lock, Disconnect |
| `b1-palette.mjs` | `worker` | command palette and shortcuts sheet |
| `b2-versions.mjs` | `worker` or `out` | version history and Trash |
| `b3-search.mjs` | `worker` or `out` | search with highlights and filters |
| `b4-review.mjs` | `worker` or `out` | the Review queue, Try again, Duplicate |
| `b5-progress.mjs` | `worker` or `out` | the progress page (`MOCK=worker`, `local` or `none`: who answers the topic call) |
| `b6-formulas.mjs` | `worker` | the formula sheet |
| `b7-print.mjs` | `worker` or `out` | print and PDF |
| `b8-saving.mjs` | `worker` or `out` | the saving indicator, offline saves, restore after reload |
| `b9-look.mjs` | `worker` or `out` | dark mode, focus, Undo, skeletons, empty states, axe |
| `b9-axe.mjs`, `b9-kbd.mjs`, `b9-shots.mjs` | `local` | axe report, keyboard reach, screenshots (run `b9-look` with `APP=http://localhost:5594` first so there are tasks) |
| `grade-switch.mjs` | `worker`, `out` or `local` | a grading or check stays on its own task when you switch, several at once, the toast |
| `grade-set.mjs` | `worker` or `out` | "Grade answered" in a set: only new or changed answers, three at a time, scored tasks get their official score, hidden in exam sets |
| `history-chart.mjs` | `worker` | the History tab's score chart: heights true to the scores, the latest emphasised, points or per cent, tooltip, linked row, keyboard |
| `signin-session.mjs` | `signin` | staying signed in: one Google sign-in (mock ID tokens) gives a Worker session cookie that outlasts the one-hour token; Sign out ends it on the server |
| `lobbies.mjs` | `worker` or `out` | Lobbies: the public `/lobbies` and `/lobby/<id>` pages (EN/FI, sealed answers, covers, phone width), `/packs/algebra-1` redirecting, the home grid, the lobby view (a row per topic, a cell per level set), adding a topic from `/?lobby=&topic=` (names I, II, III, mechanical; level II scored; packRefs in order), no duplicates on a second add, Update bringing back only a missing task with other answers kept, the sidebar tree, breadcrumbs, previous/next and the palette jump |
| `lobbies-sort.mjs` | `worker`, `out` or `local` | "Sort my tasks into lobbies": the preview (matches, where they go, what stays), the move (packRefs, level sets, answers, gradings and the official score kept, unmatched tasks under Other sets), Undo (sets and packRefs back, the sets it made in the Trash), the progress page by lobby › topic › level and the Review lobby filter |
| `phone.mjs` | `worker` | phone layout (prints what it sees) |
| `c-api.mjs`, `c-lean.mjs`, `lean-switch.mjs` | `lean` (`c-lean` also `lean-out`) | Lean: formalise, approve, run, the Lean tab, runs kept per task |
| `c-grade.mjs` | `local-lean`, after `c-lean.mjs` | the grader gets the Lean summary only while the answer is the verified one |

These run against desq.lwyki.com and need no local start. They use real gradings, which count towards the day's free gradings for your IP: `live-parta.mjs`, `live-signedout.mjs`, `live-p2.mjs`, `c-live.mjs`, `gs-c-live.mjs`, `phone-live.mjs`.
