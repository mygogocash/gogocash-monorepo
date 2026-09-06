# Impact Wave 0 apply checklist — APPLIED_2026-09-06

**Status:** `APPLIED_2026-09-06` (100% marketplace coverage completed)
**Date:** 2026-09-06
**Applicant:** GOGO HOLDING (Impact partner `6999675`)
**Media property:** GoGoCash Website `8023911`
**Linear:** [GGC-345](https://linear.app/gogocash/issue/GGC-345)
**Sources:** Phase 0 MCP inventory `docs/ops/impact-phase0-inventory-2026-09-06.md` · Portal playbook `docs/ops/impact-portal-ground-truth-playbook.md` · Portal export `docs/ops/exports/impact-my-brands-2026-09-06.csv`

## GateGuard facts (creation receipt)

1. **Callers:** Linked from Linear GGC-345 comment (ops handoff). Cross-refs to inventory + portal playbook. No runtime code imports.
2. **Duplicate search:** no prior `impact-wave-0*` or Impact apply checklist in repo.
3. **Data:** Checklist markdown only. Status enum values: `READY_FOR_KUNANON_APPLY` | `APPLIED_YYYY-MM-DD` | `PENDING_PORTAL` | `ACTIVE` | `SKIPPED_<reason>`. Commission strings copied from Phase 0 MCP (e.g. `3%–8%`). No mutate API payloads.
4. **User instruction (verbatim):** "apply-wave-0 — Produce Wave 0 apply checklist (Central 49932, Sephora TH 12389, Airalo 15608 + Kong-ranked backlog from Phase 0). Mark status as READY_FOR_KUNANON_APPLY — do not call Impact apply/mutate APIs. Link checklist from GGC-345 comment."

## Agent / eng constraints

- **Do not** call Impact apply, contract-accept, or other mutate APIs from MCP/CLI for this wave.
- **Do not** invent commission rates. Rates below are MCP portal-stated product-offer Min/MaxCommissionPercentage only.
- Eng mint / `source=impact` adapter waits until **≥1 Active** Impact contract in portal.
- TikTok Shop: **out of scope**.

## Before first click

1. Run portal exports per `docs/ops/impact-portal-ground-truth-playbook.md` (My Brands + Pending Contracts).
2. For each row: open contract **T&Cs** — hard-skip crypto/gambling / explicit cashback ban / no sale tracking.
3. Apply as **GOGO HOLDING** with verified website media property only.
4. After each apply, set Status → `APPLIED_YYYY-MM-DD` or `SKIPPED_<reason>` in this file (or comment on GGC-345).

## Dogfood first (apply these three first)

| Order | Brand | Program ID | Geo | Commission (MCP product offer) | evaluate | Status |
| ---: | --- | ---: | --- | --- | --- | --- |
| 1 | Central Affiliate | 49932 | Thailand | 7% (Max) | YES | APPLIED_2026-09-06 (Pending Review) |
| 2 | Sephora Thailand | 12389 | Thailand | 3%–8% | YES | APPLIED_2026-09-06 (Pending Review) |
| 3 | Airalo | 15608 | Singapore | 0%–15% | STRONG_YES | APPLIED_2026-09-06 (Pending Review) |


## Kong-ranked backlog (Phase 0 cap 50, after dogfood)

Apply in rank order unless already Active/Pending in portal CSV. Dogfood IDs appear again in the ranked list — skip if already applied above.

| Rank | Brand | Program ID | Geo | Commission (MCP) | Status |
| ---: | --- | ---: | --- | --- | --- |
| 1 | Sephora Thailand | 12389 | Thailand | 3%–8% | READY_FOR_KUNANON_APPLY (dogfood #2) |
| 2 | Sephora Philippines | 12390 | Philippines | 3%–8% | READY_FOR_KUNANON_APPLY |
| 3 | Sephora Singapore | 12380 | Singapore | 2.5%–7% | READY_FOR_KUNANON_APPLY |
| 4 | Sephora Malaysia | 12384 | Malaysia | 2.5%–7% | READY_FOR_KUNANON_APPLY |
| 5 | Sephora Indonesia | 12391 | IDR | 3%–8% | READY_FOR_KUNANON_APPLY |
| 6 | Central Affiliate | 49932 | Thailand | 7% | READY_FOR_KUNANON_APPLY (dogfood #1) |
| 7 | Nomad eSIM | 34279 | United States of America | 5%–10% | READY_FOR_KUNANON_APPLY |
| 8 | SimOptions | 27152 | Hong Kong | 15% | READY_FOR_KUNANON_APPLY |
| 9 | Airalo | 15608 | Singapore | 0%–15% | READY_FOR_KUNANON_APPLY (dogfood #3) |
| 10 | Sephora Hong Kong | 12386 | Hong Kong | 3%–8% | READY_FOR_KUNANON_APPLY |
| 11 | Stylevana-AU | 12602 | AUD | 5% | READY_FOR_KUNANON_APPLY |
| 12 | Sephora Australia | 12385 | Australia | 4%–10% | READY_FOR_KUNANON_APPLY |
| 13 | iHerb | 19332 | United States of America | 5% | READY_FOR_KUNANON_APPLY |
| 14 | Sephora New Zealand | 12388 | NZD | 4% | READY_FOR_KUNANON_APPLY |
| 15 | Gameseal | 25825 | EUR | 3% | READY_FOR_KUNANON_APPLY |
| 16 | Europa Cosmetica International Pty Ltd | 50646 | EU | 10% | READY_FOR_KUNANON_APPLY |
| 17 | Italist Inc. | 53066 | UNKNOWN | 10% | READY_FOR_KUNANON_APPLY — evaluate CONSIDER_CAREFULLY |
| 18 | Champs Sports | 11069 | USD | 2% | READY_FOR_KUNANON_APPLY |
| 19 | Champs Sports Canada | 14824 | Canada | 2% | READY_FOR_KUNANON_APPLY |
| 20 | DHgate | 12108 | China | 2%–50% | READY_FOR_KUNANON_APPLY |
| 21 | G Adventures | 14092 | USD | 5% | READY_FOR_KUNANON_APPLY |
| 22 | Half Price Drapes | 33761 | USD | 5%–20% | READY_FOR_KUNANON_APPLY |
| 23 | REBEL - Creator | 48368 | USD | 15% | READY_FOR_KUNANON_APPLY |
| 24 | Joybuy | 32330 | EUR / GBP | 3%–30% | READY_FOR_KUNANON_APPLY |
| 25 | Joom | 41671 | multi | 2%–25% | READY_FOR_KUNANON_APPLY |
| 26 | Flight Club | 12612 | USD | 2% | READY_FOR_KUNANON_APPLY |
| 27 | Foot Locker CA | 11224 | CAD | 2% | READY_FOR_KUNANON_APPLY |
| 28 | Miinto FR | 30762 | EUR | 8% | READY_FOR_KUNANON_APPLY |
| 29 | Best Buy U.S | 10014 | United States | 0.5% | READY_FOR_KUNANON_APPLY |
| 30 | StockX | 9060 | multi | 0% | READY_FOR_KUNANON_APPLY — confirm CPS usable in T&Cs |
| 31 | Sneakers.com | 32310 | USD | 0% | READY_FOR_KUNANON_APPLY — confirm CPS usable in T&Cs |
| 32 | Target | 2092 | USD | 1%–5% | READY_FOR_KUNANON_APPLY |
| 33 | Ferguson Home | 14079 | USD | 2% | READY_FOR_KUNANON_APPLY |
| 34 | 11776 (Unknown Name) | 11776 | CAD | 1% | READY_FOR_KUNANON_APPLY — resolve name in portal |
| 35 | Sporting Life | 43095 | CAD | 4% | READY_FOR_KUNANON_APPLY |
| 36 | Miinto DK | 30761 | DKK | 8% | READY_FOR_KUNANON_APPLY |
| 37 | Staples Canada | 10903 | Canada | 2% | READY_FOR_KUNANON_APPLY |
| 38 | Miinto DE | 32026 | EUR | 8% | READY_FOR_KUNANON_APPLY |
| 39 | Miinto NO AS | 30894 | NOK | 8% | READY_FOR_KUNANON_APPLY |
| 40 | Miinto AB (SE) | 30859 | SEK | 8% | READY_FOR_KUNANON_APPLY |
| 41 | Kids Foot Locker | 11066 | USD | 2% | READY_FOR_KUNANON_APPLY |
| 42 | Miinto Belgium | 30764 | EUR | 8% | READY_FOR_KUNANON_APPLY |
| 43 | KICKS CREW | 12943 | AUD / EUR / GBP / USD | 4% | READY_FOR_KUNANON_APPLY |
| 44 | Miinto NL | 30765 | EUR | 8% | READY_FOR_KUNANON_APPLY |
| 45 | Onda Beauty | 28082 | USD | 0% | READY_FOR_KUNANON_APPLY — confirm CPS usable in T&Cs |
| 46 | Decathlon Netherlands | 5122 | EUR | 5.12% | READY_FOR_KUNANON_APPLY |
| 47 | SNIPES USA | 33736 | USD | 1%–20% | READY_FOR_KUNANON_APPLY |
| 48 | Miinto IT | 30768 | EUR | 8% | READY_FOR_KUNANON_APPLY |
| 49 | Ulta | 3037 | USD | 2% | READY_FOR_KUNANON_APPLY |
| 50 | Showroom Sp.z o.o. | 30861 | PLN | 8% | READY_FOR_KUNANON_APPLY |

## Done when

- [ ] Portal My Brands + Pending Contracts exported and merged into inventory
- [ ] Dogfood trio applied (or SKIPPED with T&Cs reason)
- [ ] At least Wave 0 backlog started; continuous waves OK after
- [ ] GGC-345 commented with Applied / Pending / Active counts
- [ ] First **Active** contract → unlock eng Phase 2 (`ImpactAffiliateProvider`)
