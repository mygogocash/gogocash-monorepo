# syntax=docker/dockerfile:1
#
# GoGoCash admin (Next.js 16, standalone output) → Cloud Run (asia-southeast1).
# Image: asia-southeast1-docker.pkg.dev/gogocash-staging/gogocash/gogocash-admin
#
# IMPORTANT: build context is the MONOREPO ROOT, not apps/admin.
#   docker build -f apps/admin/Dockerfile -t <image> .
# The single root package-lock.json drives the npm workspace install; the admin
# app no longer carries its own lockfile.
#
# NEXT_PUBLIC_API_URL and NEXT_PUBLIC_APP_URL are inlined by Next at build time.
# Pass them explicitly so admin API calls and customer-app deep links target the
# same environment. NEXT_PUBLIC_API_URL has no default to avoid silently pointing
# production builds at staging.
#
# NEXT_PUBLIC_ENABLE_CREDIT_SCORE / NEXT_PUBLIC_ENABLE_GOGOPASS are pre-launch
# feature flags (default-ENABLED; only the literal "0" hides). They are declared
# as build ARGs so a "0" set as a Railway service variable or a CI --build-arg is
# inlined by Next into the client bundle; without the ARG the value never reaches
# Next and the surfaces cannot be hidden. See src/config/featureFlags.ts.

FROM node:26.5.1-slim@sha256:deae974a69e140f44f434ab29cb519fb5f8fe250fd364b8ca446bd0761acdc6a AS builder
WORKDIR /app

# Bootstrap the required npm before package.json is present; otherwise the
# devEngines gate correctly rejects the older npm bundled in the base image.
RUN npm install --global npm@12.0.1

# 1) Install dependencies from the lockfile first, for layer caching.
#    Copy only the manifests needed to resolve the workspace tree. The admin
#    postinstall (scripts/patch-apexcharts-border-radius.mjs) runs during
#    `npm ci`, so the admin package.json + scripts must be present.
#    Root postinstall must stay admin-only — do not reference apps/app paths
#    (this image copies only apps/admin before npm ci).
COPY package.json package-lock.json .npmrc ./
COPY apps/admin/package.json ./apps/admin/package.json
COPY apps/admin/.npmrc ./apps/admin/.npmrc
COPY apps/admin/scripts ./apps/admin/scripts
# Root `prepare` lifecycle script (scripts/setup-git-hooks.mjs, #539/#694) runs
# during `npm ci` here because scripts are NOT ignored (unlike the api image,
# which uses --ignore-scripts). Provide the root scripts/ dir so it resolves;
# it self-no-ops outside a git work tree, so the Docker build simply skips the
# hook wiring. Without this, npm ci fails with MODULE_NOT_FOUND.
COPY scripts ./scripts
# Shared workspace packages (#19): admin depends on @gogocash/contracts (source
# transpiled by Next via transpilePackages) and @gogocash/tsconfig — npm ci
# must see the workspace dirs, and next build must see the contracts source.
COPY packages ./packages
# Hidden code (#2785), before `npm ci` runs the lifecycle scripts copied above.
# Railway builds this image straight from the pushed branch, with no CI in
# between, so this is the only check that stands between a force-pushed payload
# and the builder. Read-only: it never loads or runs what it scans.
RUN node scripts/check-hidden-code.mjs --dir scripts --dir apps/admin --dir packages
# --legacy-peer-deps: the lockfile carries a peerOptional conflict
# (@types/node vs vite) that strict `npm ci` rejects; mirrored in .npmrc.
# --include=dev: Railway injects NODE_ENV=production into the image build,
# which would otherwise omit typescript (devDependency). Next then tries to
# auto-install TS via yarn and dies on Corepack / packageManager mismatch.
RUN npm ci --legacy-peer-deps --include=dev

