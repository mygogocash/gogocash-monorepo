---
name: gogocash-catalog-ops
description: >
  Bulk-add or update GoGoCash catalog Offers (brands/shops) and tracking links
  from Cursor via the catalog-ops CLI. Use when launching markets, tagging
  countries, or wiring Involve tracking links — never for commerce SKUs or
  GoGoTrack activation.
---

# Catalog ops (brands / shops / tracking links)

Canonical plan: global 195 launch Phase 3d. Vocabulary:

| Team word | Entity | Do not confuse with |
| --- | --- | --- |
| Brand / shop | Catalog **Offer** (`POST /offer`, `PATCH /admin/update-offer/:id`) | Parent Brand entity, commerce `/admin/catalog/products` |
| Tracking link | Offer `tracking_link` + `merchant_domains` | Customer GoLink mint (member JWT) |
| GoGoTrack merchant | Optional later bind | Activation / deeplink composition — **refuse** |

## Safety

- Prefer **dry-run**. `--apply` requires `--confirm` and `GOGOCASH_ADMIN_JWT`.
- Never set `provider_offer_id` / `provider_merchant_id` on create.
- Never mirror `tracking_link` onto `preview_url`.
- Do not use admin mock mode (`NEXT_PUBLIC_API_URL` unset).
- Do not call gototrack-mcp activate or compose deeplinks.
- Prefer Involve sync when the offer already exists in the network feed.

## Recipe

```bash
node apps/api/scripts/catalog-ops/cli.mjs \
  --manifest path/to/brands.json \
  --api https://api-staging.gogocash.co
```

Manifest JSON shape:

```json
{
  "brands": [
    {
      "brand_name": "Example",
      "tracking_link": "https://involve.asia/...",
      "countries": ["MY", "SG"],
      "commission_store": 5,
      "merchant_domains": ["example.com"]
    }
  ]
}
```

After dry-run review, production apply needs founder Gate 2.
