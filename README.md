# Desq

An exam-style math notebook that runs on your own computer. You write full solutions in the same math editor the Finnish matriculation exam uses (YTL's open-source editor), and Desq helps you check them:

- **Type math where your cursor is.** Press `Ctrl+E`, type `x^2`, `\frac`, `\sqrt` and it turns into math in place.
- **Check steps.** SymPy compares every formula with the previous one and flags lost solutions, extra solutions and equalities that don't hold.
- **Physics is checked as physics.** In a physics task a line such as `a = F/m = 12 N / 3,0 kg = 4,0 m/s²` is read with its units: each "=" is checked for unit and value, a rounded result agrees to the digits written, and a value has to follow from the formula and the values given on earlier lines. Write units as text or after a space (`12 N`); letters straight after a number (`12N`) can confirm a line but never fault it.
- **Grade answer** (optional). Claude grades the whole answer against marking guidelines you paste in: points per criterion, the exact steps that lost points, and what would earn full points. The written reasoning counts as in the real exam (wrong or missing justifications, false statements in the text and misjustified steps lose points); the language does not: answers can be written in any language, and the feedback is always in English. A **How to improve** section lists what would make the answer better, most important first, also when it already has full points (full points is not the same as a perfect answer), with a 0–100 quality estimate.
- **Tasks in English, Finnish one click away.** The **EN | FI** switch above the statement swaps between the English and the Finnish statement instantly; both can be edited. With an API key (in the cloud version: for the notebook owner only), editing one makes the other a few seconds after it is saved: English → Finnish with the Finnish math terms (derivaatta, kulmakerroin, määrätty integraali …), Finnish → English likewise. Formulas and images are kept as they are. A task that comes with both statements (`promptHtml` and `promptHtmlFi`) is not translated.

Everything stays on your computer: tasks, answers and grades are saved as JSON files in a folder you choose.

## Requirements

- macOS or Linux (Windows works through WSL)
- [Node.js](https://nodejs.org) 18 or newer
- Python 3.10 or newer

On a Mac with Homebrew: `brew install node python`

## Install and start

```bash
git clone https://github.com/lawyki/desq.git
cd desq
./start.sh
```

The first start installs everything (about a minute) and opens Desq at <http://localhost:5180>. On a Mac you can also double-click `Desq.command` in Finder.

To stop it, press `Ctrl+C` in the terminal.

## Turn on grading (your own API key)

Step checking works without any key. Grading uses the Claude API, which you pay for yourself.

1. Go to <https://console.anthropic.com>, sign in, and add a payment method under **Billing**.
2. Open **API Keys**, click **Create Key**, and copy the key (it starts with `sk-ant-`). You only see it once.
3. Open the file `.env` in the Desq folder (it is created on the first start; on a Mac: `open -e .env`).
4. Paste the key after `ANTHROPIC_API_KEY=` with no spaces or quotes, and save:
   ```
   ANTHROPIC_API_KEY=sk-ant-...
   ```
5. Restart Desq. The note under the buttons changes from "Grading off" to "Grading with …".

Keep the key private: `.env` is in `.gitignore`, so it is never committed. Never paste it into a chat or a screenshot. If it leaks, delete it in the console and make a new one.

Other settings in `.env`:

| Setting | What it does |
|---|---|
| `CLAUDE_MODEL` | `claude-sonnet-5-5` (default) or `claude-opus-5-5` for stricter, more expensive grading |
| `TRANSLATE_MODEL` | Model for the Finnish copy of task statements (default: `CLAUDE_MODEL`) |
| `PORT` | Port Desq listens on (default 5180) |
| `BASE_PATH` | Extra path the app is also served under, for a URL like `https://example.com/desq/` (default `/desq`; empty to turn off) |
| `DATA_DIR` | Where your tasks are saved (default `./data`). Point it at a synced folder (Google Drive, iCloud, Dropbox) to back them up |

## Writing answers so the steps can be checked

- `Ctrl+E` opens a formula, `Enter` inside a formula starts the next one on a new line, `Esc` closes it.
- One step per formula. Chains like `f'(x) = 3x^2 - 3 = 0` work: the computation part is checked as an identity, the last part as the equation.
- Text between formulas (`⇔`, `⇒`, `tai`, `ja`, `eli`, `joten`, `siis`, `a)`, `b)`, `Vastaus`) is taken into account; a label like `a)` starts a fresh chain. Inside a formula, `\text{eli}` splits it like `⇔`, and `\text{joten}` / `\text{siis}` like `⇒`.
- Define functions as `f(x) = ...`; later `f(2)`, `f'(x)` are expanded automatically.
- Decimal commas, `\pm`, `∨`, degrees and `lg` are understood.
- If a step is flagged and you don't see why, open **Read as** under it to see how the checker read your notation. Steps it can't verify are marked "Unverified", never "OK".

## Sets, tasks in parts, scored tasks and exams

- **Sets** group tasks: a course chat session, a homework sheet, a mock exam. Make one with "New set" (or select tasks in the sidebar and "Make a set from these"), drag tasks into it and reorder them (Alt+↑/↓), and step through it with J/K or Ctrl+←/→. The set view shows every task's points and status and the total. A set can have a course code (MAA02 ... MAA12, MAA18, FY1 ... FY8) to filter the sidebar by, and "University level" (`tier: "purple"`) for university-level sets: shown in purple and always drill.
- **Tasks in parts**: "Split into parts a), b)" gives each part its own statement (EN/FI), answer, points and step check; the task statement becomes the shared introduction and max points the sum of the parts. A grading gives points per part.
- **Drill or scored** (the Grading select): a drill task can be graded as often as you like. A scored task's first grading is its official score and locks; later gradings are practice. Use scored for YO-level tasks that test you, drill for the hardest learning tasks. In the cloud, a scored task's step checks wait for the official grading (as in the real exam); the grading still checks the steps.
- **Exams**: a set in exam mode has "Start exam", with a timer in the top bar (the set's time limit, default 360 min like the YO exam). Step checks are off unless allowed at the start, and the results stay hidden until "Submit exam" (or the end of the time, also if the app was closed). Then every task is graded in one go, those gradings are the official scores, and a result page shows the total and the strongest and weakest tasks in the graders' own words.
- **Feedback language** follows the EN | FI toggle: with FI on, the grader writes in Finnish with YTL's terms.

**Adding tasks from a course chat** (`POST /api/import`; in the cloud with a Google ID token in `Authorization: Bearer ...`): send `{ "tasks": [...], "set": {...} }`, or `{ "tasks": [...], "setId": "..." }` to add to a set that exists. Each task needs its own `id` (letters, digits and hyphens, e.g. `2026-12-07-maa02-04`), `title`, `subject`, `maxPoints` and `promptHtml`, and can bring `promptHtmlFi` and `guidelines`. Optional:

- `parts`: `[{ "label": "a", "maxPoints": 4, "promptHtml": "...", "promptHtmlFi": "..." }, ...]` for a task with sub-parts. The task's `promptHtml` is then the shared introduction and `maxPoints` becomes the sum.
- `gradingMode`: `"scored"` for YO-level testing tasks (math and physics); leave it out (drill) for the hardest olympiad-style learning tasks. `allowStepCheck: true` lets a scored task's step checks run before its official grading.

`set` makes a new set, or updates the one with the same `id`, and puts the tasks in it in the order sent: `{ "title": "MAA02 · polynomial inequalities, hard", "course": "MAA02", "subject": "Mathematics (long)", "description": "", "mode": "practice", "timeLimitMin": null, "tier": "purple" }` (`mode` is `practice` or `exam`; leave `tier` out unless the set is university level). Sending a task again with the same `id` replaces it, except that an official grading can never be changed or cleared.

## The interface

- **One shell, two characters.** A 48px header (sidebar toggle, logo, where you are, the Mathematics | Physics switch, Search with `Ctrl/⌘K`, light/dark) over a sidebar that folds away and panes that scroll on their own; the page itself never scrolls. Up to 1280px wide a task's results are tabs (Answer, Steps, Grade) with Check / Grade in a bar at the bottom, so the editor keeps its width; under 900px the sidebar is an overlay; on a phone a tab bar gives Today, Tasks, Review and Progress.
- **Not signed in** it is math-editor software: **Start** has the checked-answer example, a blank page, ready lobby tasks and the lobbies; the editor has a ribbon above the page (Formula, Text, ⇒, ⇔, the formula sheet, EN | FI, Copy link, Save as image), and your pages stay "In this browser". **Sign in** opens a dialog with Google's own button; the first sign-in creates the account.
- **Signed in** (and on your own computer) the same shell adds a restrained game layer: **Today** with a weekly goal (Settings), a three-step plan (continue, review, the next set), the map of your topics by level, milestones (only for finishing a level or full points on a scored task) and the activity of gradings, Drive syncs and imports; **Exams**, **Connections** (Google Drive, your own Claude through `/api/import` and `/api/export`) and **Settings**. No streaks, no XP: progress is points, done/total and levels.
- **Spaces.** Mathematics (∂, blue) and Physics (ħ, cyan) are separate: the accent, the logo, the lobbies, the sets, Review and Progress follow the space you are in. Each has its own home: mathematics starts from ready tasks, lobbies and the map of topics; physics starts from the model and the units, with the formula sheet by area, the constants and how a physics answer is built.
- **Finding things.** Every home ends with **Where things are** (each place and what it is for); **Find your way** (the `?` in the header, the sidebar, `#guide`) explains the screen, the places, the task page and the keyboard on one page. The sidebar says in a word what a place holds, and Search (`Ctrl/⌘K`) opens anything by name.
- **Areas.** Lobbies are coloured by their area (algebra x², trigonometry θ, proof ∴): the glyph tile, the strip on cards and the task head, and the map's cells. Status colours (OK, check, error) are never area colours.
- **About** (`about.html`, also "How it works" in the app) and **Privacy** (`privacy.html`) are public pages in both themes. The Terms of use are an unpublished outline in `docs/terms-draft.md`; the app shows no Terms link until `TERMS_URL` in `public/app.js` names the final page.

## Start automatically on a Mac (optional)

So you can just open <http://localhost:5180> any time, without starting anything:

```bash
./extras/install-macos-autostart.sh
```

It installs a LaunchAgent that starts Desq at login and restarts it if it stops. Logs go to `desq.log`. To remove it: `./extras/install-macos-autostart.sh --remove`.

## Using it from other devices (optional)

Desq only listens on `localhost`, and it has **no login of its own**. Anyone who can reach it can read your tasks and spend your API credit. To open it from a phone or another computer, put it behind a login with [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) and [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/):

1. In Cloudflare Zero Trust, create a tunnel, run the install command it shows on the computer running Desq, and add a public hostname (for example `projects.example.com`) pointing to `http://localhost:5180`.
2. Add a self-hosted Access application for that hostname with a policy that allows only your own email.
3. Open `https://projects.example.com/desq/`.

Your API key stays in `.env` on your computer; the web version is the same Desq, so grading works. As a safety net, Desq refuses requests that arrive through Cloudflare without an Access login (set `ALLOW_PUBLIC=1` only if you really want it open). Do not open the port to the internet directly. Desq also refuses a browser that reaches its port under a public domain name (a web page elsewhere could otherwise point its own name at your computer); if you open it that way on purpose, list the name in `ALLOWED_HOSTS` in `.env`.

## Run it in the cloud (optional)

To use Desq without keeping your own computer on, run it on Cloudflare: a Worker stores tasks and images in R2, and a container runs the SymPy checker and the formula renderer. The container sleeps when you are not using it, so on the Workers Paid plan this usually stays within the included usage. Everything is in `wrangler.jsonc`, `Dockerfile` and `cloud/`.

1. In the Cloudflare dashboard, create an R2 bucket named `desq-data`.
2. Create the Worker from this repository (Workers & Pages → Create → Import a repository). Workers Builds builds the container image for you, so you do not need Docker. Build command: `npm ci`, deploy command: `npx wrangler deploy`.
3. Add a custom domain to the Worker (Settings → Domains & Routes), for example `desq.example.com`.
4. In Google Cloud, create an OAuth client of type "Web application" with your domain under Authorized JavaScript origins. People sign in inside the app with "Sign in with Google".
5. In the Worker's settings, add the variables `GOOGLE_CLIENT_ID` (that OAuth client) and `OWNER_EMAIL` (your sign-in email; several, comma-separated, all open the same notebook), optionally `GOOGLE_EXTRA_AUDS`, `CLAUDE_MODEL`, `TRANSLATE_MODEL`, `GUEST_GRADES_PER_DAY` (default 10) and `FREE_GRADES_PER_DAY` (default 6), and the secret `ANTHROPIC_API_KEY`. For the Drive sync with no tab open, also the secrets `GOOGLE_CLIENT_SECRET` (the OAuth client's secret) and `DRIVE_TOKEN_KEY` (any long random string, e.g. from `openssl rand -base64 32`; changing it later means connecting Drive again). A Cloudflare Access login also works as a fallback: put a self-hosted Access application on the path `/access` only (e.g. `desq.example.com/access`; opening it signs you in and returns to the app) and add `ACCESS_TEAM_DOMAIN` (e.g. `yourteam.cloudflareaccess.com`) and `ACCESS_AUD` (the Access application's Audience tag).

Desq is free to use without signing in: the tasks are then kept in the visitor's own browser (IndexedDB), step checks work, and each visitor gets `FREE_GRADES_PER_DAY` gradings a day (counted by IP address; `/api/public/check` and `/api/public/grade` keep nothing). Signing in with Google keeps the tasks in R2, on every device, and turns on the two-way Google Drive sync; tasks written in the browser can then be moved into the account. Every signed-in email gets its own notebook: the owner's tasks live at the bucket root, everyone else's under `u/<hash>/`, and nobody can see another person's tasks. Other signed-in users grade with your API key, limited to `GUEST_GRADES_PER_DAY` gradings a day each; translation is only for the owner. Deleted tasks go to `trash/`.

Google ID tokens are only accepted when they were issued for `GOOGLE_CLIENT_ID` or for an audience listed in `GOOGLE_EXTRA_AUDS` (comma-separated).

Staying signed in: Google's ID token lasts an hour, and Safari cannot renew it quietly, so after the sign-in the Worker gives the browser its own session (`POST /api/session`, `cloud/session.mjs`): a random id in the `desq_session` cookie (HttpOnly, Secure, SameSite=Lax), of which R2 keeps only the SHA-256 at `sys/sessions/`. It lasts 60 days from the last use, and Sign out ends it on the server (`POST /api/session/end`). No extra secret is needed.

**Sync with Google Drive** (signed in, `docs/drive-two-way-sync.md`): Desq makes a `Desq` folder in My Drive (or in a folder you pick, when the read-only permission of Open from Drive is already given; the sync itself only asks for `drive.file`, which Google shows without the "unverified app" warning) with one Markdown file per task in `Mathematics/`, `Physics/` and `Other/`: front matter, `# title`, `## Task (EN)`, `## Task (FI)`, `## Marking guidelines`, `## Answer` (formulas as `$...$` and `$$...$$`, images as `![](../images/<name>)`), then the gradings, which are only written, never read. Edit a file in Drive (web, the Drive folder on your computer, any editor) and the task follows on the next pass; edit a task in Desq and its file follows. Edited on both sides between two passes: Desq keeps its version and saves the Drive version as a `(Drive copy ...)` file next to it, with a banner on the task. Each set gets a folder in its subject folder (`Mathematics/<set title>/`) with its task files and a `_set.md` that lists the tasks and scores (written by Desq, never read back): move a task file into another set's folder to move the task, or back into `Mathematics/` to take it out of its set; a deleted set's folder goes to `Desq/Trash` once its files have moved out. A task in parts adds `parts: a:4, b:8` to the front matter and `## a) Task (EN)`, `## a) Task (FI)` and `## a) Answer` for each part. Files dropped into `Desq/Inbox` become tasks once (a `.md` in the task format directly, anything else through the same Claude call as Open from Drive). Nothing is deleted: deleted tasks move their file to `Desq/Trash`, trashed files move their task to the Desq trash. `Desq/images` holds the pasted images and `Desq/data` the full task JSON (replacing the old one-way `Desq backup` folder, which is left as it was). The sync runs in the open tab (`public/drivesync.js`, state in `meta/drive-sync.json` through `GET/PUT /api/drive/sync-state`): 20 s after a save, every 5 minutes and on "Sync now".

**Sync with no tab open** (phase 2, on once the Worker has the secrets `GOOGLE_CLIENT_SECRET` and `DRIVE_TOKEN_KEY`): connecting Drive uses Google's authorization-code flow; the Worker trades the code for a refresh token (`POST /api/drive/connect`), stores it encrypted with AES-GCM at `meta/drive-refresh.enc` and hands the tab short-lived access tokens (`GET /api/drive/token`), so Drive never asks to sign in again. A Cron Trigger (`*/10 * * * *` in `wrangler.jsonc`) runs the same pass on the server for every connected notebook (listed in `sys/drive-users/`, no emails), skipped while an open tab has synced in the last 7 minutes (a closing tab tells the Worker, `POST /api/drive/tab-closed`, so the next pass goes ahead); tabs, devices and the server take turns through the lock `meta/drive-sync.lock` (`POST /api/drive/lock`, 2 minutes, renewed while a pass saves). "Disconnect" on the Google Drive card (Connections) revokes the token at Google and deletes it (`POST /api/drive/disconnect`); the folder and files stay. A permission withdrawn in the Google Account shows "Drive: connect again". Without the two secrets the sync works as before, in the open tab only, while Google's one-hour permission lasts. `npm test` runs the Markdown round trip on the tasks in `test/fixtures/` (set `DESQ_EXPORT` to an `/api/export` dump to test a whole notebook) and the sync pass against a fake Drive.

**Open from Drive** (signed in): browse your own Google Drive (read-only; Google shows an "unverified app" screen the first time) and pick a study file: PDF, Google Doc, Word, text, LaTeX, Markdown or an image. Claude splits it into separate tasks (English and Finnish statements for the owner; as written for others, `GUEST_IMPORTS_PER_DAY` files a day, default 5). Answers or solutions found in the file become the task's marking guidelines, each task links back to its file, and opening the same file again only adds tasks that are not in Desq yet. Sub-parts a), b), c) of one exercise stay together as one task in parts. With "Put the new tasks in a new set" (on by default) they become a set named after the file.

To keep a plain-file copy of your notebook, `GET /api/export` with a Google ID token (`Authorization: Bearer ...`) returns that user's tasks. From Google Apps Script: `UrlFetchApp.fetch(url + '/api/export', { headers: { Authorization: 'Bearer ' + ScriptApp.getIdentityToken() } })` (add the `openid` and `userinfo.email` scopes to the manifest). The token's audience is the OAuth client of the script's Google Cloud project: add it to `GOOGLE_EXTRA_AUDS`.

A task JSON can carry the Finnish statement itself in `promptHtmlFi` (next to the English `promptHtml`); `promptFiSourceHash` and `promptFiHash` (SHA-256 of the English and the Finnish statement when they were last in sync) tell which one changed.

## How it's built

- `server/` Node/Express server: serves the editor, renders formulas with the exam's MathJax setup, stores tasks, calls the Claude API for grading
- `checker/stepcheck.py` SymPy step checker (runs as a background worker)
- `public/` the notebook UI (plain JavaScript)
- `tests/browser/` browser tests (Playwright, with mocks for Claude, Google and the containers): `npm run test:browser` runs them all; to run one, see `tests/browser/README.md`

## Credits and licences

- Desq is released under the MIT licence (see `LICENSE`).
- The math editor is YTL's [rich-text-editor](https://github.com/digabi/rich-text-editor) (MIT), installed from npm. The formula input uses [MathQuill](https://github.com/mathquill/mathquill) (MPL-2.0) through that package.
- Desq is not made, approved or supported by the Matriculation Examination Board (YTL). "Abitti" is their trademark.

## Lobbies

Ready tasks come in **lobbies**: whole areas (Algebra I, Trigonometry I, …), each split into narrow topics, each topic into level sets: **I** (book level, grey dot), **II** (matriculation B level, scored, green), **III** (beyond the book, pink) and **mechanical** (long drills, white). Purple lobbies are areas beyond high school and are always drill.

- Content: `lobbies/index.json` (the lobby order), `lobbies/<lobby>/lobby.json` (title, courses, kind, blurb, intro, topics, covers) and one Desq task file per task, `lobbies/<lobby>/<topic>/<level>[s<n>]-<nn>-<slug>.md`. A task's stable id is its packRef, `<lobby>/<topic>/<file name>`.
- `npm test` validates every file (`extras/lobbies.mjs`: both languages, guidelines starting with "Answer:", levels, topics, covers, unique packRefs); `node extras/lobbies.mjs` prints the same check. The cloud build (`cloud/build-assets.js`) writes `lobby-data/index.json` and `lobby-data/<id>.json`; the local server builds them on request.
- In the app the lobbies have their own page (Lobbies in the sidebar, `#lobbies`); a lobby shows its intro, a row per topic with a cell per level set (done/total, score) and "What this lobby covers". "Add" copies a lobby, topic or level set into the notebook (signed in or not); "Update" adds only the pack tasks the notebook lacks, by packRef, and never changes a task already there. The sidebar groups lobby sets as Lobby › Topic › sets; a task shows its breadcrumb.
- Public pages: `/lobbies` and `/lobby/<id>` (EN/FI, sealed answers, KaTeX); `/?lobby=<id>[&topic=<id>]` adds from there. The old `/packs/<id>` pages redirect to `/lobby/<id>`.
- **Sort my tasks into lobbies** (start screen, palette): tasks whose English statement matches a pack task (layout aside) get its packRef and move into its level set; answers, gradings and official scores stay. A preview comes first; Undo puts everything back. The progress page groups lobby sets by lobby › topic › level, and Review can be filtered by lobby.
- A Drive Inbox file with `lobby:`, `topic:` and `level:` (and `setNo:`) goes into that level set, made if missing.