# 2) Copy the admin source and build the standalone bundle.
COPY apps/admin ./apps/admin
# Hidden code (#2785) again, now over the full admin source: `next build` loads
# postcss.config.js, next.config.ts and friends, which is exactly where the
# September 2026 payload was appended.
RUN node scripts/check-hidden-code.mjs --dir apps/admin
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_APP_URL
# Pre-launch feature flags — optional (no required-check): unset/empty reads as
# enabled, only the literal "0" hides. See the header note and featureFlags.ts.
ARG NEXT_PUBLIC_ENABLE_CREDIT_SCORE
ARG NEXT_PUBLIC_ENABLE_GOGOPASS
# Quest editor kill switch. Disabled by the literal "false", NOT "0" — a
# different contract from the two flags above. Declared here because Next
# inlines NEXT_PUBLIC_* at build time: without the ARG/ENV pair the Railway
# variable is accepted, silently dropped, and the switch does nothing. It is
# the rollback for the only surface that configures a month's prize money, so
# a switch that looks set but is not would be discovered during an incident.
ARG NEXT_PUBLIC_QUEST_STEPPER_ENABLED
# In-page WebMCP read tools (src/lib/webmcp). Fail-closed: only the literal "1"
# registers them, so unset keeps them off. Preview may set it; production does
# not. Declared for the same reason as the switches above: Next inlines
# NEXT_PUBLIC_* at build time, so without the ARG the Railway value is dropped.
ARG NEXT_PUBLIC_ENABLE_WEBMCP
# Admin redesign design mix (src/config/adminDesignMix.ts, epic #3506): "all" or
# a comma list of pieces ("frame"). Fail-closed: unset keeps the old design on
# every lane until the owner turns a piece on. Declared so Next inlines it.
ARG NEXT_PUBLIC_ADMIN_DESIGN_MIX
# Not a NEXT_PUBLIC_* value and never inlined into the bundle: it is recorded in
# the build's env manifest (#646, scripts/envManifest.mjs) so an operator can
# confirm two environments really did build the same source SHA. Railway supplies
# it automatically, but only to builds that declare the ARG. Absent = manifest
# reports `"commit": null`; nothing else changes.
ARG RAILWAY_GIT_COMMIT_SHA
ENV RAILWAY_GIT_COMMIT_SHA=$RAILWAY_GIT_COMMIT_SHA
RUN test -n "$NEXT_PUBLIC_API_URL" || (echo "ERROR: NEXT_PUBLIC_API_URL build-arg is required" >&2 && exit 1)
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL
ENV NEXT_PUBLIC_ENABLE_CREDIT_SCORE=$NEXT_PUBLIC_ENABLE_CREDIT_SCORE
ENV NEXT_PUBLIC_ENABLE_GOGOPASS=$NEXT_PUBLIC_ENABLE_GOGOPASS
ENV NEXT_PUBLIC_QUEST_STEPPER_ENABLED=$NEXT_PUBLIC_QUEST_STEPPER_ENABLED
ENV NEXT_PUBLIC_ENABLE_WEBMCP=$NEXT_PUBLIC_ENABLE_WEBMCP
ENV NEXT_PUBLIC_ADMIN_DESIGN_MIX=$NEXT_PUBLIC_ADMIN_DESIGN_MIX
ENV STANDALONE=1
ENV NEXT_TELEMETRY_DISABLED=1
# Production mode for the Next compile only — after deps are fully installed.
ENV NODE_ENV=production
RUN npm run build:standalone -w gogocash-admin

FROM node:26.5.1-slim@sha256:deae974a69e140f44f434ab29cb519fb5f8fe250fd364b8ca446bd0761acdc6a AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=8080
RUN groupadd --system --gid 1001 nodejs \
 && useradd --system --uid 1001 --gid nodejs nextjs

# Next.js standalone output for a workspace app: the traced server (server.js)
# and hoisted node_modules live under apps/admin/.next/standalone, mirroring the
# monorepo layout (so the entrypoint is apps/admin/server.js). Static assets and
# public/ must be copied alongside their app path.
COPY --from=builder --chown=nextjs:nodejs /app/apps/admin/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/apps/admin/.next/static ./apps/admin/.next/static
COPY --from=builder --chown=nextjs:nodejs /app/apps/admin/public ./apps/admin/public

USER nextjs
EXPOSE 8080
CMD ["node", "apps/admin/server.js"]
