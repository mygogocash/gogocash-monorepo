# Backup runner: mongodump, mongoexport (optional oplog sidecar) + aws-cli,
# nothing else.
# Deployed as a Railway CRON service (runs, exits, sleeps until next schedule).
FROM debian:bookworm-slim

ARG MONGO_TOOLS_VERSION=100.17.0
# PIN aws-cli. v2.23.0 (Jan 2025) turned on default CRC integrity checksums for
# every S3 upload; Cloudflare R2 does not implement them and rejects the request
# with `501 Not Implemented` ("Header 'x-amz-checksum-algorithm' ... not
# implemented"), so every backup crashed after a rebuild pulled the newer CLI.
# The AWS_*_CHECKSUM_* env workaround does NOT cover the high-level `aws s3 cp`
# streaming upload this job depends on (the S3 Transfer Manager forces a checksum
# regardless), so the version pin is the load-bearing fix. 2.22.35 is the last
# release before the change. Leaving this unpinned re-breaks the backup on the
# next rebuild — see aws/aws-cli#9214.
ARG AWSCLI_VERSION=2.22.35

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl unzip gnupg; \
    \
    # mongodb-database-tools: mongodump, plus mongoexport from the same tarball
    # for the BACKUP_SIDECAR=1 oplog read
    curl -fsSL -o /tmp/mdbtools.tgz \
      "https://fastdl.mongodb.org/tools/db/mongodb-database-tools-debian12-x86_64-${MONGO_TOOLS_VERSION}.tgz"; \
    tar -xzf /tmp/mdbtools.tgz -C /tmp; \
    cp /tmp/mongodb-database-tools-*/bin/mongodump /usr/local/bin/; \
    cp /tmp/mongodb-database-tools-*/bin/mongoexport /usr/local/bin/; \
    \
    # aws-cli v2 — used only as an S3 client against the R2 endpoint (pinned, see above)
    curl -fsSL -o /tmp/awscli.zip \
      "https://awscli.amazonaws.com/awscli-exe-linux-x86_64-${AWSCLI_VERSION}.zip"; \
    unzip -q /tmp/awscli.zip -d /tmp; \
    /tmp/aws/install; \
    \
    rm -rf /tmp/* /var/lib/apt/lists/*; \
    apt-get purge -y unzip gnupg; \
    apt-get autoremove -y; \
    \
    mongodump --version | head -1; \
    mongoexport --version | head -1; \
    aws --version

COPY scripts/backup/mongo-r2-backup.sh /usr/local/bin/mongo-r2-backup
RUN chmod +x /usr/local/bin/mongo-r2-backup

# Non-root: this container holds a DB credential and an R2 key.
# Do not use the name `backup` — Debian already ships a system user with that name.
RUN useradd --system --create-home --uid 10001 mongobackup
USER mongobackup

CMD ["/usr/local/bin/mongo-r2-backup"]
