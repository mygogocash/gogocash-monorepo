---
type: Policy
title: Token precedence
description: Native sends the SecureStore backend JWT, never the Firebase ID token.
tags: [audience:internal, identity]
timestamp: 2026-07-28T00:00:00Z
---

# Token precedence

## Native (Android / iOS)

API calls use the **SecureStore backend JWT only**.

Do **not** prefer the Firebase ID token on native.

On a 401:

1. If a preferred (web Firebase) token was tried first, retry **once** with the
   stored access JWT.
2. Then rotate **once** via `POST /auth/refresh` using the stored
   `refresh_token`, persist the new pair, and retry the original request.
3. Only then clear the session.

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
