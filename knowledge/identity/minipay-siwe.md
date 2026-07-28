---
type: Policy
title: MiniPay SIWE UX
description: Where the MiniPay SIWE flow lives on the client, and how partner deeplinks stay opaque.
tags: [audience:internal, identity, partner-program]
timestamp: 2026-07-28T00:00:00Z
---

# MiniPay SIWE UX

The MiniPay wallet integration is **web-only**: `apps/app/src/auth/minipaySiwe.ts`
returns immediately on native, and the customer web app is the only surface
that offers **Connect Wallet**. Native mobile stays Firebase/social only.
See [auth-providers](./auth-providers.md) for the full provider matrix.

## Where the client-side flow lives

Single client module: **`apps/app/src/auth/minipaySiwe.ts`**.

| Step | Function |
| --- | --- |
| Detect the MiniPay-injected `window.ethereum` | `isMiniPayRuntime` / `readMiniPayEthereumProvider` |
| Request wallet address | `requestMiniPayAccounts` (private) |
| `GET /auth/siwe-nonce?address=…` | `fetchSiweNonce` (private) |
| Build the EIP-4361 message with live host/origin | `buildMiniPaySiweMessage` |
| `personal_sign` via the injected provider | `personalSign` (private) |
| `POST /auth/minipay-siwe` and persist the session | `exchangeMiniPaySiweAuth` |
| Interactive sign-in for the auth screen button | `signInWithMiniPaySiwe` |
| Fire-and-forget auto-login from `app/_layout.tsx` | `startMiniPaySiweAutoLogin` |

**Do not fork the SIWE message shape.** The API pins domain, chain, nonce, and
issued-at fields (`SIWE_EXPECTED_DOMAIN`); another client module producing a
different message would fail server verification.

## Return URLs stay ours

`readSiweDomainAndUri` uses the live `window.location.host` and `origin`, so
each customer surface signs with **its own** origin — never a hardcoded one.
For production that resolves to `app.gogocash.co`; for beta and preview it
resolves to `beta.gogocash.co` / `preview.gogocash.co` respectively, matching
`SIWE_EXPECTED_DOMAIN` on the API. Never write a bare `gogocash.app` domain
into any SIWE URI — that domain is not ours and would fail domain binding.

## Partner deeplinks are opaque

The quest-task catalog does **not** carry partner URLs. Both the catalog and
partner registry emit `deeplink_key` / `partner_key` slugs, and the customer
app resolves them locally through the fail-closed whitelist in
`apps/app/src/partner/partnerDeeplinkMap.ts`. An unknown key resolves to
`null`; the caller MUST refuse to navigate.

The reason lives here rather than in a comment: if a registry row is ever
compromised, an opaque key gives the attacker nothing — they cannot inject
an arbitrary URL into the client. This is the same fail-closed posture as
`apps/app/src/api/safeHttpUrl.ts` (rejects Android intent scheme, credentials,
non-http[s]) and part of pillar 1 in
[security-baseline](../practice/security-baseline.md).

## Click ≠ mint

A customer clicking a `partner_action` quest task **does not** complete the
task. Only a matching `POST /partner/v1/events` from the partner S2S seam mints
points against that task. The admin quest editor
(`apps/admin/src/components/quest/QuestTaskPartnerActionFields.tsx`) surfaces
this rule at edit time so a business admin cannot enable a partner task
without knowing that the partner has to emit the event.

Click telemetry (`fireQuestTaskClicked`) still fires for measurement — routed
to `POST /point/quest-tasks/events` with `task_type = "partner_action"` — but
this endpoint records views/clicks only and never touches the money path. See
`apps/app/src/api/questTaskAnalytics.ts`.

## Related

[auth-providers](./auth-providers.md),
[token-precedence](./token-precedence.md),
[guard-ordering](./guard-ordering.md),
[security-baseline](../practice/security-baseline.md)
