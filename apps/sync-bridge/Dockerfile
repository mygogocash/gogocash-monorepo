# GoGoCash sync-bridge (#3020): the image for the D4 forward mirror.
#
# BUILD CONTEXT = monorepo ROOT. The bake target is docker-bake.hcl
# "sync-bridge", which is in no group and has no GHCR tag, so no cache-warm or
# publish run builds it. Nothing publishes or deploys this image: publishing a
# digest-pinned image, creating the Railway service, its variables and its
# config registration are deploy steps under #3012.
# .depot/workflows/sync-bridge-image.yml builds it on the runner (never
# pushed) and smoke-tests it with no network.
#
# What runs: `node bin/sync-bridge.ts run` (ENTRYPOINT plus CMD, exec form),
# which resumes from the stored token or starts at the archive start, and
# refuses an uninitialised, HALTED or RESEED_REQUIRED store without paging.
# init, clear-halt, status, wait-barrier, export-evidence, flip,
# erasure-replay and reseed are one-off commands the founder runs at deploy
# time (#3012 runbook), with the same image and the same variables.
#
# Stopping: Railway sends SIGTERM to PID 1, which is node. The bridge sets no
# SIGTERM listener, and the kernel never applies a signal's default action to
# PID 1, so node ignores it and Railway SIGKILLs the process after its stop
# timeout. That is safe: every closed group commits in one transaction with
# its resume token and checkpoint row, so a kill loses at most an uncommitted
# group, which replays on the next start (the SIGKILL kill-child tests in
# test/applier-kill.test.ts prove it).
#
# One writer: railway.json sets numReplicas 1, which does not prevent two
# bridge processes from running at once. A Railway deploy can run the new
# deployment while the old one is still up, and the old one ignores SIGTERM
# until it is SIGKILLed. The bridge handles that itself: `run` takes a
# session-level pg_try_advisory_lock on its own connection and, with it,
# claims a writer epoch; a group commits only while its process's epoch is
# current and on top of the token it last saw. So the new deployment waits,
# and once it has claimed the lock the old one cannot commit. A lock
# connection a failover ends is taken again in process, not by a restart.
# See "Single writer" in the README.
#
# The connection strings and the optional paging and dead-man URLs come from
# the service environment only; no ARG or ENV here names one.
#
# Supply chain (apps/sync-bridge/test/image.test.ts pins all of it):
# - both stages are the NODE_SLIM_DIGEST image apps/admin/Dockerfile pins;
# - nothing is downloaded with curl or wget, and no system package is added;
# - scripts/check-hidden-code.mjs scans every file taken from the build
#   context before npm runs, and the runtime copies only from this scanned
#   stage;
# - npm installs the non-dev packages of the three workspaces whose runtime
#   dependencies the bridge loads (mongodb and pg, bson, ajv) from the
#   lockfile, with lifecycle scripts off, and
#   scripts/migration/install-closure.mjs proves node_modules holds exactly
#   that set, with no compiler, test runner, PGlite or install script;
# - the build stage copies every workspace's package.json, because npm ci
#   reads the whole lockfile: with the other workspace folders missing, npm
#   12.0.1 omits the packages only those workspaces keep out of dev, 20 of
#   the 51 the lockfile selects on linux-x64-glibc, and install-closure,
#   which computes the install with every workspace present, fails the
#   build (measured in the #3020 packaging review). The
#   lockfile's set includes packages the bridge never imports (type
#   packages, lightningcss, postcss: reached through the three workspaces'
#   devDependencies, and not marked dev because other workspaces reach them
#   at runtime); test/image.test.ts proves the bridge imports only mongodb,
#   pg, bson and ajv. Workspaces the image does not run contribute their
#   manifest only, and the runtime copies none of them.

FROM node:26.5.1-slim@sha256:deae974a69e140f44f434ab29cb519fb5f8fe250fd364b8ca446bd0761acdc6a AS build
WORKDIR /app

# Bootstrap the required npm before package.json is present; otherwise the
# devEngines gate rejects the older npm bundled in the base image (the same
# step as apps/ops-run/Dockerfile and apps/migration-loader/Dockerfile).
RUN npm install --global npm@12.0.1

