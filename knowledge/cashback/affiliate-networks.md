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

## New programmes from a sync (#3884)

Owner rule (22 Oct 2026): a programme is Live only when the partner approved
GoGoCash and allows cashback. Where the partner's API gives the cashback rule,
the sync records it. Where it gives none, the sync does not bring the programme
in, and an admin adds it by hand. The manual admin flow is the base.

With `PROGRAMME_INTAKE_RULES_ENABLED=1`, a NEW programme from a sync comes in
as follows. Every new programme is still born pending review and switched off.

| Partner     | New programme from a sync                                                                                                                                                                                                           |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Involve     | Approved offers only, by the Involve request filter (the offer rows carry no application status). A Yes needs cashback listed under an allowed heading, with only method words on that line; terms that prohibit it are born answered No (never served); anything else is not brought in (a person can import one by hand with `POST /involve/import-offer`). |
| AccessTrade | Affiliated (approved) campaigns only, unanswered, because its API gives no cashback rule. A campaign only on the unaffiliated list is not brought in.                                                                               |
| Optimise    | Unchanged. Blocked by API access (#3546).                                                                                                                                                                                           |
| Impact      | Unchanged. No catalogue sync; programmes are added by hand.                                                                                                                                                                         |

Take-back: a programme that Involve drops from the Approved list is hidden by
the #3112 sweep, behind the short-list guard. AccessTrade and Impact have no
sync take-back and stay manual. Optimise waits for API access.

With the switch unset or not `1`, the sync is as before and every listed
programme is brought in unanswered. A stored programme is refreshed as before
either way; its status, switch and answer never change. See
[kill-switches](../delivery/kill-switches.md).

`PROGRAMME_AUTO_LIVE_ENABLED=dry-run` runs after each Involve sync and only logs which waiting programmes would go live by themselves; it writes nothing. `PROGRAMME_AUTO_LIVE_ENABLED=1` takes those same waiting programmes live (compare-and-set to approved + on, at most 20 per run) and audits each one. Both modes ship off. The Involve provider stamps the Approved + Active sync filter onto a copy for the auto-live check only, because Involve list rows omit those fields. Its row in the [kill-switches](../delivery/kill-switches.md) runbook says what it checks. This step never sets a brand's main link (#3883).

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
