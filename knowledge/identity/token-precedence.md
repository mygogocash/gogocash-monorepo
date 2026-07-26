---
type: Policy
title: Token precedence
description: Native sends the SecureStore backend JWT, never the Firebase ID token.
tags: [audience:internal, identity]
timestamp: 2026-07-26T00:00:00Z
---

# Token precedence

## Native (Android / iOS)

API calls use the **SecureStore backend JWT only**.

Do **not** prefer the Firebase ID token on native. On a 401, retry **once** with
the stored JWT before treating it as a real auth failure.

## Stale sessions

Reject and clear any stale `demo-session` when running in backend mode. A
leftover fixtures-OTP session is the most common cause of a wallet that will not
load — see [wallet-state](../ledger/wallet-state.md).

## Why this matters

Sending the wrong token class produces 401s that look like an auth outage but
are a client-side credential-selection bug. Check which token was sent before
investigating the API.

## Related

[auth-providers](./auth-providers.md), [guard-ordering](./guard-ordering.md)
