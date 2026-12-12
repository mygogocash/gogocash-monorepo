# PostgreSQL Least-Privilege Access & Dual-Role Rotation Runbook

Canonical access-control and credential-rotation procedure for GoGoCash's Neon PostgreSQL cluster (`#6433`), implemented by [`scripts/migration/postgres-roles.mjs`](../../scripts/migration/postgres-roles.mjs) and verified on PostgreSQL 19 by [`apps/api/src/data-access/postgres/postgres-roles.postgres.spec.ts`](../../apps/api/src/data-access/postgres/postgres-roles.postgres.spec.ts).

In production the API (`gogocash-api`) and the worker (`gogocash-worker`) are Cloudflare Containers started by Cloudflare Workers (see [production-cutover-status](../../knowledge/delivery/production-cutover-status.md)). Each reads its connection string from `POSTGRES_URL`, a runtime secret that lives only on its own Worker: it is set with `wrangler secret put` and never enters Depot CI ([`.depot/workflows/README.md`](../../.depot/workflows/README.md)). Migration jobs use separate connection strings, held as Depot CI secrets scoped to `postgres-migrate.yml`.

## 1. Least-Privilege Role Matrix

All application and CI roles are non-superuser (`NOSUPERUSER NOCREATEDB NOCREATEROLE`), `PUBLIC` schema/table/sequence grants are revoked, and default privileges apply to objects created by `gogocash_migrator`:

| Role                | Login     | Inherits          | DDL (`CREATE`/`DROP`/`ALTER`)           | Table DML                                        | Purpose                                      |
| ------------------- | --------- | ----------------- | --------------------------------------- | ------------------------------------------------ | -------------------------------------------- |
| `gogocash_migrator` | `LOGIN`   | `—`               | Allowed (`USAGE, CREATE` + table owner) | `ALL`                                            | CI migration runner and object owner         |
| `gogocash_api_rw`   | `NOLOGIN` | `—`               | Denied (`42501`)                        | `SELECT, INSERT, UPDATE, DELETE` (no `TRUNCATE`) | Shared DML group role                        |
| `gogocash_api`      | `LOGIN`   | `gogocash_api_rw` | Denied (`42501`)                        | `SELECT, INSERT, UPDATE, DELETE`                 | Primary runtime API role (single-slot alias) |
| `gogocash_api_a`    | `LOGIN`   | `gogocash_api_rw` | Denied (`42501`)                        | `SELECT, INSERT, UPDATE, DELETE`                 | Dual-role rotation slot A                    |
| `gogocash_api_b`    | `LOGIN`   | `gogocash_api_rw` | Denied (`42501`)                        | `SELECT, INSERT, UPDATE, DELETE`                 | Dual-role rotation slot B                    |
| `gogocash_worker`   | `LOGIN`   | `gogocash_api_rw` | Denied (`42501`)                        | `SELECT, INSERT, UPDATE, DELETE`                 | Dedicated background/cron worker role        |
| `gogocash_readonly` | `LOGIN`   | `—`               | Denied (`42501`)                        | `SELECT` only                                    | Audit, analytics, and read-only verification |

Provisioning (`provisionPostgresRoles`) is idempotent, revokes `PUBLIC` defaults, grants explicit DML on existing tables/sequences, and registers `ALTER DEFAULT PRIVILEGES FOR ROLE gogocash_migrator` so future migrations automatically grant DML to `gogocash_api_rw` and `SELECT` to `gogocash_readonly`.

The one exception is `schema_migrations`, the migration record: the app roles keep `SELECT` on it, and of the roles above only `gogocash_migrator` may write it. Provisioning revokes `INSERT`, `UPDATE`, `DELETE` and `TRUNCATE` on it from `gogocash_api_rw` and the logins, and `verifyRolePrivileges` reports any app role, `gogocash_readonly` included, that can still write it, even through a grant on one column.

The cutover runbook starts the API on `gogocash_api_a` and the worker on `gogocash_worker` ([neon-production-cutover](./neon-production-cutover.md), step 13). The API's live slot changes at every rotation, so read it from the database (rotation step 1), never from a secret.

