# Desq

An exam-style math notebook that runs on your own computer. You write full solutions in the same math editor the Finnish matriculation exam uses (YTL's open-source editor), and Desq helps you check them:

- **Type math where your cursor is.** Press `Ctrl+E`, type `x^2`, `\frac`, `\sqrt` and it turns into math in place.
- **Check steps.** SymPy compares every formula with the previous one and flags lost solutions, extra solutions and equalities that don't hold.
- **Grade answer** (optional). Claude grades the whole answer against marking guidelines you paste in: points per criterion, the exact steps that lost points, and what would earn full points.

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
| `GRADING_LANGUAGE` | Language of the feedback, e.g. `English` or `Finnish` |
| `PORT` | Port Desq listens on (default 5180) |
| `BASE_PATH` | Extra path the app is also served under, for a URL like `https://example.com/desq/` (default `/desq`; empty to turn off) |
| `DATA_DIR` | Where your tasks are saved (default `./data`). Point it at a synced folder (Google Drive, iCloud, Dropbox) to back them up |

## Writing answers so the steps can be checked

- `Ctrl+E` opens a formula, `Enter` inside a formula starts the next one on a new line, `Esc` closes it.
- One step per formula. Chains like `f'(x) = 3x^2 - 3 = 0` work: the computation part is checked as an identity, the last part as the equation.
- Text between formulas (`⇔`, `⇒`, `tai`, `a)`, `b)`, `Vastaus`) is taken into account; a label like `a)` starts a fresh chain.
- Define functions as `f(x) = ...`; later `f(2)`, `f'(x)` are expanded automatically.
- Decimal commas, `\pm`, `∨`, degrees and `lg` are understood.
- If a step is flagged and you don't see why, open **Read as** under it to see how the checker read your notation. Steps it can't verify are marked "Unverified", never "OK".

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

Your API key stays in `.env` on your computer; the web version is the same Desq, so grading works. As a safety net, Desq refuses requests that arrive through Cloudflare without an Access login (set `ALLOW_PUBLIC=1` only if you really want it open). Do not open the port to the internet directly.

## Run it in the cloud (optional)

To use Desq without keeping your own computer on, run it on Cloudflare: a Worker stores tasks and images in R2, and a container runs the SymPy checker and the formula renderer. The container sleeps when you are not using it, so on the Workers Paid plan this usually stays within the included usage. Everything is in `wrangler.jsonc`, `Dockerfile` and `cloud/`.

1. In the Cloudflare dashboard, create an R2 bucket named `desq-data`.
2. Create the Worker from this repository (Workers & Pages → Create → Import a repository). Workers Builds builds the container image for you, so you do not need Docker. Build command: `npm ci`, deploy command: `npx wrangler deploy`.
3. Add a custom domain to the Worker (Settings → Domains & Routes), for example `desq.example.com`.
4. Put a self-hosted Cloudflare Access application on that domain. Allow only your email for a private notebook, or "Everyone" to let anyone sign in with their own email.
5. In the Worker's settings, add the variables `ACCESS_TEAM_DOMAIN` (e.g. `yourteam.cloudflareaccess.com`), `ACCESS_AUD` (the Access application's Audience tag) and `OWNER_EMAIL` (your sign-in email; several, comma-separated, all open the same notebook), optionally `CLAUDE_MODEL`, `GRADING_LANGUAGE` and `GUEST_GRADES_PER_DAY` (default 10), and the secret `ANTHROPIC_API_KEY`.

Every signed-in email gets its own notebook: the owner's tasks live at the bucket root, everyone else's under `u/<hash>/`, and nobody can see another person's tasks. Other users grade with your API key, limited to `GUEST_GRADES_PER_DAY` gradings a day each. The Worker checks the Access login itself and refuses every request without one. Deleted tasks go to `trash/`.

To keep a plain-file copy of your notebook, `GET /api/export` with a Google ID token (`Authorization: Bearer ...`) returns that user's tasks; put a Bypass Access application on that one path. From Google Apps Script: `UrlFetchApp.fetch(url + '/api/export', { headers: { Authorization: 'Bearer ' + ScriptApp.getIdentityToken() } })` (add the `openid` and `userinfo.email` scopes to the manifest).

## How it's built

- `server/` Node/Express server: serves the editor, renders formulas with the exam's MathJax setup, stores tasks, calls the Claude API for grading
- `checker/stepcheck.py` SymPy step checker (runs as a background worker)
- `public/` the notebook UI (plain JavaScript)

## Credits and licences

- Desq is released under the MIT licence (see `LICENSE`).
- The math editor is YTL's [rich-text-editor](https://github.com/digabi/rich-text-editor) (MIT), installed from npm. The formula input uses [MathQuill](https://github.com/mathquill/mathquill) (MPL-2.0) through that package.
- Desq is not made, approved or supported by the Matriculation Examination Board (YTL). "Abitti" is their trademark.
