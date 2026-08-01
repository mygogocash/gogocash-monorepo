---
type: Policy
title: Token precedence
description: Every app surface sends the backend session JWT; Firebase tokens are explicit identity proofs only.
tags: [audience:internal, identity]
timestamp: 2026-07-28T00:00:00Z
---

# Token precedence

## App API requests (web / Android / iOS)

General API calls use the **persisted backend JWT only**.

Do **not** prefer a Firebase ID token on any platform. Firebase tokens belong
only in explicit login, registration, phone-claim, or social-link exchanges.
This prevents a provider credential that survived partial logout from
overriding a newly established GoGoCash session for another member.

On a 401:

1. Rotate **once** via `POST /auth/refresh` using the stored
   `refresh_token`, persist the new pair, and retry the original request.
2. Only then clear the session, coalescing concurrent teardown attempts and
   verifying that the failed JWT still owns the current session.

Refresh tokens are marked `typ: 'refresh'` and are rejected by
`FirebaseAuthGuard` as access credentials.

## Stale sessions

Reject and clear any stale `demo-session` when running in backend mode. A
leftover fixtures-OTP session is the most common cause of a wallet that will not
load — see [wallet-state](../ledger/wallet-state.md).

## Why this matters

Sending the wrong token class produces 401s that look like an auth outage but
are a client-side credential-selection bug. An expired access JWT without a
refresh path was how native lost `xtra_click` evidence (#1104). Check which
token was sent before investigating the API.

## Related

[auth-providers](./auth-providers.md), [guard-ordering](./guard-ordering.md)