## 2. Rotation Ownership & Cadence

- **Named Primary Rotation Owner:** the founder (decided 12 Dec 2026). The orchestration bot prepares each rotation: it sends the reminder and the steps.
- **Scheduled Cadence:** Every 90 days (quarterly) for `gogocash_api_a` ↔ `gogocash_api_b`, `gogocash_worker`, `gogocash_migrator`, and `gogocash_readonly`.
- **Emergency Rotation:** Immediate upon any suspected secret exposure, Cloudflare API token compromise, or offboarding event.

## 3. Dual-Role Rotation (`gogocash_api_a` ↔ `gogocash_api_b`)

Because `gogocash_api_a` and `gogocash_api_b` both inherit `gogocash_api_rw` and own **zero** schema objects, either one can be retired without transferring object ownership, and both hold valid credentials while the secret changes.

A changed `POSTGRES_URL` restarts the API container. The container controller fingerprints the environment it forwards to the container, `POSTGRES_URL` included. When the fingerprint no longer matches the running container's, it destroys that container and starts a new one before serving traffic ([`container-controller.ts`](../../packages/api-container/src/container-controller.ts), `ensureReady`). Whether a rotation fails any request has not been measured: the preview proof that `#6433` asks for (both passwords valid, no failed request) is still open. Until it is recorded, do not assume a rotation is free of failed requests.

1. **Identify active vs. standby slot:** Ask the database which login the API's connections use, not a secret: `SELECT usename, count(*) FROM pg_stat_activity WHERE usename IN ('gogocash_api_a', 'gogocash_api_b') GROUP BY usename`. An empty result means the API holds no open connection, so check its health before rotating. Suppose `gogocash_api_a` is active and `gogocash_api_b` is the target.
2. **Prepare incoming slot (`gogocash_api_b`):** Generate a high-entropy password (`>= 24` bytes CSPRNG) without storing or printing it in shell history or logs, then run `prepareRotationRole(adminPool, { roleName: 'gogocash_api_b', password, schema: 'public' })`.
3. **Pre-check, no table, column or sequence that only one login of the pair can use:** Both logins must reach the same tables, columns and sequences. A privilege that only one of them holds makes the API fail with `42501` as soon as it runs as the other, whether the difference comes from a direct grant, a grant on a single column, or a role only one login belongs to. With both roles in place, run this read-only query as an admin login. It must return zero rows:

   ```sql
   SELECT c.oid::regclass AS relation,
          a.attname AS column_name,
          p.privilege,
          has_column_privilege('gogocash_api_a', c.oid, a.attnum, p.privilege) AS api_a,
          has_column_privilege('gogocash_api_b', c.oid, a.attnum, p.privilege) AS api_b
   FROM pg_class AS c
   JOIN pg_namespace AS n ON n.oid = c.relnamespace
   JOIN pg_attribute AS a ON a.attrelid = c.oid AND NOT a.attisdropped
   CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE')) AS p(privilege)
   WHERE n.nspname = 'public'
     AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
     AND (a.attnum > 0 OR p.privilege = 'SELECT')
     AND has_column_privilege('gogocash_api_a', c.oid, a.attnum, p.privilege)
         IS DISTINCT FROM has_column_privilege('gogocash_api_b', c.oid, a.attnum, p.privilege)
   UNION ALL
   SELECT c.oid::regclass,
          NULL,
          'DELETE',
          has_table_privilege('gogocash_api_a', c.oid, 'DELETE'),
          has_table_privilege('gogocash_api_b', c.oid, 'DELETE')
   FROM pg_class AS c
   JOIN pg_namespace AS n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
     AND has_table_privilege('gogocash_api_a', c.oid, 'DELETE')
         IS DISTINCT FROM has_table_privilege('gogocash_api_b', c.oid, 'DELETE')
   UNION ALL
   SELECT c.oid::regclass,
          NULL,
          p.privilege,
          has_sequence_privilege('gogocash_api_a', c.oid, p.privilege),
          has_sequence_privilege('gogocash_api_b', c.oid, p.privilege)
   FROM pg_class AS c
   JOIN pg_namespace AS n ON n.oid = c.relnamespace
   CROSS JOIN (VALUES ('USAGE'), ('SELECT'), ('UPDATE')) AS p(privilege)
   WHERE n.nspname = 'public'
     AND c.relkind = 'S'
     AND has_sequence_privilege('gogocash_api_a', c.oid, p.privilege)
         IS DISTINCT FROM has_sequence_privilege('gogocash_api_b', c.oid, p.privilege)
   ORDER BY 1, 3, 2;
   ```

   A row is a privilege on a relation, or on one of its columns, that one login holds and the other does not (`SELECT` is compared on the system columns too, such as `ctid`, which the app reads), usually a `GRANT` made to a single login instead of to `gogocash_api_rw`. If the group is meant to hold the privilege (`SELECT`, `INSERT`, `UPDATE` or `DELETE` on a table, `USAGE` or `SELECT` on a sequence, only `SELECT` on `schema_migrations`), move the grant to the group (`GRANT ... TO gogocash_api_rw`, then `REVOKE` it from the login). Otherwise revoke it from the login. If the login holds it through another role, remove that membership. Run the query again. Do not go on while it returns a row. Then run `verifyRolePrivileges(adminPool, { schema: 'public', runtimeRoles: ['gogocash_api_a', 'gogocash_worker'] })`, naming the API login in use now, and confirm it returns `ok: true`: while both logins can log in, it makes the same comparison, and it also reports any privilege the model does not allow. Step 8 cannot compare the two any more, because step 7 retires one of them. In an emergency rotation (section 2), only the query above and a violation that names `gogocash_api_a` or `gogocash_api_b` hold the switch. A violation on another role does not change what the incoming login can do, so it must not keep a suspected login valid: switch and retire first (steps 4 to 7), then fix it.

