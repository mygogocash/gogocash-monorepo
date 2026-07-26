---
type: Policy
title: Data rights
description: Export requests must hit the real endpoint. The consent audit trail is still pending.
tags: [audience:internal, compliance]
timestamp: 2026-07-26T00:00:00Z
---

# Data rights

## Data export

Account Settings → **Request data export** must call the session-bound
`POST /pdpa/data-export` via `createPdpaApi` (`apps/app/src/pdpa/api.ts`).

**Not a fake "Request submitted" toast.** A UI that claims a statutory request
was filed when no request was filed is a compliance failure, not a cosmetic one.

## ⚠️ Outstanding gap

The NestJS **`POST /pdpa/consent` audit trail is still pending.** Banner accept
currently calls a web-relative `/api/pdpa/consent` on native, so native consent
events are **not durably recorded**.

[security-baseline](../practice/security-baseline.md) requires immutable audit
trails for sensitive operations. This does not meet that bar yet, and it is
recorded here rather than left implicit.
