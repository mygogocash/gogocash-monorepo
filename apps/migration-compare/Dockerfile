# GoGoCash migration-compare (#3017 K8): the image of the private compare
# service, which runs the exact nightly compare once a night.
#
# BUILD CONTEXT = monorepo ROOT. The bake target is docker-bake.hcl
# "migration-compare", which is in no group and has no GHCR tag, so no
# cache-warm or images.yml run builds it. Only a founder dispatch of
# migration-image-publish.yml publishes it: pushed by digest, Trivy on that
# exact digest, then tagged. Nothing deploys it: the Railway service, its
# variables and its config are founder deploy steps (G7, G2), and production
# use takes COMPARE_PROVIDER=local (exported snapshot) or planetscale (K16
# PITR branch API via COMPARE_PLANETSCALE_*).
# .depot/workflows/migration-compare-image.yml builds the image on the runner
# (never pushed), smoke-tests it with no network and runs one synthetic
# COUNTING night through it against a networkless postgres:18.
#
# What runs: `node bin/migration-compare-nightly.ts` (the exec-form
# ENTRYPOINT; there is no CMD, because the runner refuses any argument). It
# lists the night's archives in R2 read-only, fetches the newest archive, its
# sidecar, the signed manifest and its signature with aws-cli, runs the night
# in process, retries a WAIT until its deadline, writes the record and only
# then pings the dead-man (apps/migration-compare/README.md, "Nightly
# runner"). Every value comes from the service environment; no ARG or ENV
# here names one. The CLI (bin/migration-compare.ts) ships too, for the
# founder's one-off `night` and `canary verify` runs with the same image and
# `--entrypoint node`. The canary signing key never enters the image.
#
# Railway: railway.json sets one replica, restartPolicyType NEVER (a failed or
# refused night stays failed, and the dead-man pages) and a cronSchedule of
# 30 18 * * *, 90 minutes after the 17:00 UTC backup and on the same UTC date,
# which the runner takes as the night. That schedule is UNVERIFIED: it assumes
# the backup is uploaded, the bridge has applied past T0 and the night's
# manifest is signed and uploaded by 18:30 UTC, and that Railway starts the
# image's ENTRYPOINT on each cron tick with no start command. A late backup
# makes the night WAIT (retried until COMPARE_WAIT_DEADLINE_SECONDS) or
# refuse with no-archive.
#
# Supply chain (apps/migration-compare/test/image.test.ts pins all of it):
# - every stage is the NODE_SLIM_DIGEST image apps/admin/Dockerfile pins;
# - scripts/check-hidden-code.mjs scans every file taken from the build
#   context before npm runs, and the runtime copies only from stages;
# - npm installs the non-dev packages of @gogocash/migration-compare and
#   @gogocash/db from the lockfile, with lifecycle scripts off, and
#   scripts/migration/install-closure.mjs proves node_modules holds exactly
#   that set: pg-only, meaning pg and its pure-JS dependencies plus the bson
#   and ajv that data-model and db load, and no mongodb driver, compiler,
#   test runner or PGlite. bson is there because the lockfile does not mark
#   it dev (data-model needs it at runtime); test/image.test.ts pins that.
#   The lockfile's set also holds packages the compare never imports (type
#   packages, lightningcss, postcss), as the sync-bridge image explains;
# - the build stage copies every workspace's package.json, because npm ci
#   reads the whole lockfile (the sync-bridge image's #3020 lesson);
# - aws-cli 2.22.35 is installed in its own stage from the official zip,
#   checked with sha256sum -c against the digests scripts/pg-backup/Dockerfile
#   pins before it is unpacked (the same version and rationale: 2.23.0 sends
#   CRC checksums R2 rejects, aws/aws-cli#9214). Only its install directory
#   and the CA bundle reach the runtime; curl, unzip and the apt lists stay
#   in that stage;
# - the runtime is root-owned and runs as uid 10001 with no home and no login
#   shell; it holds the closure, aws-cli and only the files the runner and the
#   CLI import or read, at their repository paths under /app.

ARG AWSCLI_VERSION=2.22.35

FROM node:26.5.1-slim@sha256:deae974a69e140f44f434ab29cb519fb5f8fe250fd364b8ca446bd0761acdc6a AS build
WORKDIR /app

# Bootstrap the required npm before package.json is present; otherwise the
# devEngines gate rejects the older npm bundled in the base image (the same
# step as apps/sync-bridge/Dockerfile).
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
# The sources and data files the runner and the CLI import or read.
COPY apps/migration-compare/bin ./apps/migration-compare/bin
COPY apps/migration-compare/src ./apps/migration-compare/src
COPY packages/data-model/src ./packages/data-model/src
COPY packages/data-model/bin/archive-meta.ts ./packages/data-model/bin/archive-meta.ts
COPY packages/db/src ./packages/db/src
COPY packages/db/contracts/contract.schema.json ./packages/db/contracts/contract.schema.json
COPY packages/db/contracts/code ./packages/db/contracts/code
COPY packages/db/ddl/domains.json ./packages/db/ddl/domains.json
COPY packages/money/src ./packages/money/src
COPY scripts/check-hidden-code.mjs ./scripts/check-hidden-code.mjs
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
      --workspace @gogocash/migration-compare \
      --workspace @gogocash/db \
 && node scripts/migration/install-closure.mjs \
      --workspace @gogocash/migration-compare \
      --workspace @gogocash/db

