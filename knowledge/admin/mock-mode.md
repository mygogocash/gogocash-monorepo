---
type: Policy
title: Mock mode
description: Without NEXT_PUBLIC_API_URL, admin talks to an in-memory mock that reaches nothing.
tags: [audience:internal, admin, testing]
timestamp: 2026-07-26T00:00:00Z
---

# Mock mode

Without **`NEXT_PUBLIC_API_URL`**, admin falls back to an in-memory
**`/api/mock`**. Tells:

- Offer ids look like `o1`, `o2` instead of real ids
- Changes never reach Mongo or the customer app
- Response **shapes differ from the real API**

That third one is the dangerous one. Mock returns plain-string commissions,
so code that would break on real Involve objects passes locally — see
[commission-parsing](../cashback/commission-parsing.md).

## Rule

Verify admin ↔ customer changes on the **real API**, with a matching URL on both
apps. Admin mock mode does not persist to the customer app.

Point `NEXT_PUBLIC_API_URL` at dev or staging for a local UI against a real
backend — no local Mongo or API required.

## Section saves must PATCH

An admin offer-form **section Save** must actually PATCH the API — for example
Cashback Management → `/admin/update-offer/:id` with `commission_store`. Locking
the UI without a request is not a save.

## Related

[discovery](../practice/discovery.md) — real API responses or it didn't happen.
