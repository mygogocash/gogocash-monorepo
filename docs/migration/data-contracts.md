# Code-derived data contracts and the D1 draft DDL (#3044)

Plan §3 drives the schema, the transforms and the verifiers from one contract
per collection. The live contracts come from the D0 census (#3029) and are not
in git. This page covers the code side, which is in git:

- `packages/db/contracts/code/<collection>.json`: one contract per collection
  the code reaches, generated from the Mongoose schemas and the raw
  `.collection()` calls.
- `packages/db/contracts/code-fingerprints.json`: each contract's version
  history.
- `packages/db/contracts/raw-collection-allowlist.json`: every raw
  `.collection()` call whose name the scanner cannot resolve, with the names it
  can reach and why.
- `packages/db/ddl/domains.json`: which Postgres schema each collection goes in.
- `packages/db/ddl/draft/<schema>.sql` and `deferred-constraints.md`: the D1
  draft DDL generated from the contracts, and what it leaves out.

Nothing here reads a database. The contracts hold types, constraints the app
enforces, code-declared indexes and dispositions, never a value, and no line
numbers, so moving code around changes nothing.

## Regenerating

After a schema, model registration or raw collection change:

```bash
npm run generate:data-contracts -w gogocash-api -- --bump
npm run generate:ddl -w @gogocash/db
```

The drift sweep's failure message prints exactly these two commands.

`--bump` regenerates every contract. A collection whose contract changed gets
the next `contract_version` and a new history entry; a new collection starts at
1; a removed one loses its file. Commit the contract diff, the fingerprints and
the regenerated draft together, so review sees exactly what changed.

`--check` on either command fails when the committed files are stale. CI runs
the same checks as specs:

- `apps/api/src/audit/data-contract-drift.sweep.spec.ts` rebuilds every
  contract from source and fails on any difference, on a version gap, or on a
  contract edited by hand.
- `packages/db/test/draft-ddl.spec.ts` validates every contract against
  `contracts/contract.schema.json`, checks the draft is exactly what
  `generate:ddl` writes, and applies all of it to PostgreSQL 17 (PGlite).

## Failure codes

| Code                                                              | Meaning and fix                                                                                                                                                |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stale <file>`                                                    | The code changed without regenerating. Run the two commands above and commit the result.                                                                       |
| `MODEL_FINDING ORPHAN_SCHEMA`                                     | An exported Mongoose schema is neither registered as a model nor embedded in one. Register it, embed it or stop exporting it.                                  |
| `MODEL_FINDING COLLECTION_SCHEMA_CONFLICT`                        | Two different schemas resolve to one collection. One collection must have one schema.                                                                          |
| `RAW_ALLOWLIST DYNAMIC_SITE_NOT_ALLOWLISTED`                      | A new `.collection(<expression>)` call whose name is not a literal or constant. Add an allowlist entry with every name it can reach and a one-sentence reason. |
| `RAW_ALLOWLIST ALLOWLIST_ENTRY_WITHOUT_SITES` / `_COUNT_MISMATCH` | An allowlist entry no longer matches the code. Update or remove it.                                                                                            |
| `MONEY_PATH_UNDECLARED`                                           | `apps/api/scripts/money-field-inventory.ts` names a path no schema declares. Fix the inventory or the schema.                                                  |
| `CONTRACT_HAND_EDITED` / `VERSION_NOT_SEQUENTIAL`                 | A committed contract or fingerprint entry was edited by hand. Regenerate with `--bump`; never edit these files.                                                |
| `DOMAIN_UNMAPPED <collection>`                                    | The collection's module has no Postgres schema in `domains.json`. Add the module (or a collection override).                                                   |

## Decisions recorded in the generator

- **Collections, not models.** Each contract is keyed by collection, resolved
  in Mongoose's own order: the registration's `collection`, then the schema's
  `collection` option, then the pluralized model name. `BannerSchema` backs two
  collections (`banners`, `all_brand_banners`).
- **Source of truth is the runtime schema**, loaded without a database, never
  the decorator text. Registrations come from `apps/api/src` only; scripts
  register no new collections of their own.
- **`Number` is `double` and `int`.** js-bson stores an integer-valued number in
  the int32 range as int32 and any other number as double, so every `Number`
  path is multi-typed and gets a `__t` tag in the draft.
- **`type: Types.ObjectId` is Mixed.** `@nestjs/mongoose` turns the bson
  `Types.ObjectId` class into a Mixed path at runtime (98 props when this was
  written), so the contracts say `mixed`. Whether those fields hold ObjectIds
  is a D0 question; switching them to `SchemaTypes.ObjectId` changes casting and
  needs its own decision.
- **Constraints are app-level.** `required`, `enum`, `default-null`,
  `immutable`, `min`, `max`, `match` and `ref:<Model>` are all
  `mongo_enforced: "no"`; the draft never emits them (§4.1).
- **Raw-only collections** (13 when this was written, for example
  `rate_limit_hits` and the `quest_conversion_score_operator_*` collections)
  have no model, so their contract has no paths and an `unknown` disposition,
  which blocks the D0 exit (§3). Their draft table holds only the fidelity
  columns and a `(id__t, id)` key.
- **Money under a Mixed field.** An inventory money path below a Mixed field
  (`rewardlists.data.*.reward`) is recorded as a Mixed path with its scale; the
  draft keeps it in fidelity JSON and defers its numeric column to #3026.
- **`transform_version` is 0** until #3025 adds transforms.
- **Out of scope for the scanner:** `*.sh` files, `apps/api/test` and specs.
  The two `listCollections` loops (the index baseline exporter and
  `scripts/mongo-compare.mjs`) are allowlisted as unbounded.

## Decisions recorded in the draft DDL

Each deferred line in `deferred-constraints.md` starts with a reason code. The
draft follows plan §4 and §4.1, with these choices:

- **TTL column `_ttl_expires_at`**, not the plan's literal `expires_at`, because
  12 collections already have a real `expires_at` field. The purge is never
  emitted (`[ttl]`).
- **Uniques Mongo is not known to enforce are deferred** (`[unique-not-live]`):
  every code-declared unique, until #3033 and D0 confirm them live. Uniques over
  Mixed or multi-typed text paths are always deferred (`[unique-mixed]`,
  `[unique-multi-type]`).
- **Money stored as a string** keeps the original in `<f>_text` with a derived
  `numeric` (`numeric(78,0)` for on-chain base units) beside it, as plan §4
  maps decimal and atomic strings (`[money-text]`).
- **Split tables** (`users`, whose money group flips at W7, and `offers`, whose
  `extra_point` does) are recorded in `domains.json` `splits`; the draft lists
  them as `[split-table]`, and the per-group metadata columns come in #3026.
- **Text primary keys** (string and multi-typed `_id`) get a `[key-width]` line:
  Postgres rejects btree entries over 2704 bytes and Mongo does not.
- **Non-money subdocument arrays stay `jsonb`** (`[subdocument-array]`); child
  tables wait for D0 to show their shape. Money arrays get a child table with
  every scalar leaf.
- **Array-path indexes:** a single-key non-unique index becomes
  `USING gin (... jsonb_path_ops)`; anything else is `[multikey]`.
- **Collation:** only strength 2 without `caseLevel` folds to `lower()`; other
  collations are deferred (`[collation]`).
- **Domains** come from the approved program's waves (W1 `app_config` to W7
  `money_core`; `money_core` rather than `money` to avoid the Postgres `money`
  type). Every mapping listed in `domains.json` `_guesses` is a draft for
  review in #3026.
