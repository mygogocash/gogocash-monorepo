# PostgreSQL Least-Privilege Access & Dual-Role Rotation Runbook

Canonical access-control and credential-rotation procedure for GoGoCash's Neon PostgreSQL cluster (`#6433`), implemented by [`scripts/migration/postgres-roles.mjs`](../../scripts/migration/postgres-roles.mjs) and verified on PostgreSQL 19 by [`apps/api/src/data-access/postgres/postgres-roles.postgres.spec.ts`](../../apps/api/src/data-access/postgres/postgres-roles.postgres.spec.ts).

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

## 2. Rotation Ownership & Cadence

- **Named Primary Rotation Owner:** Backend Platform Lead (Krit / Founder backup)
- **Scheduled Cadence:** Every 90 days (quarterly) for `gogocash_api_a` ↔ `gogocash_api_b`, `gogocash_worker`, `gogocash_migrator`, and `gogocash_readonly`.
- **Emergency Rotation:** Immediate upon any suspected secret exposure, Railway service token compromise, or offboarding event.

## 3. Zero-Downtime Dual-Role Rotation (`gogocash_api_a` ↔ `gogocash_api_b`)

Because `gogocash_api_a` and `gogocash_api_b` both inherit `gogocash_api_rw` and own **zero** schema objects, credentials can be rotated without dropping active requests or transferring object ownership:

1. **Identify active vs. standby slot:** Confirm which login role (`gogocash_api_a` or `gogocash_api_b`) is currently configured on Railway services (`gogocash-api`). Suppose `gogocash_api_a` is active and `gogocash_api_b` is the target.
2. **Prepare incoming slot (`gogocash_api_b`):** Generate a high-entropy password (`>= 24` bytes CSPRNG) without storing or printing it in shell history or logs, then run `prepareRotationRole(adminPool, { roleName: 'gogocash_api_b', password, schema: 'public' })`.
3. **Validate connection string:** Run `verifyConnectionTlsAndChannelBinding(url)` before updating Railway secrets (must specify `sslmode=verify-full` and `channel_binding=require`, with no `uselibpqcompat`).
4. **Rolling deploy (overlap window):** Update Railway `DATABASE_URL` to use `gogocash_api_b` and trigger a rolling deployment. During the rollout, existing containers continue using `gogocash_api_a` while newly booted containers connect as `gogocash_api_b`, producing zero failed requests.
5. **Drain check:** Confirm zero remaining connections for `gogocash_api_a` in `pg_stat_activity` (`SELECT count(*) FROM pg_stat_activity WHERE usename = 'gogocash_api_a'`).
6. **Retire outgoing slot (`gogocash_api_a`):** Execute `retireRotationRole(adminPool, { oldRoleName: 'gogocash_api_a', schema: 'public', drop: true })`, which sets `NOLOGIN`, revokes group/schema/table/database privileges, and drops the outgoing role cleanly.
7. **Post-cutover verification:** Run `verifyRolePrivileges` against the target schema and confirm health checks remain green.

For `gogocash_migrator`, `gogocash_worker`, and `gogocash_readonly`, perform rotations during a scheduled maintenance window (or update CI/worker secrets between runs using `setRolePassword`).

## 4. Network Isolation: Railway Fixed Egress vs. Neon IP Allow

`validateAllowListCidrs(cidrs)` enforces strict IPv4/IPv6 CIDR hygiene and rejects empty lists, malformed masks, and open wildcards (`0.0.0.0/0`, `::/0`, or any `/0`).

| Option                                    | Mechanism                                                                                              | Tradeoffs                                                                                                                                                 | When to Use                                                                         |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **Option A (Target Production)**          | Railway Static Outbound IPs (`/32`) + Neon IP Allowlist                                                | Blocks connections from non-Railway/non-CI IPs even with leaked credentials; requires Railway plan supporting fixed egress IPs and Neon IP Allow feature. | Canonical production once static egress `/32` blocks are provisioned                |
| **Option B (Pre-Cutover / Dev Fallback)** | Least-privilege roles + `sslmode=verify-full` + `channel_binding=require` + short-lived CI credentials | Relies on TLS pinning, SCRAM-SHA-256 channel binding, and least-privilege roles without source-IP filtering.                                              | Preview/staging branches or temporary environments before static egress CIDRs exist |

Never configure `0.0.0.0/0` or `::/0` as a Neon IP Allow rule.

## 5. Mandatory TLS & Channel Binding Rule

Every Neon connection string used by `gogocash-api`, workers, migration jobs, and CI runners MUST carry:

```text
?sslmode=verify-full&channel_binding=require
```

- `sslmode=verify-full` enforces full CA trust and hostname verification (`require`/`verify-ca` are rejected by `verifyConnectionTlsAndChannelBinding`, matching [the Neon test runbook](postgres-tests-on-neon-preview.md)).
- `channel_binding=require` binds SCRAM-SHA-256 authentication to the TLS session to prevent credential relay / MITM attacks.
- `uselibpqcompat` is forbidden because it downgrades `pg` certificate verification semantics.
- Scripts and tests must never log or echo database URIs, usernames, or passwords.
