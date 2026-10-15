# Local PostgreSQL 18 rehearsal

The [2026-10-15 receipt](rehearsal-2026-10-15.json) records PASS for the
canonical load-window SQL, real `pg` queries and `psql` COPY, loader and
verifier separation, ownership handoff and closure on PostgreSQL 18.6.
Failure injection after open and after load also passed closure checks.
The applying fixture owner was a non-superuser with CREATEROLE, not the
server's superuser. Only disposable local databases were modified.

The [publication recheck](rehearsal-publication-2026-10-15.json) also passed
after dependency resolution was anchored to the loader workspace. It records
the rebuilt wrapper image and the exact runtime/proof source hashes. The
earlier receipt is retained unchanged.

The opt-in proof driver is
`scripts/migration/test/fixtures/preview-bootstrap-pg18-proof.mjs`. It uses
the established `gogocash`/`scratch` synthetic loader fixture with empty
oplog, and verifies that the actual preview metadata gate refuses this
incompatible source. It never calls bootstrap `execute` or changes preview
host, role, TLS or source pins. Its successful verify deliberately preserves
deferred uniques; later catch-up/apply-uniques readiness is not claimed.

This is a Unix-socket rehearsal in Docker's Linux VM with `--network none`
and no published ports. It does not prove PlanetScale username routing,
public hostname/SNI/TLS, provider permissions, live credentials or preview
readiness. The wrapper's real default `plan` also passed with networking
disabled and all capabilities dropped; it remained non-executable.

## Reproduce in a fresh disposable setup

Build the canonical base image and wrapper from the reviewed checkout.
Use distinct local tags, never registry publication:

```sh
docker build -f apps/migration-loader/Dockerfile -t local/preview-bootstrap-loader:rehearsal .
docker build -f scripts/migration/preview-bootstrap.Dockerfile \
  --build-arg LOADER_IMAGE=local/preview-bootstrap-loader:rehearsal \
  -t local/preview-bootstrap:rehearsal .
```

Create a fresh named socket volume and disposable server. The volume must
stay inside Docker's Linux VM on macOS so Unix sockets work across containers.
Check these names are unused before starting; do not reuse a partial target.

```sh
docker run -d --network none --name codex-preview-bootstrap-pg18-rehearsal \
  --mount type=volume,src=codex-preview-bootstrap-rehearsal-socket,dst=/var/run/postgresql \
  --tmpfs /var/lib/postgresql:rw,nosuid,size=1g \
  --env POSTGRES_HOST_AUTH_METHOD=trust \
  --env POSTGRES_INITDB_ARGS='--locale-provider=builtin --locale=C.UTF-8 --encoding=UTF8' \
  postgres:18.6@sha256:6737476511d43c91c7cee9aa027b5d30458b7ed0f3af663ff8715c14ce4355b6
docker exec --user postgres codex-preview-bootstrap-pg18-rehearsal \
  pg_isready -q -h /var/run/postgresql
```

Wait until PID 1 is the final `postgres` process and readiness succeeds.
Trust authentication is acceptable only in this disposable networkless
fixture; never use it for a shared or live database.

```sh
docker run --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges \
  --tmpfs /tmp:rw,mode=1777 \
  --tmpfs /work:rw,mode=0700,uid=999,gid=999 \
  --tmpfs /data/db:rw,mode=0700,uid=999,gid=999 \
  --mount type=volume,src=codex-preview-bootstrap-rehearsal-socket,dst=/run/pgsock,readonly \
  --env PREVIEW_BOOTSTRAP_REHEARSAL=synthetic-networkless \
  --entrypoint node local/preview-bootstrap:rehearsal \
  /app/scripts/migration/test/fixtures/preview-bootstrap-pg18-proof.mjs
```

Require `status: PASS`, all three `closed` fields true, and empty
`cleanupFailures`. The first case must load and verify; both injected failures
must remain recorded as the primary result. Only status/phase metadata leaves
the container. HMAC material, restored synthetic data, spools and detailed
reports remain on temporary filesystems.

Remove only this rehearsal's server and socket volume after collecting the
receipt. No test database survives the server's temporary filesystem:

```sh
docker stop codex-preview-bootstrap-pg18-rehearsal
docker rm codex-preview-bootstrap-pg18-rehearsal
docker volume rm codex-preview-bootstrap-rehearsal-socket
```

The recorded run used date-suffixed resource names and a read-only bind of
the same proof driver into the wrapper; the commands above use a wrapper
rebuilt with that file included. Do not substitute this test archive for the
founder-approved `test` source archive or record it as D4-P seed evidence.
