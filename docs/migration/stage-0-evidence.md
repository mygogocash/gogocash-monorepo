# Neon move, Stage 0 evidence

## S0.2a Network round trip from the API to Neon (#6339)

Not run yet. This section is filled by a second PR after the production run (p50, p95 and maximum per host and per container, the date, the region from S0.1 and the verdict).

## S0.22 MongoDB-only features (#6362)

Scanned on 14 Nov 2026 at main `e57f623e6`: `npm run audit:mongo-feature-inventory -w gogocash-api`. The list is [mongo-feature-inventory.md](mongo-feature-inventory.md) (every row in `mongo-feature-inventory.json`); the rule per kind is [mongo-feature-rules.md](mongo-feature-rules.md). A test fails when the list no longer matches the code.

| Kind | Count by the scan | Count by text search on 14 Nov | Why they differ |
| --- | --- | --- | --- |
| Aggregation calls | 117 in 54 files (68 group, 24 join, 8 use `$facet`, 26 get a pipeline built elsewhere) | 81 | The search missed calls split over lines. |
| Raw driver calls | 205 in 74 files (47 of them in 28 index-migration files) | 157 | The search missed calls split over lines and calls on a model's own collection. |
| Expiry index definitions | 33 (29 declared indexes; 4 more restate one in an index migration; 25 have time 0) | 95 | The search counted type declarations and comparisons. |
| Pattern matches (`$regex`) | 85 | 111 | The search counted comments and `$regexMatch`. |
| Collations | 6 | 82 | The search counted type declarations and index checks. |
| Free-form fields | 54 | 55 | |
| Populate calls | 30 | 31 | |
| Increments and find-and-updates | 436 | not counted | |

No `$graphLookup` is used (the test pins this). A text search on 14 Nov found no change stream, geo query or text index; the scan does not look for those.

### The Part estimate, restated

The first estimate (147 to 242 Parts for Stages 1 to 5) assumed 6 to 12 changed lines per call site. Three kinds were not in it at their real size. The line counts below are assumptions, not measurements: #6344 measures them on its sample, which now takes sites from this list.

| Kind | Assumption | Lines | Parts at about 400 lines | Added to the first estimate |
| --- | --- | --- | --- | --- |
| Aggregations | 30 to 60 lines each: one SQL query and its parity test | 3,510 to 7,020 | 9 to 18 | 7 to 14 (the first rate gives 2 to 4) |
| Raw driver calls outside the index migrations (158) | 6 to 12 lines each, like a model call | 948 to 1,896 | 3 to 5 | 3 to 5 (it is not known whether the first count held them) |
| Expiry indexes (29) | One delete job, then 25 to 40 lines per index with its test | 875 to 1,310 | 3 to 4 | 3 to 4 |

Restated total for Stages 1 to 5: about 160 to 265 Parts (13 to 23 more). The 47 raw driver calls in the index migrations add no Part: those files are replaced by the schema migrations. The other five kinds are ordinary call sites with a rule, and stay inside the first rate. The split by stage is not restated here, so the "more than 150 Parts in one stage" check waits for #6344.

Not verified:

- The lines per aggregation and per expiry index. They are assumptions until #6344 measures them.
- That each expiry time matches the privacy notice. #6351 compares them.
- Which tables are large enough to need a trigram index for a pattern match. That needs row counts from production.
