---
type: Policy
title: Sponsor subID map
description: Per-network overlay for sponsored /go click_id; never overwrite mint user_id slots; Impact may fail closed.
tags: [audience:public, cashback, money-path, sponsor]
timestamp: 2026-09-07T00:00:00Z
---

# Sponsor subID map

Sponsored short links (`GET /go/{code}` on the API host) mint a per-user
affiliate URL, then overlay the sponsor `click_id` into a **network-specific**
query slot. The resolved map is snapshotted onto `SponsorLink.subid_map_json`
at link issue so month-close can explain joins if defaults later change.

## Default maps (Tee-fill TBD)

| Network | `click_id` param | Protected (never overwrite) |
| --- | --- | --- |
| Involve | `aff_sub2` | `aff_sub`, `aff_sub1` (`user_id:<id>`) |
| Optimise | `click_id` | `uid` |
| Accesstrade | `subIds` | (encoding TBD with Tee) |
| Impact | `subId2` | `subId1` (user id). Mint may fail closed until ≥1 Active Impact contract |

## Required

- Fail closed if the click_id slot already looks like a `user_id:` mint token.
- Do not invent a parallel guest shop path. Guest `/go` writes **no**
  AttributionEvent; browser HTML guests 302 to the customer app hop
  `/go/{code}` which stores Week A pending intent then login-then-mint.
- Authed clients that send `Accept: application/json` receive
  `{ location, click_id }` so the Expo hop can `openTrackedDestination`
  without relying on a readable cross-origin 302 `Location`.

## Code

- Defaults + overlay: `apps/api/src/sponsor/sponsor-subid-map.ts`
- Redirect: `apps/api/src/sponsor/sponsor-go.controller.ts`
- Customer hop: `apps/app/app/go/[code].tsx`

## Related

[first-shop](./first-shop.md), [golink](./golink.md),
[impact-source](./impact-source.md).
