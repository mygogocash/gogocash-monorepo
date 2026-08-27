---
type: Policy
title: Integration scope
description: What is deliberately excluded in backend mode, and what must keep working.
tags: [audience:internal, delivery]
timestamp: 2026-07-26T00:00:00Z
---

# Integration scope

## Deliberately excluded under mobile `backend` mode

Do **not** wire these:

- **Crossmint**
- **Customer.io**
- **Web3 / ethers** flows

Payments in backend mode are **Firebase phone OTP + bank / PromptPay only**.

The crypto payout tab is **already correctly excluded** by
`backendIntegrationScope`. It is not a bug. **Do not "fix" it or reintroduce
it** — an absence that looks like an oversight is the most commonly
re-broken rule in this repo.

## Must keep working

**Telegram Mini App** and **LINE Mini App** on production customer hosts, via
the `https://app.gogocash.co` **"Path A" entry** and the Mini App CSP.

| Requirement | Value |
| --- | --- |
| Telegram initData HMAC | production `gogocash-api` needs `TELEGRAM_BOT_TOKEN` (verification only — the getUpdates poller is owned by whichever service has `TELEGRAM_POLLER_ENABLED` not `false`; api sets `false`, worker `true`) |
| Distinct from | `TELEGRAM_LOGIN_BOT_TOKEN` — different token, different purpose |
| LINE production Mini App / LIFF | `2008237918` (`LINE_CHANNEL_ID`) |
| LINE staging Mini App / LIFF | `2008237916` — do not ship this to production |
| LINE native Android Login channel | `2009098578` (`LINE_NATIVE_CHANNEL_ID` + app `EXPO_PUBLIC_LINE_CHANNEL_ID`) |

## Related

[auth-providers](../identity/auth-providers.md), [environments](./environments.md)