4. **Validate connection string:** Run `verifyConnectionTlsAndChannelBinding(url)` before updating the secret (must specify `sslmode=verify-full` and `channel_binding=require`, with no `uselibpqcompat`).
5. **Switch the secret:** Set `POSTGRES_URL` on the API's Worker to the `gogocash_api_b` connection string with `wrangler secret put POSTGRES_URL`, giving the value at the hidden prompt or on stdin, never as an argument. The controller restarts the container on its next check, as described above: the new process connects as `gogocash_api_b`, and the connections opened as `gogocash_api_a` close when the old container is destroyed.
6. **Drain check:** Confirm zero remaining connections for `gogocash_api_a` in `pg_stat_activity` (`SELECT count(*) FROM pg_stat_activity WHERE usename = 'gogocash_api_a'`).
7. **Retire outgoing slot (`gogocash_api_a`):** Execute `retireRotationRole(adminPool, { oldRoleName: 'gogocash_api_a', schema: 'public', drop: true })`, which sets `NOLOGIN`, revokes group/schema/table/database privileges, and drops the outgoing role cleanly.
8. **Post-rotation verification:** Run `verifyRolePrivileges(adminPool, { schema: 'public', runtimeRoles: ['gogocash_api_b', 'gogocash_worker'] })`, naming the API login now in use, and confirm it returns `ok: true` and health checks remain green. It checks each role's `LOGIN` or `NOLOGIN`, that each runtime login inherits `gogocash_api_rw` and belongs to no other role (so none can `SET ROLE` to `gogocash_migrator`), that no app role owns a table, view or sequence, that no grant the group should hold is made to only one login of the pair, that no app role holds a privilege the role model does not allow (such as `TRUNCATE`), and that no app role, `gogocash_readonly` included, can write `schema_migrations`. It compares what the two logins can do, column by column, only while both can log in, so it cannot compare them after step 7: that is why step 3 runs before the switch. The readiness check runs the same function: pass `--runtime-roles=gogocash_api_b,gogocash_worker` to it.

