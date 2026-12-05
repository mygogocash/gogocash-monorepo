# GoGoCash API — multi-stage build.
#
# BUILD CONTEXT = monorepo ROOT (not apps/api). Build with:
#   docker build -f apps/api/Dockerfile -t gogocash-api .
# This lets `npm ci` use the single root package-lock.json that pins the
# whole workspace, then build only the gogocash-api workspace.

# ── Stage 1: build ───────────────────────────────────────────────────────────
FROM node:26.5.1-alpine@sha256:233761595746769ebfdb6090f44fc7cdf818ae0ce62d2b37e0367723b9823e36 AS build
WORKDIR /app

# Build is `swc src -d dist` (native, ~100ms) since the TS 7 upgrade — the old
# nest-build heap ceiling no longer applies, but keep headroom for npm ci.
ENV NODE_OPTIONS="--max-old-space-size=4096"

# Bootstrap the required npm before package.json is present; otherwise the
# devEngines gate correctly rejects the older npm bundled in the base image.
RUN npm install --global npm@12.0.1

# Install deps from the root lockfile. .npmrc carries legacy-peer-deps=true
# (NestJS v10/v11 peer mix), so npm ci resolves without a manual flag — but we
# pass it explicitly too as a guard against an unread .npmrc. Ignore lifecycle
# scripts because the root postinstall patches admin assets that are not copied
# into this API-only image.
# --include=dev: Railway/Cloud Run may inject NODE_ENV=production into the
# build stage; without this, npm omits build tools (typescript/@swc/cli).
COPY package.json package-lock.json .npmrc ./
COPY apps/api/package.json ./apps/api/package.json
# Shared workspace packages (#19): npm ci must see every workspace dir that the
# api declares (@gogocash/contracts, @gogocash/tsconfig) or it fails to link.
# contracts is types-only for the api — nothing from packages/ is loaded at
# runtime, so the runtime stage deliberately does not copy it.
COPY packages ./packages
RUN npm ci --legacy-peer-deps --ignore-scripts --include=dev

# Copy the api source and build only its workspace (@swc/cli + .swcrc drive the
# build; type-checking is a separate native `tsc --noEmit` gate in CI).
COPY apps/api ./apps/api
# Hidden code (#3663, as #2785 added for the admin and app-web images): Railway
# builds this image for gogocash-api, gogocash-worker and the preview API
# straight from the pushed branch, with no CI in between. Scan the API source
# and the shared packages before `npm run build` compiles them. Read-only: it
# never loads or runs what it scans. `npm ci` above runs with --ignore-scripts,
# so no repository code executes before this line.
COPY scripts/check-hidden-code.mjs ./scripts/check-hidden-code.mjs
RUN node scripts/check-hidden-code.mjs --dir apps/api --dir packages
# The Prisma client for DATA_STORE=postgres (#6408 PR B). `npm ci` above ran with
# --ignore-scripts and nothing generates the client at install, so it is
# generated here and compiled to `.js` next to its `.ts`: Node refuses to load a
# `.ts` file from node_modules, and the built code loads the `.js`
# (generatedClientFile in transaction.postgres.adapter.ts). It lands in
# apps/api/node_modules/.generated/prisma, which the runtime stage copies whole
# with the rest of that folder below, so no runtime-stage step is needed. The
# schema engine is stubbed (prisma/schema-engine-disabled.cjs) and version 7 has
# no query engine binary. Before the build and the prunes below, which leave it
# alone.
RUN npm run prisma:compile -w gogocash-api
# The spec prune happens HERE, in the build stage, so the runtime stage can copy
# an already-pruned tree. It cannot be done in the runtime stage — see the long
# note above `COPY --from=build /app/apps/api/src` below. Runs AFTER the build so
# `dist` is untouched: swc still compiles all 735 files, specs included, exactly
# as before.
RUN npm run build -w gogocash-api \
 && find /app/apps/api/src -name '*.spec.ts' -delete \
 && find /app/apps/api/dist -name '*.spec.*' -delete