# npm creates a workspace's node_modules only when the lockfile nests a
# package there; the runtime copies both, so they must exist.
RUN mkdir -p apps/migration-compare/node_modules packages/db/node_modules

FROM node:26.5.1-slim@sha256:deae974a69e140f44f434ab29cb519fb5f8fe250fd364b8ca446bd0761acdc6a AS awscli

# The recipe and pins of scripts/pg-backup/Dockerfile: the zip is checked
# against its pinned SHA-256 before it is unpacked. Its README's "Producer
# image" section has the steps for moving the pin; move both together.
ARG AWSCLI_VERSION
ARG AWSCLI_SHA256_AMD64=8119ccf67de875f39d386abea986738fa710be57e20d4df66fa99c7f7fd09997
ARG AWSCLI_SHA256_ARM64=eb78d271aa19073f17037c3e9c547f28f96bf17c7343d32756608269c1ffb486

RUN set -eu; \
    export DEBIAN_FRONTEND=noninteractive; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl unzip; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      amd64) zip_arch=x86_64; zip_sha256="${AWSCLI_SHA256_AMD64}" ;; \
      arm64) zip_arch=aarch64; zip_sha256="${AWSCLI_SHA256_ARM64}" ;; \
      *) echo "no pinned aws-cli zip for ${arch}" >&2; exit 1 ;; \
    esac; \
    work="$(mktemp -d)"; \
    curl -fsSL --proto '=https' --tlsv1.2 -o "$work/awscli.zip" \
      "https://awscli.amazonaws.com/awscli-exe-linux-${zip_arch}-${AWSCLI_VERSION}.zip"; \
    printf '%s  %s\n' "${zip_sha256}" "$work/awscli.zip" | sha256sum -c -; \
    unzip -q "$work/awscli.zip" -d "$work"; \
    "$work/aws/install" --install-dir /usr/local/aws-cli --bin-dir /usr/local/bin; \
    rm -rf "$work"; \
    aws --version 2>&1 | grep -q "^aws-cli/${AWSCLI_VERSION} "

FROM node:26.5.1-slim@sha256:deae974a69e140f44f434ab29cb519fb5f8fe250fd364b8ca446bd0761acdc6a

ARG AWSCLI_VERSION

# aws-cli's self-contained install, and the system CA bundle that stage's
# ca-certificates package wrote (the other two aws-cli images, scripts/backup
# and scripts/pg-backup, keep that package beside aws-cli).
COPY --from=awscli /usr/local/aws-cli /usr/local/aws-cli
COPY --from=awscli /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt

# A fixed system uid with no home and no login shell; aws on PATH, where the
# runner finds it, and proven to run from the copied install.
RUN groupadd --system --gid 10001 compare \
 && useradd --system --uid 10001 --gid compare --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin compare \
 && ln -s /usr/local/aws-cli/v2/current/bin/aws /usr/local/bin/aws \
 && aws --version 2>&1 | grep -q "^aws-cli/${AWSCLI_VERSION} "

# The installed closure, the runner and the CLI, and only the repository files
# they import or read, at their repository paths under /app: the typed reader
# finds the code contracts and the domain map four levels above itself, and
# packages/db reads its contract schema next to its sources. All root-owned,
# so the compare user cannot change them. No test/, spike/, tsconfig, .npmrc,
# lockfile, scanner or install-closure check.
COPY --from=build /app/node_modules /app/node_modules
COPY --from=build /app/apps/migration-compare/node_modules /app/apps/migration-compare/node_modules
COPY --from=build /app/packages/db/node_modules /app/packages/db/node_modules
COPY --from=build /app/apps/migration-compare/package.json /app/apps/migration-compare/package.json
COPY --from=build /app/apps/migration-compare/bin /app/apps/migration-compare/bin
COPY --from=build /app/apps/migration-compare/src /app/apps/migration-compare/src
COPY --from=build /app/packages/data-model/package.json /app/packages/data-model/package.json
COPY --from=build /app/packages/data-model/src /app/packages/data-model/src
COPY --from=build /app/packages/data-model/bin/archive-meta.ts /app/packages/data-model/bin/archive-meta.ts
COPY --from=build /app/packages/db/package.json /app/packages/db/package.json
COPY --from=build /app/packages/db/src /app/packages/db/src
COPY --from=build /app/packages/db/contracts/contract.schema.json /app/packages/db/contracts/contract.schema.json
COPY --from=build /app/packages/db/contracts/code /app/packages/db/contracts/code
COPY --from=build /app/packages/db/ddl/domains.json /app/packages/db/ddl/domains.json
COPY --from=build /app/packages/money/package.json /app/packages/money/package.json
COPY --from=build /app/packages/money/src /app/packages/money/src

USER 10001:10001
WORKDIR /app/apps/migration-compare

# Exec form, so node is PID 1. The base image's docker-entrypoint.sh is
# replaced; no node flags, and no CMD (the base image's is reset).
ENTRYPOINT ["node", "/app/apps/migration-compare/bin/migration-compare-nightly.ts"]
