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

## When to refuse

The server already refuses these — an agent should surface the reason, not retry:

| Condition | Server response |
| --- | --- |
| Merchant unknown or `enabled: false` | `Unknown or disabled GoGoTrack merchant` |
| Merchant missing `offer_id` / `network_merchant_id` | `GoGoTrack merchant is not activatable yet` |
| Detection event already activated | `GoGoTrack detection event has already been activated` |
| Source requires a detection event and none supplied | `GoGoTrack activation requires a detection event` |
| Detection event does not match the activation's network merchant | rejected |

An agent must **additionally** refuse, before calling:

- **No confident merchant match.** Ask which brand rather than guessing. A wrong
  `merchantId` mints against the wrong brand — the one client-supplied value the
  server does trust.
- **The user has not confirmed.** Activation is an action taken on someone's
  behalf against a paid provider. Confirm, then activate.
- **Ids from an earlier turn.** Re-match instead.

## Re-activation

**Re-activating the same `detectionEventId` is rejected**, by design — the server
looks for an existing activation on that event and throws if one is found.

To activate again, get a **fresh detection event** from `match_merchant`. Do not
retry a rejected activation with the same id; it will keep failing, and the
failure is correct.

## How these were decided

All three questions resolved from `apps/api/src/gototrack/gototrack.service.ts`
(`resolveMintIdentity`, `assertDetectionEventMatchesActivation`, and the
duplicate-activation guard) rather than by policy invention. The server was
already opinionated; this concept documents what it enforces.