For `gogocash_migrator`, `gogocash_worker`, and `gogocash_readonly`, change the password with `setRolePassword` in a scheduled maintenance window, then update every secret that holds that role's connection string: `POSTGRES_URL` on the worker's own Worker for `gogocash_worker` (its container restarts the same way), and, between runs, the Depot CI secrets read by the workflows that use `gogocash_migrator` or `gogocash_readonly`.

Every connection string a rotation writes, for any of these roles, uses `sslmode=verify-full&channel_binding=require`: check it with `verifyConnectionTlsAndChannelBinding` (step 4) before it is stored. Once the March 2027 rotation has rewritten every stored URL this way, the API's boot check can refuse weaker settings (#9185).

## 4. Network Path: Option B (decided 12 Dec 2026)

**Decision (the founder, 12 Dec 2026): Option B.** Neon is reached over TLS with `sslmode=verify-full` and `channel_binding=require` (section 5), through the least-privilege roles (section 1) and short-lived CI credentials. No Neon IP allow list is used.

| Option       | Mechanism                                                                                              | Tradeoffs                                                                                                    | Status                                  |
| ------------ | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ | --------------------------------------- |
| **Option B** | Least-privilege roles + `sslmode=verify-full` + `channel_binding=require` + short-lived CI credentials | Relies on TLS pinning, SCRAM-SHA-256 channel binding, and least-privilege roles without source-IP filtering. | **Decided** (the founder, 12 Dec 2026)  |
| Option A     | Railway static outbound IPs (`/32`) + Neon IP Allowlist                                                | Blocks connections from other addresses even with leaked credentials.                                        | **Rejected** (the founder, 12 Dec 2026) |

Why not Option A: its premise was Railway's static outbound IPs, which no longer exist since the Railway services were deleted on 10 Dec 2026. Neon IP Allow also needs the Scale plan, and as of 12 Dec 2026 GoGoCash is on the Launch plan.

If an allow list is ever added, `validateAllowListCidrs(cidrs)` enforces strict IPv4/IPv6 CIDR hygiene and rejects empty lists, malformed masks, and open wildcards (`0.0.0.0/0`, `::/0`, or any `/0`). Never configure `0.0.0.0/0` or `::/0` as a Neon IP Allow rule.

The readiness check (`scripts/migration/neon-prod-readiness-check.mjs`) asks for no allow list: its `POSTGRES_ALLOWED_CIDRS` check was retired with this decision.

## 5. Mandatory TLS & Channel Binding Rule

Every Neon connection string used by `gogocash-api`, workers, migration jobs, and CI runners MUST carry:

```text
?sslmode=verify-full&channel_binding=require
```

- `sslmode=verify-full` enforces full CA trust and hostname verification (`require`/`verify-ca` are rejected by `verifyConnectionTlsAndChannelBinding`, matching [the Neon test runbook](postgres-tests-on-neon-preview.md)).
- `channel_binding=require` binds SCRAM-SHA-256 authentication to the TLS session to prevent credential relay / MITM attacks.
- `uselibpqcompat` is forbidden because it downgrades `pg` certificate verification semantics.
- Scripts and tests must never log or echo database URIs, usernames, or passwords.
- Enforcement today: rotation step 4 (`verifyConnectionTlsAndChannelBinding`) and `scripts/migration/neon-prod-readiness-check.mjs` apply the strict rule to the text of each URL. The API's boot check (`apps/api/src/config/data-store.config.ts`) still accepts `sslmode=require` or `verify-ca` and an optional `channel_binding` (`prefer` or `require`), but the pool built from the URL (`apps/api/src/data-access/postgres/postgres-pool.ts`) does not use those settings: it always verifies the certificate chain and the host name (`rejectUnauthorized: true`), and it uses channel binding whenever the server offers it. [`postgres-pool-redaction.postgres.spec.ts`](../../apps/api/src/data-access/postgres/postgres-pool-redaction.postgres.spec.ts) proves on PostgreSQL 19 that a URL with `sslmode=require` or `verify-ca` is refused when the certificate does not name the host. Refusing the weaker text at boot as well waits for the March 2027 rotation, which rewrites every stored URL (#9185).
