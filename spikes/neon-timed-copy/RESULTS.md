# Results

**Neon run pending.** The run on the throwaway project `gogocash-spike` waits until the restart test of #6342 has finished on the same compute. Until then there is no verdict against the budget: the local runs below prove that the scripts work end to end, and the Plan (from October's runbook) says local timings "are never evidence for the budget".

## The data (both runs)

| | Value |
| --- | --- |
| Inputs | S0.10 of `docs/migration/stage-0-evidence.md` (#6348): counts, average sizes, index names and flags |
| Tables | 193 (95 with rows); typed: `usermycashbacks`, `conversions`, `withdraws`; the other 190 one jsonb column |
| Rows | 1,669,597 (typed tables: 1,497,704) |
| Bytes of COPY text | 1,627,014,625 (S0.10's count times average: 1,625,254,934; 26 small collections have fixed fields longer than their average, which adds 0.11%) |
| Indexes | 653, of which 358 unique (193 on `id` from `_id_`, 165 declared unique) |
| Stand-in keys | 169 custom-named indexes on jsonb tables are built on one stand-in field each; the largest such table has 16,891 rows (`points`) |
| Seed | 6343 |

`generate.mjs` took 18.7 s on the Mac Studio (not part of the freeze).

## Local PostgreSQL 16.15 (15 Nov 2026, about 08:00 Bangkok time)

A throwaway cluster from `initdb` in a temporary folder on the Mac Studio, default settings, trust sign-in on localhost only. Node v26.13.0. Four connections at once.

| Step | Run 1 | Run 2 |
| --- | ---: | ---: |
| Load: drop and create the schema and 193 tables, then `COPY` 102 files | 6,595 ms (schema 64 ms, 247 MB/s) | 27,616 ms (schema 197 ms, 59 MB/s) |
| Index build: 653 indexes | 4,957 ms | 10,266 ms |
| Check: 193 counts and checksums, index counts | 2,792 ms | 4,635 ms |
| Load + index build + check | 14,344 ms | 42,517 ms |
| Counts and checksums | 193 of 193 match | 193 of 193 match |
| Indexes, unique | 653 of 653, 358 of 358 | 653 of 653, 358 of 358 |

Run 1 was on a fresh cluster. Run 2 first dropped run 1's schema on the same cluster, and the Mac was busy with other sessions (load average about 38 on 18 cores). The spread is one more reason local times are not evidence.

The largest table, run 1: `usermycashbacks` (1,410,613 rows, 1,427,540,356 bytes) took 22,791 ms of COPY across its 8 files (summed over the connections that loaded them) and 18,173 ms for its 12 indexes (summed likewise).

### The checker catches a difference

On run 1's tables, one row of `points` was changed and one row of `usermycashbacks` deleted. `check.mjs` then printed `matched: 191` with both tables listed, `result: fail`, and exited 1. With one index dropped as well it printed `indexes: 652` against 653 and `unique_indexes: 357` against 358. Run 2 then reloaded from scratch.

### The guard refuses before connecting

With a made-up password in each URL: the throwaway project's pooled endpoint, another endpoint with the `gogocash` project id in its options, and a host that is not Neon were each refused (`refused: ...`, exit 1) with no part of the URL printed.

## Neon `gogocash-spike`, direct endpoint

Pending. To be filled in: the date, where it ran from, the compute's size during the run, load, index build and check times, and the verdict against 10 minutes. If the total is over 10 minutes, the freeze length (D9) goes back to Fronk before the rehearsals. Nothing is tuned between this local run and the Neon run: four connections, server defaults.

## The dump side, as a rough figure

The newest Mongo Restore Drill (Depot run `92sdd1hs6h`, scheduled, 9 Nov 2026 05:00 UTC, runner `depot-ubuntu-24.04-4`) restored the nightly archive in 35.4 s: 1,659,449 documents, with `--oplogReplay` and the indexes MongoDB rebuilds on restore (05:01:14.1 to 05:01:49.6 UTC in its log). Downloading the archive took about 3.4 s before that, and the whole job about 48 s. This is a restore from an existing archive, not a dump taken during a freeze, so it is a rough figure for that side only.

## Not measured

- The final schema. Only three collections are typed; the rest load as jsonb, so these times are a floor.
- `ANALYZE` after the load, and any constraint other than the unique indexes.
- Real data: its compressibility and key spread differ from the seeded values.
- The upload path from Railway: the Plan prefers the temporary Railway service of #6340; the Neon run will go from the Mac Studio, and says so.
