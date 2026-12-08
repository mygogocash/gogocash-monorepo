# Callback Hold During Cutover Freeze (`#6428`)

## Purpose

During the planned Neon Postgres cutover write-freeze (`#6406`, `15–30 min`), external partner callbacks and webhooks must not be lost or answered with `503`. The Cloudflare callback-hold worker (`scripts/migration/callback-hold/`) intercepts callback routes when `FREEZE_HOLD_ACTIVE=1`, encrypts the raw request payload with AES-256-GCM + AAD (`{ seq, route, receivedAt }`), stores it in arrival order, returns `202 Accepted`, and replays held callbacks in strict arrival order once the cutover freeze lifts.

## Per-Partner Retry Policy Inventory

| Route Prefix | Endpoint(s) | Freeze Disposition | Retry Policy Status | Verified / Known Behavior & Idempotency |
| --- | --- | --- | --- | --- |
| `/involve/*` | `GET /involve/postback` | `hold` | `unknown` | Partner retry schedule unverified in repo docs/code; hold required. Non-postback `/involve/*` routes are `passthrough`. |
| `/accesstrade/*` | `GET`, `POST /accesstrade/postback` | `hold` | `unknown` | Partner retry schedule unverified in repo docs/code; hold required. |
| `/optimise/*` | `GET`, `POST /optimise/postback` | `hold` | `unknown` | Partner retry schedule unverified in repo docs/code; hold required. |
| `/impact/*` | `GET`, `POST /impact/postback` | `hold` | `unknown` | Partner retry schedule unverified in repo docs/code; hold required. |
| `/partner/v1/*` | `POST /partner/v1/events` | `hold` | `unknown` | Caller-dependent retry policy (`unknown`); server enforces idempotency via `uniq_quest_outbox_source_event`. |
| `/v1/partner/*` | `POST /v1/partner/events` | `hold` | `unknown` | OpenQuok SaaS webhook; retry schedule unknown, server enforces `uniq_attribution_saas_idempotency` (`200` replay / `409` conflict). |
| `/customer-billing/webhooks/*` | `POST /customer-billing/webhooks/revenuecat` | `hold` | `unknown` | Exact RevenueCat retry backoff unknown in repo docs; server deduplicates by `event.id` + body hash. |
| `/ads/rewarded/*` | `GET`, `POST /ads/rewarded/ssv` | `hold` | `verified` | Verified in `knowledge/rewards/rewarded-ads.md`: 5 retries at 1-second intervals (~5s total), shorter than freeze; idempotency `ssv:<transaction_id>`. `/permit` & `/status` are `passthrough`. |
| `/webhooks/*` | `POST /webhooks/line-messaging`, `POST /webhooks/facebook-messenger`, `POST /webhooks/resend` | `hold` | `unknown` / `partial` | LINE & Facebook retry schedules `unknown`; Resend/Svix `partial` (`EARLY_UNMATCHED_RETRY_MS = 10m` in `resend-webhook.service.ts`, full Svix schedule unknown). `GET /webhooks/facebook-messenger` challenge is `passthrough`. |

## Scoped Cloudflare Credential Permissions & Durable Object Backing

Provision a dedicated Cloudflare API token scoped strictly to the callback-hold worker and its SQLite-backed Durable Object store (`HOLD_STORE_DO` -> `HoldStoreDurableObject`), with no zone-wide DNS or billing permissions:

- **Account:** `Workers Scripts: Edit` (scoped to `gogocash-callback-hold` only)
- **Durable Objects:** `HOLD_STORE_DO` binding (`HoldStoreDurableObject`, SQLite migration `v1`, singleton `idFromName("global-hold")`)
- **Zone:** `Workers Routes: Edit` (scoped to `api.gogocash.co` / preview zone only)
- **Secrets (via `wrangler secret put`, never committed):**
  - `HOLD_ENCRYPTION_KEY`: 32-byte base64 AES-256-GCM key
  - `HOLD_ADMIN_TOKEN`: operator Bearer token protecting `GET /__hold/status` and `POST /__hold/replay` (`503` if unset, `401` on mismatch)

## Freeze, Replay, and Verify-Empty Procedure

1. **Pre-freeze:** Confirm `FREEZE_HOLD_ACTIVE=0` in `wrangler.jsonc`, verify `node --test scripts/migration/callback-hold/callback-hold.test.mjs scripts/migration/callback-hold/callback-hold-do.test.mjs`, and verify `GET /__hold/status` (with `Authorization: Bearer $HOLD_ADMIN_TOKEN`) reports `{ "freezeHoldActive": false, "heldCount": 0 }`.
2. **Enter freeze:** Set `FREEZE_HOLD_ACTIVE=1` on `gogocash-callback-hold` before enabling the API maintenance gate (`#6406`). Confirm callback probes return `202 Accepted` with `{ status: "held", seq }` and zero plaintext reflection, and confirm `GET /__hold/status` increments `heldCount`.
3. **Cutover & unfreeze API:** Complete `mongo-to-pg-copy.mjs`, parity verification, and `DATA_STORE=postgres` switch, then lift the API maintenance gate.
4. **Replay in strict arrival order:** Invoke `POST /__hold/replay` with `Authorization: Bearer $HOLD_ADMIN_TOKEN` (which calls `replayHeldCallbacks` against `ORIGIN_URL` using the singleton `HOLD_STORE_DO`):
   - Each record is decrypted, forwarded with `x-gogocash-replay-id`, and deleted from `HOLD_STORE_DO` **only** after a confirmed `2xx` response.
   - Any non-`2xx` / `5xx` upstream answer halts replay in strict `seq` order and returns `502` with `{ replayed, remaining, haltedOnStatus }` (zero plaintext), so no later event overtakes an earlier failed event. Retry `POST /__hold/replay` once the upstream is healthy until `remaining === 0` and `haltedOnStatus === null`.
5. **Exit freeze & verify empty:** Once `GET /__hold/status` reports `heldCount === 0`, flip `FREEZE_HOLD_ACTIVE=0` and re-confirm `GET /__hold/status` returns `{ "freezeHoldActive": false, "heldCount": 0 }`.
