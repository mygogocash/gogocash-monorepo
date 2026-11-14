# Neon move, Stage 0 evidence

## S0.2a Network round trip from the API to Neon (#6339)

Not run yet. This section is filled by a second PR after the production run (p50, p95 and maximum per host and per container, the date, the region from S0.1 and the verdict).

## S0.22 MongoDB-only features (#6362)

Scanned on 14 Nov 2026 at main `e57f623e6`: `npm run audit:mongo-feature-inventory -w gogocash-api`. The list is [mongo-feature-inventory.md](mongo-feature-inventory.md) (every row in `mongo-feature-inventory.json`); the rule per kind is [mongo-feature-rules.md](mongo-feature-rules.md). A test fails when the list no longer matches the code.

| Kind | Count by the scan | Count by text search on 14 Nov | Why they differ |
| --- | --- | --- | --- |
| Aggregation calls | 117 in 54 files (68 group, 24 join, 8 use `$facet`, 26 get a pipeline built elsewhere) | 81 | The search missed calls split over lines. |
| Raw driver calls | 244 in 86 files (47 of them in 28 index-migration files; 39 are a model's collection kept in a variable or handed to a helper, matched by name) | 157 | The search missed calls split over lines and uses of a model's own collection. A row is one place the code takes hold of a collection, not one operation on it. |
| Expiry index definitions | 33 (29 declared indexes, 24 of them with time 0; 4 more restate one in an index migration) | 95 | The search counted type declarations and comparisons. |
| Pattern matches (`$regex`, `$regexMatch`) | 90 | 111 | The search counted comments. |
| Collations | 6 | 82 | The search counted type declarations and index checks. |
| Free-form fields | 51 | 55 | The search counted API bodies described as objects. |
| Populate calls | 30 | 31 | |
| Increments (`$inc`) | 105 | not counted | |
| Find-and-update calls | 331 | not counted | One statement with an `$inc` inside is in both rows. |
| Upserts | 247 | not counted | Token hits: one statement often holds both `$setOnInsert` and `upsert: true`. |
| Expression filters (`$expr`) | 32 | not counted | |
| `distinct` calls | 26 | not counted | |
| Array matches | 21 | not counted | |
| Bulk writes | 14 | not counted | |

No `$graphLookup` is used (the test pins this). A text search on 14 Nov found no change stream, geo query or text index; the scan does not look for those.

Known limits of the scan: a model's collection used as a value is matched by name, so one held in a local variable with another name is missed (a review found two such lines); it does not find a `RegExp` object passed as a query value, or the replica-set probe `admin().command({ hello: 1 })` (a text search finds six of those). Transactions and the session passed through model calls are not in this list: #6347 lists them (58 opening sites, 78 wrapper callers on its branch), and their size is not restated here.

### The Part estimate, restated

The first estimate (147 to 242 Parts for Stages 1 to 5) assumed 6 to 12 changed lines per call site. Three kinds were not in it at their real size. The line counts below are assumptions, not measurements: #6344 measures them on its sample, which now takes sites from this list.

| Kind | Assumption | Lines | Parts at about 400 lines | Added to the first estimate |
| --- | --- | --- | --- | --- |
| Aggregations | 30 to 60 lines each: one SQL query and its parity test | 3,510 to 7,020 | 9 to 18 | 7 to 14 (the first rate gives 2 to 4) |
| Raw driver calls outside the index migrations (197) | 6 to 12 lines each, like a model call. This is a floor: one row can stand for several operations on the same collection. | 1,182 to 2,364 | 3 to 6 | 3 to 6 (it is not known whether the first count held them) |
| Expiry indexes (29) | One delete job of about 150 lines, then 25 to 40 lines per index with its test (725 to 1,160) | 875 to 1,310 | 3 to 4 | 3 to 4 |

Restated total for Stages 1 to 5: about 160 to 266 Parts (13 to 24 more). The 47 raw driver calls in the index migrations add no Part: those files are replaced by the schema migrations. The other kinds are ordinary call sites with a rule, and are assumed to stay inside the first rate; #6344 checks that on its sample. Transactions are not restated here. The split by stage is not restated here, so the "more than 150 Parts in one stage" check waits for #6344.

Not verified:

- The lines per aggregation and per expiry index. They are assumptions until #6344 measures them.
- That each expiry time matches the privacy notice. #6351 compares them.
- Which tables are large enough to need a trigram index for a pattern match. That needs row counts from production.
