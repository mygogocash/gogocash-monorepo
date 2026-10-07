#!/bin/sh
# migration-loader entrypoint (#3022).
#
# Starts a mongod that only this container can reach (127.0.0.1, no other
# address), with the TTL monitor off so no restored document expires while
# the loader reads it, then runs the loader CLI with this script's arguments.
# mongod is shut down on every exit path. Its log stays in a private
# temporary directory and is never printed: a mongod log can quote values.
set -eu

DBPATH=/data/db
RUN_DIR="$(mktemp -d)"
MONGOD_STARTED=0

stop_mongod() {
  if [ "$MONGOD_STARTED" = 1 ]; then
    mongod --dbpath /data/db --shutdown >/dev/null 2>&1 || true
    MONGOD_STARTED=0
  fi
  rm -rf "$RUN_DIR"
}
trap stop_mongod EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

# archive-meta only hashes the archive; it never restores into mongod.
if [ "${1-}" = "archive-meta" ]; then
  set +e
  node /app/apps/migration-loader/bin/migration-loader.ts "$@"
  status=$?
  set -e
  exit "$status"
fi

mongod --bind_ip 127.0.0.1 --port 27017 --dbpath /data/db --setParameter ttlMonitorEnabled=false --fork \
  --logpath "$RUN_DIR/mongod.log" --pidfilepath "$RUN_DIR/mongod.pid" >/dev/null
MONGOD_STARTED=1

ready=0
attempt=0
while [ "$attempt" -lt 30 ]; do
  if mongosh --quiet --host 127.0.0.1 --port 27017 --eval 'db.runCommand({ ping: 1 }).ok' 2>/dev/null | grep -qx 1; then
    ready=1
    break
  fi
  attempt=$((attempt + 1))
  sleep 1
done
if [ "$ready" -ne 1 ]; then
  echo "migration-loader: mongod on 127.0.0.1:27017 did not become ready (its log is not printed)" >&2
  exit 1
fi

ttl="$(mongosh --quiet --host 127.0.0.1 --port 27017 --eval 'db.adminCommand({ getParameter: 1, ttlMonitorEnabled: 1 }).ttlMonitorEnabled')"
if [ "$ttl" != "false" ]; then
  echo "migration-loader: ttlMonitorEnabled is not false on the loader mongod" >&2
  exit 1
fi
echo "migration-loader: mongod ready on 127.0.0.1:27017 (dbpath $DBPATH, TTL monitor off)" >&2

# The loader runs in the foreground so it keeps this container's stdin. A
# TERM or INT is acted on when it returns; the EXIT trap then stops mongod.
set +e
node /app/apps/migration-loader/bin/migration-loader.ts "$@"
status=$?
set -e
exit "$status"
