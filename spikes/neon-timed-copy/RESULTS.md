# Results

**Verdict: inside the budget.** On the throwaway Neon project `gogocash-spike`, load plus index build plus check took 95,738 ms (1 min 36 s) against the 10-minute budget (600,000 ms). All 193 tables matched the generator's counts and checksums, and all 653 indexes were built, 358 of them unique. This was one run, from the Mac Studio in Bangkok to AWS Singapore. The tables are typed for only three collections, so the times are a floor (see "Not measured").

## The data (every run)

|                    | Value                                                                                                                                          |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Inputs             | S0.10 of `docs/migration/stage-0-evidence.md` (#6348): counts, average sizes, index names and flags                                            |
| Tables             | 193 (95 with rows); typed: `usermycashbacks`, `conversions`, `withdraws`; the other 190 one jsonb column                                       |
| Rows               | 1,669,597 (typed tables: 1,497,704)                                                                                                            |
| Bytes of COPY text | 1,627,014,625 (S0.10's count times average: 1,625,254,934; 26 small collections have fixed fields longer than their average, which adds 0.11%) |
| Indexes            | 653, of which 358 unique (193 on `id` from `_id_`, 165 declared unique)                                                                        |
| Stand-in keys      | 169 custom-named indexes on jsonb tables are built on one stand-in field each; the largest such table has 16,891 rows (`points`)               |
| Seed               | 6343                                                                                                                                           |

`generate.mjs` took 18.7 s on the Mac Studio (not part of the freeze). The Neon run used the same files as the local runs.

## Neon `gogocash-spike`, direct endpoint (15 Nov 2026, 02:20:19 to 02:22:01 UTC, 09:20 to 09:22 Bangkok time)

**Where it ran from.** The Mac Studio in Bangkok, over the internet, to the project's direct endpoint in AWS `ap-southeast-1` (Singapore). It did not run from Railway. The Plan prefers the temporary Railway service of #6340, so the upload path differs from the real one.

**How it ran.** Both commands were wrapped in `caffeinate -dimsu`. The connection string came from the owner-only file and went into each command's environment only. `pg` 8.23.1 treats the URL's `sslmode=require` as `verify-full`, as its own startup notice says, so TLS was verified. Settings: four connections, server defaults, nothing changed after the local runs. No other process used the compute (#6342 had finished, PR #6499).

**The server.** PostgreSQL 18.7. Throughout the run: `shared_buffers` 233MB, `maintenance_work_mem` 64MB, `max_parallel_maintenance_workers` 2. The compute woke from scale-to-zero while the scripts connected: its uptime read 2 s at the first query, before the load timer started, so the cold start is outside the 63,844 ms. What falls inside the load is the autoscale ramp from 0.25 CU. The uptime then read 66 s after the load, 92 s after the index build and 101 s after the check, so the compute did not restart during the run. Its autoscaling range is 0.25 to 8 CU (#6343 comment 6886755666). The size it reached during the run was not read.

| Step                                                                                                 |                                                      Time |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------: |
| Load: drop and create the schema and 193 tables (361 ms), then `COPY` 102 files, 1,628,684,222 bytes |                                       63,844 ms (26 MB/s) |
| Index build: 653 indexes                                                                             |                                                 26,098 ms |
| Check: 193 counts and checksums computed in Postgres, index counts (see below)                       |                                                  5,796 ms |
| **Load + index build + check**                                                                       | **95,738 ms**, against a budget of 600,000 ms: **inside** |
| Counts and checksums                                                                                 |                                          193 of 193 match |
| Indexes, unique                                                                                      |                                    653 of 653, 358 of 358 |

The Neon check compared index counts (all 653, and the 358 unique ones). After the review, `check.mjs` gained a per-index comparison: each planned index by name, table, uniqueness, partial filter and access method. It also stopped printing a verdict when the check fails. Both changes were proved locally, not on Neon (see "The checker catches a difference"). They change nothing in the load, the index build or the timings.

The largest tables, summed over the connections that worked on them:

| Table                              |      Rows |                 COPY |            Index build |
| ---------------------------------- | --------: | -------------------: | ---------------------: |
| `usermycashbacks`                  | 1,410,613 | 212,577 ms (8 files) | 70,215 ms (12 indexes) |
| `conversions`                      |    86,926 |            14,129 ms |          5,138 ms (11) |
| `involve_shops`                    |    82,751 |             7,763 ms |           5,338 ms (6) |
| `points`                           |    16,891 |               953 ms |             215 ms (4) |
| `conversion_merchant_order_claims` |    12,132 |               364 ms |              60 ms (1) |

**This Mac's load average** (1, 5 and 15 minutes; other builders' test suites were running on its 18 cores):

| When                  | From `uptime`       | From the scripts                         |
| --------------------- | ------------------- | ---------------------------------------- |
| Before the load       | 21.36, 24.65, 23.98 | 24.29, 25.21, 24.18 (at the first query) |
| After the load        |                     | 25.41, 25.30, 24.29                      |
| After the index build | 28.12, 25.92, 24.54 | 28.12, 25.92, 24.54                      |
| Before the check      |                     | 28.19, 25.97, 24.57                      |
| After the check       | 29.30, 26.24, 24.67 | 29.30, 26.24, 24.67                      |

The run was under budget, so it was not repeated on a quieter machine. Two things were not measured: what limited the load at 26 MB/s (this Mac's upload, the busy machine, the compute's size, or Neon's write path), and the autoscale ramp from 0.25 CU inside the 63.8 s.

<details><summary>Every collection on Neon: rows and checksum (95 with rows; the other 98 have 0 rows, checksum 0, and match)</summary>

| Collection                         |      Rows |     Checksum (Postgres) | Matches the generator |
| ---------------------------------- | --------: | ----------------------: | --------------------- |
| `admin_activity_events`            |     1,799 |   433706587352179027490 | yes                   |
| `admin_activity_logs`              |         1 |     2269557027453458770 | yes                   |
| `admin_notification_reads`         |       302 |   -56520782939354519217 | yes                   |
| `admin_regions`                    |         1 |     3159638628206927291 | yes                   |
| `admin_roles`                      |         5 |    18878461705984994398 | yes                   |
| `affiliate_mint_reservations`      |       367 |   -51648145534429154678 | yes                   |
| `app_open_popup_sets`              |         1 |     -303896236243267300 | yes                   |
| `auth_provider_availability`       |         4 |    20791459648775710645 | yes                   |
| `banners`                          |         1 |     2041726888202784103 | yes                   |
| `brand_catalog_migrations`         |         1 |    -8463480588065087697 | yes                   |
| `brand_routes`                     |       153 |   -53807068433614584080 | yes                   |
| `brands`                           |       155 |   -46673776795723802137 | yes                   |
| `categories`                       |        13 |    24120577590320122455 | yes                   |
| `conversion_merchant_order_claims` |    12,132 |  -673074218198244361300 | yes                   |
| `conversions`                      |    86,926 |  -333967018152873163610 | yes                   |
| `countries`                        |       249 |    39673364916714032786 | yes                   |
| `coupon_activities`                |       377 |    90909400739077733159 | yes                   |
| `coupons`                          |        15 |    29857859570341576827 | yes                   |
| `creditscoreaudits`                |       141 |   154959338472090929515 | yes                   |
| `creditscoreconfigs`               |         1 |     8915097564234241955 | yes                   |
| `data-export-request`              |         5 |    -1045448870678871975 | yes                   |
| `deeplinks`                        |     1,689 |    69897533987481126713 | yes                   |
| `emailotpverifications`            |       392 |   -54342190878240865847 | yes                   |
| `favoriteoffers`                   |       484 |  -130076909839277103526 | yes                   |
| `feerates`                         |         1 |    -3706008978286269393 | yes                   |
| `fx_rate_snapshots`                |         4 |    14993181532498158246 | yes                   |
| `gogosense_activation_events`      |         3 |     2206358667959094597 | yes                   |
| `gogosense_detection_events`       |       112 |   -16364787766256343761 | yes                   |
| `gogosense_merchants`              |        49 |    28446274680752904123 | yes                   |
| `gogosense_user_settings`          |         2 |   -12130312340639466895 | yes                   |
| `involve_shops`                    |    82,751 | -3455476994160476257494 | yes                   |
| `legal_document_revisions`         |         5 |     9835465144290433264 | yes                   |
| `legal_documents`                  |         3 |    -1888770162837279774 | yes                   |
| `market_app_chrome`                |        13 |   -22765053276553261577 | yes                   |
| `market_availability`              |         4 |    10516139243023773099 | yes                   |
| `membershiptiers`                  |         1 |     1082820088664149845 | yes                   |
| `missionorders`                    |        13 |    15639280715602514437 | yes                   |
| `mycashbackclaimotps`              |         1 |     8228860671649946839 | yes                   |
| `notificationdeliveries`           |     3,593 |  -274309299958283900278 | yes                   |
| `notificationpreferences`          |        12 |      510488767688933636 | yes                   |
| `offers`                           |       645 |  -235440527420061698286 | yes                   |
| `opsalertdeliveries`               |       351 |  -169899263185388598567 | yes                   |
| `partner_feed_baselines`           |         1 |     -654567699506594377 | yes                   |
| `partner_order_notices`            |     6,899 |  -242624368924547907430 | yes                   |
| `partner_reread_health`            |         1 |     7567155207431471334 | yes                   |
| `pdpa-consent`                     |     2,713 |  -348480812700564669516 | yes                   |
| `points`                           |    16,891 |    34990541120932843151 | yes                   |
| `policies`                         |         6 |     5130922423192799051 | yes                   |
| `policy_category_sources`          |        32 |    48752940101236916390 | yes                   |
| `policy_integrity_states`          |         1 |    -6100445001009821546 | yes                   |
| `policy_lifecycle_commands`        |        12 |     7828383975012191373 | yes                   |
| `policy_media_asset_registry`      |       978 |   492331007101939447081 | yes                   |
| `policy_media_cleanup`             |     1,081 |    72480999501350404219 | yes                   |
| `policy_media_write_commands`      |       495 |   -76862528886441389666 | yes                   |
| `posthog_person_deletions`         |         3 |   -17658760350317951185 | yes                   |
| `product_access`                   |         2 |    -1521059003382802381 | yes                   |
| `programme_rules`                  |       257 |     5278181873855481800 | yes                   |
| `pushdevices`                      |         1 |     4239711080361554305 | yes                   |
| `quest_conversion_quarantine`      |     2,981 |   796977632620060600690 | yes                   |
| `quest_conversion_score_events`    |     6,042 |  -502132159951469355970 | yes                   |
| `quest_conversion_score_states`    |     5,949 |  -510227875572695971304 | yes                   |
| `quest_media_cleanup`              |         7 |      595344473610990664 | yes                   |
| `quest_media_write_commands`       |         8 |   -17844755402429253237 | yes                   |
| `quest_provisional_score_jobs`     |     9,776 |   153504257323470476384 | yes                   |
| `quest_provisional_score_leases`   |         3 |   -12978738611935612760 | yes                   |
| `quest_task_activities`            |     5,982 |   154786411456151007120 | yes                   |
| `quest_user_score_projections`     |       450 |    10451328904150404341 | yes                   |
| `quests`                           |        10 |    15157473408005089985 | yes                   |
| `rate_limit_hits`                  |        12 |    30978340362622201498 | yes                   |
| `referralclaims`                   |         1 |      819104937808523017 | yes                   |
| `referralconfigs`                  |         1 |     3854796106710387149 | yes                   |
| `referralfunneldays`               |         7 |    20655515301103777589 | yes                   |
| `referrallinkopens`                |        12 |   -12854259169937113730 | yes                   |
| `referralprogrammes`               |         1 |    -1326390563785019414 | yes                   |
| `referralshares`                   |        16 |   -30179899236756690708 | yes                   |
| `referralvisits`                   |         2 |    -1353216471001616643 | yes                   |
| `rewarded_ad_permits`              |         7 |    -8957137500806389199 | yes                   |
| `rewardlists`                      |         1 |     4729812323282509385 | yes                   |
| `scheduled_flow_health`            |         3 |    15235752774807883565 | yes                   |
| `scheduler_heartbeats`             |         2 |    13569163073991185259 | yes                   |
| `shop_orders_watch_runs`           |         1 |    -5513577282400440508 | yes                   |
| `socialrewards`                    |       284 |   -71958523972050140664 | yes                   |
| `spend_categories`                 |         1 |      844249427436700875 | yes                   |
| `spend_wallets`                    |         1 |    -7981483549749866679 | yes                   |
| `terms_acceptances`                |       460 |    45604223162462443668 | yes                   |
| `terms_decisions`                  |       518 |    80237915462549725327 | yes                   |
| `topbrandconfigs`                  |         2 |    -3957139857539062741 | yes                   |
| `tracking_taps`                    |     2,673 |  -183782988556342289754 | yes                   |
| `unmapped_rejection_notes`         |        16 |    -6676466802601408174 | yes                   |
| `useradmins`                       |         3 |    -7372800670455581865 | yes                   |
| `usermycashbacks`                  | 1,410,613 |  5024939056097159282325 | yes                   |
| `userotps`                         |         1 |    -3834178812921065149 | yes                   |
| `users`                            |     1,046 |    88872619421553893034 | yes                   |
| `withdrawmethods`                  |       390 |  -177770490617260857332 | yes                   |
| `withdraws`                        |       165 |    76332449559953429629 | yes                   |

The per-table counts and checksums are identical to those of the local runs.

</details>

## Local PostgreSQL 16.15 (15 Nov 2026, about 08:00 Bangkok time)

A throwaway cluster from `initdb` in a temporary folder on the Mac Studio, default settings, trust sign-in on localhost only. Node v26.13.0. Four connections at once. These local times are not evidence for the budget: the Plan, quoting October's runbook, says such timings "are never evidence for the budget". They prove that the scripts work end to end.

| Step                                                                   |                             Run 1 |                              Run 2 |
| ---------------------------------------------------------------------- | --------------------------------: | ---------------------------------: |
| Load: drop and create the schema and 193 tables, then `COPY` 102 files | 6,595 ms (schema 64 ms, 247 MB/s) | 27,616 ms (schema 197 ms, 59 MB/s) |
| Index build: 653 indexes                                               |                          4,957 ms |                          10,266 ms |
| Check: 193 counts and checksums, index counts                          |                          2,792 ms |                           4,635 ms |
| Load + index build + check                                             |                         14,344 ms |                          42,517 ms |
| Counts and checksums                                                   |                  193 of 193 match |                   193 of 193 match |
| Indexes, unique                                                        |            653 of 653, 358 of 358 |             653 of 653, 358 of 358 |

Run 1 was on a fresh cluster. Run 2 first dropped run 1's schema on the same cluster, and the Mac was busy with other sessions (load average about 38 on 18 cores).

### The checker catches a difference

On run 1's tables, one row of `points` was changed and one row of `usermycashbacks` deleted. `check.mjs` then reported both tables as not matching, `matched: 191`, `result: fail`, and exited 1. With one index dropped as well it printed `indexes: 652` against 653 and `unique_indexes: 357` against 358. Run 2 then reloaded from scratch.

After the review, with the per-index comparison, on run 2's tables:

- `withdraws`' unique partial `t192_1` was rebuilt as a plain index under the same name.
- `conversions`' `t33_1` was rebuilt as a hash index, so the total stayed at 653.

`check.mjs` listed both by name, printed `indexes_matched: 651`, `result: fail` and `verdict: none: the check failed`, and exited 1. A count-only check would have missed `t33_1`. An extra index was reported too (654 found against 653). The cluster was then reloaded: 193 of 193 tables, 653 of 653 indexes matched, and the verdict printed (load 14,368 ms, index build 3,873 ms, check 1,945 ms).

### The guard refuses before connecting

Each of these URLs, with a made-up password, was refused with `refused: ...` and exit 1, and no part of the URL was printed:

- the throwaway project's pooled endpoint;
- another endpoint with the `gogocash` project id in its options;
- a host that is not Neon;
- after the review, localhost with `?host=<another Neon endpoint>`;
- after the review, the throwaway endpoint with `&host=<another Neon endpoint>`.

`pg-connection-string` 2.14.1 lets a `host` query parameter replace the URL's host. The guard now refuses any `host` or `hostaddr` parameter, then checks the host that `pg-connection-string` returns, the one `pg` connects to. The real URL still passes the guard.

## The dump side, as a rough figure

The newest Mongo Restore Drill (Depot run `92sdd1hs6h`, scheduled, 9 Nov 2026 05:00 UTC, runner `depot-ubuntu-24.04-4`) restored the nightly archive in 35.4 s. That was 1,659,449 documents, with `--oplogReplay` and the indexes MongoDB rebuilds on restore (05:01:14.1 to 05:01:49.6 UTC in its log). Downloading the archive took about 3.4 s before that, and the whole job about 48 s. This is a restore from an existing archive, not a dump taken during a freeze, so it is a rough figure for that side only.

## Not measured

- The final schema. Only three collections are typed; the rest load as jsonb, so these times are a floor.
- `ANALYZE` after the load, and any constraint other than the unique indexes.
- Real data: how well it compresses and how its key values spread differ from the seeded values.
- The upload path from Railway. The Neon run went from the Mac Studio in Bangkok.
- The compute's size during the run, and the autoscale ramp from 0.25 CU.
