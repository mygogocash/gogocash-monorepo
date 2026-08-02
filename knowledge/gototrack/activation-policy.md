---
type: Policy
title: Activation policy
description: When an agent may activate cashback, and when it must refuse.
resource: https://api.gogocash.co/agent/v1/gototrack/activate-cashback
tags: [audience:public, gototrack, money-path]
timestamp: 2026-07-26T00:00:00Z
---

# Activation policy

## Id provenance

Send `detectionEventId`, `merchantId`, `offerId`, and `networkMerchantId` from a
single `match_merchant` response. Do not construct, guess, or carry them across
sessions.

**`merchantId` is the one that matters.** The server derives mint identity from
it alone and ignores the caller's `offerId` / `networkMerchantId` — see
[activation](./activation.md).

An agent MUST NOT compose a deeplink — only surface the one `activate_cashback`
returns.

## Offer precedence — no choice exists

**A merchant carries exactly one offer.** `resolveMintIdentity` looks up a single
enabled merchant document and reads its `offer_id` and `network_merchant_id`
fields. There is no list, so there is no precedence rule to apply, and an agent
never picks between offers.

If a merchant is missing either field the server refuses with
*"GoGoTrack merchant is not activatable yet"* — that is a catalog gap to fix
server-side, not something an agent works around.

## Sources — only three, no bypass

`ActivationRequestDto.source` accepts exactly `gototrack`,
`gototrack_background_prompt`, and `gototrack_agent`. The pre-fix DTO also
accepted `golink`, `shop_detail`, and `line`; the service special-cased consent
to the gototrack set, so those three values were live mint-provider bypasses
(no consent gate, no detection event required). Issue #971 removed them.

Every remaining source runs through the **same** two gates:

- The user's GoGoTrack settings row must exist with `enabled: true`. A missing
  settings row now refuses activation — `settings?.enabled === false` fails
  open when the row is null, which was the second half of the bypass.
- A `detectionEventId` from `match_merchant` is mandatory.

## When to refuse

The server already refuses these — an agent should surface the reason, not retry:

| Condition | Server response |
| --- | --- |
| User has not enabled GoGoTrack (settings row missing or `enabled: false`) | `GoGoTrack tracking is disabled` |
| Merchant unknown or `enabled: false` | `Unknown or disabled GoGoTrack merchant` |
| Merchant missing `offer_id` / `network_merchant_id` | `GoGoTrack merchant is not activatable yet` |
| Detection event mid-flight (row exists, deeplink still empty) | 409 `GOTOTRACK_ACTIVATION_IN_FLIGHT` — retry after a short delay |
| Duplicate insert races against another caller's reservation | 409 `GOTOTRACK_ACTIVATION_IN_FLIGHT` |
| No `detectionEventId` supplied | `GoGoTrack activation requires a detection event` |
| Detection event does not match the activation's network merchant | rejected |

An agent must **additionally** refuse, before calling:

- **No confident merchant match.** Ask which brand rather than guessing. A wrong
  `merchantId` mints against the wrong brand — the one client-supplied value the
  server does trust.
- **The user has not confirmed.** Activation is an action taken on someone's
  behalf against a paid provider. Confirm, then activate.
- **Ids from an earlier turn.** Re-match instead.

## Re-activation is idempotent (F8, 2026-07)

**Re-hitting `activate_cashback` with the same `detectionEventId` returns the
first successful deeplink**, not a rejection. The server used to throw
`"GoGoTrack detection event has already been activated"` on any second call;
that was safe for the money path but hostile to retries — a native prompt tap
that lost its response, a deeplink resume, or the agent path all surfaced this
as failure copy the user couldn't act on.

Under the current policy:

- **First call:** mints via Involve, persists the activation row with the mint
  deeplink, returns `{ activationEventId, deeplink }`.
- **Second call (deeplink populated):** returns the *same*
  `activationEventId` and re-stamps `aff_sub2` on the stored deeplink. No new
  mint call is made, so the affiliate-side click cap is untouched.
- **Second call while the first is still in flight (deeplink empty):**
  responds `409 GOTOTRACK_ACTIVATION_IN_FLIGHT`. The client retries after a
  short delay; the retry then falls through to the idempotent return once the
  first caller's mint has resolved.
- **Insert races** on the reserved-row branch also surface as
  `409 GOTOTRACK_ACTIVATION_IN_FLIGHT` (Mongo duplicate key), not 400.

Agent guidance: still don't spam `activate_cashback`. A single call, awaited,
is the norm. But a retry on transient network failure is safe now — it will
either return the prior deeplink or a 409 telling you to wait.

To activate a genuinely new checkout intent, get a **fresh detection event**
from `match_merchant`. The idempotency key is the detection event, so a new
event is what unlocks a new mint.

## How these were decided

All three questions resolved from `apps/api/src/gototrack/gototrack.service.ts`
(`resolveMintIdentity`, `assertDetectionEventMatchesActivation`, and the
duplicate-activation guard) rather than by policy invention. The server was
already opinionated; this concept documents what it enforces.
