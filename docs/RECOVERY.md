# RECOVERY — GoGoCash incident runbook

One page. Where the data is, how to reach it, and how to roll back. **No secrets
live here** — every credential is referenced by env-var name or dashboard location.

## Two stacks

|              | Railway (live prod)                                                 | Google Cloud (parked rollback)                    |
| ------------ | ------------------------------------------------------------------- | ------------------------------------------------- |
| Customer web | `app.gogocash.co` (`beta` redirects inbound) (`@gogocash/mobile`)   | parked (`gogocash-web` / `web-new`)               |
| API          | `api.gogocash.co` (`api-beta` old-client bridge) (`gogocash-api`)   | parked (`gogocash`)                               |
| Admin        | `admin.gogocash.co` (`admin-beta` redirects inbound) (`gogocash-admin`) | parked (`admin`)                               |
| Database     | Railway **MongoDB** service (`rs0`, internal)                       | MongoDB **Atlas** (`gogocash` DB) — rollback copy |
| DNS          | Cloudflare (proxied)                                                | Cloudflare (proxied)                              |

DNS is the emergency lever: pointing the `*.gogocash.co` records back at Cloud
Run (or re-confirming they still target Railway) is instant at the Cloudflare
edge.

> **Status as of 2026-07-27: DNS cutover is done.** Canonical
> `api` / `app` / `admin.gogocash.co` are ACTIVE Railway custom domains
> (responses include `x-railway-*`). Customer/admin beta hosts redirect to
> canonical production; `api-beta` remains a temporary direct old-client bridge.
> Live API `MONGO_URI` is Railway internal `rs0`.
>
> Cloud Run project `cogent-coyote-472808-m1` is parked (`minScale` 0,
> `maxScale` 1 — `maxScale` 0 rejected by API) with API kill switches off
> (`CRON_ENABLED=false`, `QUEST_TASK_V2_ENABLED=false`,
> `WITHDRAWALS_ENABLED=false`). Railway production API owns schedulers
> (`CRON_ENABLED=true`, `QUEST_TASK_V2_ENABLED=true`,
> `WITHDRAWALS_ENABLED=true`). Atlas is the rollback copy.

## Database

- **Live (Railway):** the API reads `MONGO_URI` (a Railway service-reference
  var on `gogocash-api` → internal `MongoDB` service / `rs0`). Do **not** print
  its value. The immutable 2026-07-28 archive restored with users 760,
  conversions 47,696, usermycashbacks 1,410,613, points 16,891, offers 262,
  and withdraws 96.
- **Rollback copy (Atlas):** retained ≥7 days after cutover. Its URI lives in
  `~/.gogocash-secrets/.env.railway.production` (historical) and in the parked
  Cloud Run service env. **Rotate the Atlas password after cutover** — it was
  exposed in a prior working session.
- **Reach Railway Mongo** (private-only, no public proxy) from inside its container:
  ```bash
  railway ssh --service mongodb --environment production
  # mongosh / mongodump / mongorestore are available in the container
  ```
- **DB rollback:** repoint `MONGO_URI` back to Atlas via **stop-start, not a
  rolling deploy** (rolling = both instances write different DBs = split-brain that
  defeats the unique-index money guards). Keep `WITHDRAWALS_ENABLED=false` during
  the switch and until index + balance parity is re-confirmed.

## Compute rollback (after a bad cutover)

1. Flip the Cloudflare DNS records for `admin` → `app` → `api` back to Cloud Run
   (instant; **no data loss** while both stacks share a DB / identical secrets).
2. Reverse the single-owner scheduler handoff (below) — turn Railway schedulers
   off before re-enabling Cloud Run.
3. Cloud Run stays scaled-to-zero (not deleted) for ≥7 days for exactly this.

## Kill switches (env vars on `gogocash-api`)

- `WITHDRAWALS_ENABLED=false` — emergency brake: `getSign` + chain broadcast return
  503, everything else keeps working. Use it first in any risky window.
- `CRON_ENABLED=false` and `QUEST_TASK_V2_ENABLED=false` — legacy crons + quest-v2.
  **Never** run schedulers on both stacks at once (dual-write). Confirm ownership
  from the boot log line: `scheduler-ownership legacy_crons=.. quest_v2=.. withdrawals=..`.
  Railway owns them today; Cloud Run has them off.

## First moves in an incident

1. Check dashboards: auth-failure rate, `getSign` error rate, stuck-broadcast count
   (`chain_record_state:'broadcast'` older than N min), 5xx rate.
2. **Roll back first, debug second** — DNS flip is instant and lossless.
3. If money paths look wrong: set `WITHDRAWALS_ENABLED=false` immediately.
4. Health: `https://api.gogocash.co/health` (Railway) returns 200.

See also: `docs/railway-mongo-replica-set.md`, `docs/line-login-channel.md`.
