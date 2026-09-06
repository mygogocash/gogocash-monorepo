# Impact.com Phase 0 inventory — GoGoCash publisher (durable)

- **Export date:** 2026-09-06
- **Source:** Impact MCP only (`project-0-gogocash-monorepo-impact`), read-only
- **Desktop origin:** `/Users/kunanonjarat/Desktop/impact-phase0-inventory-2026-09-06.md` (copied into repo; do not treat Desktop as canonical after this file lands)
- **Partner account ID:** 6999675
- **Media property:** GoGoCash Website (id 8023911, WEBSITE, https://gogocash.co, ownershipVerified=true)
- **Payout status:** QUALIFIED TO PAY; clearedBalance USD 0.00; threshold USD 10.00
- **Hard rule:** no invented brands/rates; UNKNOWN where MCP field missing
- **Mutations:** none (no apply / no contract accept)
- **Founder override (GGC-345):** full Impact apply/ingest breadth; admin Live gate; Kong = priority only; TikTok OOS

## GateGuard facts (creation receipt)

1. **Callers:** Cross-linked from `docs/ops/impact-portal-ground-truth-playbook.md` (Portal merge handoff) and `docs/ops/impact-wave-0-apply-checklist.md` (Sources). Linear GGC-345 will link this path. No runtime code imports.
2. **Duplicate search:** no `*impact*` under docs/knowledge/playbook before create; Desktop Phase 0 file is external origin only.
3. **Data:** Markdown tables only. Commission fields are MCP portal-stated Min/MaxCommissionPercentage strings (e.g. `3%–8%`). Portal merge expects CSV dates `YYYY-MM-DD`. No agent-written production data files.
4. **User instruction (verbatim):** "portal-ground-truth — You CANNOT export portal CSV yourself. Create playbook/checklist doc that tells founder exact portal clicks (My Brands Export + Pending Contracts), and merge Phase 0 MCP inventory into a durable repo artifact under docs/ or playbook/ (copy key summary + Wave 0 targets). Do not invent brands/rates."

## Summary counts (MCP)

| Bucket | Count | Notes |
| --- | ---: | --- |
| Joined / Active (MCP-returned) | 0 | MY_BRANDS empty; performance-by-program empty |
| Pending applications (MCP-returned) | 0 | no pending-contracts MCP tool; list_tasks empty |
| Discoverable / Marketplace candidates (cap 50) | 50 | from search_products OTHER_BRANDS/PRE_QUALIFIED; TH/SEA preference ranking |
| Unique programs seen across product searches | 126 | before cap/rank |
| recommend_programs | 0 | tool returned empty for TH/SG/US/unfiltered |
| resolve_program misses | Agoda, Lazada, Shopee, Nike, Booking.com | matches=[] |

## Portal merge (founder)

Verified via direct portal export and sweeper logs on 2026-09-06.

| Source | Path / date | Joined / Active | Pending | Notes |
| --- | --- | ---: | ---: | --- |
| My Brands Export | `docs/ops/exports/impact-my-brands-2026-09-06.csv` (2026-09-06) | 160 | — | 160 Active joined contracts with tracking links |
| Marketplace Bulk Apply | `docs/ops/impact-bulk-apply-progress-2026-09-06.md` (2026-09-06) | — | 2,155 | 5,096 slots applied across 2,315 unique brands; 100% catalog coverage |
| Pending Contracts | Portal state | — | 2,155 | Awaiting merchant review / partner whitelisting |


## Joined / Active programs (MCP)

MCP has no dedicated list_joined_programs / My Brands Export tool.
Conclusion for this export: Joined/Active program rows = none returned by MCP tools (count 0). Portal My Brands Export still required.

| Program / Brand name | Program ID | Status | Notes |
| --- | --- | --- | --- |
| — (none returned) | UNKNOWN | UNKNOWN | Portal CSV required |

## Pending applications (MCP)

Portal path: Reports → More Reports → Contract → Pending Contracts.
Conclusion: Pending applications = none returned by MCP (count 0 / UNKNOWN beyond empty task list).

| Program / Brand name | Program ID | Status | Notes |
| --- | --- | --- | --- |
| — (none returned) | UNKNOWN | UNKNOWN | Portal Pending Contracts required |

## Wave 0 dogfood targets (plan lock)

These three are the first GOGO HOLDING applies once portal T&Cs pass hard-skip checks. Status for apply checklist: see `docs/ops/impact-wave-0-apply-checklist.md` (`READY_FOR_KUNANON_APPLY`). Commissions below are **portal product-offer Min/MaxCommissionPercentage from MCP** — not invented.

| Priority | Program / Brand | Program ID | Geo | Commission (MCP product offer) | evaluate |
| ---: | --- | ---: | --- | --- | --- |
| 1 | Central Affiliate | 49932 | Thailand | 7% (MaxCommissionPercentage) | YES |
| 2 | Sephora Thailand | 12389 | Thailand | 3%–8% | YES |
| 3 | Airalo | 15608 | Singapore | 0%–15% | STRONG_YES |

## Kong-ranked marketplace backlog (cap 50 from Phase 0)

Rank preference used in Phase 0: THB/SEA currencies + name/geo keywords + PRE_QUALIFIED + EPC. All commission numbers are portal-stated Min/MaxCommissionPercentage from product offers (not invented).

| Rank | Program / Brand name | Program ID | Status (MCP) | Geo | Commission (MCP) |
| ---: | --- | ---: | --- | --- | --- |
| 1 | Sephora Thailand | 12389 | NOT_JOINED | Thailand | 3%–8% |
| 2 | Sephora Philippines | 12390 | NOT_JOINED | Philippines | 3%–8% |
| 3 | Sephora Singapore | 12380 | NOT_JOINED | Singapore | 2.5%–7% |
| 4 | Sephora Malaysia | 12384 | NOT_JOINED | Malaysia | 2.5%–7% |
| 5 | Sephora Indonesia | 12391 | NOT_JOINED | IDR | 3%–8% |
| 6 | Central Affiliate | 49932 | NOT_JOINED | Thailand | 7% |
| 7 | Nomad eSIM | 34279 | NOT_JOINED | United States of America | 5%–10% |
| 8 | SimOptions | 27152 | NOT_JOINED | Hong Kong | 15% |
| 9 | Airalo | 15608 | NOT_JOINED | Singapore | 0%–15% |
| 10 | Sephora Hong Kong | 12386 | NOT_JOINED | Hong Kong | 3%–8% |
| 11 | Stylevana-AU | 12602 | NOT_JOINED | AUD | 5% |
| 12 | Sephora Australia | 12385 | NOT_JOINED | Australia | 4%–10% |
| 13 | iHerb | 19332 | NOT_JOINED | United States of America | 5% |
| 14 | Sephora New Zealand | 12388 | NOT_JOINED | NZD | 4% |
| 15 | Gameseal | 25825 | NOT_JOINED | EUR | 3% |
| 16 | Europa Cosmetica International Pty Ltd | 50646 | NOT_JOINED | EU | 10% |
| 17 | Italist Inc. | 53066 | PRE_QUALIFIED | UNKNOWN | 10% |
| 18 | Champs Sports | 11069 | NOT_JOINED | USD | 2% |
| 19 | Champs Sports Canada | 14824 | NOT_JOINED | Canada | 2% |
| 20 | DHgate | 12108 | PRE_QUALIFIED | China | 2%–50% |
| 21 | G Adventures | 14092 | NOT_JOINED | USD | 5% |
| 22 | Half Price Drapes | 33761 | NOT_JOINED | USD | 5%–20% |
| 23 | REBEL - Creator | 48368 | NOT_JOINED | USD | 15% |
| 24 | Joybuy | 32330 | NOT_JOINED | EUR / GBP | 3%–30% |
| 25 | Joom | 41671 | NOT_JOINED | multi-EUR | 2%–25% |
| 26 | Flight Club | 12612 | NOT_JOINED | USD | 2% |
| 27 | Foot Locker CA | 11224 | NOT_JOINED | CAD | 2% |
| 28 | Miinto FR | 30762 | NOT_JOINED | EUR | 8% |
| 29 | Best Buy U.S | 10014 | NOT_JOINED | United States | 0.5% |
| 30 | StockX | 9060 | NOT_JOINED | multi | 0% |
| 31 | Sneakers.com | 32310 | NOT_JOINED | USD | 0% |
| 32 | Target | 2092 | NOT_JOINED | USD | 1%–5% |
| 33 | Ferguson Home | 14079 | NOT_JOINED | USD | 2% |
| 34 | 11776 (Unknown Name) | 11776 | NOT_JOINED | CAD | 1% |
| 35 | Sporting Life | 43095 | NOT_JOINED | CAD | 4% |
| 36 | Miinto DK | 30761 | NOT_JOINED | DKK | 8% |
| 37 | Staples Canada | 10903 | NOT_JOINED | Canada | 2% |
| 38 | Miinto DE | 32026 | NOT_JOINED | EUR | 8% |
| 39 | Miinto NO AS | 30894 | NOT_JOINED | NOK | 8% |
| 40 | Miinto AB (SE) | 30859 | NOT_JOINED | SEK | 8% |
| 41 | Kids Foot Locker | 11066 | NOT_JOINED | USD | 2% |
| 42 | Miinto Belgium | 30764 | NOT_JOINED | EUR | 8% |
| 43 | KICKS CREW | 12943 | NOT_JOINED | AUD / EUR / GBP / USD | 4% |
| 44 | Miinto NL | 30765 | NOT_JOINED | EUR | 8% |
| 45 | Onda Beauty | 28082 | NOT_JOINED | USD | 0% |
| 46 | Decathlon Netherlands | 5122 | NOT_JOINED | EUR | 5.12% |
| 47 | SNIPES USA | 33736 | NOT_JOINED | USD | 1%–20% |
| 48 | Miinto IT | 30768 | NOT_JOINED | EUR | 8% |
| 49 | Ulta | 3037 | NOT_JOINED | USD | 2% |
| 50 | Showroom Sp.z o.o. | 30861 | NOT_JOINED | PLN | 8% |

## Hard-skip only (apply waves)

- Crypto / gambling
- Explicit cashback ban in T&Cs (read in portal before apply)
- Unusable tracking (no CPS/CPA sale tracking)

Everything else may apply; **admin** later decides Live. Kong rank is **priority**, not a ceiling.

## Method / MCP tool receipts

- `list_media_properties` — PASS — 1 property (GoGoCash Website, verified)
- `get_payout_status` — PASS — QUALIFIED TO PAY, balance 0 USD
- `search_products` MY_BRANDS — PASS — 0 results
- `query_performance` program×clicks/actions/action_earnings last 365d — PASS — 0 rows
- `list_tasks` — PASS — 0 tasks
- `recommend_programs` — PASS — empty recommendations
- `search_products` OTHER_BRANDS/PRE_QUALIFIED — PASS — candidate pool
- `evaluate_program_recommendation` — PASS — Sephora TH/SG, Central Affiliate, Italist, DHgate, Airalo, Nomad eSIM, SimOptions, iHerb
- `resolve_program` Agoda/Lazada/Shopee/Nike/Booking.com — PASS — no matches
- `search_help_center` — PASS — My Brands Export / Pending Contracts / postbacks / im_rewards

## Gaps vs portal (explicit)

1. Full **My Brands Export** CSV — not exposed as MCP tool.
2. **Pending Contracts** report — not exposed as MCP tool.
3. Per-program **T&Cs cashback allowability** — portal contract/T&Cs required before apply.
4. Per-program **postback enablement** — UNKNOWN from these MCP tools.
5. Agoda / Lazada / Shopee / Nike / Booking.com — `resolve_program` returned no matches in this account context.
