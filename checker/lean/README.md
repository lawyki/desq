# The Lean checker

Part C of `docs/roadmap-sets-polish-lean.md`: Lean 4 with Mathlib checks the formal skeleton of a student's answer.

- `server.mjs`: a small HTTP server that keeps one Lean REPL warm with `import Mathlib` already done.
  `GET /health` (also starts Lean if it was stopped), `POST /check {source, theorem?}` →
  `{ok, messages[{line, col, endLine, endCol, severity, text}], sorries, axioms, ms, lean, mathlib}`.
  A check is `ok` only with no errors, no `sorry`, and no axioms beyond `propext`, `Classical.choice` and `Quot.sound`.
  One check at a time; a check that takes more than 60 s, or makes Lean grow past 11 GB, restarts Lean.
- `Dockerfile`: elan, the toolchain in `lean-toolchain`, Mathlib and the REPL at the revisions in
  `lake-manifest.json`, with Mathlib's build cache (`lake exe cache get`). Only the files the REPL reads are kept
  (8.2 GB; the image is about 8.5 GB, 2.7 GB compressed).
- The rules around it (safety checks, the Lean file, mapping Lean's messages to the student's steps) are in
  `public/lean.js`; the Claude prompts are in `server/leanflow.mjs`.

## In the cloud

`wrangler.jsonc` runs the image as the container class `LeanCompute` (instance type `standard-4`: 4 vCPU, 12 GiB,
20 GB disk; one instance; asleep after 10 minutes, which needs `server.mjs` to exit on SIGTERM because it runs as process 1).
Measured on desq.lwyki.com: the very first start after a new image about 4 minutes (pulling the image, then 47 s to
load Mathlib), a wake from sleep about 1 minute (52 s of it Mathlib), and a whole check with Claude 25 to 35 s. The
image is not built on deploy: it is built once and pushed to
Cloudflare's registry under a fixed tag, and `wrangler.jsonc` names that tag. To change it (a new Lean or Mathlib,
or a change to `server.mjs`):

1. Update `lean-toolchain`, `lakefile.toml` and `lake-manifest.json` together (Mathlib's tag must match the toolchain).
2. Build: `docker build -t desq-lean:<tag> checker/lean` (behind a TLS-intercepting proxy, add
   `--network host --secret id=ca,src=<ca.crt> --build-arg HTTPS_PROXY=$HTTPS_PROXY`). It downloads about 5 GB.
3. Try it: `docker run --rm -p 8080:8080 --memory 12g desq-lean:<tag>`, then `curl localhost:8080/health` until
   `ready` is true, and run `node checker/lean-tests/run.mjs http://localhost:8080`.
4. Push: `npx wrangler containers push desq-lean:<tag>` (needs a Cloudflare API token with Containers edit), or log in
   to `registry.cloudflare.com` with a short-lived credential from the Containers API
   (`POST /accounts/{account_id}/containers/registries/registry.cloudflare.com/credentials`) and `docker push`.
5. Put the new tag in `wrangler.jsonc` (`containers[].image` of `LeanCompute`) and push to `main`.

## Locally

Run the checker anywhere Lean and the REPL are installed, or the image as above, and start the Desq server with
`LEAN_URL=http://localhost:8080` (and `ANTHROPIC_API_KEY`). With `GRADER_MOCK=1` and no `LEAN_URL` the Lean tab
gives made-up results, for tests.
