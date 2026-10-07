# GoGoCash migration-loader (#3022): the D3 backfill loader image.
#
# BUILD CONTEXT = monorepo ROOT. The bake target is docker-bake.hcl
# "migration-loader", which is in no group and has no registry tag, so no
# cache-warm run builds it. Nothing deploys this image without a reviewed PR
# that adds it to a lane on purpose. Two workflows build it:
# .depot/workflows/migration-loader-image.yml builds it on its runner for a
# PR (never pushed) and proves it with a synthetic load into a networkless
# postgres:18, and migration-image-publish.yml publishes it by digest only on
# a founder dispatch.
#
# What runs: docker/entrypoint.sh starts a loopback-only mongod with the TTL
# monitor off, then the loader CLI (bin/migration-loader.ts) under Node type
# stripping. The loader writes to Postgres through psql \copy, so the image
# carries the PGDG psql 18 client and pg 8.22.0 (decision 17), and no
# pg-copy-streams.
#
# Supply chain (scripts/migration/test/loader-image.test.mjs pins all of it):
# - every FROM is pinned by digest; the mongo digest is the one in
#   docker-compose.e2e.yml and capture-probes.yml, and the node digest is
#   NODE_SLIM_DIGEST (apps/admin/Dockerfile);
# - nothing is downloaded with curl or wget. apt verifies every package
#   against the signed Ubuntu and PGDG indexes. The PGDG signing key is not
#   fetched from the web: it is taken from Ubuntu's own postgresql-common
#   package (apt-get download verifies it against the signed Ubuntu index),
#   and its fingerprint must equal PGDG_SIGNER_FINGERPRINT before apt trusts it;
# - npm installs the three workspaces' non-dev packages from the lockfile,
#   with lifecycle scripts off. That is about 50 packages, more than the
#   loader's runtime closure, because npm keeps packages that other
#   workspaces use at runtime (see scripts/migration/lib/install-closure.mjs);
#   none of them is a compiler, test runner or PGlite.
#
# The base image declares EXPOSE 27017, which a child image cannot remove.
# It is metadata only: mongod binds 127.0.0.1, and the Railway service has no
# domain or TCP proxy (railway.json, README).
#
# Railway: when the founder creates the private migration-loader service, its
# source is this image by digest, not this repository, so no repo auto-deploy
# or watch path applies. railway.json sets only a single replica and a NEVER
# restart policy (a failed load must stay failed, never retry on its own).

FROM node:26.5.1-slim@sha256:deae974a69e140f44f434ab29cb519fb5f8fe250fd364b8ca446bd0761acdc6a AS node
WORKDIR /app

# Bootstrap the required npm before package.json is present; otherwise the
# devEngines gate rejects the older npm bundled in the base image (the same
# step as apps/api/Dockerfile and apps/admin/Dockerfile).
RUN npm install --global npm@12.0.1

# The lockfile and the manifests of the three workspaces whose runtime
# dependencies the loader loads: pg (the loader), bson (data-model) and ajv
# (db). --ignore-scripts: no install-time code runs; --omit=dev: no compiler,
# test runner or PGlite.
COPY package.json package-lock.json .npmrc ./
COPY apps/migration-loader/package.json ./apps/migration-loader/package.json
COPY packages/data-model/package.json ./packages/data-model/package.json
COPY packages/db/package.json ./packages/db/package.json
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund \
      --workspace @gogocash/migration-loader \
      --workspace @gogocash/data-model \
      --workspace @gogocash/db \
 && mkdir -p apps/migration-loader/node_modules

# The official node binary is linked against libatomic.so.1. The mongo
# runtime does not ship that library, and the dynamic linker then exits 127
# (the shell reports `node` as not found) even when the binary is on PATH.
# Export the copy this image already has. Do not apt-install it in the runtime.
RUN set -eu; \
    lib="$(ldd /usr/local/bin/node | awk '/libatomic\.so\.1/ { print $3; exit }')"; \
    [ -n "$lib" ] && [ -e "$lib" ]; \
    mkdir -p /export/node-libs; \
    cp -L "$lib" /export/node-libs/libatomic.so.1

FROM mongo:8.0.28@sha256:5351bff2b5d1563e3fa603a74b9be85ef9323e10aeb0b45cea933a93876e77fd

# The PGDG psql 18 client at an exact version. PGDG keeps only the newest
# build of each major in its index, so a new 18.x minor release fails this
# install until the pin is bumped by PR: it never floats. gpg is needed only
# to read the key's fingerprint; the apt-mark lines remove it and anything
# else this step added that psql does not need.
ARG PSQL_VERSION=18.6-1.pgdg24.04+2
# The PGDG archive signing key (key id ACCC4CF8), as published at
# https://www.postgresql.org/download/linux/ubuntu/.
ARG PGDG_SIGNER_FINGERPRINT=B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8