# braces leaves the tree HERE too, for the same reason as the spec prune: a
# runtime-stage delete is lost on Railway, while the runtime's
# `COPY --from=build /app/node_modules` is purely additive (#3872). braces 3.0.3
# carries CVE-2026-93687 and has no fixed release. It arrives only through the
# app workspace's bundler (metro-file-map -> micromatch) and dev tooling
# (chokidar); nothing under apps/api, including the operational scripts,
# imports braces, micromatch, metro or chokidar. After the build, so nothing
# that runs in this stage needs it.
RUN rm -rf /app/node_modules/braces /app/apps/api/node_modules/braces

# Stryker (mutation testing, `npm run mutation:changed`, #6454) leaves the tree
# here too, in the build stage for the same reason as braces. It is a root
# devDependency that never runs in this image, but the --include=dev install
# above brings its whole subtree (about 27 MB, 100 lockfile entries), which
# Trivy then scans before every promote. These are exactly the folders that
# only Stryker requires: nothing else in package-lock.json depends on any of
# them. scripts/dependency-hygiene.test.mjs derives this list from the
# lockfile on every pull request and push, and fails when it drifts: a Stryker
# bump that adds a package, or a production dependency that comes to need one
# of these folders (deleting it would break the API on boot). After the build,
# so nothing that runs in this stage needs them.
RUN rm -rf /app/node_modules/@stryker-mutator \
           /app/node_modules/@types/gensync \
           /app/node_modules/@types/jsesc \
           /app/node_modules/angular-html-parser \
           /app/node_modules/des.js \
           /app/node_modules/diff-match-patch \
           /app/node_modules/empathic \
           /app/node_modules/fast-string-truncated-width \
           /app/node_modules/fast-string-width \
           /app/node_modules/fast-wrap-ansi \
           /app/node_modules/flru \
           /app/node_modules/import-meta-resolve \
           /app/node_modules/js-md4 \
           /app/node_modules/json-rpc-2.0 \
           /app/node_modules/mutation-server-protocol \
           /app/node_modules/mutation-testing-elements \
           /app/node_modules/mutation-testing-metrics \
           /app/node_modules/mutation-testing-report-schema \
           /app/node_modules/tree-kill \
           /app/node_modules/tunnel \
           /app/node_modules/typed-inject \
           /app/node_modules/typed-rest-client \
           /app/node_modules/underscore \
           /app/node_modules/verkit \
           /app/node_modules/weapon-regex

# oxlint-tsgolint (#7420) leaves the tree here too, in the build stage for the
# same reason as braces. It runs the type-aware rules of the api's lint:ci and
# never runs in this image. Its platform package is a Go binary built on
# typescript-go (about 23 MB on linux-x64), which Trivy scans as a Go binary,
# as it scanned TypeScript 7's tsc (see the runtime stage below).
# scripts/dependency-hygiene.test.mjs checks that every copy in
# package-lock.json sits in one of these folders and is still dev-only. After
# the build, so nothing that runs in this stage needs it.
RUN rm -rf /app/node_modules/oxlint-tsgolint /app/node_modules/@oxlint-tsgolint /app/apps/api/node_modules/oxlint-tsgolint /app/apps/api/node_modules/@oxlint-tsgolint

# ── Stage 2: production runtime ──────────────────────────────────────────────
FROM node:26.5.1-alpine@sha256:233761595746769ebfdb6090f44fc7cdf818ae0ce62d2b37e0367723b9823e36
WORKDIR /app
ENV NODE_ENV=production

