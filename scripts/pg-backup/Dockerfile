# GoGoCash Postgres backup producer (#3023, slice S6a): pg-r2-backup.sh with
# pg_dump 18, aws-cli, curl and timeout(1), and nothing else.
#
# BUILD CONTEXT = monorepo ROOT:
#   docker build --file scripts/pg-backup/Dockerfile --tag pgrt-producer:local .
#
# Placement-neutral. Where the producer runs in production is the founder's
# open S6 decision (README, "Open decisions"). This file adds no service,
# schedule, registry tag or bake target. Today only pg-backup-roundtrip.yml
# builds it: it builds the image on the runner, runs the baked producer from it
# against synthetic data and a fake R2, and never pushes it.
#
# Configuration comes only from the environment at run time (README,
# "Producer environment contract"). Nothing is baked in: no credential, URL,
# bucket, label or config file.
#
# Supply chain (scripts/pg-backup/producer-image.test.mjs pins all of it):
# - FROM is ${PG18_IMAGE}. The ARG default is the postgres:18.6 OCI index
#   digest in scripts/ci-workflows.test.mjs that the round trip and the restore
#   drill run. One pin governs the pg_dump that writes a backup and the
#   pg_restore that proves it. ARG must sit before FROM.
# - aws-cli is pinned to 2.22.35. v2.23.0 turned on default CRC checksums for
#   every S3 upload, which Cloudflare R2 rejects with 501 Not Implemented, and
#   the producer's high-level `aws s3 cp` cannot opt out (aws/aws-cli#9214; the
#   same pin and rationale as scripts/backup/Dockerfile).
# - Each zip is checked with sha256sum -c against the pinned SHA-256 below
#   before it is unpacked. The two values were taken from the official zips on
#   2026-10-04, after each zip's detached signature (<zip URL>.sig) verified
#   against the AWS CLI Team key published on
#   https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html
#   (fingerprint FB5D B77F D5C1 18B8 0511 ADA8 A631 0ACC 4672 475C; both
#   signatures made 2025-01-14). The README's "Producer image" section has the
#   steps for moving the pin.
# - apt installs only ca-certificates, curl and unzip, with no recommends, and
#   unzip is purged after the install.
#
# The postgres:18.6 base declares VOLUME /var/lib/postgresql and EXPOSE 5432,
# which a child image cannot remove. Both are metadata only: the ENTRYPOINT
# below replaces docker-entrypoint.sh, so no Postgres server ever starts here.

ARG PG18_IMAGE=postgres:18.6@sha256:6737476511d43c91c7cee9aa027b5d30458b7ed0f3af663ff8715c14ce4355b6
FROM ${PG18_IMAGE}

ARG AWSCLI_VERSION=2.22.35
ARG AWSCLI_SHA256_AMD64=8119ccf67de875f39d386abea986738fa710be57e20d4df66fa99c7f7fd09997
ARG AWSCLI_SHA256_ARM64=eb78d271aa19073f17037c3e9c547f28f96bf17c7343d32756608269c1ffb486

# The image's own client binaries ahead of Debian's pg_wrapper in /usr/bin, so
# the producer runs pg_dump 18 even as a uid without a passwd entry.
ENV PATH=/usr/lib/postgresql/18/bin:$PATH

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
    apt-get purge -y unzip; \
    rm -rf /var/lib/apt/lists/*; \
    aws --version 2>&1 | grep -q "^aws-cli/${AWSCLI_VERSION} "; \
    pg_dump --version | grep -q '^pg_dump (PostgreSQL) 18\.'; \
    command -v psql >/dev/null; \
    timeout --version >/dev/null; \
    test -s /etc/ssl/certs/ca-certificates.crt

# The producer and its manifest query in one directory, so the script's
# default PG_BACKUP_MANIFEST_SQL (manifest.sql beside the script) resolves.
# Root owns both and the runtime user cannot change them.
COPY scripts/pg-backup/pg-r2-backup.sh scripts/pg-backup/manifest.sql /opt/pg-backup/

# A dedicated system user. Not root, and not postgres (uid 999), which owns the
# base image's data directory. The name `backup` is taken by Debian.
RUN set -eu; \
    chmod 0555 /opt/pg-backup/pg-r2-backup.sh; \
    chmod 0444 /opt/pg-backup/manifest.sql; \
    groupadd --system --gid 10001 pgbackup; \
    useradd --system --uid 10001 --gid 10001 --create-home --home-dir /home/pgbackup --shell /usr/sbin/nologin pgbackup

# Numeric, so a platform can check that the image does not run as root.
USER 10001:10001
# Replaces docker-entrypoint.sh: this image runs one backup and exits. The
# script reads no arguments, so CMD [] drops the base image's `postgres`.
ENTRYPOINT ["/opt/pg-backup/pg-r2-backup.sh"]
CMD []
