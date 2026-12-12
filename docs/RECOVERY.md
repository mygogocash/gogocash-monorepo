# RECOVERY — GoGoCash incident runbook

One page. Where the data is, how to reach it, and how to roll back. **No secrets
live here** — every credential is referenced by env-var name or dashboard location.

## Current live stack (pre-Stage 4 cutover)

|              | Railway (live prod)                                                 |
| ------------ | ------------------------------------------------------------------- |
| Customer web | `app.gogocash.co` (`beta` redirects inbound) (`@gogocash/mobile`)   |
| API          | `api.gogocash.co` (`api-beta` old-client bridge) (`gogocash-api`)   |
| Admin        | `admin.gogocash.co` (`admin-beta` redirects inbound) (`gogocash-admin`) |
| Database     | Railway **MongoDB** service (`rs0`, internal — live prod until Stage 4 cutover) |
| DNS          | Cloudflare (proxied)                                                |

> **Status as of 12 Dec 2026.** Production moved to Cloudflare Workers (customer
> web and admin), Cloudflare Containers (the API, and the `gogocash-worker`
> container that now owns the schedulers) and Neon PostgreSQL 19. The cut-over
> finished on 10 Dec 2026, when the four retired Railway services were deleted.
> The Railway table above and the Railway steps below are historical: Railway
> MongoDB is now a read-only archive copy, not the live database. The rewrite of
> this page for the Cloudflare and Neon stack is tracked in #6430. Until then,
> four parts of it are stale or incomplete:
>
> - Section 1 (point-in-time recovery) verifies a recovery with a parity script
>   that compares Postgres with the Mongo archive, so it reports drift for any
>   write made after the cut-over.
> - Section 1 also swaps `POSTGRES_URL` via stop-start without naming the
>   services that hold it. `gogocash-api` and `gogocash-worker` each read it
>   from a secret on their own Worker (see
>   [postgres-access-and-rotation](runbooks/postgres-access-and-rotation.md)),
>   so repointing only one leaves the other on the old branch. The page does not
>   say how to stop, repoint and resume both.
> - Section 2 (offsite R2 restore) documents the encrypted R2 dump and a restore
>   drill into a throwaway database. It has no step for restoring into a
>   production target.
> - The kill-switch section names only `gogocash-api` and says Railway owns the
>   schedulers. They run in `gogocash-worker`; see
>   [kill-switches](../knowledge/delivery/kill-switches.md).
>
> Legacy Cloud Run and MongoDB Atlas rollback steps are retired (`#3037`).

## Live MongoDB Database (until Stage 4 cutover)

- **Live (Railway):** the API reads `MONGO_URI` (a Railway service-reference
  var on `gogocash-api` → internal `MongoDB` service / `rs0`). Do **not** print
  its value. The immutable 2026-07-28 archive restored with users 760,
  conversions 47,696, usermycashbacks 1,410,613, points 16,891, offers 262,
  and withdraws 96.
- **Reach Railway Mongo** (private-only, no public proxy) from inside its container:
  ```bash
  railway ssh --service mongodb --environment production
  # mongosh / mongodump / mongorestore are available in the container
  ```
- **Offsite backup:** `scripts/backup/mongo-r2-backup.sh` uploads compressed
  archives + `.sha256` sidecars to the private `MONGO_BACKUP_R2_BUCKET` in
  Cloudflare R2.

## Neon PostgreSQL 19 Recovery (PITR + Offsite Encrypted R2 Restore)

### 1. Neon Point-in-Time Recovery (PITR) — Primary

- **History window (Decision D1):** 7 days. On 12 Dec 2026 the founder chose a
  7-day restore history for the Neon project under decision **D1**.
- **Procedure:** Create a Neon recovery branch from the last known good LSN or
  UTC timestamp before the incident, verify schema + money-table parity with
  `scripts/migration/verify-mongo-pg-parity.mjs`, and swap `POSTGRES_URL` via
  stop-start with `WITHDRAWALS_ENABLED=false` during verification.

### 2. Offsite Encrypted R2 Restore — Independent Disaster Recovery

- **Producer:** `scripts/backup/postgres-r2-backup.sh --dump` runs `pg_dump`
  (`--format=custom --no-owner --no-acl`), encrypts the dump with **AES-256-GCM**
  (`POSTGRES_BACKUP_KEY`), writes `.sha256` and `.meta.json` sidecars, and
  uploads all three to the private Cloudflare R2 bucket (`POSTGRES_BACKUP_R2_BUCKET`).
- **Freshness gate:** `scripts/backup/postgres-r2-backup.sh --check-freshness --max-age-hours=26 --enc-path=<path>`
  fails closed (`MISSING_BACKUP`, `STALE_BACKUP`, `CHECKSUM_MISMATCH`) if a dump
  is missing, older than 26 hours, or fails SHA-256 verification.
- **Restore drill:** `scripts/backup/postgres-restore-drill.mjs --drill`
  verifies freshness + SHA-256, decrypts with AES-256-GCM (`DECRYPT_FAILED` on
  tamper/wrong key), restores into a clean throwaway PostgreSQL 19 instance, and
  asserts exact per-table row counts and row-content SHA-256 checksums.
- **Retention & Privacy Notice Alignment (`#6351`):**
  - Offsite encrypted Postgres backups live in a private Cloudflare R2 bucket
    (best-effort storage location disclosed in the privacy notice `#6351`),
    with no plaintext member PII stored unencrypted at rest.
  - Ephemeral restored copies created during scheduled Depot restore drills are
    encrypted in transit/at rest during the run and deleted immediately on drill
    exit (`finally` cleanup of temporary `0700` work directories).

### 3. Latest Local PostgreSQL 19 Restore Drill Receipt

- **Date:** `2026-12-08`
- **Engine:** `PostgreSQL 19.0` (`$HOME/.cache/gogocash-pg19/pgsql/bin`)
- **Command:** `POSTGRES_TEST_BIN="$HOME/.cache/gogocash-pg19/pgsql/bin" node --test scripts/backup/postgres-r2-backup.test.mjs`
- **Result:** `PASS` (`3 passed, 0 failed`: missing-backup `MISSING_BACKUP` refusal, stale-backup `STALE_BACKUP` refusal, full encrypted round-trip hiding plaintext sentinel, `DECRYPT_FAILED` tamper refusal, and exact row-count + SHA-256 parity).

## Kill switches (env vars on `gogocash-api`)

- `WITHDRAWALS_ENABLED=false` — emergency brake: `getSign` + chain broadcast return
  503, everything else keeps working. Use it first in any risky window.
- `CRON_ENABLED=false` and `QUEST_TASK_V2_ENABLED=false` — legacy crons + quest-v2.
  **Never** run schedulers on both stacks at once (dual-write). Confirm ownership
  from the boot log line: `scheduler-ownership legacy_crons=.. quest_v2=.. withdrawals=..`.
  Railway owns them today.

## First moves in an incident

1. Check dashboards: auth-failure rate, `getSign` error rate, stuck-broadcast count
   (`chain_record_state:'broadcast'` older than N min), 5xx rate.
2. **Roll back / restore first, debug second.**
3. If money paths look wrong: set `WITHDRAWALS_ENABLED=false` immediately.
4. Health: `https://api.gogocash.co/health` (Railway) returns 200.

See also: `docs/railway-mongo-replica-set.md`, `docs/line-login-channel.md`.
