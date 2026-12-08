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

## Scoped Cloudflare Credential Permissions

Provision a dedicated Cloudflare API token scoped strictly to the callback-hold worker and its backing store (`HOLD_STORE`), with no zone-wide DNS or billing permissions:

- **Account:** `Workers Scripts: Edit` (scoped to `gogocash-callback-hold` only)
- **Account:** `Workers KV Storage: Edit` or `Durable Objects` binding for `HOLD_STORE` only
- **Zone:** `Workers Routes: Edit` (scoped to `api.gogocash.co` / preview zone only)
- **Secrets (via Wrangler secret / secret channel, never committed):**
  - `HOLD_ENCRYPTION_KEY`: 32-byte base64 AES-256-GCM key

## Freeze, Replay, and Verify-Empty Procedure

1. **Pre-freeze:** Confirm `FREEZE_HOLD_ACTIVE=0` and run `node --test scripts/migration/callback-hold/callback-hold.test.mjs`.
2. **Enter freeze:** Flip `FREEZE_HOLD_ACTIVE=1` on the callback-hold worker before enabling the API maintenance gate (`#6406`). Confirm callback probes return `202 Accepted` with `{ status: "held", seq }` and zero plaintext reflection.
3. **Cutover & unfreeze API:** Complete `mongo-to-pg-copy.mjs`, parity verification, and `DATA_STORE=postgres` switch, then lift the API maintenance gate.
4. **Replay in strict arrival order:** Run `replayHeldCallbacks` against the live Postgres-backed API origin (`targetOrigin`).
   - Each record is decrypted, sent with `x-gogocash-replay-id`, and deleted from `HOLD_STORE` **only** after a confirmed `2xx` response.
   - Any `5xx` halts replay in order so no later event overtakes an unapplied earlier event.
5. **Exit freeze & verify empty:** Once `store.list()` returns `0` remaining records, flip `FREEZE_HOLD_ACTIVE=0` and confirm `0` held entries remain in `HOLD_STORE`.
