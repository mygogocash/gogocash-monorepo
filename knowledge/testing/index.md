---
type: Index
title: Testing
description: The E2E harness, the advisory preview Playwright lane, the manual local stack, and the dormant CodeQL setup.
tags: [audience:internal, testing]
timestamp: 2026-10-22T00:00:00Z
---

# Testing

How to run this system against itself.

CI runs on native Depot CI — see [ci-workflows](../delivery/ci-workflows.md).
The PR gate (`ci.yml`) is deliberately lean: typecheck, lint and unit tests,
with no Mongo E2E, no `expo export` and no browser. The git hooks stay
load-bearing — see [deploy-lanes](../delivery/deploy-lanes.md).

## Browser E2E

| Where | What runs | Gate? |
| --- | --- | --- |
| Your machine, `npm run e2e` | The containerised harness: API, admin and every customer-app Playwright project against a seeded local stack. See [e2e-harness](./e2e-harness.md). | No |
| Depot, `.depot/workflows/e2e-preview.yml` | The customer-app specs reviewed as safe against shared data (`public-routes`, `auth-routes`, `nonfunctional`) on Chromium and WebKit, against `https://preview.gogocash.co` after each preview push, daily, and on demand. | **Advisory only** — nothing reads it |

The preview lane waits for the app's `env-manifest.json` release marker when a
push rebuilds the app image, and refuses to start unless that manifest names the
preview API, frontend and `APP_ENV`. Specs that mock the API with fake sessions
or refuse non-loopback origins (wallet layout and pagination, shortcut rail,
WebKit checkout) and the quarantined design-parity suite run only locally. A
spec reaches preview only by being added to `PREVIEW_SAFE_SPECS`, which the
workflow contract (`scripts/ci-workflows.test.mjs`) pins and screens for
checkout, withdraw-submit, affiliate-link and OTP-send actions.

⚠️ **The customer JWT specs skip on preview by default.** They run only when
Depot secrets `E2E_PREVIEW_CUSTOMER_USER_ID` and `E2E_PREVIEW_CUSTOMER_TOKEN`
hold a dedicated preview test account. A customer access JWT expires after one
day (`generateToken` in `apps/api/src/auth/auth.service.ts`), so a stored token
goes stale within a day; a durable setup needs a token-minting step, which is
an open decision. With the token set the run disables tracing, because traces
record request headers.

## Concepts

- [e2e-harness](./e2e-harness.md) — the containerised cross-app suite
- [local-stack](./local-stack.md) — running the four apps by hand
- [codeql](./codeql.md) — dormant since the Actions retirement, kept for restore
