# GoGoCash raw-zone spike (#3019): the image that replays one recorded day
# through the bridge and measures apply latency and Postgres growth.
# docs/migration/raw-zone-spike.md is the runbook.
#
# BUILD CONTEXT = monorepo ROOT. The bake target is docker-bake.hcl
# "migration-loader-spike", which is in no group and has no registry tag but
# its Depot Registry one, so no cache-warm or publish run builds it. It is a
# separate image so the rehearsal image (apps/migration-loader/Dockerfile)
# keeps its install closure: only this image carries the bridge's mongodb
# driver. Nothing builds, publishes or runs it without the founder.
#
# What runs: node spike/raw-zone/cli.ts under Node type stripping. It starts
# its own loopback mongod (the image's 8.0.28, as a fresh single-node replica
# set), restores the seed archive and replays the oplog slice with the image's
# mongorestore, while the bridge's own capture and applier write to the target
# that RAW_ZONE_SPIKE_PG_URL names. The day's files and the report directory
# are mounted at run time; nothing here names a path, a URL or a credential.
#
# Supply chain (apps/migration-loader/test/spike-raw-zone.test.ts pins it):
# - both FROMs are the digests the rehearsal image pins: the node stage is
#   NODE_SLIM_DIGEST (apps/admin/Dockerfile) and the runtime is the mongo
#   8.0.28 image of docker-compose.e2e.yml;
# - nothing is downloaded with curl or wget, and no system package is added
#   (the bridge writes through pg, so no psql);
# - npm installs the non-dev packages of the four workspaces whose runtime
#   dependencies the spike loads (pg, mongodb, bson, ajv) from the lockfile,
#   with lifecycle scripts off, and scripts/migration/install-closure.mjs
#   proves node_modules holds exactly that set, with no compiler, test runner,
#   PGlite or install script. As in apps/sync-bridge/Dockerfile, the build
#   stage copies every workspace manifest, because npm ci reads the whole
#   lockfile.

FROM node:26.5.1-slim@sha256:deae974a69e140f44f434ab29cb519fb5f8fe250fd364b8ca446bd0761acdc6a AS node
WORKDIR /app

# Bootstrap the required npm before package.json is present; otherwise the
# devEngines gate rejects the older npm bundled in the base image.
RUN npm install --global npm@12.0.1

COPY package.json package-lock.json .npmrc ./
# Every workspace manifest (see the header); the spike test fails when a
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
COPY scripts/migration/install-closure.mjs ./scripts/migration/install-closure.mjs
COPY scripts/migration/lib/install-closure.mjs ./scripts/migration/lib/install-closure.mjs

# --ignore-scripts: no install-time code runs; --omit=dev: no compiler, test
# runner or PGlite. The closure check fails on any extra, missing or drifted
# package, on a denied package and on any package with an install script.
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund \
      --workspace @gogocash/migration-loader \
      --workspace @gogocash/sync-bridge \
      --workspace @gogocash/data-model \
      --workspace @gogocash/db \
 && node scripts/migration/install-closure.mjs \
      --workspace @gogocash/migration-loader \
      --workspace @gogocash/sync-bridge \
      --workspace @gogocash/data-model \
      --workspace @gogocash/db

# npm creates a workspace's node_modules only when the lockfile nests a
# package there; the runtime copies all four, so they must exist.
RUN mkdir -p apps/migration-loader/node_modules apps/sync-bridge/node_modules packages/data-model/node_modules packages/db/node_modules

FROM mongo:8.0.28@sha256:5351bff2b5d1563e3fa603a74b9be85ef9323e10aeb0b45cea933a93876e77fd

COPY --from=node /usr/local/bin/node /usr/local/bin/node

WORKDIR /app
COPY --from=node /app/node_modules ./node_modules
COPY --from=node /app/apps/migration-loader/node_modules ./apps/migration-loader/node_modules
COPY --from=node /app/apps/sync-bridge/node_modules ./apps/sync-bridge/node_modules
COPY --from=node /app/packages/data-model/node_modules ./packages/data-model/node_modules
COPY --from=node /app/packages/db/node_modules ./packages/db/node_modules

# The spike, the bridge, and only the repository files they import or read,
# at their repository paths: the package.json files carry "type": "module"
# for the type-stripped sources; the harness reads the code contracts, the
# domain map and the D1 sync draft; packages/db reads its contract schema
# next to its sources.
COPY apps/migration-loader/package.json ./apps/migration-loader/package.json
COPY apps/migration-loader/spike/raw-zone ./apps/migration-loader/spike/raw-zone
COPY apps/sync-bridge/package.json ./apps/sync-bridge/package.json
COPY apps/sync-bridge/src ./apps/sync-bridge/src
COPY packages/data-model/package.json ./packages/data-model/package.json
COPY packages/data-model/src ./packages/data-model/src
COPY packages/money/package.json ./packages/money/package.json
COPY packages/money/src ./packages/money/src
COPY packages/db/package.json ./packages/db/package.json
COPY packages/db/src ./packages/db/src
COPY packages/db/contracts/contract.schema.json ./packages/db/contracts/contract.schema.json
COPY packages/db/contracts/code ./packages/db/contracts/code
COPY packages/db/ddl ./packages/db/ddl
COPY scripts/check-migration-ledger.mjs ./scripts/check-migration-ledger.mjs
COPY scripts/migration/lib/archive-age.mjs ./scripts/migration/lib/archive-age.mjs

# mongodb (uid 999) owns /data/db in the base image; the run's own mongod
# keeps its dbpath under the run's temporary directory (--work-dir).
USER mongodb:mongodb
ENTRYPOINT ["node", "/app/apps/migration-loader/spike/raw-zone/cli.ts"]
CMD []
