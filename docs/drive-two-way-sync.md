# Two-way Google Drive sync: spec

Status: phase 1 (two-way sync in the browser) and phase 2 (sync with no tab open: code flow, encrypted refresh token, a server pass every 10 minutes, Disconnect, privacy page) built and live on desq.lwyki.com (7 Dec 2026). Not yet shown live: done criterion 9 (all tabs closed, a Drive edit arrives within 10 min). Written 4 Dec 2026, against commit 4a0f1cb ("Open from Drive").

## Goal

A signed-in user picks one Drive folder. Every task in their Desq notebook appears there as a readable, editable Markdown file. Changes go both ways:

- Desq → Drive: editing a task in Desq updates its file.
- Drive → Desq: editing the file in Drive (Drive web, the Mac's Drive folder, any text editor, another Claude chat with the Drive connector) updates the task in Desq.
- New files dropped into the folder's `Inbox` become tasks.

Nothing is ever deleted on either side; "deleted" always means moved to a Trash folder.

Phase 1 syncs from the open browser tab, extending today's backup. Phase 2 adds a server-side sync that runs with no tab open.

## What exists today (do not break)

- `public/app.js`: `driveToken()`, `gd()`, `gdFind()`, `gdFolder()`, `gdPut()`, `driveSync()`, `renderDrive()` and `driveInit()`. Together they make a one-way backup: `/api/export` → a `Desq backup` folder with `<id>.json` files plus `images/`. It uses Google Identity Services token client with the `drive.file` scope and re-syncs every 5 min while the token lives (about 1 h).
- "Open from Drive" (`openDriveBrowser()`, `importDriveFile()`) uses `drive.readonly` (`DRIVE_READ`) to browse the user's Drive and split a file into tasks.
- Worker: `/api/drive` GET/PUT stores `meta/drive.json` `{folderId, folderName, lastSync}` in the user's scoped R2 prefix. `/api/export` and `/api/import` already exist. Tasks are `tasks/<id>.json`, deletes go to `trash/<id>.json`, images are `images/<sha1-16>.<ext>`.
- The owner (`OWNER_EMAIL`) also has an Apps Script backup ("Desq backup to Drive", 15-min trigger, folder `desk-data`). Leave it alone.
- Signed-out visitors keep tasks in IndexedDB (`idb`). Sync is for signed-in users only.

## Folder layout

The user picks the parent folder; Desq creates one folder `Desq` in it (default: My Drive root):

```
Desq/
  Mathematics/    <title> · <id8>.md     one file per task (subject Mathematics long/short)
  Physics/        <title> · <id8>.md
  Other/          <title> · <id8>.md     Chemistry, Biology, Other
  Inbox/          drop .md / .txt / .pdf / .docx / Google Docs here to make new tasks
  images/         pasted images, same names as in R2
  Trash/          tasks deleted in Desq
  data/           <id>.json, the full task JSON, written one-way (replaces "Desq backup")
```

With task sets (`docs/roadmap-sets-polish-lean.md`, part A), a set becomes a subfolder named after it, e.g. `Mathematics/MAA02 · polynomial inequalities/`, and also holds a `_set.md` with the set's title, course, description and task order. Ungrouped tasks stay directly in the subject folder. Moving a file between set folders in Drive moves the task between sets. Multi-part tasks use `## a) Task (EN)`, `## a) Answer` and so on.

`<id8>` is the first 8 characters of the task id. It keeps names unique, and the file is matched by Drive file ID anyway, so the user may rename or move files inside `Desq/` freely.

Scope note: under `drive.file`, Desq can read and write the files and folders it created, and Drive file IDs survive edits, renames and moves. So `Desq/` and everything Desq wrote in it stays reachable. `Inbox/` files are created by the user, so reading them needs `drive.readonly`. That is already granted when the user has used Open from Drive; otherwise ask for it the first time the Inbox has to be read.

Choosing the parent folder: reuse the existing Drive browser in a "pick a folder" mode. Creating a child inside a folder Desq did not create may be refused under `drive.file`. Test that first. If it is refused, either use the Google Picker with `setSelectFolderEnabled(true)` (picking grants access), or create `Desq/` in the root and tell the user they can move it anywhere afterwards (moving keeps access).

## Task file format

UTF-8 Markdown with YAML front matter. Math is `$...$` inline and `$$...$$` display (LaTeX), images are relative links.

```markdown
---
desq: 1
id: 3f9c2a7e-...
subject: Mathematics (long)
source: K2025 task 5
maxPoints: 12
updatedAt: 2026-12-04T09:31:00.000Z
---

# Extreme values of a cubic

## Task (EN)

Find the extreme values of $f(x)=x^3-3x+1$ on $[-2,2]$.

## Task (FI)

Määritä funktion $f(x)=x^3-3x+1$ ääriarvot välillä $[-2,2]$.

## Marking guidelines

2 p: derivative correct. ...

## Answer

$f'(x)=3x^2-3$

![](../images/a1b2c3d4e5f60718.png)

<!-- Everything below is written by Desq and ignored when reading the file back. -->

## Gradings

- 2026-12-03 10:14 · 10/12 · ...
```

Field mapping:

| File | Task JSON |
|---|---|
| `# heading` | `title` |
| front matter `subject`, `source`, `maxPoints` | same names |
| `## Task (EN)` | `promptHtml` |
| `## Task (FI)` | `promptHtmlFi` |
| `## Marking guidelines` | `guidelines` (plain text) |
| `## Answer` | `answerHtml` and `answerText` |
| `## Gradings` and below | read-only, regenerated from `gradings` |

`lastCheck`, `gradings` and translation hashes never come from the file. They are always kept from the Desq side; `data/<id>.json` carries them.

### HTML ↔ Markdown conversion (new module, `public/mdconv.js`)

- Formulas: the editor stores a formula as `<img src=".../math.svg?latex=<urlencoded>" alt="<latex>">`, display formulas inside their own block. Convert to `$latex$` and `$$latex$$`, and back.
- Images: `<img src="/images/<name>">` ↔ `![](../images/<name>)`.
- Paragraphs, `<br>`, and plain text ↔ blank-line-separated Markdown. Keep it to what the rich-text editor produces; anything unknown is passed through as inline HTML so nothing is lost.
- Round-trip test: for every task in a dump, `md → html → md` must be stable and `html → md → html` must render the same items as `extractItems()`. Add `npm test` cases with real tasks.

## Sync algorithm (Phase 1, in the browser)

State per user in R2, `meta/drive-sync.json`, read and written through new Worker routes `GET/PUT /api/drive/sync-state`:

```json
{
  "folderId": "...", "subfolders": {"Mathematics": "...", "Physics": "...", "Other": "...", "Inbox": "...", "images": "...", "Trash": "...", "data": "..."},
  "files": { "<taskId>": { "fileId": "...", "md5": "<md5Checksum of the file as last synced>", "taskUpdatedAt": "<task.updatedAt as last synced>" } },
  "inboxDone": { "<driveFileId>": "<taskId or 'skipped'>" },
  "lastSync": "..."
}
```

One sync pass:

1. List `Desq/` recursively with `files.list` (`q: '<id>' in parents and trashed=false`, fields `id,name,md5Checksum,modifiedTime,parents,mimeType,trashed`). For each recorded task file, also fetch it by ID, so a file the user moved out of `Desq/` or trashed is still found.
2. For each task in `/api/export` and each record in `files`:
   - `desqChanged = task.updatedAt !== rec.taskUpdatedAt`
   - `driveChanged = file.md5Checksum !== rec.md5`
   - No record yet: create the file, record it.
   - Only Desq changed: rewrite the file (`gdPut` with the existing ID).
   - Only Drive changed: parse the file and `PUT /api/tasks/<id>` with the editable fields only. Then save the server's new `updatedAt` and the file's md5 into the record. Do not rewrite the file in the same pass, so a pass never loops.
   - Both changed: **conflict**. Desq keeps its version and the file is rewritten from Desq. Before that, the Drive version is saved as `<title> · <id8> (Drive copy <yyyy-mm-dd hh.mm>).md` next to it, and the task gets a banner in Desq: "Edited in Drive and in Desq at the same time; the Drive version was saved as a copy". Store the copy's file ID on the task as `driveConflict` so the banner can link to it, and add a "Dismiss" button.
   - Task gone from Desq (in R2 `trash/`): move the file into `Desq/Trash/`, drop the record.
   - File trashed in Drive or missing: move the task to Desq trash (`DELETE /api/tasks/<id>`, which already moves rather than deletes), drop the record. Exception: if the task also changed in Desq since the last sync, recreate the file instead of trashing.
3. Inbox: for each file in `Inbox/` that is not in `inboxDone`, read it the same way `importDriveFile()` does. A `.md` in the task format above (front matter `desq: 1`) becomes exactly one task, with no Claude call. Anything else goes through the existing split-into-tasks Worker call. Record the result in `inboxDone`. Desq cannot move or rename the user's own file under `drive.file`, so it stays where it is; `inboxDone` is what stops it being imported twice.
4. Images: upload any image in `/api/export` that is missing from `images/`. Images are content-addressed, so they never conflict. An image link in a Drive edit that points at a name R2 lacks is fetched from `Desq/images/` and uploaded through `/api/images`.
5. `data/<id>.json`: write when the task changed (same size check as today).
6. Save the sync state and `lastSync`.

Parse failures: if a file no longer parses (front matter broken, headings renamed), skip it, keep the task as it is, and list it in the sidebar status ("1 file in Drive could not be read") with a link to the file. Never overwrite a file Desq could not parse.

Rate and size: batch the listing calls; at a few hundred tasks a pass should be well under Drive's per-user quota. Debounce: run a pass 20 s after the last local save, every 5 min while the token is valid, and on "Sync now".

Migration: the first time a user who has the old `Desq backup` folder opens the new sync, create `Desq/` and fill it. Leave `Desq backup` untouched and tell the user once that it can be removed by hand. Replace `meta/drive.json` with `meta/drive-sync.json`, keeping `/api/drive` working for one release.

UI (sidebar, `#drive`):
- Signed in, not set up: "Sync with Google Drive".
- Set up: "Drive · synced 09:31 · Sync now · Open folder".
- Syncing: "Syncing…".
- Problems: "Drive: sign in again" / "1 conflict" / "1 file unreadable", each linking to what needs a look.

## Phase 2: sync without an open tab

Needed for "it just syncs" when no Desq tab is open.

- Switch the Drive connect step to the OAuth authorization-code flow (`google.accounts.oauth2.initCodeClient`, `access_type=offline`, `prompt=consent`). The Worker exchanges the code at `https://oauth2.googleapis.com/token` and stores the refresh token encrypted (AES-GCM, key in a Worker secret `DRIVE_TOKEN_KEY`) at `meta/drive-refresh.enc` in the user's prefix.
- The client secret goes in as a Worker secret `GOOGLE_CLIENT_SECRET`. Tiger pastes it into the Cloudflare dashboard himself; the coding session never reads, prints or copies it.
- Move the sync algorithm into a shared module the Worker can run. Add a Cron Trigger (`*/10 * * * *`) that walks the users who have `meta/drive-refresh.enc` and runs a pass for each, with the same state file, so browser and server passes interleave safely. Use an R2 lock object `meta/drive-sync.lock` with a 2-min expiry.
- "Disconnect Drive" revokes the token (`https://oauth2.googleapis.com/revoke`) and deletes `meta/drive-refresh.enc`. This one deletion is allowed: it is a credential, not user content.
- Update `public/privacy.html`: offline access, what is stored, and how to disconnect.
- The OAuth app is in production with `drive.file` and `drive.readonly`. Adding offline access does not need a new scope, but check the consent screen still passes without verification.

## Tests and done criteria

1. Edit a task's answer in Desq: the `.md` in Drive changes within one pass.
2. Edit the `.md` in Drive web and in the Mac's Google Drive folder: Desq shows the change after "Sync now", and step checks and gradings are untouched.
3. Edit both sides between passes: the Drive copy file appears, the banner shows, and nothing is lost.
4. Delete in Desq: the file moves to `Desq/Trash/`. Trash the file in Drive: the task moves to Desq trash.
5. Drop a `.md` in the task format and a PDF into `Inbox/`: both become tasks exactly once, also after many passes.
6. Paste an image in Desq: it appears in `images/` and the `.md` link works in a Markdown viewer.
7. Round-trip tests in `npm test` pass on all tasks of Tiger's notebook (export it with `/api/export`).
8. A signed-out visitor sees no Drive sync; Open from Drive and the owner's Apps Script backup still work.
9. Phase 2: close every tab, edit a file in Drive, and the task updates within 10 min.

## Ground rules for the session building this

- Never print, paste or read the Anthropic API key or the Google client secret; Tiger pastes secrets himself.
- Never delete user content in R2 or Drive: move to Trash folders instead.
- Don't touch OneDrive.
- Commit to `main` of lawyki/desq (pushes deploy automatically) in small steps. Phase 1 must ship and be tested before Phase 2 starts.
