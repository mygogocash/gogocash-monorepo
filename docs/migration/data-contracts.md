# Code-derived data contracts and the D1 draft DDL (#3044)

Plan §3 drives the schema, the transforms and the verifiers from one contract
per collection. The live contracts come from the D0 census (#3029) and are not
in git. This page covers the code side, which is in git:

- `packages/db/contracts/code/<collection>.json`: one contract per collection
  the code reaches, generated from the Mongoose schemas and the raw
  `.collection()` calls.
- `packages/db/contracts/code-fingerprints.json`: each contract's version
  history.
- `packages/db/contracts/disposition-overlay.json`: plan §3 collection
  dispositions the code scanner cannot decide (`exclude-ephemeral` for issued,
  pending state). Applied when building contracts and when generating the draft.
- `packages/db/contracts/raw-collection-allowlist.json`: every raw
  `.collection()` call whose name the scanner cannot resolve, with the names it
  can reach and why.
- `packages/db/ddl/domains.json`: which Postgres schema each collection goes in.
- `packages/db/ddl/draft/<schema>.sql` and `deferred-constraints.md`: the D1
  draft DDL generated from the contracts, and what it leaves out.
- `packages/db/ddl/draft/sync.sql`, `write-rules.sql` and
  `deferral-list.json`: the money conversion anomalies register, the
  append-only triggers and the §4.1 flip recipes (#3026, below).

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

`fx_rate_snapshots` gained optional `period` (the BOT published day actually
used). `source` stays required. After that schema edit, regenerate with the two
commands above — do not hand-edit the JSON or the draft DDL.

`--check` on either command fails when the committed files are stale. CI runs
the same checks as specs:

- `apps/api/src/audit/data-contract-drift.sweep.spec.ts` rebuilds every
  contract from source and fails on any difference, on a version gap, or on a
  contract edited by hand.
- `packages/db/test/draft-ddl.spec.ts` validates every contract against
  `contracts/contract.schema.json`, checks the draft is exactly what
  `generate:ddl` writes, and applies all of it to PostgreSQL 18 (PGlite): the
  schema files, then `sync.sql`, then `write-rules.sql`.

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
| `LINK_OWNER_SOURCE_MISSING`                                       | `users` is missing, is outside `identity` or lacks `mycashback_linked_ids`. Fix the contract or domain; never drop the link owner silently.                    |
| `WRITE_RULE_TARGET_MISSING` / `WRITE_RULE_COLUMN_MISSING`         | `terms_decisions` or `pdpa-consent` has no table, or `pdpa-consent.method` is not one string column. Revisit the append-only rule.                             |
| `DEFERRAL_UNMAPPED`                                               | A constraint kind with no §4.1 recipe, or a constrained path with no column. Add the recipe in `src/ddl/deferral.ts`.                                          |
| `CODEC_COLUMN_UNAVAILABLE <column>`                               | A codec column's name is held by an earlier Mongo field (case-insensitively) or is over 63 bytes. The codec writes that exact name, so it is never suffixed.   |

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
  have no model, so their contract has no paths. Disposition defaults to
  `unknown` (blocks the D0 exit, §3) unless
  `disposition-overlay.json` decides otherwise: `rate_limit_hits` is
  `exclude-ephemeral` (plan §3), so it has no draft table. The other raw-only
  contracts keep an `unknown` disposition and a draft table that holds only
  the fidelity columns (`_extra_bson` included), a `(id__t, id)` key and the
  `(type_class, canonical_value)` unique on it (below), as the D3 loader's
  `raw__<db>` tables do. Code-declared indexes from `*.indexes.ts` /
  migration-const and resolved `createIndex` calls are recorded on the
  contract; until live paths exist they stay `[undeclared-field]` in the
  deferral list.
- **Money under a Mixed field.** An inventory money path below a Mixed field
  (`rewardlists.data.*.reward`) is recorded as a Mixed path with its scale; the
  draft keeps its value in fidelity JSON with a derived numeric beside it
  ([below](#decisions-recorded-in-the-draft-ddl)).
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
  every code-declared unique, until #3033 and D0 confirm them live. A live
  unique over a Mixed or multi-typed path is built on the
  `(type_class, canonical_value)` key below.
- **The `(type_class, canonical_value)` key (#3026, `src/ddl/mongo-key.ts`).**
  Postgres compares a typed column within its own type, and Mongo compares an
  index key by BSON class and value. So a unique over a Mixed path (the 98
  `type: Types.ObjectId` props among them), over a multi-typed path (every
  `Number` path, which is `double` and `int`), or over a multi-typed `_id` is
  an expression index on `<schema>.mongo_key(...)`, never on the columns. The
  sparse presence test and the translated partial filter stay its predicate,
  so an I6 count works on it unchanged. No column is added: the function reads
  the cells the D2 codec already writes, `__t` with its value, or `<f>_ejson`
  with `<f>_state`, so the codec, the loader and the reverse mirror do not
  change. Each key field is one text, `<class>:<canonical>`, with the census
  evaluator's semantics (`scripts/migration/lib/uniqueness.mjs`), and
  `test/mongo-key.pglite.spec.ts` checks that Postgres refuses and accepts
  exactly what the census decides on one fixture set:
  - Int32, Int64, Double and Decimal128 are one class keyed by the shortest
    round-trip decimal as `<m>e<e>`, so `5 = 5.0 = 5n`, `-0 = 0` and
    `NaN = NaN`. A Double in canonical EJSON is spelled exactly, so it is
    re-read through `float8`, whose output with `extra_float_digits = 1` (pinned
    on the function) is the shortest round-trip text.
  - A string or symbol keys by its exact text, ASCII-lowercased under a
    strength-2 collation, as `lower()` does under `"C"`. A Mixed key under a
    case-insensitive collation stays `[collation]`.
  - null, undefined and a missing field key as null; a sparse or partial
    index leaves a missing field out first, through its predicate.
  - Every other type keys by its class and exact value, so an ObjectId never
    equals its hex string. An empty array is its own key.
  - A multi-typed `_id` keeps the `(id__t, id)` primary key, which the codec,
    the loader and the bridge write by, and gets the unique index
    `<table>___id_` on `mongo_key(id__t, id, false)` beside it. That index adds
    Mongo's own `_id` equality (Int32 5 = Double 5.0), which the tag in the
    primary key keeps apart. Index parity matches `_id_` to the pair. A
    non-unique index over a multi-typed `_id` stays `[id-multi-type]`.

  What the cells cannot answer fails closed with its own SQLSTATE instead of
  being keyed by a guess. The loader reports only the SQLSTATE, and the
  message holds the reason code and never a value:

  | SQLSTATE | Reason code          | Meaning                                                                                                                                                                                                                                |
  | -------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `MK001`  | `mongo-key-bytes`    | The value sits in a fidelity column or the row's extras: a `__t` with a NULL value, or a Mixed `<f>_state` of `value` or `empty` with a NULL `<f>_ejson` (NUL or invalid UTF-8, a NaN payload, a Decimal128 PG would print otherwise). |
  | `MK002`  | `mongo-key-multikey` | A non-empty array in a Mixed key, or an array on a nested key's path: Mongo keys each element, which one btree key cannot.                                                                                                             |
  | `MK003`  | `mongo-key-presence` | Cells that disagree on presence: a value without a `__t`, or `<f>_ejson` beside a missing or null state.                                                                                                                               |
  | `MK004`  | `mongo-key-type`     | A `__t` or EJSON shape the key does not know.                                                                                                                                                                                          |

  The functions are `IMMUTABLE`, pin `search_path` to `pg_catalog` like every
  generated function, and are created with `CREATE OR REPLACE` once per schema,
  ahead of the tables in its draft file (and by the D3 loader right after
  `CREATE SCHEMA`). `emitContract` returns the key indexes in `keyIndexes` and
  the overloads they call in `keyFunctions`, apart from `sql`, so `sql` stays
  plain DDL. The roles that write a keyed table need `EXECUTE` on the
  functions: PUBLIC holds it by default, so D1 final must grant it explicitly
  if it revokes PUBLIC EXECUTE (#3024). Each class key adds a `[key-width]`
  line, because the key is text whatever the column holds.

- **Money stored as a string** keeps the original in `<f>_text` with a derived
  `numeric` (`numeric(78,0)` for on-chain base units) beside it, as plan §4
  maps decimal and atomic strings (`[money-text]`).
- **Money whose value lives in a fidelity column (#3026).** Plan §4 says money
  is never json, so each such path also gets a derived numeric copy. There
  are two today:
  - `usermycashbacks.metadata.firstTimeBonusAmount`, a money leaf in a
    subdocument, copied to `metadata__firstTimeBonusAmount`;
  - `rewardlists.data.*.reward`, a Mixed money leaf. `data` is an array
    (`RewardData[]`; the runtime schema types its elements Mixed), so its
    child table `rewardlists__data` stays keyed by
    `(parent_id, ordinal)`; there is no map key. Each row keeps the value in
    `reward_ejson`, with a `reward numeric` beside it.

  The decision: the fidelity column (`metadata_ejson`, `reward_ejson`) stays
  authoritative until the owning wave's flip, and the numeric is derived
  from it. toMongo, I2 and the reverse mirror read only the fidelity column,
  so a PG-native writer must write both through the `packages/data-model`
  encoder (§4.2) until then; the flip makes the approved minor-unit column
  authoritative (S4). The codec writes the copy from a number only: the
  shortest round-trip decimal of a Double (`0` for -0, whose sign the
  fidelity column keeps; `NaN` and the infinities as text), an integer's
  text, or a Decimal128's text. Anything else leaves it NULL. The column is
  `numeric` without a typmod, so nothing is rounded. A Double that is not
  exact at its scale is registered in `sync.money_conversion_anomalies`:
  `firstTimeBonusAmount` at its fixed scale 2, under its contract path; a
  reward at the scale of the `currency` beside it (a missing one read as
  THB), under its own path (`data.<n>.reward`). The D3 verify's I3 compares
  each copy per value (`value`, `not-canonical`, `not-in-numeric`) and claims
  its register rows. It leaves copies out of the sums, because I2 already
  compares the authoritative value exactly. The reverse capture diffs every
  child-table column and the reverse reader reads each table's columns from
  the catalog, so `rewardlists__data.reward` is covered (#3016 V3, #3230). A
  Mixed money field at the top level or below a subdocument would still be
  `[money-mixed]`, and a money leaf in a nested array `[money-subdocument]`;
  no committed contract has either.
- **Split tables** (`users`, whose money group flips at W7, and `offers`, whose
  `extra_point` does) are recorded in `domains.json` `splits`. Each group owns
  `_null_present_<group>`, `_row_hash_<group>` and `_src_ts_<group>` beside the
  combined `_null_present`, `_row_hash` and `_src_ts` (the encoder still writes
  those until the per-group bind). `_extra_*` stays unsplit until W7.
- **Codec columns (#3026).** The D2 codec (`packages/data-model` `toPg`)
  writes three kinds of cell besides the typed columns, and each has a draft
  column. `_extra_bson bytea` is on every table, child tables included: the
  verbatim-bytes envelope for key order, irregular extras and an `_id` the
  typed columns cannot carry. `<c>_neg_zero boolean` follows each column whose
  text can be a Double `-0` (decision 12): a money double's `numeric` column,
  every tagged column, and a tagged money string's `<f>_text`. A
  `double precision` column keeps `-0` itself, and the codec keeps a
  Decimal128 `-0` in `_extra_bson`. `<c>__subtype smallint` follows each
  `bytea` column. The names are the codec's own, so the codec and the draft
  cannot disagree. `_extra_bson` is reserved like the other metadata names,
  and a later Mongo field named like a codec column is suffixed. A codec name
  that is already taken, or over 63 bytes, fails generation with
  `CODEC_COLUMN_UNAVAILABLE`. The layout lists only the Mongo paths' own
  columns, and `ROW_COLUMNS_NOT_IN_DDL` stays empty. The D3 loader creates
  these columns from the draft and adds none of its own. `_extra_bson` is a
  fidelity column, like `_extra_ejson`, `_extra` and `<f>_ejson`: app and
  reporting roles never get it (plan §4, Grants). The draft emits no table or
  column grants yet, so the D1-final grants must leave all of them out.
- **Text primary keys** (string and multi-typed `_id`) get a `[key-width]` line:
  Postgres rejects btree entries over 2704 bytes and Mongo does not.
- **Non-money subdocument arrays stay `jsonb`** (`[subdocument-array]`); child
  tables wait for D0 to show their shape. Money arrays get a child table with
  every scalar leaf.
- **Array-path indexes:** a single-key non-unique index becomes
  `USING gin (... jsonb_path_ops)`; anything else is `[multikey]`.
- **Nested keys (#3026).** A key field `a.b` under a subdocument or Mixed
  field `a` is an expression on its derived jsonb, `("a" -> 'b')`, as plan §4
  maps Mixed-path indexes. The jsonb is wide, so each such index adds a
  `[key-width]` line. A unique keys the field on
  `mongo_key("a_ejson", "a_state", 'b', <folded>)`, the class key's path
  overload: it walks the census's dotted path through `<f>_ejson` (a
  subdocument is entered by name, and a scalar, null or missing step keys as
  null) and fails closed with `MK002` on an array on the way, which Mongo
  keys element by element. A root or step the contract declares as an array
  stays `[multikey]`. A positional or empty segment, a root that is not a
  subdocument or Mixed field, and a sparse index over a nested key stay
  `[nested-key]`; a nested key under a case-insensitive collation stays
  `[collation]`. Today this maps four indexes:
  - `admin_activity_events` `metadata.subject_ids_1_occurred_at_-1`. In code
    `subject_ids` is an array of at most 100 ids (`MAX_SUBJECT_IDS`), so its
    `[key-width]` line is a real census check. The expression keys the whole
    array: it serves a lookup by the whole value, not Mongo's match on one
    element, which a GIN index on the same expression would serve once the
    W4 queries are ported.
  - `quest_conversion_transitions` `idx_quest_conversion_transition_purchase_at`
    on `current.datetime_conversion`.
  - The code-declared uniques over `asset.object_key` in `quest_media_cleanup`
    and `policy_media_cleanup`. They now reach `[unique-not-live]`. The loader
    builds the first as if live on the path key; the second's partial filter
    on `asset.object_key` is still `nested-filter`, so it stays SKIPPED.
- **Text index (#3026).** A text index on single-typed string fields is
  `USING gin (<col> gin_trgm_ops)` (plan §4: text index to `pg_trgm`), and
  `emitContract` lists `pg_trgm` in `extensions`. No code path queries with
  `$text`, so trigram matching (`LIKE`, `ILIKE`, similarity) replaces it, not
  Mongo's stemmed full-text search. A text index with other keys, on a field
  that is not a single-typed string, or unique stays `[text-index]`. Today:
  `involve_shops.shopName_text`. See [Extensions](#extensions-d1-exit-3026).
- **`$type` on a Mixed path (#3026)** is read from the derived jsonb, whose
  text is canonical EJSON: a JSON type for `string` and `bool`, else the one
  `$`-prefixed wrapper name (`$oid`, `$date`, `$numberInt`, `$numberLong`,
  `$numberDouble`, `$numberDecimal`; `number` is any of the four), since any
  other `$`-prefixed name sends a value to bytes. As in Mongo, an array
  holding an element of the type matches too, through a strict jsonpath over
  its elements (a nested array's elements do not). A value the codec kept in
  bytes (`<f>_state` set, the jsonb NULL) cannot be read, so it is selected:
  a unique keyed on `mongo_key()` then fails closed on it (`MK001`) instead
  of leaving out a value Mongo indexes, and a non-unique index only holds one
  more row. `null`, `object`, `array` and the other aliases stay
  `type-on-mixed`. This maps `gogopass_billing_events`
  `gogopass_billing_user_events` in the draft, and the loader now builds the
  code-declared `uniq_gogopass_permit_user` and
  `uniq_withdraw_method_user_account_no` as if live.
  `test/mongo-key.pglite.spec.ts` checks the nested-key and `$type` cases
  against the census evaluator on one fixture set.
- **Collation:** only strength 2 without `caseLevel` folds to `lower()`; other
  collations are deferred (`[collation]`).
- **Domains** come from the approved program's waves (W1 `app_config` to W7
  `money_core`; `money_core` rather than `money` to avoid the Postgres `money`
  type). The mappings and their code evidence are in
  [Domain mappings](#domain-mappings-3026) below.

## Domain mappings (#3026)

`domains.json` decides each table's schema, and so the wave it flips in. The
34 mappings the draft marked as guesses (`_guesses`) were checked against the
code, the approved program's wave table and §5 rules, and
[tx-sites.md](./tx-sites.md). Three rules decide a mapping, in this order:

1. A transaction cluster never splits: the tables one Mongo transaction
   writes flip in one wave, unless tx-sites.md records how the coupling is
   broken (the audit outbox per store for `admin_activity_events`, the field
   groups of `users`).
2. One writer per table or field group: a table flips when the module that
   writes it at run time flips. A one-off seed or a read does not decide it.
3. Between schemas that flip together, the approved program's wave table
   decides, and it wins over a label in tx-sites.md. `rewards` (W6, in
   shadow) flips with `money_core`: the W7 row flips "plus W6".

`_guesses` is now empty. A mapping that has not been reviewed yet goes there.

**Changed.** Five tables move schema, and three `users` fields join the
`money_core` group:

| Mapping               | Was → now               | Tables                                            | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------- | ----------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin/credit-scores` | `money_core` → identity | `creditscoreaudits`, `creditscoreconfigs`         | Their only writer, `CreditScoresService` (admin and the customer rating module), also writes `users.credit_score` and `credit_tier`, which are identity-group fields. No money flow reads the score; withdraw only shows it in the admin user summary.                                                                                                                                                                                                                                                                        |
| `admin/scope`         | identity → `app_config` | `admin_regions`                                   | The only run-time writer is `CountriesService.create` (W1 countries), which adds a new ISO2 to the SEA region. `AdminScopeService` only seeds the default region with `$setOnInsert` and reads regions for the admin geo scope. Rule 2 flips it with countries in W1. The W4 row's `admin_*` would flip it at another time, so rule 3 does not apply.                                                                                                                                                                         |
| `flash-sale`          | catalog → `app_config`  | `flash_sale_campaigns`, `flash_sale_market_locks` | tx-sites site 45 is market-config / W1, like the floating widget (site 46). The admin pages sit under banner management. Its coupon and offer checks run before the transaction and outside it (tx-sites couplings), so no cluster crosses to W5.                                                                                                                                                                                                                                                                             |
| `splits.users`        | + 3 fields              | `users`                                           | `quest_task_award_lock_seq` is the quest award lock on the users money-lock row (site 12, W7). `referred_by` decides who earns the referral bonus; the referral claim settle and the attribution repair (site 49) write it, as well as registration. `referral_window_days` is stamped at registration from `referralprogrammes` (`money_core`) and read only inside the quest award transaction (site 12), where it decides the referral award: an identity-to-money field like `verified_phone_e164` (approved program §5). |

**Confirmed unchanged:**

| Mapping                                                                                                                                                         | Schema (wave)     | Evidence                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin/activity` (`admin_activity_events`)                                                                                                                      | identity (W4)     | The admin audit log; the W4 row lists `admin_*`. It is appended inside transactions of several waves, so tx-sites recommends an audit outbox per store relayed to this one table; that does not change its schema.                                                                                   |
| `admin/notifications` (`admin_notification_reads`)                                                                                                              | identity (W4)     | Per-admin read markers, written only by `AdminNotificationService`.                                                                                                                                                                                                                                  |
| `admin/subscriptions` (`subscriptionplans`, `subscriptions`)                                                                                                    | identity (W4)     | Only the admin `SubscriptionsService` reads or writes them; W4 carries customer billing and memberships.                                                                                                                                                                                             |
| `admin/brand-grouping` (`brand_groupings`)                                                                                                                      | catalog (W5)      | Written by `BrandGroupingService` and read by `BrandService` (W5 brand).                                                                                                                                                                                                                             |
| `admin/shop-links` (`shop_links`)                                                                                                                               | catalog (W5)      | tx-sites site 52 (the Xtra import) is catalog / W5.                                                                                                                                                                                                                                                  |
| `coupons`, `coupon_activities`                                                                                                                                  | catalog (W5)      | The offer module's merchant coupons (W5, "the offer remainder"). The W7 row's coupons are the withdraw-fee coupons, already in `money_core` (`withdraw_fee_coupons`).                                                                                                                                |
| `environment_sentinels`                                                                                                                                         | catalog (W5)      | Raw-only; read and written by the Involve affiliate-mint reconciliation and its repair script.                                                                                                                                                                                                       |
| `missionorders`, `missingorders`                                                                                                                                | catalog (W5)      | Missing-order claims, submitted through the offer module and traced against `offers`, `deeplinks` and `tracking_taps`. `missingorders` is the legacy shape the missing-orders migration folds into `missionorders`.                                                                                  |
| `tracking-tap` (`tracking_taps`)                                                                                                                                | catalog (W5)      | Affiliate click taps written by the tracking-tap module and read by the missing-order partner tracer.                                                                                                                                                                                                |
| `all_brand_banners`, `specific_page_banners`                                                                                                                    | `app_config` (W1) | Written by `AdminBannerService` (admin config ops); the W1 row lists `banners`.                                                                                                                                                                                                                      |
| `landingrailconfigs`                                                                                                                                            | `app_config` (W1) | Written by `AdminMerchandisingService`, which also writes `topbrandconfigs` (W1).                                                                                                                                                                                                                    |
| `floating-widget` (`floating_widget_sets`)                                                                                                                      | `app_config` (W1) | tx-sites site 46 is market-config / W1.                                                                                                                                                                                                                                                              |
| `channel-usage` (`channel_usage_snapshots`)                                                                                                                     | engagement (W3)   | LINE OA usage snapshots written by the channel-usage cron; W3 carries notifications.                                                                                                                                                                                                                 |
| `spend` (`spend_bank_connections`, `spend_categories`, `spend_import_jobs`, `spend_txs`, `spend_wallets`)                                                       | spend (W3)        | The W3 row lists spend and `spend_*`.                                                                                                                                                                                                                                                                |
| `daily-checkin` (`daily_checkins`)                                                                                                                              | `rewards` (W6)    | tx-sites site 7: the claim writes `daily_checkins`, `points` (`rewards`) and, on Day 7, `withdraw_fee_coupons` (`money_core`) in one transaction. `rewards` flips with W7, so the cluster stays whole, and `daily_checkins` sits with `points` and `rewarded_ad_permits` as the couplings note asks. |
| `commerce_carts`, `commerce_inventory_reservations`, `commerce_orders`, `commerce_payment_attempts`                                                             | `money_core` (W7) | The W7 row lists commerce/Stripe.                                                                                                                                                                                                                                                                    |
| `referralclaims`, `referralcodeentries`, `referralfunneldays`, `referrallinkopens`, `referralpayouts`, `referralprogrammes`, `referralshares`, `referralvisits` | `money_core` (W7) | The W7 row lists referrals: `referralpayouts` is the payout ledger, `referralprogrammes` the payout terms (site 48), and the claim settle writes `users.referred_by`. tx-sites labels sites 48 and 49 "referral / W6"; W6 flips with W7, and rule 3 applies.                                         |
| `splits.users`, the 11 listed before                                                                                                                            | `money_core` (W7) | `address`, `email_mcb` and `verified_phone_e164` are named by approved program §5. The `mycashback_*` fields are written by the claim verify and money operations (sites 2 and 50), `wallet_frozen*` by the wallet freeze, and `withdraw_lock_seq` is the per-user money lock (site 15).             |

**Added (code, #3332 / #3368, 2026-10-07).** Not a domain-mapping change:
`conversions` was already `money_core` (W7). New collection and pending state
the D0 census (#3029) and D1 draft must carry:

| Mapping | Schema (wave) | Evidence |
| --- | --- | --- |
| `fx` (`fx_rate_snapshots`) | `money_core` (W7) | Last-good FX rates. `domains.json` module `fx` → `money_core`. Writer is `FxRateStoreService` (`apps/api/src/fx/`). Contract v2 (#3368): optional `period` (BOT published day); `source` required. Flips with money_core because ingest pricing writes `conversions.ingest_fx_pending` on the same money path. |
| `conversions.ingest_fx_pending` | `money_core` (W7) | Boolean pending state on `conversions` (orders not yet USD-priced). Not a new collection. Code contract path on `conversions.json`; draft column `money_core.conversions.ingest_fx_pending`. |

**Effect on the role diffs.** None for either gate:

- G3 (`roles/roles.sql`, `npm run roles:diff`): the manifest grants USAGE on
  the eight `domains.json` schemas to `domain_usage`, USAGE on `raw` and
  `sync` to `bridge_rw`, and `bridge_rw`'s table and column grants (codec
  columns included) from `packages/db/src/roles/bridge-rw-grants.ts`. App
  and reporting roles still have no table privilege. A missing
  `pg_catalog` privilege is deferred, not FAIL. `provider_only_roles`
  in `provider-roles.json` stays empty until a ledgered G3 snapshot names
  PlanetScale-only roles. `test/roles-manifest.spec.ts` and
  `test/role-diff.spec.ts` pass.
- G6 (the Mongo roles, `docs/migration/g6-plan.lock.json`, #3015): the plan
  is built from the code contracts' collection names and the ops-run
  manifests. `domains.json` is not an input. #3332 already regenerated the
  lock for `fx_rate_snapshots`.

When the users split reaches the bridge, the three added fields belong to the
`money_core` group, so they stay Mongo-owned until W7 with the rest of that
group, and the bridge's per-group
column grants (`apps/sync-bridge/src/flip/grants.ts`) follow that ownership.

## Write rules, money tables and the §4.1 deferral list (#3026)

`generate:ddl` writes three more files, and `--check` covers them. Apply the
schema files first, then `sync.sql`, then `write-rules.sql`. The index-parity
check and catalog lints that run over the applied draft, with their waiver
policy and the #3033 baseline procedure, are in
[d1-index-parity.md](./d1-index-parity.md).

- **Partial filters.** `{'<f>.0': {$exists: true}}` becomes
  `"<f>_state" = 'value'` only when `f` is an array-only column (declared
  `array`, nothing else); any other `.0` form or dotted path is
  `nested-filter`. A `$type` beside a comparison narrows the literal check on a
  tagged column, so `{$type: 'string', $gt: ''}` on a multi-typed path is
  `__t IN (2) AND col > ''`. It never narrows the value column's storage: a
  tagged column is numeric only when every type it holds is numeric, and text
  otherwise (a money string's `<f>_text` included), so a number or boolean
  literal on a text-backed column stays `filter-type-mismatch` whatever the
  `$type`. `$ne` stays unsupported: its one use is
  `mycashbackclaimotps.uniq_live_mycashback_claim_contact`, and `$ne` is not
  among the operators MongoDB documents for partial indexes, so whether that
  index exists live is a #3033 question (not verified here).
  `test/partial-filter.spec.ts` runs every committed filter (63) through the
  emitter's column resolution, not through `emitIndex`, whose earlier
  `[unique-not-live]` and `[multikey]` returns hide translation: 59 translate,
  and the 4 that do not are pinned (1 `$ne`, 3 nested paths), as are the
  operators and path shapes in use. `$type` on a Mixed path translates since
  #3026 (above).
- **Column layout.** `emitContract` returns `layout`: for every declared path,
  parent or child table, its table, Mongo path, `_null_present` name (the last
  segment; `*` for a scalar array element), presence-bearing column, kind,
  `__t` tag, `<f>_state`, fidelity column and every physical column. It holds
  names only.
- **Presence trigger (§4.2, allowed by §4.1).** Every table, child tables
  included, gets a BEFORE INSERT OR UPDATE trigger, named
  `<table>__presence` through the emitter's allocator (63 bytes at most), that
  removes a field's Mongo name from `_null_present` once its column holds a
  value: the value column, or `<f>_text` for a money string. A suffixed column
  (`userid__2`) clears its own Mongo name (`userid`). Fields whose presence is
  in `<f>_state` (Mixed, objects, arrays) are not listed, and `_id` never is.
  The 13 raw-only tables have no declared field yet, so their trigger is a
  no-op until live contracts add paths; every table carries one so the rule
  has no gaps. It is emitted in `EmitResult.triggers`, after the table's SQL.
- **Append-only (`write-rules.sql`)** replaces the `terms_decisions` and
  `pdpa-consent` pre-hooks: BEFORE UPDATE OR DELETE raises SQLSTATE 42501.
  An exemption is holding, at run time, the privileges of a role that exists
  (`pg_roles` plus `pg_has_role(current_user, …, 'USAGE')`): the role itself
  after `SET ROLE`, or a member that inherits from it. A missing role exempts
  no one, and neither does an ADMIN OPTION-only grant, which PostgreSQL 16 and
  later give a CREATEROLE role for every role it creates. Defaults: `bridge_rw`
  is exempt; holders of `erasure_orchestrator` may DELETE a `pdpa-consent` row
  whose `method` is `ACCOUNT_LINK` (#2292), and nothing else. A row trigger
  cannot see the Mongo hook's `userId`-scoped filter or its
  `allowAccountLinkPurge` option; the role is the gate. Every generated
  function, the presence triggers' included, pins `search_path` to
  `pg_catalog`, so a caller cannot shadow `pg_roles` on its own path to fake
  an exemption, or `array_remove` to run its own code as the bridge. REVOKE
  UPDATE, DELETE is emitted only for role names passed in, so the draft has
  none until the roles are named. The Mongoose timestamps plugin's
  `updatedAt`-only `$set` is an open question, so the pdpa UPDATE allow-list
  is a parameter that defaults to empty.
- **Immutable props.** `immutablePropTrigger(columns, mode)` takes a required
  `'reject'` (raise) or `'preserve'` (keep OLD, as Mongoose silently does)
  mode and exempts holders of `bridge_rw`. Until the mode is decided nothing is
  emitted; the 325 immutable props are recipes in the deferral list.
- **`identity.mycashback_link_owner`** is plan §4's table, with the plan's
  ObjectId-reference hex CHECK on `user_id` too. It is appended to
  `identity.sql` only when `users` resolves to `identity` and declares
  `mycashback_linked_ids`, and it is registered against relation conflicts.
- **`sync.money_conversion_anomalies`** (`sync.sql`): `collection`, `_id`
  (`text COLLATE "C"`, no hex check, because an `_id` may hold several types),
  `path`, `f8_bits` (the IEEE 754 bit pattern as a signed bigint),
  `shortest_decimal` (text, so `-0` and `NaN` survive), `proposed_minor
numeric(78,0)` and `residue_class` in `packages/money/src/scale.ts`'s three
  classes (NULL for NaN and the infinities), keyed on `(collection, _id,
path)`. A spec fails if the classes drift from `scale.ts`. `sync` stays a
  reserved schema name in `domains.json`.
- **`money_core.usermycashbacks__balance`** is the plan's
  `money.usermycashback_balances`, already emitted as a child table; it keeps
  the emitter's `<table>__<field>` name and the `money_core` schema.
- **`deferral-list.json`** is the §4.1 list: `schemas -> table -> recipe ->
entries`, one entry per `[constraint]` and `[unique-not-live]` line in
  `deferred-constraints.md` (2558 today), smaller than that file and
  value-free. A string entry is a column named like its Mongo path; an object
  names the path, and `location: "fidelity"` means the value lives in a json or
  jsonb column (612 entries), so the recipe applies once #3026 gives the path
  a typed column. `location: "state"` marks an array kept in a child table,
  whose column is the parent's `<f>_state`: a missing array is `'missing'`
  there, never NULL, so the recipe's `state_steps` apply instead (one entry
  today, `legacyrewardmanifests.recipients`), and a kind with no state recipe
  fails closed. Recipes: `required` (CHECK NOT VALID, VALIDATE, SET NOT NULL,
  DROP, only when the census and every owning writer guarantee presence; on
  `<f>_state` the CHECK is `IN ('empty', 'value')` and stays, because
  Mongoose's `required` accepts an empty array); `enum`, `min`, `max`, `match` (CHECK NOT VALID, then VALIDATE,
  values from code at the flip); `ref` (FK NOT VALID, VALIDATE only with 0
  orphans, never CASCADE or SET NULL; the target is the table whose contract
  declares `<Model>Schema`, else null, as for `Publisher`); `default-null` (the
  encoder writes it, no DEFAULT); `immutable` (the trigger above, mode
  pending); `ttl`; and `unique-not-live` (enforce once live-confirmed).
  `test/deferral-list.spec.ts` maps every line to exactly one entry.

## Extensions (D1 exit, #3026)

Plan §4's D1 exit asks for the extensions the schema uses and their
availability on the PlanetScale fallback.

| Extension | Used by                                                                         | Availability                                                                                                   | Created by                                                                                                                                 |
| --------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `pg_trgm` | The text index `catalog.involve_shops__shopName_text` (`gin_trgm_ops`, above). | PlanetScale docs list `pg_trgm` 1.6 on Postgres 18.6 (`CREATE EXTENSION`, no restart; read 2026-10-06). Vanilla `postgres:18.6` CI creates it (`pg18-proof.yml`). Cluster create on `gogocash-prod` is UNVERIFIED until G3 / S7 ([Amendment A1](./approved-program.md#amendment-a1), Extensions row; [A1.11](./approved-program.md#amendment-a111)). | `ddl/draft/catalog.sql`, before its tables, and the D3 loader before any DDL (`TargetPlan.extensions`, [d3-runbook](./d3-runbook.md) step 2). |

Nothing else is used. The class-key functions and the presence and
write-rule triggers are PL/pgSQL, which every PostgreSQL ships.
PlanetScale always installs `pg_strict` (A1); the draft does not rely on it,
and the migration scripts clear tables with TRUNCATE or an explicit WHERE
either way. A restore or a new branch does not carry extensions, so
`CREATE EXTENSION IF NOT EXISTS` runs first on every target: the generator
writes it into the schema file whose tables need it, and `emitContract`
returns the list in `extensions`, from which the loader plans it. CI applies
the draft on PGlite 0.3.16, which ships `pg_trgm` 1.6 as a contrib
extension. UNVERIFIED: whether `etl_loader` may create it on a rehearsal
branch. On stock PostgreSQL 13 and later `pg_trgm` is a trusted extension,
so CREATE on the database is enough; the PlanetScale role behaviour is
spike S7.

## Code-vs-live index diff (after #3033)

`npm run diff:index-baseline -w gogocash-api` compares every index the code
declares with the live baseline that #3033 exports
(`export-mongo-index-baseline --json --no-multikey-probe`, baselineVersion 2).
It reads the baseline file and this repository's source, and never connects to
a database.

The code side has four sources, each tagged in the report:

- `schema`: the committed contracts' indexes, with `autoIndex_effective`.
  Run `npm run generate:data-contracts -w gogocash-api -- --check` first so
  they match the code.
- `migration-const`: the exported index tables of `*-index.migration.ts`,
  `*-index.contract.ts` and `*.indexes.ts`, `HOT_QUERY_INDEXES` among them. A
  single constant such as `TELEGRAM_ID_INDEX` lists the options it leaves to
  its `createIndex` call in `unstated`; those are not compared.
- `create-index-call`: literal `createIndex(key, options)` calls whose
  receiver resolves to `.collection(<literal or const>)`.
- Unresolved `createIndex` calls (a parameter, a loop variable, a model's
  `.collection`) and `Model.createIndexes()` calls are listed, never guessed.

Run it once the preview baseline JSON exists. Use absolute paths, because npm
runs workspace scripts from `apps/api`:

```bash
npm run diff:index-baseline -w gogocash-api -- \
  --baseline /absolute/path/preview-index-baseline.json \
  --out /absolute/path/evidence/index-diff.json
```

It writes `index-diff.json` (every row) and `index-diff.md` (class counts and
the rows to review) and prints the markdown. Keep both with the #3033 evidence,
outside the repository, and never commit them; only waivers are committed, in
#3026. The CLI refuses an `--out` inside the repository (symlinks resolved), a
baselineVersion other than 2, and an `--out` equal to the baseline. The report
keeps index definitions only: the baseline's target, document counts, multikey
probe and index metadata are dropped when it is parsed.

| Class                   | Meaning                                                                                                                                                                                                                                                                |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `match`                 | Every code source with this name agrees with live, and a schema declares it.                                                                                                                                                                                           |
| `migration-owned`       | The same, but only migration tables or `createIndex` calls declare it.                                                                                                                                                                                                 |
| `definition-mismatch`   | A code source with this name disagrees with live (`differences` names the fields). A renamed live index whose options also differ is reported here with `name` among the differences.                                                                                  |
| `name-mismatch`         | The same definition under another name: a live index no declaration names, or a declaration an identical live index already satisfies (noted `satisfied-by:<live name>`; the migration runners treat that as created).                                                 |
| `live-undeclared`       | No code source has this name or definition.                                                                                                                                                                                                                            |
| `declared-absent-auto`  | Absent live, declared on an auto-indexed schema: the next boot builds it.                                                                                                                                                                                              |
| `declared-absent-inert` | Absent live, and no `autoIndex: true` schema declares it: only an `autoIndex: false` schema, a migration or a call site does. A call site may still run at boot (noted `may-build-at-boot`), and a `Model.createIndexes()` call listed in the report may build it too. |

Numeric partial-filter constants are compared by value, because the baseline's
relaxed EJSON drops the Int32/Long/Double distinction; each such row carries
`numeric-constants-type-insensitive` and the report counts them. A code
collation is compared on the fields the code sets, and a text index on its
fields. `apps/api/src/migration-contracts/index-diff.spec.ts` pins the classes
on a synthetic baseline (`fixtures/baseline-v2.synthetic.json`) modelled on
`docs/mongo-index-baseline.md`.