RUN set -eu; \
    . /etc/os-release; \
    codename="$VERSION_CODENAME"; \
    export DEBIAN_FRONTEND=noninteractive; \
    savedAptMark="$(apt-mark showmanual)"; \
    apt-get update; \
    apt-get install -y --no-install-recommends gpg; \
    work="$(mktemp -d)"; \
    chown _apt "$work"; \
    cd "$work"; \
    apt-get download postgresql-common; \
    dpkg-deb -x postgresql-common_*.deb "$work/root"; \
    key="$work/root/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc"; \
    mkdir -m 700 "$work/gnupg"; \
    fpr="$(GNUPGHOME="$work/gnupg" gpg --batch --show-keys --with-colons "$key" | awk -F: '$1 == "fpr" { print $10; exit }')"; \
    [ "$fpr" = "${PGDG_SIGNER_FINGERPRINT}" ]; \
    install -d -m 0755 /usr/share/postgresql-common/pgdg; \
    install -m 0644 "$key" /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc; \
    echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt ${codename}-pgdg main" \
      > /etc/apt/sources.list.d/pgdg.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends "postgresql-client-18=${PSQL_VERSION}"; \
    apt-mark auto '.*' > /dev/null; \
    [ -z "$savedAptMark" ] || apt-mark manual $savedAptMark > /dev/null; \
    apt-mark manual postgresql-client-18 > /dev/null; \
    apt-get purge -y --auto-remove -o APT::AutoRemove::RecommendsImportant=false; \
    cd /; \
    rm -rf "$work" /var/lib/apt/lists/*; \
    /usr/lib/postgresql/18/bin/psql --version | grep -Eq '^psql \(PostgreSQL\) 18\.'

# The psql 18 binary itself, ahead of the postgresql-common version wrapper.
# The mongo image PATH does not include /usr/local/bin, where this image
# copies node. Name that directory, or `node` is not found. The smoke probe
# still finds its stand-in first via PATH=/probe:$PATH.
ENV PATH=/usr/lib/postgresql/18/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

COPY --from=node /usr/local/bin/node /usr/local/bin/node
# /usr/lib is on the dynamic linker's built-in path. The filename is the
# SONAME, so `node` loads it without an LD_LIBRARY_PATH (a path here would
# also be inherited by the psql client the loader spawns).
COPY --from=node /export/node-libs/libatomic.so.1 /usr/lib/libatomic.so.1
RUN ldconfig

WORKDIR /app
COPY --from=node /app/node_modules ./node_modules
COPY --from=node /app/apps/migration-loader/node_modules ./apps/migration-loader/node_modules

# The loader and only the repository inputs it reads. The package.json files
# carry "type": "module" for the type-stripped sources; packages/money is
# imported by the data-model transforms. Of the loader workspace only the
# entry, its sources, the entrypoint and the manifest ship: no tests (they
# import PGlite), bench, README, tsconfig or Railway config.
COPY apps/migration-loader/package.json ./apps/migration-loader/package.json
COPY apps/migration-loader/bin ./apps/migration-loader/bin
COPY apps/migration-loader/src ./apps/migration-loader/src
COPY apps/migration-loader/docker ./apps/migration-loader/docker
COPY packages/data-model/package.json ./packages/data-model/package.json
COPY packages/data-model/src ./packages/data-model/src
COPY packages/data-model/bin/archive-meta.ts ./packages/data-model/bin/archive-meta.ts
COPY packages/money/package.json ./packages/money/package.json
COPY packages/money/src ./packages/money/src
COPY packages/db/package.json ./packages/db/package.json
COPY packages/db/src ./packages/db/src
COPY packages/db/contracts ./packages/db/contracts
COPY packages/db/ddl ./packages/db/ddl
COPY docs/migration/disposition-register.json ./docs/migration/disposition-register.json
COPY docs/migration/ledger ./docs/migration/ledger
COPY scripts/migration/lib/archive-age.mjs ./scripts/migration/lib/archive-age.mjs
# The verify's I6 count, its orphans check and its anomaly reconciliation
# run the census evaluators (uniqueness.mjs, references.mjs, money-rules.mjs)
# and their imports, copied one file each; money-rules.mjs reads the money
# field inventory from apps/api/scripts.
COPY scripts/migration/lib/uniqueness.mjs ./scripts/migration/lib/uniqueness.mjs
COPY scripts/migration/lib/references.mjs ./scripts/migration/lib/references.mjs
COPY scripts/migration/lib/money-rules.mjs ./scripts/migration/lib/money-rules.mjs
COPY apps/api/scripts/money-field-inventory.ts ./apps/api/scripts/money-field-inventory.ts
COPY scripts/migration/lib/engine.mjs ./scripts/migration/lib/engine.mjs
COPY scripts/migration/lib/hmac-ids.mjs ./scripts/migration/lib/hmac-ids.mjs
COPY scripts/migration/lib/walker.mjs ./scripts/migration/lib/walker.mjs
COPY scripts/migration/lib/reporter.mjs ./scripts/migration/lib/reporter.mjs
COPY scripts/migration/lib/archive-identity.mjs ./scripts/migration/lib/archive-identity.mjs
COPY scripts/migration/lib/types.mjs ./scripts/migration/lib/types.mjs
COPY scripts/check-migration-ledger.mjs ./scripts/check-migration-ledger.mjs

# mongodb (uid 999) owns /data/db in the base image.
USER mongodb:mongodb
ENTRYPOINT ["/app/apps/migration-loader/docker/entrypoint.sh"]
CMD []
