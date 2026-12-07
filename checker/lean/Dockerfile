# syntax=docker/dockerfile:1.7
# The Lean checker of Desq (part C): Lean 4, Mathlib and the Lean REPL, pinned to the versions in lean-toolchain and
# lake-manifest.json, with a small Node server (server.mjs) that keeps one REPL warm with Mathlib imported.
#
# Built by hand, not by Workers Builds: the image is about 8 GB, so it is pushed once to Cloudflare's registry under a
# fixed tag and wrangler.jsonc points at that tag (see checker/lean/README.md).
#
#   docker build -t desq-lean:v4.36.0 checker/lean
#
# Behind a TLS-intercepting proxy, pass its CA as a build secret (used in the build stage only, never shipped):
#   docker build --network host --secret id=ca,src=/path/to/ca.crt \
#     --build-arg HTTPS_PROXY=$HTTPS_PROXY -t desq-lean:v4.36.0 checker/lean

FROM buildpack-deps:bookworm-scm AS build
WORKDIR /src
COPY lean-toolchain lakefile.toml lake-manifest.json ./
# One step, so the full build tree (about 20 GB) never becomes a layer: only /out (what the REPL reads) is kept.
# The REPL needs, per module, .olean, .olean.server, .olean.private, .ir and .ir.sig; sources, .ilean, C files,
# traces and static libraries are left behind.
RUN --mount=type=secret,id=ca,required=false \
  set -eux; \
  if [ -s /run/secrets/ca ]; then cat /run/secrets/ca >> /etc/ssl/certs/ca-certificates.crt; fi; \
  curl -sSfL https://raw.githubusercontent.com/leanprover/elan/master/elan-init.sh -o /tmp/elan-init.sh; \
  sh /tmp/elan-init.sh -y --no-modify-path --default-toolchain "$(cat lean-toolchain)"; \
  export PATH="$HOME/.elan/bin:$PATH"; \
  lake exe cache get; \
  lake build REPL/repl; \
  keep() { (cd "$1" && find . -type f \( -name '*.olean' -o -name '*.olean.server' -o -name '*.olean.private' -o -name '*.ir' -o -name '*.ir.sig' \) -print0 | tar --null -cf - -T -) | (mkdir -p "$2" && cd "$2" && tar -xf -); }; \
  for p in .lake/packages/*; do if [ -d "$p/.lake/build/lib/lean" ]; then keep "$p/.lake/build/lib/lean" "/out/lib/$(basename "$p")"; fi; done; \
  TC="$(dirname "$(dirname "$(elan which lean)")")"; \
  keep "$TC/lib/lean" /out/toolchain/lib/lean; \
  mkdir -p /out/bin /out/toolchain/bin; \
  cp .lake/packages/REPL/.lake/build/bin/repl /out/bin/repl; \
  cp "$TC/bin/lean" /out/toolchain/bin/lean; \
  lean --version > /out/LEAN_VERSION; \
  git -C .lake/packages/mathlib rev-parse HEAD > /out/MATHLIB_REV; \
  rm -rf /src/.lake "$HOME/.elan" "$HOME/.cache"; \
  du -sh /out

FROM node:22-bookworm-slim
COPY --from=build /out /opt/lean
COPY server.mjs /opt/lean/server.mjs
# server.mjs builds LEAN_PATH (every package's modules, then Lean's own) and LEAN_SYSROOT from this layout
ENV LEAN_HOME=/opt/lean PORT=8080 HOST=0.0.0.0 NODE_ENV=production
EXPOSE 8080
CMD ["node", "/opt/lean/server.mjs"]
