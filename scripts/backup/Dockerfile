# Backup runner: mongodump + aws-cli, nothing else.
# Deployed as a Railway CRON service (runs, exits, sleeps until next schedule).
FROM debian:bookworm-slim

ARG MONGO_TOOLS_VERSION=100.17.0

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl unzip gnupg; \
    \
    # mongodb-database-tools (provides mongodump)
    curl -fsSL -o /tmp/mdbtools.tgz \
      "https://fastdl.mongodb.org/tools/db/mongodb-database-tools-debian12-x86_64-${MONGO_TOOLS_VERSION}.tgz"; \
    tar -xzf /tmp/mdbtools.tgz -C /tmp; \
    cp /tmp/mongodb-database-tools-*/bin/mongodump /usr/local/bin/; \
    \
    # aws-cli v2 — used only as an S3 client against the R2 endpoint
    curl -fsSL -o /tmp/awscli.zip "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip"; \
    unzip -q /tmp/awscli.zip -d /tmp; \
    /tmp/aws/install; \
    \
    rm -rf /tmp/* /var/lib/apt/lists/*; \
    apt-get purge -y unzip gnupg; \
    apt-get autoremove -y; \
    \
    mongodump --version | head -1; \
    aws --version

COPY scripts/backup/mongo-r2-backup.sh /usr/local/bin/mongo-r2-backup
RUN chmod +x /usr/local/bin/mongo-r2-backup

# Non-root: this container holds a DB credential and an R2 key.
# Do not use the name `backup` — Debian already ships a system user with that name.
RUN useradd --system --create-home --uid 10001 mongobackup
USER mongobackup

CMD ["/usr/local/bin/mongo-r2-backup"]
