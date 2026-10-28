---
type: Entity
title: Affiliate networks (Asia)
description: Inventory of Asia affiliate platforms in code — env names only; credentials live in the team password manager.
tags: [audience:internal, cashback]
timestamp: 2026-10-21T00:00:00Z
---

# Affiliate networks (Asia)

GitHub #2512 / Linear GGC-196. Track which Asia affiliate platforms exist in
the product. **Credentials stay in the team password manager.** Never paste
secrets into git, issues, tests, or this file.

`Offer.source` and the affiliate registry are the code inventory. Admin
`listAffiliateNetworks()` reports `connected` from the same env gates as
`isEnabled()`. A `connected: true` mock in `apps/admin/src/data/affiliateNetworks.ts`
is display-only and is not proof the API can mint.

## Wired (`Offer.source`)

| Source | Admin id | Mint | Postback | Catalogue sync | Enabled when |
| --- | --- | --- | --- | --- | --- |
| `involve` | `involve_asia` | live | fail-closed `INVOLVE_POSTBACK_SECRET` | Involve findAll | `INVOLVE_SECRET` trimmed non-empty |
| `optimise` | `optimise` | live | fail-closed `OPTIMISE_POSTBACK_SECRET` | pull cron | `OPTIMISE_API_KEY` **and** `OPTIMISE_CONTACT_ID` |
| `accesstrade` | `accesstrade` | live | fail-closed `ACCESSTRADE_POSTBACK_SECRET` | pull cron | `ACCESSTRADE_USERNAME` **and** `ACCESSTRADE_PASSWORD` **and** `ACCESSTRADE_SITE_ID` |
| `impact` | `impact` | locked | locked | no-op until Phase 2 | `IMPACT_ACCOUNT_SID` **and** `IMPACT_AUTH_TOKEN` **and** `IMPACT_ACTIVE_CONTRACT_GATE=1` |
| `manual` | — | none | none | none | admin-created; no partner to mint from |

`manual` is not a partner network. Do not invent a fifth live network to
make a pasted tracking URL mintable.

## Member tag on every link (#3111)

A link that cannot carry the member's id is never handed out: an order made
through it can never be credited. Involve, Optimise and Impact tag every link
they mint. AccessTrade tags a link only as a custom creative (`subIds` uid),
which needs a landing page, so a general Shop Now tap lands on the shop's home
page: `https://<reviewed merchant domain>/`, preferring the shop's root domain
(`lazada.co.th` over `pages.lazada.co.th`), never a URL from the request. An AccessTrade offer with no reviewed domain refuses general taps with
422 `AFFILIATE_MEMBER_TAG_UNAVAILABLE`. Never mint through AccessTrade's
quicklink (it carries no member tag); old quicklink rows (no
`destination_url`) are never reused or listed in `POST /offer/my-offers`.

## Env names only

| Network | Names (never values) |
| --- | --- |
| Involve | `INVOLVE_SECRET`, `INVOLVE_POSTBACK_SECRET`, `INVOLVE_AI_API_KEY` |
| Optimise | `OPTIMISE_API_KEY`, `OPTIMISE_CONTACT_ID`, `OPTIMISE_AGENCY_ID`, `OPTIMISE_API_BASE`, `OPTIMISE_POSTBACK_SECRET` |
| Accesstrade | `ACCESSTRADE_USERNAME`, `ACCESSTRADE_PASSWORD`, `ACCESSTRADE_SITE_ID`, `ACCESSTRADE_API_BASE`, `ACCESSTRADE_POSTBACK_SECRET` |
| Impact | `IMPACT_ACCOUNT_SID`, `IMPACT_AUTH_TOKEN`, `IMPACT_ACTIVE_CONTRACT_GATE`, `ENABLE_IMPACT_CONVERSION_INGESTION` |

Postback secrets fail closed when empty. Optimise/Accesstrade **pull cron**
does not use the postback secrets. Impact mint/postback stays closed until
portal proof of ≥1 Active contract — see
[impact-source](./impact-source.md).

## Not wired (do not build from this ticket)

| Platform | Status |
| --- | --- |
| Direct Shopee Affiliate TH | Diligence only. [GitHub #2508](https://github.com/mygogocash/gogocash-monorepo/issues/2508). No `Offer.source`. |
| Accesstrade VN as a second account | Supply question, not a 2026 launch. GitHub #1893 closed as backlog. Same vs separate login is founder/account-manager work. |

Do not add Awin, CJ, Admitad, Partnerize, or other names here without a
GitHub ticket and an `Offer.source` value.

## Human remaining

Confirm in the team password manager (names only, in chat) that Involve,
Optimise, Accesstrade, and Impact logins exist. Do not paste passwords,
API keys, or tokens. Railway presence of the env **names** above is a
separate ops check (`docs/railway-env-matrix.md`); Impact names may still
be missing from that matrix.

## Related

[impact-source](./impact-source.md), [sponsor-subid-map](./sponsor-subid-map.md),
[postback-pipeline](../ledger/postback-pipeline.md)

Code: `apps/api/src/affiliate/affiliate.module.ts`,
`apps/api/src/admin/commission-management/affiliate-networks.ts`,
`apps/api/src/offer/schemas/offer.schema.ts` (`OfferSource`).