# node:26.5.1-alpine still ships libcrypto3/libssl3 3.5.7-r0; Alpine v3.24
# published 3.5.8-r0 on 2026-08-25 fixing CVE-2026-14456 (OpenSSL DoS via
# unbounded memory). Same upgrade apps/app/Dockerfile.web already performs on
# its nginx:alpine runtime — the api image simply was not being scanned, so it
# never had to. Trivy flagged exactly this the first time gogocash-api entered
# the exact-image scan scope (#2357), which is why that scope was reverted.
#
# Must run as root and therefore before the `USER node` drop below.
# Alpine superseded libuuid 2.42.3-r0 with 2.42.3-r1 (Trivy still reports HIGH
# CVE-2026-78408 against r0), and v3.24 main now carries r1 on both x86_64 and
# aarch64, so the edge/main repository override is no longer needed. Keep the
# exact version pin: it is also what busts a stale apk layer in the BuildKit
# cache when the package moves.
#
# zlib: node:26.5.1-alpine ships zlib 1.3.2-r0, which Trivy flags HIGH as
# CVE-2026-85091 (fixed in 1.3.2-r1). Alpine v3.24 main replaced 1.3.2-r1 with
# 1.4-r0 on 2026-11-06, so the pin is 1.4-r0 (checked against the live v3.24
# main APKINDEX for x86_64 and aarch64 on 2026-11-07). Pinned on this same line
# so the layer that moves it is the one that already runs as root.
#
# musl, musl-utils: node:26.5.1-alpine ships 1.2.6-r2, which Trivy flags HIGH as
# CVE-2026-107891 in musl-utils; the fix is 1.2.6-r3. Both come from one source
# package, so they are pinned together on this same line.
#
# busybox, busybox-binsh, ssl_client: the base image (Alpine 3.24.1) ships
# 1.37.0-r31, which Trivy flags HIGH as CVE-2026-140044; the fix is 1.37.0-r32.
# One source package: floor all three, quoted so the shell does not read `>` as
# a redirect. Same floor as the app-web runtime (#7634). A floor, not an exact
# pin, so it keeps resolving when Alpine supersedes r32.
#
# Every exact `pkg=x.y.z-rN` pin on this line must be bumped as soon as Alpine
# supersedes that revision. A branch's APKINDEX keeps only the newest revision,
# so a superseded pin stops resolving and every cold build fails with
# `breaks: world[pkg=...]` and apk exit 3, while a warm BuildKit cache hides it
# until someone edits this line (zlib 1.3.2-r1, #5783). Before changing a pin,
# check https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/APKINDEX.tar.gz
# and do a cold build of this stage (`docker build --no-cache`).
RUN apk add --no-cache --upgrade libcrypto3 libssl3 libuuid=2.42.3-r1 musl=1.2.6-r3 musl-utils=1.2.6-r3 zlib=1.4-r0 "busybox>=1.37.0-r32" "busybox-binsh>=1.37.0-r32" "ssl_client>=1.37.0-r32"

# Drop npm/npx from the RUNTIME image. Nothing here runs them: the start command
# is `node -r dist/analytics/tracing.bootstrap.js dist/main` (apps/api/railway.json),
# and the operational scripts below execute through node's require hook, not npm.
#
# It is removed because the base image's vendored npm is a real finding surface
# that our lockfile cannot reach. Trivy on the api image reported 8, one
# CRITICAL, all under usr/local/lib/node_modules/npm/node_modules/:
#   tar 7.5.16 (CVE-2026-59873, gzip-bomb DoS), brace-expansion 5.0.6,
#   ip-address 10.2.0, undici 6.26.0.
# Those are npm's OWN bundled copies. package-lock.json pins tar 7.5.22 and has
# no bearing on them, and upgrading npm does not help: 12.0.2, the newest at
# time of writing, still declares tar ^7.5.19 — short of the 7.5.21 fix.
#
# TRADE-OFF, read before reverting: runbooks document operational commands as
#   npm run migrate:push-device-token-index -w gogocash-api
# and MONGO_URI resolves only inside Railway's private network, so those get run
# in THIS image over `railway ssh`. That form no longer works here. The npm
# script is a thin alias; run the same thing directly:
#   cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/<name>.ts
# Flags pass straight through — no `--` separator, since there is no npm to
# consume it. On a developer machine the npm form is unaffected.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

