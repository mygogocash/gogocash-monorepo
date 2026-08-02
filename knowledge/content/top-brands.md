---
type: Entity
title: Top Brands rail
description: The curated home carousel, set by an explicit save — not the per-offer toggle.
tags: [audience:internal, content]
timestamp: 2026-07-26T00:00:00Z
---

# Top Brands rail

The customer home **Top Brands** carousel reads `GET /offer/top-brands`.

## How it is actually set

Admin → **Brands → Top Brands → Save top brands**, which issues
`PUT /admin/top-brands`.

**Not** the per-offer `extra_store` toggle alone. Flipping that toggle and
expecting the rail to change is a recurring dead end.

## Logos

Card logos resolve through `resolvePublicOfferLogo` — see
[logo-resolution](../cashback/logo-resolution.md).

## Seeding

Dev and staging: `npm run seed:top-brands` in `apps/api`.
`--force` for a remote Mongo, `--dry-run` to preview.

⚠️ A staging `MONGO_URI` **without a database path** makes Mongoose default to
the `test` database. Seed `test.gogosense_merchants` and `test.feerates`, or add
`/gogocash` to the URI. A missing `feerates` document breaks
[wallet-state](../ledger/wallet-state.md).
