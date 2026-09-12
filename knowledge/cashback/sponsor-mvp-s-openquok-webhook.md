---
type: Policy
title: Sponsor MVP-S OpenQuok webhook
description: Concierge POST /v1/partner/events with Bearer+HMAC and SY-7 click join for billable SaaS events.
tags: [audience:public, cashback, money-path, sponsor]
timestamp: 2026-09-11T00:00:00Z
---

# Sponsor MVP-S OpenQuok webhook

Child of epic [#2463](https://github.com/mygogocash/gogocash-monorepo/issues/2463) /
[#2467](https://github.com/mygogocash/gogocash-monorepo/issues/2467). Lives under
`apps/api/src/sponsor/` — **not** MiniPay Partner Program
`apps/api/src/partner/` (#1060).

## Required

- `POST /v1/partner/events` accepts SaaS events only when **both**
  `SPONSOR_MVP_S_ENABLED=1` and `SPONSOR_PARTNER_EVENTS_API=1`. Else **503**.
- Auth: `Authorization: Bearer {key}` plus
  `X-Gogo-Signature: sha256={hmac_hex}` over the **exact raw body**
  (HMAC-SHA256 with partner secret). Fail closed → **401**.
- Events: `trial_started` (funnel-only, never billable; clickless OK),
  `activated` (billable only with SY-7), `paid_converted` (optional kicker;
  still SY-7).
- **SY-7** for `activated` / `paid_converted`: valid signature **and** an
  existing `AttributionEvent` click within campaign `attr_window_days` matching
  `click_id` + `quest_id` + `mission_id` + `sponsor_campaign_id`. Else **400**
  (not silently non-billable).
- Idempotency: same `idempotency_key` + same body hash → **200** replay; same
  key different body → **409**. Unique partial index
  `uniq_attribution_saas_idempotency`.
- Sandbox bearer/HMAC pair sets `sandbox: true`. Never invent `gmv_satang`.
- Billable helper: `isSaasAttributionBillable` (mirrored in
  `@gogocash/contracts` and `sponsor.contract.ts`).

## Forbidden

- Portal / self-serve partner API keys (#2468).
- Wiring MiniPay partner ingest credentials into this path.
- Accepting clickless / unsigned `activated` as billable “for learning”.

## Env (names only)

- `SPONSOR_MVP_S_ENABLED`, `SPONSOR_PARTNER_EVENTS_API`
- `SPONSOR_PARTNER_BEARER_TOKEN`, `SPONSOR_PARTNER_HMAC_SECRET`
- Optional sandbox:
  `SPONSOR_PARTNER_BEARER_TOKEN_SANDBOX`,
  `SPONSOR_PARTNER_HMAC_SECRET_SANDBOX`

## Source

- `apps/api/src/sponsor/sponsor-partner-events.controller.ts`
- `apps/api/src/sponsor/sponsor-partner-events.service.ts`
- `packages/contracts/src/sponsor.ts`
- PRD §11.3 / §13.3–13.4:
  `docs/prd/PRD-gogoquest-sponsor-partner-connect-ENG-READY-2026-09-06.md`