COPY package.json package-lock.json .npmrc ./
# Every workspace manifest (see the header): npm ci needs them all to install
# the closure install-closure computes. test/image.test.ts fails when a
# workspace in package-lock.json has no line here.
COPY apps/admin/package.json ./apps/admin/package.json
COPY apps/admin-api/package.json ./apps/admin-api/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/app/package.json ./apps/app/package.json
COPY apps/customer-api/package.json ./apps/customer-api/package.json
COPY apps/migration-compare/package.json ./apps/migration-compare/package.json
COPY apps/migration-loader/package.json ./apps/migration-loader/package.json
COPY apps/ops-run/package.json ./apps/ops-run/package.json
COPY apps/sync-bridge/package.json ./apps/sync-bridge/package.json
COPY packages/admin-mcp/package.json ./packages/admin-mcp/package.json
COPY packages/analytics-schema/package.json ./packages/analytics-schema/package.json
COPY packages/api-contract/package.json ./packages/api-contract/package.json
COPY packages/api-contract-golden/package.json ./packages/api-contract-golden/package.json
COPY packages/brand-shell/package.json ./packages/brand-shell/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/data-model/package.json ./packages/data-model/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/edge-kit/package.json ./packages/edge-kit/package.json
COPY packages/gototrack-mcp/package.json ./packages/gototrack-mcp/package.json
COPY packages/i18n/package.json ./packages/i18n/package.json
COPY packages/money/package.json ./packages/money/package.json
COPY packages/tsconfig/package.json ./packages/tsconfig/package.json
COPY packages/workers-kernel/package.json ./packages/workers-kernel/package.json
# The sources and data files the bridge imports or reads.
COPY apps/sync-bridge/bin ./apps/sync-bridge/bin
COPY apps/sync-bridge/src ./apps/sync-bridge/src
COPY packages/data-model/src ./packages/data-model/src
COPY packages/db/src ./packages/db/src
COPY packages/db/contracts/contract.schema.json ./packages/db/contracts/contract.schema.json
COPY packages/db/contracts/code ./packages/db/contracts/code
COPY packages/db/ddl/domains.json ./packages/db/ddl/domains.json
COPY packages/money/src ./packages/money/src
COPY scripts/check-hidden-code.mjs scripts/check-migration-ledger.mjs ./scripts/
COPY scripts/migration/lib/archive-age.mjs ./scripts/migration/lib/archive-age.mjs
COPY scripts/migration/install-closure.mjs ./scripts/migration/install-closure.mjs
COPY scripts/migration/lib/install-closure.mjs ./scripts/migration/lib/install-closure.mjs

# Hidden code FIRST (#2785): node and the scanner only, before npm reads a
# manifest. The build context has no .git, hence --dir; apps/ and packages/
# hold only the files copied above, every manifest included.
RUN node scripts/check-hidden-code.mjs --dir apps --dir packages --dir scripts

# --ignore-scripts: no install-time code runs; --omit=dev: no compiler, test
# runner or PGlite. The closure check fails on any extra, missing or drifted
# package, on a denied package and on any package with an install script.
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund \
      --workspace @gogocash/sync-bridge \
      --workspace @gogocash/data-model \
      --workspace @gogocash/db \
 && node scripts/migration/install-closure.mjs \
      --workspace @gogocash/sync-bridge \
      --workspace @gogocash/data-model \
      --workspace @gogocash/db

# npm creates a workspace's node_modules only when the lockfile nests a
# package there; the runtime copies all three, so they must exist.
RUN mkdir -p apps/sync-bridge/node_modules packages/data-model/node_modules packages/db/node_modules

FROM node:26.5.1-slim@sha256:deae974a69e140f44f434ab29cb519fb5f8fe250fd364b8ca446bd0761acdc6a

# A fixed system uid with no home and no login shell.
RUN groupadd --system --gid 10001 syncbridge \
 && useradd --system --uid 10001 --gid syncbridge --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin syncbridge

# The installed closure, the bridge, and only the repository files it imports
# or reads, at their repository paths under /app: src/apply/transform-registry.ts
# finds the code contracts and the domain map four levels above itself, and
# packages/db reads its contract schema next to its sources. All root-owned,
# so the bridge user cannot change them. No test/, tsconfig, .npmrc, lockfile,
# scanner or install-closure check.
COPY --from=build /app/node_modules /app/node_modules
COPY --from=build /app/apps/sync-bridge/node_modules /app/apps/sync-bridge/node_modules
COPY --from=build /app/packages/data-model/node_modules /app/packages/data-model/node_modules
COPY --from=build /app/packages/db/node_modules /app/packages/db/node_modules
COPY --from=build /app/apps/sync-bridge/package.json /app/apps/sync-bridge/package.json
COPY --from=build /app/apps/sync-bridge/bin /app/apps/sync-bridge/bin
COPY --from=build /app/apps/sync-bridge/src /app/apps/sync-bridge/src
COPY --from=build /app/packages/data-model/package.json /app/packages/data-model/package.json
COPY --from=build /app/packages/data-model/src /app/packages/data-model/src
COPY --from=build /app/packages/db/package.json /app/packages/db/package.json
COPY --from=build /app/packages/db/src /app/packages/db/src
COPY --from=build /app/packages/db/contracts/contract.schema.json /app/packages/db/contracts/contract.schema.json
COPY --from=build /app/packages/db/contracts/code /app/packages/db/contracts/code
COPY --from=build /app/packages/db/ddl/domains.json /app/packages/db/ddl/domains.json
COPY --from=build /app/packages/money/package.json /app/packages/money/package.json
COPY --from=build /app/packages/money/src /app/packages/money/src
COPY --from=build /app/scripts/check-migration-ledger.mjs /app/scripts/check-migration-ledger.mjs
COPY --from=build /app/scripts/migration/lib/archive-age.mjs /app/scripts/migration/lib/archive-age.mjs

USER 10001:10001
WORKDIR /app/apps/sync-bridge

# Exec form, so node is PID 1 and receives Railway's signals directly (see the
# header). The base image's docker-entrypoint.sh is replaced; no node flags.
ENTRYPOINT ["node", "/app/apps/sync-bridge/bin/sync-bridge.ts"]
CMD ["run"]