# Carry over the build stage's fully-resolved workspace node_modules (hoisted
# to the monorepo root). A production `npm ci --omit=dev` here with only
# apps/api/package.json present — not the sibling workspaces (admin/app) the
# root lockfile references — fails to install hoisted runtime deps like
# @nestjs/config, crashing the container with MODULE_NOT_FOUND on boot.
COPY package.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/api/node_modules ./apps/api/node_modules

# Drop the TypeScript compiler from the runtime. TypeScript 7 is written in Go
# and ships as a native binary per platform, so Trivy scans it as a gobinary and
# reported 10 HIGH against Go's stdlib and golang.org/x/text on this image —
# every finding in `app/node_modules/@typescript/typescript-linux-x64/lib/tsc`.
# Those track the Go toolchain TypeScript was built with; we cannot patch them,
# and no lockfile bump reaches them.
#
# Nothing here needs it. The build stage compiles with `swc src -d dist`, the
# .ts operational scripts execute through scripts/register-swc-runtime.cjs which
# requires ONLY @swc/core, and nothing under apps/api imports `typescript`.
# `tsc` is the typecheck script — a CI concern, not a runtime one.
#
# Surgical on purpose. The node_modules copy above is deliberately wholesale
# (see the scripts comment below: @swc has to survive for the require hook), so
# a blanket devDependency prune would break in-container migrations. This
# removes the one package that carries findings, and takes ~54MB with it.
RUN rm -rf ./node_modules/@typescript ./node_modules/typescript \
           ./apps/api/node_modules/@typescript ./apps/api/node_modules/typescript

# Drop happy-dom from the runtime as well. It is the vitest DOM for render
# tests, a devDependency the wholesale copy above carries in, and Trivy reported
# HIGH CVE-2026-115895 in it on this image (app/node_modules/happy-dom), which
# blocked the preview app repin. Nothing under apps/api imports it and no
# runtime package depends on it. Same surgical rule as TypeScript: delete the
# one package that carries the finding, not every devDependency.
RUN rm -rf ./node_modules/happy-dom ./apps/api/node_modules/happy-dom

# Drop node-tar from the runtime too. The root package-lock.json marks tar dev
# only (apps/admin's firebase-tools and the root's repomix pull it in), and the
# wholesale copy above carries it in. Trivy reported 19 HIGH against tar 7.5.22
# on this image (CVE-2026-140230 to CVE-2026-140252, fixed in 8.0.2), which
# blocked the preview app repin. Nothing at run time requires it: no import
# under apps/api/src, apps/api/scripts or packages, and `npm ls tar --omit=dev`
# is empty. Same surgical rule as TypeScript and happy-dom.
RUN rm -rf ./node_modules/tar ./apps/api/node_modules/tar

# @react-email/render is hoisted to /app/node_modules and resolves `react` from
# THERE — not from apps/api/node_modules. npm workspaces often nest react under
# the api package only; without a root copy, boot dies with MODULE_NOT_FOUND
# before /health can bind (seen after #1005 lockfile reshuffle).
RUN if [ ! -e /app/node_modules/react ] && [ -e /app/apps/api/node_modules/react ]; then \
      ln -s ../apps/api/node_modules/react /app/node_modules/react; \
    fi \
 && if [ ! -e /app/node_modules/react-dom ] && [ -e /app/apps/api/node_modules/react-dom ]; then \
      ln -s ../apps/api/node_modules/react-dom /app/node_modules/react-dom; \
    fi

# npm links workspace dependencies from node_modules/@gogocash/* into packages/.
# Analytics imports EVENT_ROUTING_POLICY at runtime, so the target directory must
# exist in the production image or Nest fails before it can bind a port.
COPY --from=build /app/packages ./packages

# Compiled output and the runtime uploads target directory.
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --chown=node:node apps/api/uploads ./apps/api/uploads

# Fonts for the share-card images (src/share/share-og-font.ts). This alpine base
# ships no fonts, so without these every word on an Open Graph image renders as
# an empty box. Read-only, like the code.
COPY apps/api/assets/fonts ./apps/api/assets/fonts

