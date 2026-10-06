# D1 index parity and catalog lints (#3026)

Plan §4 and §13 ask that every Mongo index survives into Postgres
deliberately: recreated, or left out for a recorded reason. This page covers
the check that proves it against the Postgres catalog, and the lints that run
over the same applied draft. Both live in `packages/db/src/parity/` and run in
CI on PGlite 0.3.16 (PostgreSQL 17.5); neither connects to MongoDB or to a
hosted database.

- `pg-catalog.ts` reads what Postgres holds, from `pg_catalog` only: every
  index (schema, table, name, access method, ordered key columns or
  expressions, DESC flags, operator classes, unique, primary,
  `NULLS NOT DISTINCT` and the predicate), every column (`format_type` and
  collation), and every relation, function and trigger name. It works over
  any client with `query(sql, params)` returning `{ rows }`, so PGlite and
  node-postgres both fit.
- `index-parity.ts` compares a Mongo baseline with that catalog.
- `catalog-lints.ts` checks identifiers, reserved columns and money columns.

The specs are `packages/db/test/index-parity.pglite.spec.ts` and
`packages/db/test/catalog-lints.pglite.spec.ts`. Each applies the committed
draft (`ddl/draft/<schema>.sql` for every schema in `ddl/domains.json`, then
`sync.sql` and `write-rules.sql` when present, then any other `.sql` file) and
fails on an unwaived difference. PGlite loads its `pg_trgm` contrib extension
for them, because `catalog.sql` creates it for the text index
([data-contracts.md](./data-contracts.md#extensions-d1-exit-3026)).

## The baseline is definitions only

A baseline entry is `{collection, name, key, unique, sparse,
partialFilterExpression?, expireAfterSeconds?, collation?}`, nothing else.

- `codeBaseline(contracts)` builds it from `contracts/code`, plus the `_id_`
  index Mongo always has. CI uses this one.
- `fromBaselineV2(json)` adapts `export-mongo-index-baseline --json`. It reads
  `baselineVersion: 2` only and drops the target, `estimatedDocumentCount`,
  the summary, each index's `meta`, `hidden`, `otherOptions`, `uniqueNulls`,
  `pgTraits` and the multikey probes. The one exception is a text index:
  mongod stores its key as `{_fts: 'text', _ftsx: 1}` with the fields in
  `otherOptions.weights`, so the weight names (sorted) replace that pair, as
  the code declares it. Document counts never enter the comparison, and
  nothing the adapter returns depends on data.

The test fixture `test/parity-fixtures/baseline-v2.definitions.json` is
synthetic: an invented host and collection, with made-up counts that exist only
to prove they are dropped.

## How an index is compared

The collection's schema comes from `resolveDomain` and its table is
`pgName(collection)`. Only tables derived from contracts are in scope, so the
sync tables, `identity.mycashback_link_owner`, child tables and trigger
functions never count as extra.

The expected Postgres definition is derived from the Mongo spec in
`index-parity.ts`, not taken from the emitter, so an emitter regression shows
up as a mismatch:

- `_id_` is the table's primary key, on `(id)` or `(id__t, id)`. A
  `(id__t, id)` key also needs its `(type_class, canonical_value)` unique
  index `<table>___id_` on `mongo_key(id__t, id, false)`, which is matched to
  `_id_` and never counted as extra (#3026, see
  [data-contracts.md](./data-contracts.md)).
- A key field `f` is column `f` (`_id` is `id`; a money string is `f_text`),
  and `-1` is `DESC`. In a unique, a Mixed field is
  `mongo_key(f_ejson, f_state, <folded>)`, and a multi-typed field (or `_id`)
  is `mongo_key(f__t, f, <folded>)`, with `f_text` for a money string.
- `unique` is `UNIQUE ... NULLS NOT DISTINCT`.
- `sparse` or a partial filter means a predicate must exist. Its text is
  recorded in the row; whether it means the same as the filter is the
  translator's job (`test/ddl.spec.ts`, `test/ddl-fixes.spec.ts`).
- Collation strength 2 without `caseLevel` on a string field is `lower(f)`.
- A single non-unique key on an array field is `gin (f jsonb_path_ops)`.
- A nested key `f.a.b` under a subdocument or Mixed field `f` is the jsonb
  path `(f -> 'a') -> 'b'`, printed `path(f, a, b)`; in a unique it is
  `mongo_key(f_ejson, f_state, 'a.b'::text, <folded>)` (#3026).
- A text index on string fields is `gin (f gin_trgm_ops)`, one key per field.

The index is looked up as `pgName(<table>__<index>)` first, then by an exact
definition match among the table's unclaimed indexes, so a rename alone is not
a failure.

| Class                 | Meaning                                                                                   |
| --------------------- | ----------------------------------------------------------------------------------------- |
| `match`               | Postgres has the index with the expected definition.                                      |
| `missing`             | No index on the table has the name or the definition.                                     |
| `definition-mismatch` | An index has the name, but `differences` lists what differs (method, a key, unique, ...). |
| `extra`               | A non-primary-key index on a contract table that no baseline index explains.              |

## Waiver policy

1. **Emitter deferrals waive themselves.** When the emitter leaves an index
   out, its deferred line `[code] index <name>: ...` or
   `[code] unique <name>: ...` waives that index while it is missing, and the
   code becomes the reason. `[key-width]` and `[ttl]` never waive, because the
   emitter still writes those indexes. An excluded collection
   (`[exclude-ephemeral]`) waives all its indexes. If an index exists under a
   deferred name with another definition, it fails.
2. **Everything else needs an entry** in `packages/db/waivers/index-parity.json`:

   ```json
   {
     "version": 1,
     "waivers": [
       {
         "collection": "<collection>",
         "index": "<mongo index name, or the Postgres name of an extra index>",
         "reason": "<why the difference is acceptable>",
         "issue": "#<issue that removes the waiver>"
       }
     ]
   }
   ```

   `reason` and `issue` are required and `issue` must be `#<number>`. An
   unknown key, a repeated entry or another `version` fails the run.

3. **Stale waivers fail.** An entry that matches no index, names an index that
   now matches, or covers an index the emitter already defers fails the run.
   Remove it in the change that fixes the difference.

The committed waiver list is empty. On 2026-10-05 (base `f1ab3ea55`), the
code baseline against the draft gave 497 matches, 187 emitter-waived indexes
(183 `unique-not-live`, 4 `multikey`), and no extra or mismatched index. The
nested keys, the text index and `$type` on a Mixed path are mapped since
#3026; the two nested-key uniques now wait as `unique-not-live`.

## Running it against the #3033 baseline

The live baseline is stored with the migration evidence, not in git
([README](./README.md#read-only-scripts)), and so is every report made from
it. Once the preview baseline from #3033 exists,
run this from `packages/db`, with `BASELINE` as an absolute path outside the
repository:

```bash
BASELINE=/absolute/path/mongo-index-baseline.preview.json node --input-type=module -e '
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { parseDomains } from "./src/ddl/domains.ts";
import { compareIndexParity, fromBaselineV2 } from "./src/parity/index-parity.ts";
import { readIndexCatalog } from "./src/parity/pg-catalog.ts";

const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const contracts = readdirSync("contracts/code").filter((n) => n.endsWith(".json")).map((n) => read(`contracts/code/${n}`));
const domains = parseDomains(read("ddl/domains.json"));
const db = new PGlite({ extensions: { pg_trgm } });
for (const file of readdirSync("ddl/draft").filter((n) => n.endsWith(".sql")).sort()) {
  await db.exec(readFileSync(`ddl/draft/${file}`, "utf8"));
}
const report = compareIndexParity(fromBaselineV2(read(process.env.BASELINE)), await readIndexCatalog(db), { contracts, domains, waivers: read("waivers/index-parity.json") });
console.log(JSON.stringify({ ok: report.ok, failures: report.failures.map((row) => [row.collection, row.index, row.class, row.differences]), stale: report.staleWaivers }));
await db.close();
'
```

The output names collections, indexes and definition differences only. A
predicate difference prints the predicate, whose literals are part of the index
definition, as in the exporter's own output. Expect these until #3029:

- A collection with no contract shows its indexes as `missing` ("no contract
  derives a table for this collection"). The drift sweep should already have
  caught it.
- A collection the code declares but the baseline lacks shows every index on
  its table as `extra`.
- The code-declared uniques stay `missing (emitter: unique-not-live)` until the
  draft is regenerated from live contracts.

Commit only waivers, each with a reason and an issue. Whether the definitions
themselves may be committed for a CI run against the live set is the open
#3033 ledger question.

**I6 indexed-document counts wait for #3029.** Zero-loss invariant I6 also
needs, for every sparse or partial unique, the Mongo indexed-document count
(hinted, on the ephemeral copy) to equal the Postgres partial-index row count.
That needs data, so it belongs to the #3029 live runs, not to this
definitions-only check.

## Catalog lints

`lintSqlText(files)` reads the SQL text, outside comments and string literals:

- `[identifier-too-long]`: an identifier, quoted or not, over 63 bytes.
  Postgres truncates it silently, so only the text shows the full name.
- `[float-cast]`: `float8::numeric`, `::double precision)::numeric` and similar
  casts, which carry binary float error into a money value.

`lintCatalog({columns, names}, {contracts, domains})` reads the catalog:

- `[case-collision]`: two columns of a table, two relations or two functions
  of a schema, or two triggers of a table, that differ only in case.
- `[missing-table]`: a contract table, or one of its child tables, that is not
  in the catalog.
- `[metadata-column]`: a contract table lacking one of `_null_present text[]`,
  `_extra_ejson json`, `_extra_bson bytea`, `_extra jsonb`, `_src_ts bigint`,
  `_image_source text`, `_migrated_at timestamptz(3)` and `_row_hash bytea`, or
  holding it with another type; likewise a child table and its
  `_null_present text[]`, `_extra_ejson json` and `_extra_bson bytea`. A Mongo
  field named like one of them gets a suffixed column, so a field that took the
  name itself fails here or as a case collision.
- `[ttl-column]`: `_ttl_expires_at timestamptz(3)` must exist exactly when the
  contract has a TTL index, and an `expires_at` column must come from a source
  field of that name, never from the TTL.
- `[money-column]`: every money path maps to `numeric` (with or without a
  typmod) or `bigint`, never `json`, `jsonb` or `double precision`: top-level
  `f` (plus `f_text text` for a money string), a child table
  `<table>__<field>` column `<leaf>` (or `value`), and the single-nested copy
  `a__b`. The only exceptions are paths the emitter defers as `[money-mixed]`
  and `[money-subdocument]` paths that have no column yet; there are none
  today. `rewardlists data.*.reward`, a Mixed leaf, has had its derived
  numeric `reward` in `rewardlists__data` since #3026, so the lint checks it.
