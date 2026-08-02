---
type: Policy
title: Commission parsing
description: Offer.commissions are Involve-shaped objects, not plain strings.
tags: [audience:public, cashback, involve, money-path]
timestamp: 2026-07-26T00:00:00Z
---

# Commission parsing

`Offer.commissions` from the real API are **Involve-style objects**:

```json
{ "Commission": "5%" }
```

They are **not** plain strings. Stringifying one yields `[object Object]` in the
UI, or a nonsense rate if an agent quotes it verbatim.

## Rule

Read the `Commission` property. Never coerce the object with template
interpolation or `String()`.

## Why this keeps biting

Mock-mode admin responses return plain strings, so code written against
`/api/mock` passes locally and breaks against the real API. Verify against a
real API host, not mock state.

## Source

`AGENTS.md` → Learned Workspace Facts. Parsing lives in
`apps/admin/src/lib/offerDeeplink.ts`.
