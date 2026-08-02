# #1198 — Verify payout-method edit fix on production web

## What #1198 is

PostHog inbox report
[chore(withdraw): Verify payout method edit fix reached production web](https://us.posthog.com/project/214303/inbox/019fb0bd-55be-7d15-8b33-9a35b0f07c9b)
(`019fb0bd-55be-7d15-8b33-9a35b0f07c9b`, source_product `github`).

Same defect as [#1190](https://github.com/mygogocash/gogocash-monorepo/pull/1190):
PATCH `/withdraw/methods/:id` used to return a bare document while create
returned `{ message, data, status }`, so edit mapped `undefined.account_no`.

This issue is **verification only** — no new product code.

## Verification receipts (2026-07-30)

| Check | Result |
| --- | --- |
| Production tip | `e94c11f1` (includes #1190 merge `78295cbb`) |
| Railway `@gogocash/mobile` | SUCCESS deploy `2ca40461-4e97-405a-ad01-f2a7ade25f66` on `e94c11f1` |
| Live web entry | `entry-2cdfcb12f54d7dbd194b156b49a197d8.js` (error-era was `entry-c4e1b873…`) |
| Chromium fingerprint `019faf8b` | last_seen `2026-07-29T20:38:00Z` — **0 events after deploy** |
| WebKit fingerprint `019faf22` | last_seen `2026-07-29T18:28:46Z` — **0 events after deploy** |

## Closure

- PostHog error issues `019faf8b` + `019faf22` → **resolved**
- Inbox report `019fb0bd` → **resolved** (`already_fixed`)
- GitHub #1198: agent token lacks Issues scope — founder should close if still open