# Operational scripts (migrations, audits). The runtime image previously shipped
# only `dist`, so a migration could not be run where the database actually is:
# MONGO_URI points at `*.railway.internal`, which resolves ONLY inside Railway's
# private network. Checking #620B's `uniq_user_id_telegram` for pre-existing
# duplicates therefore had to be done by hand-pasting a node one-liner over
# `railway ssh`, because `npm run migrate:telegram-id-index` did not exist in the
# container. These are ~364K of text and change nothing about how the app boots
# (CMD is still `node dist/main`); they just make the documented commands real
# wherever the data is. The .ts entrypoints work because the build stage installs
# with --include=dev, so @swc (via scripts/register-swc-runtime.cjs) and dotenv
# are already present in the node_modules copied above.
COPY apps/api/scripts ./apps/api/scripts

# The scripts' own dependencies. Shipping `scripts` alone was not enough: 25 of
# them import application modules by source path (`../src/offer/schemas/
# offer.schema` and friends, 0 of them via the `src/*` tsconfig alias), so in an
# image carrying only `dist` the very first import died with
#   Error: Cannot find module '../src/offer/schemas/offer.schema'
# `dist` holds the same modules under the same relative subpath, but under a
# different directory name, so it cannot satisfy those specifiers — and pointing
# the scripts at `../dist/...` instead would break them everywhere else, where
# `dist` is absent or stale. Ship the TypeScript the require hook above is built
# to execute. Specs are pruned: they are ~3MB of the 6.4MB, nothing runs them
# here, and test files are the ones most likely to carry dummy credentials that
# have no business in a runtime image.
#
# Copy from the BUILD STAGE, not the context, and never prune here.
#
# This was `COPY apps/api/src` + `RUN find ./apps/api/src -name '*.spec.ts'
# -delete`. It worked locally and in CI and did nothing on Railway: staging and
# production both shipped all 298 spec files. Railway's build->deploy pipeline
# loses overlay WHITEOUT entries. A deletion in the final stage produces a layer
# that is whiteouts-only — the prune layer measured 67 directory entries + 298
# whiteouts + 0 regular files — and the deployed image received the directory
# entries while every whiteout vanished. The tell was in the container: all 108
# directories under src split into exactly 64 (containing specs) at the RUN's
# timestamp and 44 (containing none) at context-unpack time, zero exceptions.
# Only `find -name '*.spec.ts'` knows that partition, so the unlink really ran;
# only its whiteouts were dropped.
#
# Do NOT re-express this as a runtime-stage deletion with a build-time assertion
# guarding it. The assertion would pass: the files really are gone inside the
# build sandbox. `COPY --from=build` sidesteps the whole class by making the
# layer purely additive — an absent file needs no whiteout to hide it.
#
# Verification is post-deploy only, on STAGING (a promote's production build is a
# pure cache replay of the staging one, down to an identical image digest):
#   railway ssh --service gogocash-api --environment staging \
#     'find /app/apps/api/src -name "*.spec.ts" | wc -l; du -sh /app/apps/api/src'
#   expect: 0 and ~3.8M
COPY --from=build /app/apps/api/src ./apps/api/src

# The API only needs writable upload and E2E-receipt directories at runtime.
# Keep application code and dependencies root-owned/read-only, then drop
# privileges permanently. Other operator scripts that write evidence require an
# explicit /tmp output path instead of modifying the shipped source tree.
RUN mkdir -p /app/apps/api/.e2e \
 && chown -R node:node /app/apps/api/uploads /app/apps/api/.e2e
USER node

# App binds process.env.PORT ?? 8080; Cloud Run injects PORT at runtime.
EXPOSE 8080

# Run the compiled entrypoint (equivalent to start:prod).
# Preload PostHog OTLP tracing bootstrap before Nest so HTTP auto-instrumentation
# patches correctly. Fail-closed unless POSTHOG_TRACING_ENABLED=true.
WORKDIR /app/apps/api
USER node
CMD ["node", "-r", "./dist/analytics/tracing.bootstrap.js", "dist/main"]
