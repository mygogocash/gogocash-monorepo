# GoGoCash ops-run (#3042 S9): the image for the digest-gated Gate-2 runner.
#
# BUILD CONTEXT = monorepo ROOT. The bake target is docker-bake.hcl "ops-run",
# which is in no group and has no registry tag, so no cache-warm or publish
# run builds it. Publishing a digest-pinned image built from a
# provenance-checked main commit, and creating the private Railway service,
# are the founder's deploy step (#3042, after G2 #2785 and G7 #3035).
#
# What runs: nothing on its own. The main process is an idle shell that exits
# 0 on SIGTERM, so starting or restarting the container never runs a step.
# Operators run steps in the running container:
#   railway ssh --environment <env> --service ops-run -- 'ops-run <step> ...'
# `railway ssh` runs a command in the running container and never goes
# through ENTRYPOINT or CMD. /usr/local/bin/ops-run (docker/ops-run) starts
# node with a cleared environment and no node flags (bin/ops-run.ts header,
# README decision 8).
#
# OPS_RUN_IMAGE_SHA, the build id ops-run binds into every plan digest, is the
# 40-hex commit the image is built from. The build refuses any other value
# and bakes it into /etc/ops-run/image-sha, root-owned and read-only, which
# only the wrapper reads. It is never an ENV, so a runtime variable cannot
# change the build id bound into a digest.
#
# The image sets no pre-apply dump location: that is founder decision 4. The
# service must set OPS_RUN_PRE_APPLY_DUMP_PREFIX and
# OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS and mount a volume at the prefix owned
# by uid 10001 with mode 0700, or every irreversible step refuses to apply.
#
# Supply chain (apps/ops-run/test/image.test.ts pins all of it):
# - both stages are the NODE_SLIM_DIGEST image apps/admin/Dockerfile pins;
# - nothing is downloaded with curl or wget, and no system package is added;
# - scripts/check-hidden-code.mjs scans every file taken from the build
#   context before npm runs, and the runtime copies only from this scanned
#   stage;
# - npm installs only @gogocash/ops-run's non-dev packages from the lockfile
#   (the mongodb 7.5.0 closure), with lifecycle scripts off, and
#   scripts/migration/install-closure.mjs proves node_modules holds exactly
#   that set, with no compiler, test runner or install script.

FROM node:26.5.1-slim@sha256:deae974a69e140f44f434ab29cb519fb5f8fe250fd364b8ca446bd0761acdc6a AS build
WORKDIR /app

# Bootstrap the required npm before package.json is present; otherwise the
# devEngines gate rejects the older npm bundled in the base image (the same
# step as apps/admin/Dockerfile and apps/migration-loader/Dockerfile).
RUN npm install --global npm@12.0.1

COPY package.json package-lock.json .npmrc ./
COPY apps/ops-run/package.json ./apps/ops-run/package.json
COPY apps/ops-run/bin ./apps/ops-run/bin
COPY apps/ops-run/src ./apps/ops-run/src
COPY apps/ops-run/manifests ./apps/ops-run/manifests
COPY apps/ops-run/docker ./apps/ops-run/docker
COPY scripts/check-hidden-code.mjs scripts/check-migration-ledger.mjs ./scripts/
COPY scripts/migration/install-closure.mjs ./scripts/migration/install-closure.mjs
COPY scripts/migration/lib/install-closure.mjs ./scripts/migration/lib/install-closure.mjs
# The g6-roles-drift check (#3015, G6 step 5) imports the role generator and
# the ops grants by relative path, and reads the committed plan lock.
COPY scripts/migration/lib/g6-roles.mjs scripts/migration/lib/g6-ops-grants.mjs ./scripts/migration/lib/
COPY docs/migration/g6-plan.lock.json ./docs/migration/g6-plan.lock.json

# Hidden code FIRST (#2785): node and the scanner only, before npm reads a
# manifest. The build context has no .git, hence --dir.
RUN node scripts/check-hidden-code.mjs --dir apps/ops-run --dir scripts --dir docs

# --ignore-scripts: no install-time code runs; --omit=dev: no compiler or
# test runner. The closure check fails on any extra, missing or drifted
# package, on a denied package and on any package with an install script.
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund --workspace @gogocash/ops-run \
 && node scripts/migration/install-closure.mjs --workspace @gogocash/ops-run

FROM node:26.5.1-slim@sha256:deae974a69e140f44f434ab29cb519fb5f8fe250fd364b8ca446bd0761acdc6a

# A fixed uid, so the founder can give the dump volume to this user.
RUN groupadd --system --gid 10001 opsrun \
 && useradd --system --uid 10001 --gid opsrun --no-create-home --home-dir /nonexistent --shell /bin/sh opsrun

# The installed closure, the workspace sources and manifests, the ledger
# checker that src/ledger-rules.ts imports (../../../scripts), the G6 role
# generator, ops grants and plan lock that src/steps/g6-roles-drift.ts
# imports (../../../../scripts, ../../../../docs), and the wrapper. All
# root-owned, so the opsrun user cannot change them. No test/, tsconfig,
# .npmrc, lockfile or code contracts.
COPY --from=build /app/node_modules /app/node_modules
COPY --from=build /app/apps/ops-run/package.json /app/apps/ops-run/package.json
COPY --from=build /app/apps/ops-run/bin /app/apps/ops-run/bin
COPY --from=build /app/apps/ops-run/src /app/apps/ops-run/src
COPY --from=build /app/apps/ops-run/manifests /app/apps/ops-run/manifests
COPY --from=build /app/scripts/check-migration-ledger.mjs /app/scripts/check-migration-ledger.mjs
COPY --from=build /app/scripts/migration/lib/g6-roles.mjs /app/scripts/migration/lib/g6-roles.mjs
COPY --from=build /app/scripts/migration/lib/g6-ops-grants.mjs /app/scripts/migration/lib/g6-ops-grants.mjs
COPY --from=build /app/docs/migration/g6-plan.lock.json /app/docs/migration/g6-plan.lock.json
COPY --from=build /app/apps/ops-run/docker/ops-run /usr/local/bin/ops-run

# Last, so a new commit rebuilds only this layer. Exactly 40 lower-case hex
# characters: the case pattern rejects any other character, a newline
# included.
ARG OPS_RUN_IMAGE_SHA
RUN set -eu; \
    sha="${OPS_RUN_IMAGE_SHA:-}"; \
    case "$sha" in *[!0-9a-f]*|'') echo "OPS_RUN_IMAGE_SHA must be the 40-hex commit the image is built from" >&2; exit 1 ;; esac; \
    [ "${#sha}" -eq 40 ] || { echo "OPS_RUN_IMAGE_SHA must be the 40-hex commit the image is built from" >&2; exit 1; }; \
    install -d -o root -g root -m 0755 /etc/ops-run; \
    printf '%s\n' "$sha" > /etc/ops-run/image-sha; \
    chown root:root /etc/ops-run/image-sha; \
    chmod 0444 /etc/ops-run/image-sha; \
    chown root:root /usr/local/bin/ops-run; \
    chmod 0555 /usr/local/bin/ops-run

USER 10001:10001
WORKDIR /app/apps/ops-run

# The base image's docker-entrypoint.sh would run `node <arg>` for a first
# argument it cannot find; nothing here needs it. The main process idles and
# exits 0 on SIGTERM; it never runs ops-run.
ENTRYPOINT []
CMD ["/bin/sh", "-c", "trap 'exit 0' TERM INT; while :; do sleep 86400 & wait $!; done"]
