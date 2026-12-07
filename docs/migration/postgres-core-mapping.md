# The money core on Postgres: fields, columns and unique keys

The first schema migration of the money core (#6409, Neon S2.2). It maps
every field of the money collections to its Postgres table and column, and
lists every unique key the money code relies on, each with its source. The
tables are built by three hand-written files in
`apps/api/src/data-access/postgres/migrations/`:

- `0005_core_users.sql`: `users` and `user_mycashback_links` (the members);
- `0006_core_conversions.sql`: `conversions`;
- `0007_core_withdraws_and_balances.sql`: `withdraws`, `wallet_adjustments`
  (the balance lines), `payout_records`, `withdraw_methods`,
  `scheduled_rewards`, `reward_key_refusals`, `reward_key_releases`,
  `withdraw_fee_coupons`, `withdraw_fee_coupon_redemptions` and
  `gogopass_benefit_redemptions`.

No balance is stored: a member's balance is built from `conversions`,
`wallet_adjustments` and `withdraws`. Nothing here moves a row or changes a
service: the adapters that read and write these tables come with their
modules' Stage 2 tickets (the money core last, S2.13, #6420), and the copy
of production rows is Stage 3.

This page is checked by tests, so it cannot drift from the code:

- `postgres-core-mapping.spec.ts` reads the Mongoose schemas: every stored
  path of each collection below has exactly one row here.
- `schema-drift.postgres.spec.ts` builds the schema from every migration on
  an empty PostgreSQL 19: every column of these tables has a row, each row's
  type and null rule are what was built, and the unique-key list below is
  exactly the unique indexes built.
- `core-money-unique-keys.postgres.spec.ts` refuses a second row under each
  key, and keeps the rows each key must leave alone.

## The rules

- **Types.** A Mongoose String is `text`, a Date is `timestamp with time
  zone`, a Boolean is `boolean`, an array of strings or ids is `text[]`, and
  a Mixed (free-form) value is `jsonb`. A Number that is an amount, a fee, a
  cap, a rate, a percent or a score is `exact_decimal`. A Number that is an
  id is `bigint`; a count or a small bounded number is `integer`. Both refuse
  a fraction, which no writer produces: stricter than a Mongoose Number in
  that one way.
- **Exact amounts (D11).** `exact_decimal` is a domain over `numeric` with
  no precision or scale, so it keeps every digit and the scale the value was
  written with, and its CHECK refuses NaN and both infinities
  (docs/migration/money-rule.md, rule 1). No column of these tables is
  `real`, `double precision`, `money` or a `numeric` with a scale.
  `money-vectors.postgres.spec.ts` writes every vector of
  `packages/contracts/src/money-vectors.json` into every `exact_decimal`
  column through Prisma and reads it back as the same text. Read an amount
  as `::text`: Prisma's `Decimal` drops the scale.
- **Ids.** `_id` and every ObjectId field hold the 24 character lowercase hex
  form, checked by a CHECK. A Mixed id path (`audit/mixed-object-id-paths.ts`)
  can hold a string in MongoDB, where an ObjectId and the same 24 characters
  as a string are two values. Here they are one. This is stricter than
  MongoDB on purpose: a unique key per member then holds however the id was
  written. The money code already treats both forms as one member (for
  example `$in: [id, id.toHexString()]`).
- **Null.** `required: true` is NOT NULL. Every other column is nullable and
  has no default: null is a field that is not stored. A Mongoose default
  (each is in the Note column) stays the API's, which writes every value.
- **Validators.** The other Mongoose validators (enum, min, max, match,
  maxlength, trim, the case setters, the refusal of an empty required
  String) run in the API before a write, on either store, and are not
  repeated in the tables.
- **Unique keys.** Each keeps its MongoDB name, so the list below can be
  read against the production index list (#6348) name by name. A MongoDB
  unique index stores a missing field as null and finds two nulls equal, so
  every key here is `NULLS NOT DISTINCT`, and its `WHERE` is the partial
  filter (for a sparse index: the field is present). `{ $type: 'string',
  $gt: '' }` is `> ''`; `{ $type: 'string' }` or `{ $type: 'number' }` alone
  is `IS NOT NULL`. Key columns are `COLLATE "C"`, the byte order in which
  MongoDB compares strings. The one case-insensitive key is on
  `lower(tx_hash)`, the house rule for a collation
  (`docs/migration/mongo-feature-rules.md`).
- **Sub-documents and arrays.** The two optional sub-documents of
  `walletadjustments` are flattened into prefixed columns, each all set or
  all null (a CHECK). `users.mycashback_linked_ids` is a table of its own,
  `user_mycashback_links`, so that its unique key can hold per element.
- **Not stored.** `__v`, the Mongoose version key, as in
  `0003_points.sql`.

## Not in this ticket

- `usermycashbacks`, the legacy MyCashBack accounts (1,410,613 rows), whose
  `balance[]` the withdraw path reads. It is the `user` module's, so its
  table comes with the member identity adapter (#6414). It has no unique key
  on production: the schema's `unique: true` on `buyerId` was never built
  (`buyerId_1` is not unique, #6348).
- `points`, already built by `0003_points.sql` (#6602). Its `point` column
  is `double precision`, an open decision of the founder and the layer owner
  (#6558).
- Every other collection, and every index that is not unique: each comes
  with its module's adapter, where each query gets its index decision.

## Unique keys

Each row is one MongoDB index and the Postgres index of the same name.
"On production" is the index list of 15 Nov 2026 (#6348,
`docs/migration/stage-0-evidence.md`). "Repeats counted" is whether #6348
counted repeated values under the key (it counted the 11 keys of
`conversions` and `withdraws`, under each key's own filter and collation,
and found none). Every Postgres key is `NULLS NOT DISTINCT`.

| MongoDB index | Collection | MongoDB key and options | On production | Postgres table | Postgres key | Repeats counted |
| --- | --- | --- | --- | --- | --- | --- |
| `id_firebase_1` | `users` | `{ id_firebase: 1 }`, unique: the schema's `unique: true` | no | `users` | `(id_firebase)` | no |
| `email_1` | `users` | `{ email: 1 }`, unique, sparse; not declared | yes | `users` | `(email) WHERE email IS NOT NULL` | no |
| `mobile_1` | `users` | `{ mobile: 1 }`, unique, sparse; not declared | yes | `users` | `(mobile) WHERE mobile IS NOT NULL` | no |
| `phone_1` | `users` | `{ phone: 1 }`, unique, sparse; not declared, no prop | yes | `users` | `(phone) WHERE phone IS NOT NULL` | no |
| `wallet_address_1` | `users` | `{ wallet_address: 1 }`, unique, sparse; not declared, no prop | yes | `users` | `(wallet_address) WHERE wallet_address IS NOT NULL` | no |
| `uniq_user_verified_phone_e164` | `users` | `{ verified_phone_e164: 1 }`, unique, sparse | yes | `users` | `(verified_phone_e164) WHERE verified_phone_e164 IS NOT NULL` | no |
| `uniq_user_id_telegram` | `users` | `{ id_telegram: 1 }`, unique, partial `{ id_telegram: { $type: 'string', $gt: '' } }` | yes | `users` | `(id_telegram) WHERE id_telegram > ''` | no |
| `uniq_user_id_line` | `users` | `{ id_line: 1 }`, unique, partial, string `> ''` | yes | `users` | `(id_line) WHERE id_line > ''` | no |
| `uniq_user_id_google` | `users` | `{ id_google: 1 }`, unique, partial, string `> ''` | yes | `users` | `(id_google) WHERE id_google > ''` | no |
| `uniq_user_id_facebook` | `users` | `{ id_facebook: 1 }`, unique, partial, string `> ''` | yes | `users` | `(id_facebook) WHERE id_facebook > ''` | no |
| `uniq_user_id_password` | `users` | `{ id_password: 1 }`, unique, partial, string `> ''` | yes | `users` | `(id_password) WHERE id_password > ''` | no |
| `uniq_user_referral_code` | `users` | `{ referral_code: 1 }`, unique, partial, string `> ''` | yes | `users` | `(referral_code) WHERE referral_code > ''` | no |
| `uniq_user_revenuecat_app_user_id` | `users` | `{ revenuecat_app_user_id: 1 }`, unique, partial, string `> ''`; built by `gogopass-index.contract.ts` | yes | `users` | `(revenuecat_app_user_id) WHERE revenuecat_app_user_id > ''` | no |
| `uniq_user_mycashback_linked_id` | `users` | `{ mycashback_linked_ids: 1 }` (multikey), unique, partial `{ 'mycashback_linked_ids.0': { $exists: true } }` | yes | `user_mycashback_links` | `(mycashback_id)`: one row per element; a member with no link has no row | no |
| `conversion_id_1` | `conversions` | `{ conversion_id: 1 }`, unique; the schema declares `index: true` only | yes | `conversions` | `(conversion_id)` | yes: 0 |
| `uniq_conversion_provider_identity` | `conversions` | `{ source: 1, provider_account: 1, provider_conversion_id: 1 }`, unique, partial `{ provider_account: { $type: 'string' }, provider_conversion_id: { $type: 'string' } }` | no: declared only | `conversions` | `(source, provider_account, provider_conversion_id) WHERE provider_account IS NOT NULL AND provider_conversion_id IS NOT NULL` | yes: 0 |
| `uniq_conversion_quest_payout_key` | `conversions` | `{ quest_payout_key: 1 }`, unique, partial, string `> ''` | no: declared only | `conversions` | `(quest_payout_key) WHERE quest_payout_key > ''` | yes: 0 |
| `uniq_referral_bonus_payout` | `conversions` | `{ referral_bonus_payout_key: 1 }`, unique, partial `{ referral_bonus_payout_key: { $type: 'string' } }` | yes | `conversions` | `(referral_bonus_payout_key) WHERE referral_bonus_payout_key IS NOT NULL` | yes: 0 |
| `uniq_conversion_reward_idempotency_key` | `conversions` | `{ reward_idempotency_key: 1 }`, unique, partial, string `> ''` | yes | `conversions` | `(reward_idempotency_key) WHERE reward_idempotency_key > ''` | yes: 0 |
| `uniq_active_withdraw_authorization_per_user` | `withdraws` | `{ user_id: 1 }`, unique, partial `{ authorization_slot_active: true }` | yes | `withdraws` | `(user_id) WHERE authorization_slot_active` | yes: 0 |
| `uniq_withdraw_authorization_request` | `withdraws` | `{ user_id: 1, authorization_request_hash: 1 }`, unique, partial, hash `$exists`, string `> ''` | yes | `withdraws` | `(user_id, authorization_request_hash) WHERE authorization_request_hash > ''` | yes: 0 |
| `uniq_withdraw_chain_broadcast_hash` | `withdraws` | `{ chain_record_chain_id: 1, chain_record_broadcast_hash: 1 }`, unique, partial: chain id `$exists` and `$type: 'number'`, hash `$exists` and string `> ''` | yes | `withdraws` | `(chain_record_chain_id, chain_record_broadcast_hash) WHERE chain_record_chain_id IS NOT NULL AND chain_record_broadcast_hash > ''` | yes: 0 |
| `uniq_withdraw_tx_hash_ci` | `withdraws` | `{ tx_hash: 1 }`, unique, collation `{ locale: 'en', strength: 2 }`, partial, `$exists` and string `> ''` | yes | `withdraws` | `(lower(tx_hash)) WHERE tx_hash > ''` | yes: 0 |
| `uniq_withdraw_user_idempotency_key` | `withdraws` | `{ user_id: 1, idempotency_key: 1 }`, unique, partial, `$exists` and string `> ''` | yes | `withdraws` | `(user_id, idempotency_key) WHERE idempotency_key > ''` | yes: 0 |
| `user_id_1_withdraw_mode_1_status_1` | `withdraws` | `{ user_id: 1, withdraw_mode: 1, status: 1 }`, unique, partial `{ withdraw_mode: 'manual', status: 'pending' }`; unnamed in the schema | yes | `withdraws` | `(user_id, withdraw_mode, status) WHERE withdraw_mode = 'manual' AND status = 'pending'` | yes: 0 |
| `uniq_wallet_adjustment_user_command` | `walletadjustments` | `{ user_id: 1, idempotency_key: 1 }`, unique, partial, `$exists` and string `> ''` | yes | `wallet_adjustments` | `(user_id, idempotency_key) WHERE idempotency_key > ''` | no |
| `uniq_payout_record_origin` | `payout_records` | `{ origin_collection: 1, origin_id: 1 }`, unique | no: the collection is not on production | `payout_records` | `(origin_collection, origin_id)` | no |
| `uniq_withdraw_method_user_account_no` | `withdrawmethods` | `{ user_id: 1, account_no: 1 }`, unique, partial `{ user_id: { $type: 'objectId' }, account_no: { $type: 'string', $gt: '' } }`; built by `migrate-withdraw-method-index.ts` | no: declared only | `withdraw_methods` | `(user_id, account_no) WHERE account_no > ''`: every `user_id` here is an ObjectId's hex | no |
| `uniq_scheduled_reward_user_key` | `scheduled_rewards` | `{ user_id: 1, idempotency_key: 1 }`, unique; built by the API before the first write | no: no document yet | `scheduled_rewards` | `(user_id, idempotency_key)` | no |
| `uniq_reward_key_refusal_key` | `reward_key_refusals` | `{ idempotency_key: 1 }`, unique; built by the API before the first write | no: no document yet | `reward_key_refusals` | `(idempotency_key)` | no |
| `uniq_reward_key_release_key` | `reward_key_releases` | `{ idempotency_key: 1 }`, unique; built by the API before the first write | no: no document yet | `reward_key_releases` | `(idempotency_key)` | no |
| `code_1` | `withdraw_fee_coupons` | `{ code: 1 }`, unique: the schema's `unique: true` | yes | `withdraw_fee_coupons` | `(code)` | no |
| `coupon_id_1_user_id_1_withdraw_id_1` | `withdraw_fee_coupon_redemptions` | `{ coupon_id: 1, user_id: 1, withdraw_id: 1 }`, unique; unnamed in the schema | yes | `withdraw_fee_coupon_redemptions` | `(coupon_id, user_id, withdraw_id)` | no |
| `uniq_gogopass_withdraw_benefit` | `gogopass_benefit_redemptions` | `{ withdraw_id: 1, benefit_key: 1 }`, unique | yes | `gogopass_benefit_redemptions` | `(withdraw_id, benefit_key)` | no |
| `uniq_gogopass_monthly_benefit_slot` | `gogopass_benefit_redemptions` | `{ user_id: 1, benefit_key: 1, period_start: 1, slot: 1 }`, unique | yes | `gogopass_benefit_redemptions` | `(user_id, benefit_key, period_start, slot)` | no |

The primary key of each table is MongoDB's `_id_` index on `_id`.

### Where a key differs from MongoDB

- **Stricter: one member, either id form.** A key on a Mixed id path
  (`withdraws.user_id`, `walletadjustments.user_id`, the coupon and
  GoGoPass ids) holds one member whether MongoDB stored the id as an
  ObjectId or as a string. MongoDB keys the two forms apart.
- **Stricter: one MyCashBack account listed twice by one member.**
  `uniq_user_mycashback_linked_id` also refuses a repeat inside one
  member's list, which a multikey index allows inside one document. The API
  adds links with `$addToSet`, so it never writes one.
- **Stricter: `uniq_withdraw_method_user_account_no` keys a string member
  id.** MongoDB's filter leaves out a `user_id` that is not an ObjectId; here
  every `user_id` is one.
- **Looser: a stored null under a sparse key.** A sparse MongoDB index
  indexes a field stored as `null`, so two such `users` documents collide
  there. Here null is a missing field, which a sparse key leaves out. The API
  clears these fields with `$unset`, never with `null` (#2812).
- **Narrower case folding.** `uniq_withdraw_tx_hash_ci` folds A to Z with
  `lower()` on a `COLLATE "C"` column. The MongoDB collation (strength 2)
  also folds the case of other letters and some width variants. On the
  values the API accepts (`0x` and 64 hex digits, and `''`) the two agree.
- **`id_firebase_1` is not on production.** The schema declares it, so a
  database MongoDB builds from the schema has it, and sign-in reads a member
  by `id_firebase`. Production does not have it, so its repeats there are
  unknown.

## For the adapters

- An `$inc` on a field that may not be stored (`withdraw_lock_seq`,
  `quest_task_award_lock_seq`, the attempt counters) writes
  `coalesce(n, 0) + 1`: MongoDB starts a missing field from 0.
- `{ wallet_frozen: { $ne: true } }` (the frozen check) is
  `wallet_frozen IS NOT TRUE`, which a null passes, as a missing field
  passes in MongoDB. `NOT_MERGED`, `{ merged_into_user_id: null }`, is
  `merged_into_user_id IS NULL`: in MongoDB a null matches a missing field
  too.
- Read an amount as `::text`, and bind one as a decimal string cast to
  `numeric`. Bind a date as ISO text cast to `timestamptz` and read it
  `AT TIME ZONE 'UTC'` (`@prisma/adapter-pg` sends a `Date` with no
  offset; docs/agents/lessons/api/2026-11-16-prisma-pg-sends-a-date-without-an-offset.md).
- A read that should use a partial key repeats its `WHERE` (for example
  `AND tx_hash > ''`), or the planner cannot use the index. A lookup by
  hash compares `lower(tx_hash)` with `lower($1)`.
- A duplicate is SQLSTATE 23505 with the key's name, the MongoDB name.
  Postgres index names are per schema, not per table: a later table that
  needs a MongoDB name already used here (`email_1`, `code_1`) takes a
  table prefix.
- An adapter whose port contract keeps the form of a Mixed id (as
  `0003_points.sql` does with a kind column) adds that column in its own
  migration. The unique keys stay on the id text.
- A date inside a `jsonb` column (`raw`, `hold_release`, `hold_keep`) has no
  JSON type: the adapter Part that writes one says how it is kept.

## For the copy (Stage 3)

Where a table is stricter than MongoDB, a production document can be
refused. The copy's dry run counts each of these before the switch, and
lists every one for a person (D11 rule 4: listed, never adjusted):

- repeats of `id_firebase` (the key is not on production);
- an id field whose value is not a 24 character lowercase hex (a string in a
  Mixed id path, or a malformed `merged_into_user_id`);
- a fraction, or a value beyond the type, in a `bigint` or `integer`
  column;
- an amount that is NaN or infinite;
- a document without a field the schema requires;
- one member listing one MyCashBack account twice;
- two rows of one member under a per-member key that MongoDB kept apart
  only because one stored the member id as a string;
- a `walletadjustments` sub-document with a required field missing.

## Field mapping

Each row is one stored path of a collection. "Table" and "Column" are where
it lives, "Type" and "Null" are as built (the drift spec checks both), and
"Unique key" names the keys the column is part of. A row whose field is `-`
is a column with no MongoDB field.

### `users`

| Field | Table | Column | Type | Null | Unique key | MongoDB | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `withdraw_lock_seq` | `users` | `withdraw_lock_seq` | `bigint` | null | - | Number | Member lock (money-write skill). Mongoose default 0: `$inc` on a field not stored starts from 0, so an update writes coalesce(n, 0) + 1. |
| `quest_task_award_lock_seq` | `users` | `quest_task_award_lock_seq` | `bigint` | null | - | Number | Member lock for quest awards; as `withdraw_lock_seq`. |
| `session_version` | `users` | `session_version` | `bigint` | null | - | Number | Mongoose default 0; a missing value reads as 0. |
| `sessions_revoked_at` | `users` | `sessions_revoked_at` | `timestamp with time zone` | null | - | Date |  |
| `address` | `users` | `address` | `text` | null | - | String | Mongoose default ''. |
| `id_crossmint` | `users` | `id_crossmint` | `text` | null | - | String | Mongoose default ''. |
| `id_firebase` | `users` | `id_firebase` | `text COLLATE "C"` | not null | `id_firebase_1` | String | The schema's `unique: true`. Not built on production, so its repeats there were never counted. |
| `email` | `users` | `email` | `text COLLATE "C"` | null | `email_1` | String | Unique sparse on production; not declared (user.schema.ts). |
| `username` | `users` | `username` | `text` | null | - | String |  |
| `id_twitter` | `users` | `id_twitter` | `text` | null | - | String |  |
| `country` | `users` | `country` | `text` | null | - | String | Mongoose default 'TH'. |
| `market` | `users` | `market` | `text` | null | - | String | Mongoose default 'TH'. The currency lane. |
| `locale` | `users` | `locale` | `text` | null | - | String | Mongoose default 'en'. |
| `privilege` | `users` | `privilege` | `text` | null | - | String |  |
| `mobile` | `users` | `mobile` | `text COLLATE "C"` | null | `mobile_1` | String | Unique sparse on production; not declared (user.schema.ts). |
| `verified_phone_e164` | `users` | `verified_phone_e164` | `text COLLATE "C"` | null | `uniq_user_verified_phone_e164` | String | Unique sparse, declared. |
| `birthdate` | `users` | `birthdate` | `text` | null | - | String |  |
| `gender` | `users` | `gender` | `text` | null | - | String |  |
| `provider` | `users` | `provider` | `text` | null | - | String |  |
| `disabled` | `users` | `disabled` | `boolean` | null | - | Boolean | Mongoose default false. |
| `id_telegram` | `users` | `id_telegram` | `text COLLATE "C"` | null | `uniq_user_id_telegram` | String |  |
| `wallet_frozen` | `users` | `wallet_frozen` | `boolean` | null | - | Boolean | Mongoose default false. A money flag: `$ne: true` is IS NOT TRUE here. |
| `wallet_frozen_at` | `users` | `wallet_frozen_at` | `timestamp with time zone` | null | - | Date |  |
| `wallet_frozen_by` | `users` | `wallet_frozen_by` | `text` | null | - | String |  |
| `referred_by` | `users` | `referred_by` | `text` | null | - | String |  |
| `referral_window_days` | `users` | `referral_window_days` | `integer` | null | - | Number |  |
| `referral_bonus_eligible` | `users` | `referral_bonus_eligible` | `boolean` | null | - | Boolean |  |
| `referral_code` | `users` | `referral_code` | `text COLLATE "C"` | null | `uniq_user_referral_code` | String |  |
| `credit_score` | `users` | `credit_score` | `exact_decimal` | null | - | Number | Mongoose default 0. Exact decimal (D11). |
| `credit_tier` | `users` | `credit_tier` | `text` | null | - | String | Mongoose default 'none'. |
| `revenuecat_app_user_id` | `users` | `revenuecat_app_user_id` | `text COLLATE "C"` | null | `uniq_user_revenuecat_app_user_id` | String | Its key is built by a migration on MongoDB (gogopass-index.contract.ts), not by the schema. |
| `membership_tier` | `users` | `membership_tier` | `text` | null | - | String |  |
| `id_line` | `users` | `id_line` | `text COLLATE "C"` | null | `uniq_user_id_line` | String |  |
| `id_google` | `users` | `id_google` | `text COLLATE "C"` | null | `uniq_user_id_google` | String |  |
| `id_facebook` | `users` | `id_facebook` | `text COLLATE "C"` | null | `uniq_user_id_facebook` | String |  |
| `id_password` | `users` | `id_password` | `text COLLATE "C"` | null | `uniq_user_id_password` | String |  |
| `retired_password_uids` | `users` | `retired_password_uids` | `text[]` | null | - | [String] |  |
| `firebase_phone_uids` | `users` | `firebase_phone_uids` | `text[]` | null | - | [String] |  |
| `email_verified` | `users` | `email_verified` | `boolean` | null | - | Boolean | Mongoose default false. |
| `email_linked_at` | `users` | `email_linked_at` | `timestamp with time zone` | null | - | Date |  |
| `email_undeliverable_at` | `users` | `email_undeliverable_at` | `timestamp with time zone` | null | - | Date |  |
| `email_undeliverable_reason` | `users` | `email_undeliverable_reason` | `text` | null | - | String |  |
| `email_undeliverable_fingerprint` | `users` | `email_undeliverable_fingerprint` | `text` | null | - | String |  |
| `email_undeliverable_cleared_at` | `users` | `email_undeliverable_cleared_at` | `timestamp with time zone` | null | - | Date |  |
| `legal_address` | `users` | `legal_address` | `text` | null | - | String | Mongoose default ''. |
| `state` | `users` | `state` | `text` | null | - | String | Mongoose default ''. |
| `city` | `users` | `city` | `text` | null | - | String | Mongoose default ''. |
| `zip` | `users` | `zip` | `text` | null | - | String | Mongoose default ''. |
| `email_mcb` | `users` | `email_mcb` | `text` | null | - | String | Mongoose default ''. |
| `mycashback_linked_ids` | `user_mycashback_links` | `mycashback_id` | `text COLLATE "C"` | not null | `uniq_user_mycashback_linked_id` | [ObjectId] (Mixed path) | One row per element in `user_mycashback_links`, in array order. A missing field and an empty array are both no row. Mongoose default []. An ObjectId or a string in MongoDB; the hex text here. |
| `mycashback_linked_at` | `users` | `mycashback_linked_at` | `timestamp with time zone` | null | - | Date |  |
| `mycashback_linked_by` | `users` | `mycashback_linked_by` | `text` | null | - | String |  |
| `mycashback_link_released_at` | `users` | `mycashback_link_released_at` | `timestamp with time zone` | null | - | Date |  |
| `avatar_url` | `users` | `avatar_url` | `text` | null | - | String | Mongoose default ''. |
| `consent` | `users` | `consent` | `jsonb` | null | - | Mixed | A Mixed path: the object as written. |
| `age_attested_at` | `users` | `age_attested_at` | `timestamp with time zone` | null | - | Date |  |
| `terms_version_accepted` | `users` | `terms_version_accepted` | `text` | null | - | String |  |
| `terms_content_sha256_accepted` | `users` | `terms_content_sha256_accepted` | `text` | null | - | String |  |
| `terms_accepted_at` | `users` | `terms_accepted_at` | `timestamp with time zone` | null | - | Date |  |
| `deletion_requested_at` | `users` | `deletion_requested_at` | `timestamp with time zone` | null | - | Date | Mongoose default null. |
| `deletion_scheduled_for` | `users` | `deletion_scheduled_for` | `timestamp with time zone` | null | - | Date | Mongoose default null. |
| `anonymized_at` | `users` | `anonymized_at` | `timestamp with time zone` | null | - | Date | Mongoose default null. |
| `merged_into_user_id` | `users` | `merged_into_user_id` | `text COLLATE "C"` | null | - | ObjectId | The merge pointer. Only an ObjectId hex can be stored, so a malformed pointer (which reads as merged today) stops the copy for a person. |
| `merged_account_ids` | `users` | `merged_account_ids` | `text[]` | null | - | [ObjectId] |  |
| `deletion_follows_user_id` | `users` | `deletion_follows_user_id` | `text COLLATE "C"` | null | - | ObjectId |  |
| `firebase_uid_pending_delete` | `users` | `firebase_uid_pending_delete` | `text` | null | - | String |  |
| `firebase_uids_pending_delete` | `users` | `firebase_uids_pending_delete` | `text[]` | null | - | [String] |  |
| `firebase_phones_pending_lookup` | `users` | `firebase_phones_pending_lookup` | `text[]` | null | - | [String] |  |
| `_id` | `users` | `id` | `text COLLATE "C"` | not null | `users_pkey` | ObjectId | The document id. |
| `createdAt` | `users` | `created_at` | `timestamp with time zone` | null | - | Date | Mongoose timestamps. |
| `updatedAt` | `users` | `updated_at` | `timestamp with time zone` | null | - | Date | Mongoose timestamps. |
| `phone` | `users` | `phone` | `text COLLATE "C"` | null | `phone_1` | String | Not in the schema: production keeps a unique sparse index on it (#6348), so a stored value is kept with its rule. |
| `wallet_address` | `users` | `wallet_address` | `text COLLATE "C"` | null | `wallet_address_1` | String | Not in the schema: production keeps a unique sparse index on it (#6348), so a stored value is kept with its rule. |
| - | `users` | `extra` | `jsonb` | null | - | - | Keys the Mongoose schema does not name (0043). |
| `__v` | - | - | - | - | - | Number | Not stored: the Mongoose version key, as in 0003_points.sql. |
| - | `user_mycashback_links` | `user_id` | `text COLLATE "C"` | not null | `user_mycashback_links_pkey` | - | The member whose array the row belongs to. |
| - | `user_mycashback_links` | `array_index` | `integer` | not null | `user_mycashback_links_pkey` | - | The element's place in the array, from 0. |

### `conversions`

| Field | Table | Column | Type | Null | Unique key | MongoDB | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `conversion_id` | `conversions` | `conversion_id` | `bigint` | not null | `conversion_id_1` | Number | Unique on production; the schema declares only `index: true`. Whole numbers within 52 bits, negative on a bonus row. |
| `provider_conversion_id` | `conversions` | `provider_conversion_id` | `text COLLATE "C"` | null | `uniq_conversion_provider_identity` | String |  |
| `provider_account` | `conversions` | `provider_account` | `text COLLATE "C"` | null | `uniq_conversion_provider_identity` | String | Mongoose default 'default'. |
| `offer_id` | `conversions` | `offer_id` | `bigint` | not null | - | Number | An id. |
| `catalog_offer_id` | `conversions` | `catalog_offer_id` | `bigint` | null | - | Number | An id. |
| `catalog_offer_source` | `conversions` | `catalog_offer_source` | `text` | null | - | String |  |
| `catalog_max_cap` | `conversions` | `catalog_max_cap` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `catalog_currency` | `conversions` | `catalog_currency` | `text` | null | - | String |  |
| `catalog_policy_version` | `conversions` | `catalog_policy_version` | `integer` | null | - | Number |  |
| `offer_name` | `conversions` | `offer_name` | `text` | not null | - | String |  |
| `market` | `conversions` | `market` | `text` | null | - | String |  |
| `merchant_id` | `conversions` | `merchant_id` | `bigint` | not null | - | Number | An id. |
| `source` | `conversions` | `source` | `text COLLATE "C"` | null | `uniq_conversion_provider_identity` | String | Mongoose default 'involve'. A row stored before the field has none and is keyed with a null source. |
| `network_account` | `conversions` | `network_account` | `text` | null | - | String |  |
| `aff_sub1` | `conversions` | `aff_sub1` | `text` | null | - | String |  |
| `aff_sub2` | `conversions` | `aff_sub2` | `text` | null | - | String |  |
| `aff_sub3` | `conversions` | `aff_sub3` | `text` | null | - | String |  |
| `aff_sub4` | `conversions` | `aff_sub4` | `text` | null | - | String |  |
| `aff_sub5` | `conversions` | `aff_sub5` | `text` | null | - | String |  |
| `tap_id` | `conversions` | `tap_id` | `text COLLATE "C"` | null | - | ObjectId (Mixed path) | An ObjectId or a string in MongoDB; the hex text here. |
| `tap_occurred_at` | `conversions` | `tap_occurred_at` | `timestamp with time zone` | null | - | Date |  |
| `tap_partner` | `conversions` | `tap_partner` | `text` | null | - | String |  |
| `tap_flow` | `conversions` | `tap_flow` | `text` | null | - | String |  |
| `tap_client_platform` | `conversions` | `tap_client_platform` | `text` | null | - | String |  |
| `tap_client_version` | `conversions` | `tap_client_version` | `text` | null | - | String |  |
| `user_id` | `conversions` | `user_id` | `text COLLATE "C"` | null | - | ObjectId (Mixed path) | An ObjectId or a string in MongoDB; the hex text here. |
| `merged_from_user_id` | `conversions` | `merged_from_user_id` | `text COLLATE "C"` | null | - | ObjectId |  |
| `attribution_source` | `conversions` | `attribution_source` | `text` | null | - | String |  |
| `activation_event_id` | `conversions` | `activation_event_id` | `text COLLATE "C"` | null | - | ObjectId (Mixed path) | An ObjectId or a string in MongoDB; the hex text here. |
| `adv_sub1` | `conversions` | `adv_sub1` | `text` | null | - | String |  |
| `adv_sub2` | `conversions` | `adv_sub2` | `text` | null | - | String |  |
| `adv_sub3` | `conversions` | `adv_sub3` | `text` | null | - | String |  |
| `adv_sub4` | `conversions` | `adv_sub4` | `text` | null | - | String |  |
| `adv_sub5` | `conversions` | `adv_sub5` | `text` | null | - | String |  |
| `order_number_keys` | `conversions` | `order_number_keys` | `text[]` | null | - | [String] | Null: not keyed yet. An empty array: the row names no order. |
| `provider_shop_id` | `conversions` | `provider_shop_id` | `text` | null | - | String |  |
| `provider_shop_type` | `conversions` | `provider_shop_type` | `text` | null | - | String |  |
| `provider_same_shop` | `conversions` | `provider_same_shop` | `boolean` | null | - | Boolean |  |
| `conversion_status` | `conversions` | `conversion_status` | `text` | not null | - | String |  |
| `partner_status` | `conversions` | `partner_status` | `text` | null | - | String |  |
| `partner_paid_at` | `conversions` | `partner_paid_at` | `timestamp with time zone` | null | - | Date |  |
| `partner_approved_at` | `conversions` | `partner_approved_at` | `timestamp with time zone` | null | - | Date |  |
| `partner_reversal_open_at` | `conversions` | `partner_reversal_open_at` | `timestamp with time zone` | null | - | Date |  |
| `partner_reversal_count` | `conversions` | `partner_reversal_count` | `integer` | null | - | Number |  |
| `datetime_conversion` | `conversions` | `datetime_conversion` | `timestamp with time zone` | not null | - | Date |  |
| `upsize_window_matched` | `conversions` | `upsize_window_matched` | `boolean` | null | - | Boolean |  |
| `upsize_max_cap_snapshot` | `conversions` | `upsize_max_cap_snapshot` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `upsize_snapshot_at` | `conversions` | `upsize_snapshot_at` | `timestamp with time zone` | null | - | Date |  |
| `terms_fee_percent` | `conversions` | `terms_fee_percent` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `terms_max_cap` | `conversions` | `terms_max_cap` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `terms_member_rate` | `conversions` | `terms_member_rate` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `terms_snapshot_at` | `conversions` | `terms_snapshot_at` | `timestamp with time zone` | null | - | Date |  |
| `locked_cashback` | `conversions` | `locked_cashback` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `locked_payout` | `conversions` | `locked_payout` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `locked_at` | `conversions` | `locked_at` | `timestamp with time zone` | null | - | Date |  |
| `affiliate_remarks` | `conversions` | `affiliate_remarks` | `text` | null | - | String |  |
| `rejection_reason_type` | `conversions` | `rejection_reason_type` | `text` | null | - | String |  |
| `currency` | `conversions` | `currency` | `text` | not null | - | String | Mongoose default 'THB'. |
| `sale_amount` | `conversions` | `sale_amount` | `exact_decimal` | not null | - | Number | Exact decimal (D11). |
| `payout` | `conversions` | `payout` | `exact_decimal` | not null | - | Number | Exact decimal (D11). |
| `base_payout` | `conversions` | `base_payout` | `exact_decimal` | null | - | Number | Mongoose default 0. Exact decimal (D11). |
| `bonus_payout` | `conversions` | `bonus_payout` | `exact_decimal` | null | - | Number | Mongoose default 0. Exact decimal (D11). |
| `original_currency` | `conversions` | `original_currency` | `text` | null | - | String |  |
| `original_sale_amount` | `conversions` | `original_sale_amount` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `original_payout` | `conversions` | `original_payout` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `original_base_payout` | `conversions` | `original_base_payout` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `original_bonus_payout` | `conversions` | `original_bonus_payout` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `ingest_fx_rate` | `conversions` | `ingest_fx_rate` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `ingest_fx_at` | `conversions` | `ingest_fx_at` | `timestamp with time zone` | null | - | Date |  |
| `ingest_fx_pending` | `conversions` | `ingest_fx_pending` | `boolean` | null | - | Boolean |  |
| `ingest_fx_source` | `conversions` | `ingest_fx_source` | `text` | null | - | String |  |
| `ingest_fx_bot_day` | `conversions` | `ingest_fx_bot_day` | `text` | null | - | String |  |
| `ingest_fx_last_good` | `conversions` | `ingest_fx_last_good` | `boolean` | null | - | Boolean |  |
| `raw` | `conversions` | `raw` | `jsonb` | null | - | Mixed | A Mixed path (the partner payload). A date or ObjectId inside has no JSON type: the adapter Part says how it keeps one. |
| `add_point` | `conversions` | `add_point` | `boolean` | null | - | Boolean |  |
| `flagged` | `conversions` | `flagged` | `boolean` | null | - | Boolean | Mongoose default false. |
| `flag_reason` | `conversions` | `flag_reason` | `text` | null | - | String |  |
| `admin_flag_reason` | `conversions` | `admin_flag_reason` | `text` | null | - | String |  |
| `flag_source` | `conversions` | `flag_source` | `text` | null | - | String |  |
| `admin_flag_reason_flagged` | `conversions` | `admin_flag_reason_flagged` | `boolean` | null | - | Boolean |  |
| `hold_release` | `conversions` | `hold_release` | `jsonb` | null | - | Mixed | A Mixed path with a date inside: as `raw`. |
| `hold_keep` | `conversions` | `hold_keep` | `jsonb` | null | - | Mixed | A Mixed path with a date inside: as `raw`. |
| `programme_cashback_held_at` | `conversions` | `programme_cashback_held_at` | `timestamp with time zone` | null | - | Date |  |
| `cap_currency_held_at` | `conversions` | `cap_currency_held_at` | `timestamp with time zone` | null | - | Date |  |
| `lifecycle_transition_version` | `conversions` | `lifecycle_transition_version` | `bigint` | null | - | Number | Mongoose default 0. |
| `lifecycle_transition_id` | `conversions` | `lifecycle_transition_id` | `text` | null | - | String |  |
| `lifecycle_occurred_at` | `conversions` | `lifecycle_occurred_at` | `timestamp with time zone` | null | - | Date |  |
| `lifecycle_ordering_key` | `conversions` | `lifecycle_ordering_key` | `text` | null | - | String |  |
| `lifecycle_payload_hash` | `conversions` | `lifecycle_payload_hash` | `text` | null | - | String |  |
| `quest_synthetic_reward` | `conversions` | `quest_synthetic_reward` | `boolean` | null | - | Boolean | Mongoose default false. |
| `reward_idempotency_key` | `conversions` | `reward_idempotency_key` | `text COLLATE "C"` | null | `uniq_conversion_reward_idempotency_key` | String |  |
| `reward_idempotency_effect_hash` | `conversions` | `reward_idempotency_effect_hash` | `text` | null | - | String |  |
| `reward_idempotency_actor_id` | `conversions` | `reward_idempotency_actor_id` | `text` | null | - | String |  |
| `admin_manual_effect_hash` | `conversions` | `admin_manual_effect_hash` | `text` | null | - | String |  |
| `quest_payout_key` | `conversions` | `quest_payout_key` | `text COLLATE "C"` | null | `uniq_conversion_quest_payout_key` | String |  |
| `referral_bonus_payout_key` | `conversions` | `referral_bonus_payout_key` | `text COLLATE "C"` | null | `uniq_referral_bonus_payout` | String |  |
| `referral_bonus_source_conversion_id` | `conversions` | `referral_bonus_source_conversion_id` | `bigint` | null | - | Number | A conversion id. |
| `referral_bonus_settled_at` | `conversions` | `referral_bonus_settled_at` | `timestamp with time zone` | null | - | Date |  |
| `referral_bonus_void_reason` | `conversions` | `referral_bonus_void_reason` | `text` | null | - | String |  |
| `referral_bonus_slot_freed_at` | `conversions` | `referral_bonus_slot_freed_at` | `timestamp with time zone` | null | - | Date |  |
| `referral_bonus_reversal_open_at` | `conversions` | `referral_bonus_reversal_open_at` | `timestamp with time zone` | null | - | Date |  |
| `referral_bonus_reversal_count` | `conversions` | `referral_bonus_reversal_count` | `integer` | null | - | Number |  |
| `referral_bonus_reversal_final_at` | `conversions` | `referral_bonus_reversal_final_at` | `timestamp with time zone` | null | - | Date |  |
| `referral_bonus_dispatch_status` | `conversions` | `referral_bonus_dispatch_status` | `text` | null | - | String |  |
| `referral_bonus_dispatch_outcome` | `conversions` | `referral_bonus_dispatch_outcome` | `text` | null | - | String |  |
| `referral_bonus_dispatch_settled_at` | `conversions` | `referral_bonus_dispatch_settled_at` | `timestamp with time zone` | null | - | Date |  |
| `referral_bonus_dispatch_attempts` | `conversions` | `referral_bonus_dispatch_attempts` | `integer` | null | - | Number |  |
| `referral_bonus_dispatch_last_error` | `conversions` | `referral_bonus_dispatch_last_error` | `text` | null | - | String |  |
| `referral_bonus_dispatch_next_attempt_at` | `conversions` | `referral_bonus_dispatch_next_attempt_at` | `timestamp with time zone` | null | - | Date |  |
| `referral_bonus_dispatch_percent` | `conversions` | `referral_bonus_dispatch_percent` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `legacy_point_reconciliation_status` | `conversions` | `legacy_point_reconciliation_status` | `text` | null | - | String |  |
| `legacy_point_reconciliation_version` | `conversions` | `legacy_point_reconciliation_version` | `integer` | null | - | Number |  |
| `legacy_point_payout_key` | `conversions` | `legacy_point_payout_key` | `text` | null | - | String |  |
| `legacy_point_amount` | `conversions` | `legacy_point_amount` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `legacy_point_reconciled_at` | `conversions` | `legacy_point_reconciled_at` | `timestamp with time zone` | null | - | Date |  |
| `legacy_point_completed_at` | `conversions` | `legacy_point_completed_at` | `timestamp with time zone` | null | - | Date |  |
| `legacy_point_reversal_key` | `conversions` | `legacy_point_reversal_key` | `text` | null | - | String |  |
| `legacy_point_reversed_at` | `conversions` | `legacy_point_reversed_at` | `timestamp with time zone` | null | - | Date |  |
| `legacy_point_balance_only` | `conversions` | `legacy_point_balance_only` | `boolean` | null | - | Boolean |  |
| `purchase_points_held_at` | `conversions` | `purchase_points_held_at` | `timestamp with time zone` | null | - | Date |  |
| `purchase_points_hold_reason` | `conversions` | `purchase_points_hold_reason` | `text` | null | - | String |  |
| `_id` | `conversions` | `id` | `text COLLATE "C"` | not null | `conversions_pkey` | ObjectId | The document id. |
| `createdAt` | `conversions` | `created_at` | `timestamp with time zone` | null | - | Date | Mongoose timestamps. |
| `updatedAt` | `conversions` | `updated_at` | `timestamp with time zone` | null | - | Date | Mongoose timestamps. |
| `__v` | - | - | - | - | - | Number | Not stored: the Mongoose version key. |

### `withdraws`

| Field | Table | Column | Type | Null | Unique key | MongoDB | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `address` | `withdraws` | `address` | `text` | null | - | String |  |
| `account_number` | `withdraws` | `account_number` | `text` | null | - | String |  |
| `account_name` | `withdraws` | `account_name` | `text` | null | - | String |  |
| `bank_name` | `withdraws` | `bank_name` | `text` | null | - | String |  |
| `amount_total` | `withdraws` | `amount_total` | `exact_decimal` | not null | - | Number | Exact decimal (D11). |
| `amount_net` | `withdraws` | `amount_net` | `exact_decimal` | not null | - | Number | Exact decimal (D11). |
| `percent_fee` | `withdraws` | `percent_fee` | `exact_decimal` | not null | - | Number | Exact decimal (D11). |
| `status` | `withdraws` | `status` | `text COLLATE "C"` | not null | `user_id_1_withdraw_mode_1_status_1` | String | Not an enum on purpose (withdraw-status.ts is the source of truth). |
| `method` | `withdraws` | `method` | `text` | not null | - | String |  |
| `tx_hash` | `withdraws` | `tx_hash` | `text COLLATE "C"` | null | `uniq_withdraw_tx_hash_ci` | String | Mongoose lowercases and trims on write. The key folds case with lower(); the column keeps the case written. |
| `tx_hash_record` | `withdraws` | `tx_hash_record` | `text` | null | - | String |  |
| `user_id` | `withdraws` | `user_id` | `text COLLATE "C"` | not null | `uniq_active_withdraw_authorization_per_user`, `uniq_withdraw_authorization_request`, `uniq_withdraw_user_idempotency_key`, `user_id_1_withdraw_mode_1_status_1` | ObjectId (Mixed path) | An ObjectId or a string in MongoDB; the hex text here. |
| `conversion_id` | `withdraws` | `conversion_id` | `bigint[]` | not null | - | [Number] | Required array: an empty array is a value. |
| `currency` | `withdraws` | `currency` | `text` | not null | - | String |  |
| `slip_file` | `withdraws` | `slip_file` | `text` | null | - | String |  |
| `market` | `withdraws` | `market` | `text` | null | - | String |  |
| `mycashback_id` | `withdraws` | `mycashback_id` | `text[]` | null | - | [ObjectId] (Mixed path) | Null and an empty array are two states, as in MongoDB (`checkWithdraw` selects `mycashback_id: []`). An ObjectId or a string in MongoDB; the hex text here. |
| `mycashback_voided_at` | `withdraws` | `mycashback_voided_at` | `timestamp with time zone` | null | - | Date | Mongoose default null. |
| `mycashback_void_reason` | `withdraws` | `mycashback_void_reason` | `text` | null | - | String | Mongoose default null. |
| `parent_withdraw_id` | `withdraws` | `parent_withdraw_id` | `text COLLATE "C"` | null | - | ObjectId (Mixed path) | An ObjectId or a string in MongoDB; the hex text here. |
| `mycashback_companion_amount` | `withdraws` | `mycashback_companion_amount` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `rate` | `withdraws` | `rate` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `idempotency_key` | `withdraws` | `idempotency_key` | `text COLLATE "C"` | null | `uniq_withdraw_user_idempotency_key` | String |  |
| `idempotency_effect_hash` | `withdraws` | `idempotency_effect_hash` | `text` | null | - | String |  |
| `chain_record_state` | `withdraws` | `chain_record_state` | `text` | null | - | String |  |
| `chain_record_chain_id` | `withdraws` | `chain_record_chain_id` | `bigint` | null | `uniq_withdraw_chain_broadcast_hash` | Number | An id. |
| `chain_record_lease_until` | `withdraws` | `chain_record_lease_until` | `timestamp with time zone` | null | - | Date |  |
| `chain_record_lease_owner` | `withdraws` | `chain_record_lease_owner` | `text` | null | - | String |  |
| `chain_record_confirmed_at` | `withdraws` | `chain_record_confirmed_at` | `timestamp with time zone` | null | - | Date |  |
| `chain_record_broadcast_hash` | `withdraws` | `chain_record_broadcast_hash` | `text COLLATE "C"` | null | `uniq_withdraw_chain_broadcast_hash` | String |  |
| `chain_record_broadcast_at` | `withdraws` | `chain_record_broadcast_at` | `timestamp with time zone` | null | - | Date |  |
| `chain_record_attempts` | `withdraws` | `chain_record_attempts` | `integer` | null | - | Number | Mongoose default 0. |
| `flagged` | `withdraws` | `flagged` | `boolean` | null | - | Boolean | Mongoose default false. |
| `flag_reason` | `withdraws` | `flag_reason` | `text` | null | - | String |  |
| `admin_flag_reason` | `withdraws` | `admin_flag_reason` | `text` | null | - | String |  |
| `flag_source` | `withdraws` | `flag_source` | `text` | null | - | String |  |
| `admin_flag_reason_flagged` | `withdraws` | `admin_flag_reason_flagged` | `boolean` | null | - | Boolean |  |
| `rejection_reason` | `withdraws` | `rejection_reason` | `text` | null | - | String |  |
| `payout_correction_fields` | `withdraws` | `payout_correction_fields` | `text[]` | null | - | [String] |  |
| `payout_correction_note` | `withdraws` | `payout_correction_note` | `text` | null | - | String |  |
| `payout_correction_requested_at` | `withdraws` | `payout_correction_requested_at` | `timestamp with time zone` | null | - | Date |  |
| `payout_correction_requested_by` | `withdraws` | `payout_correction_requested_by` | `text` | null | - | String |  |
| `payout_correction_expires_at` | `withdraws` | `payout_correction_expires_at` | `timestamp with time zone` | null | - | Date |  |
| `payout_correction_noticed_at` | `withdraws` | `payout_correction_noticed_at` | `timestamp with time zone` | null | - | Date |  |
| `payout_correction_reminded_at` | `withdraws` | `payout_correction_reminded_at` | `timestamp with time zone` | null | - | Date |  |
| `rejection_code` | `withdraws` | `rejection_code` | `text` | null | - | String |  |
| `payout_correction_corrected_at` | `withdraws` | `payout_correction_corrected_at` | `timestamp with time zone` | null | - | Date |  |
| `payout_correction_previous_account_number` | `withdraws` | `payout_correction_previous_account_number` | `text` | null | - | String |  |
| `payout_correction_previous_account_name` | `withdraws` | `payout_correction_previous_account_name` | `text` | null | - | String |  |
| `payout_correction_previous_bank_name` | `withdraws` | `payout_correction_previous_bank_name` | `text` | null | - | String |  |
| `withdraw_mode` | `withdraws` | `withdraw_mode` | `text COLLATE "C"` | null | `user_id_1_withdraw_mode_1_status_1` | String | Mongoose default 'auto'. A row stored before the field has none, which is not 'manual'. |
| `chain` | `withdraws` | `chain` | `text` | null | - | String |  |
| `authorization_expires_at` | `withdraws` | `authorization_expires_at` | `timestamp with time zone` | null | - | Date |  |
| `authorization_state` | `withdraws` | `authorization_state` | `text` | null | - | String |  |
| `authorization_request_hash` | `withdraws` | `authorization_request_hash` | `text COLLATE "C"` | null | `uniq_withdraw_authorization_request` | String |  |
| `authorization_signature` | `withdraws` | `authorization_signature` | `text` | null | - | String |  |
| `authorization_amount_atomic` | `withdraws` | `authorization_amount_atomic` | `text` | null | - | String | Text in MongoDB: an amount in the token's smallest unit. Exact as text. |
| `authorization_conversion_hash` | `withdraws` | `authorization_conversion_hash` | `text` | null | - | String |  |
| `authorization_chain_id` | `withdraws` | `authorization_chain_id` | `bigint` | null | - | Number | An id. |
| `authorization_contract` | `withdraws` | `authorization_contract` | `text` | null | - | String |  |
| `authorization_slot_active` | `withdraws` | `authorization_slot_active` | `boolean` | null | `uniq_active_withdraw_authorization_per_user` (filter) | Boolean |  |
| `paid_by` | `withdraws` | `paid_by` | `text` | null | - | String |  |
| `paid_at` | `withdraws` | `paid_at` | `timestamp with time zone` | null | - | Date |  |
| `approved_by` | `withdraws` | `approved_by` | `text` | null | - | String |  |
| `approved_at` | `withdraws` | `approved_at` | `timestamp with time zone` | null | - | Date |  |
| `withdraw_fee_base` | `withdraws` | `withdraw_fee_base` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `withdraw_fee_discount` | `withdraws` | `withdraw_fee_discount` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `withdraw_fee_final` | `withdraws` | `withdraw_fee_final` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `gogopass_fee_waiver` | `withdraws` | `gogopass_fee_waiver` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `gogopass_benefit_period_start` | `withdraws` | `gogopass_benefit_period_start` | `timestamp with time zone` | null | - | Date |  |
| `gogopass_benefit_period_end` | `withdraws` | `gogopass_benefit_period_end` | `timestamp with time zone` | null | - | Date |  |
| `gogopass_benefit_slot` | `withdraws` | `gogopass_benefit_slot` | `integer` | null | - | Number |  |
| `coupon_id` | `withdraws` | `coupon_id` | `text COLLATE "C"` | null | - | ObjectId (Mixed path) | An ObjectId or a string in MongoDB; the hex text here. |
| `coupon_code` | `withdraws` | `coupon_code` | `text` | null | - | String |  |
| `account_closure_payout` | `withdraws` | `account_closure_payout` | `boolean` | null | - | Boolean |  |
| `returned_at` | `withdraws` | `returned_at` | `timestamp with time zone` | null | - | Date |  |
| `returned_by` | `withdraws` | `returned_by` | `text` | null | - | String |  |
| `return_reason` | `withdraws` | `return_reason` | `text` | null | - | String | `select: false`: the API reads it only on request. |
| `return_evidence_file` | `withdraws` | `return_evidence_file` | `text` | null | - | String | `select: false`: the API reads it only on request. |
| `return_fixed_at` | `withdraws` | `return_fixed_at` | `timestamp with time zone` | null | - | Date |  |
| `sla_paused_at` | `withdraws` | `sla_paused_at` | `timestamp with time zone` | null | - | Date |  |
| `sla_paused_bank_days` | `withdraws` | `sla_paused_bank_days` | `integer` | null | - | Number |  |
| `payout_address_differs_from_signin_wallet` | `withdraws` | `payout_address_differs_from_signin_wallet` | `boolean` | null | - | Boolean |  |
| `payout_wallet_step_up_method` | `withdraws` | `payout_wallet_step_up_method` | `text` | null | - | String |  |
| `payout_wallet_cooldown_ends_at` | `withdraws` | `payout_wallet_cooldown_ends_at` | `timestamp with time zone` | null | - | Date |  |
| `_id` | `withdraws` | `id` | `text COLLATE "C"` | not null | `withdraws_pkey` | ObjectId | The document id. |
| `createdAt` | `withdraws` | `created_at` | `timestamp with time zone` | null | - | Date | Mongoose timestamps. |
| `updatedAt` | `withdraws` | `updated_at` | `timestamp with time zone` | null | - | Date | Mongoose timestamps. |
| `__v` | - | - | - | - | - | Number | Not stored: the Mongoose version key. |

### `walletadjustments`

| Field | Table | Column | Type | Null | Unique key | MongoDB | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `user_id` | `wallet_adjustments` | `user_id` | `text COLLATE "C"` | not null | `uniq_wallet_adjustment_user_command` | ObjectId (Mixed path) | An ObjectId or a string in MongoDB; the hex text here. |
| `type` | `wallet_adjustments` | `type` | `text` | not null | - | String |  |
| `amount` | `wallet_adjustments` | `amount` | `exact_decimal` | not null | - | Number | Exact decimal (D11). |
| `currency` | `wallet_adjustments` | `currency` | `text` | null | - | String | Mongoose default 'USD'. |
| `reason` | `wallet_adjustments` | `reason` | `text` | not null | - | String |  |
| `reward_kind` | `wallet_adjustments` | `reward_kind` | `text` | null | - | String |  |
| `reference` | `wallet_adjustments` | `reference` | `text` | null | - | String |  |
| `compensation_order.partner` | `wallet_adjustments` | `compensation_order_partner` | `text` | null | - | String | Sub-document: its six fields are all set or none (`wallet_adjustments_compensation_order_whole`). |
| `compensation_order.shop_offer_id` | `wallet_adjustments` | `compensation_order_shop_offer_id` | `bigint` | null | - | Number | Sub-document: its six fields are all set or none (`wallet_adjustments_compensation_order_whole`). |
| `compensation_order.shop_merchant_id` | `wallet_adjustments` | `compensation_order_shop_merchant_id` | `bigint` | null | - | Number | Sub-document: its six fields are all set or none (`wallet_adjustments_compensation_order_whole`). |
| `compensation_order.shop_name` | `wallet_adjustments` | `compensation_order_shop_name` | `text` | null | - | String | Sub-document: its six fields are all set or none (`wallet_adjustments_compensation_order_whole`). |
| `compensation_order.order_number` | `wallet_adjustments` | `compensation_order_order_number` | `text` | null | - | String | Sub-document: its six fields are all set or none (`wallet_adjustments_compensation_order_whole`). |
| `compensation_order.order_number_key` | `wallet_adjustments` | `compensation_order_order_number_key` | `text` | null | - | String | Sub-document: its six fields are all set or none (`wallet_adjustments_compensation_order_whole`). |
| `not_for_order` | `wallet_adjustments` | `not_for_order` | `boolean` | null | - | Boolean |  |
| `partner_reversal.kind` | `wallet_adjustments` | `partner_reversal_kind` | `text` | null | - | String | Sub-document: its seven required fields are all set or none (`wallet_adjustments_partner_reversal_whole`). |
| `partner_reversal.conversion_object_id` | `wallet_adjustments` | `partner_reversal_conversion_object_id` | `text COLLATE "C"` | null | - | ObjectId | Sub-document: its seven required fields are all set or none (`wallet_adjustments_partner_reversal_whole`). |
| `partner_reversal.conversion_id` | `wallet_adjustments` | `partner_reversal_conversion_id` | `text` | null | - | String | Sub-document: its seven required fields are all set or none (`wallet_adjustments_partner_reversal_whole`). |
| `partner_reversal.source` | `wallet_adjustments` | `partner_reversal_source` | `text` | null | - | String | Sub-document: its seven required fields are all set or none (`wallet_adjustments_partner_reversal_whole`). |
| `partner_reversal.episode` | `wallet_adjustments` | `partner_reversal_episode` | `integer` | null | - | Number | Sub-document: its seven required fields are all set or none (`wallet_adjustments_partner_reversal_whole`). |
| `partner_reversal.partner_status` | `wallet_adjustments` | `partner_reversal_partner_status` | `text` | null | - | String | Sub-document: its seven required fields are all set or none (`wallet_adjustments_partner_reversal_whole`). |
| `partner_reversal.reason_type` | `wallet_adjustments` | `partner_reversal_reason_type` | `text` | null | - | String | Sub-document, optional field: set only on a line that has the sub-document (`wallet_adjustments_partner_reversal_whole`). |
| `partner_reversal.brand` | `wallet_adjustments` | `partner_reversal_brand` | `text` | null | - | String | Sub-document: its seven required fields are all set or none (`wallet_adjustments_partner_reversal_whole`). |
| `partner_reversal.subject` | `wallet_adjustments` | `partner_reversal_subject` | `text` | null | - | String | Sub-document, optional field: set only on a line that has the sub-document (`wallet_adjustments_partner_reversal_whole`). |
| `partner_reversal.bonus_conversion_object_id` | `wallet_adjustments` | `partner_reversal_bonus_conversion_object_id` | `text COLLATE "C"` | null | - | ObjectId | Sub-document, optional field: set only on a line that has the sub-document (`wallet_adjustments_partner_reversal_whole`). |
| `partner_reversal.final` | `wallet_adjustments` | `partner_reversal_final` | `boolean` | null | - | Boolean | Sub-document, optional field: set only on a line that has the sub-document (`wallet_adjustments_partner_reversal_whole`). |
| `admin_id` | `wallet_adjustments` | `admin_id` | `text` | not null | - | String |  |
| `admin_name` | `wallet_adjustments` | `admin_name` | `text` | not null | - | String |  |
| `idempotency_key` | `wallet_adjustments` | `idempotency_key` | `text COLLATE "C"` | not null | `uniq_wallet_adjustment_user_command` | String |  |
| `idempotency_effect_hash` | `wallet_adjustments` | `idempotency_effect_hash` | `text` | not null | - | String |  |
| `scheduled_id` | `wallet_adjustments` | `scheduled_id` | `text COLLATE "C"` | null | - | ObjectId |  |
| `pay_at` | `wallet_adjustments` | `pay_at` | `timestamp with time zone` | null | - | Date |  |
| `late` | `wallet_adjustments` | `late` | `boolean` | null | - | Boolean |  |
| `_id` | `wallet_adjustments` | `id` | `text COLLATE "C"` | not null | `wallet_adjustments_pkey` | ObjectId | The document id. |
| `createdAt` | `wallet_adjustments` | `created_at` | `timestamp with time zone` | null | - | Date | Mongoose timestamps. |
| `updatedAt` | `wallet_adjustments` | `updated_at` | `timestamp with time zone` | null | - | Date | Mongoose timestamps. |
| `__v` | - | - | - | - | - | Number | Not stored: the Mongoose version key. |

### `payout_records`

| Field | Table | Column | Type | Null | Unique key | MongoDB | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `record_type` | `payout_records` | `record_type` | `text` | not null | - | String |  |
| `kind` | `payout_records` | `kind` | `text` | not null | - | String |  |
| `user_id` | `payout_records` | `user_id` | `text COLLATE "C"` | not null | - | ObjectId |  |
| `amount` | `payout_records` | `amount` | `exact_decimal` | not null | - | Decimal128 | A Decimal128 in MongoDB. Exact decimal (D11). |
| `currency` | `payout_records` | `currency` | `text` | not null | - | String |  |
| `status` | `payout_records` | `status` | `text` | not null | - | String |  |
| `occurred_at` | `payout_records` | `occurred_at` | `timestamp with time zone` | not null | - | Date |  |
| `origin_collection` | `payout_records` | `origin_collection` | `text COLLATE "C"` | not null | `uniq_payout_record_origin` | String |  |
| `origin_id` | `payout_records` | `origin_id` | `text COLLATE "C"` | not null | `uniq_payout_record_origin` | ObjectId |  |
| `origin_key` | `payout_records` | `origin_key` | `text` | null | - | String |  |
| `source_conversion_id` | `payout_records` | `source_conversion_id` | `bigint` | null | - | Number | A conversion id. |
| `first_synced_at` | `payout_records` | `first_synced_at` | `timestamp with time zone` | not null | - | Date |  |
| `last_synced_at` | `payout_records` | `last_synced_at` | `timestamp with time zone` | not null | - | Date |  |
| `_id` | `payout_records` | `id` | `text COLLATE "C"` | not null | `payout_records_pkey` | ObjectId | The document id. No Mongoose timestamps and no `__v` on this collection. |

### `withdrawmethods`

| Field | Table | Column | Type | Null | Unique key | MongoDB | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `account_no` | `withdraw_methods` | `account_no` | `text COLLATE "C"` | not null | `uniq_withdraw_method_user_account_no` | String |  |
| `account_name` | `withdraw_methods` | `account_name` | `text` | not null | - | String |  |
| `bank_name` | `withdraw_methods` | `bank_name` | `text` | not null | - | String |  |
| `bank_code` | `withdraw_methods` | `bank_code` | `text` | not null | - | String |  |
| `is_default` | `withdraw_methods` | `is_default` | `boolean` | null | - | Boolean |  |
| `user_id` | `withdraw_methods` | `user_id` | `text COLLATE "C"` | not null | `uniq_withdraw_method_user_account_no` | ObjectId (Mixed path) | The key's filter also asks `$type: 'objectId'`; every id here is one, so that part is left out. An ObjectId or a string in MongoDB; the hex text here. |
| `needs_update_at` | `withdraw_methods` | `needs_update_at` | `timestamp with time zone` | null | - | Date |  |
| `needs_update_reason` | `withdraw_methods` | `needs_update_reason` | `text` | null | - | String |  |
| `_id` | `withdraw_methods` | `id` | `text COLLATE "C"` | not null | `withdraw_methods_pkey` | ObjectId | The document id. |
| `createdAt` | `withdraw_methods` | `created_at` | `timestamp with time zone` | null | - | Date | Mongoose timestamps. |
| `updatedAt` | `withdraw_methods` | `updated_at` | `timestamp with time zone` | null | - | Date | Mongoose timestamps. |
| `__v` | - | - | - | - | - | Number | Not stored: the Mongoose version key. |

### `scheduled_rewards`

| Field | Table | Column | Type | Null | Unique key | MongoDB | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `user_id` | `scheduled_rewards` | `user_id` | `text COLLATE "C"` | not null | `uniq_scheduled_reward_user_key` | ObjectId |  |
| `idempotency_key` | `scheduled_rewards` | `idempotency_key` | `text COLLATE "C"` | not null | `uniq_scheduled_reward_user_key` | String |  |
| `idempotency_effect_hash` | `scheduled_rewards` | `idempotency_effect_hash` | `text` | not null | - | String |  |
| `reward_kind` | `scheduled_rewards` | `reward_kind` | `text` | not null | - | String |  |
| `reason` | `scheduled_rewards` | `reason` | `text` | not null | - | String |  |
| `reference` | `scheduled_rewards` | `reference` | `text` | null | - | String |  |
| `amount_minor` | `scheduled_rewards` | `amount_minor` | `exact_decimal` | not null | - | Number | Whole minor units: a Number whose validator refuses a fraction. Exact like every amount, so no cast rounds it. Exact decimal (D11). |
| `currency` | `scheduled_rewards` | `currency` | `text` | not null | - | String |  |
| `pay_at` | `scheduled_rewards` | `pay_at` | `timestamp with time zone` | not null | - | Date |  |
| `status` | `scheduled_rewards` | `status` | `text` | not null | - | String | Mongoose default 'scheduled'. |
| `admin_id` | `scheduled_rewards` | `admin_id` | `text` | not null | - | String |  |
| `admin_name` | `scheduled_rewards` | `admin_name` | `text` | not null | - | String |  |
| `attempts` | `scheduled_rewards` | `attempts` | `integer` | not null | - | Number | Mongoose default 0. |
| `lease_token` | `scheduled_rewards` | `lease_token` | `text` | null | - | String |  |
| `lease_expires_at` | `scheduled_rewards` | `lease_expires_at` | `timestamp with time zone` | null | - | Date |  |
| `record_id` | `scheduled_rewards` | `record_id` | `text COLLATE "C"` | null | - | ObjectId |  |
| `late` | `scheduled_rewards` | `late` | `boolean` | null | - | Boolean |  |
| `not_given_code` | `scheduled_rewards` | `not_given_code` | `text` | null | - | String |  |
| `settled_at` | `scheduled_rewards` | `settled_at` | `timestamp with time zone` | null | - | Date |  |
| `cancelled_at` | `scheduled_rewards` | `cancelled_at` | `timestamp with time zone` | null | - | Date |  |
| `cancelled_by` | `scheduled_rewards` | `cancelled_by` | `text` | null | - | String |  |
| `cancelled_by_id` | `scheduled_rewards` | `cancelled_by_id` | `text` | null | - | String |  |
| `cancel_reason` | `scheduled_rewards` | `cancel_reason` | `text` | null | - | String |  |
| `_id` | `scheduled_rewards` | `id` | `text COLLATE "C"` | not null | `scheduled_rewards_pkey` | ObjectId | The document id. |
| `createdAt` | `scheduled_rewards` | `created_at` | `timestamp with time zone` | null | - | Date | Mongoose timestamps. |
| `updatedAt` | `scheduled_rewards` | `updated_at` | `timestamp with time zone` | null | - | Date | Mongoose timestamps. |
| `__v` | - | - | - | - | - | Number | Not stored: the Mongoose version key. |

### `reward_key_refusals`

| Field | Table | Column | Type | Null | Unique key | MongoDB | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `idempotency_key` | `reward_key_refusals` | `idempotency_key` | `text COLLATE "C"` | not null | `uniq_reward_key_refusal_key` | String |  |
| `user_id` | `reward_key_refusals` | `user_id` | `text COLLATE "C"` | not null | - | ObjectId |  |
| `actor_id` | `reward_key_refusals` | `actor_id` | `text` | not null | - | String |  |
| `actor_label` | `reward_key_refusals` | `actor_label` | `text` | not null | - | String |  |
| `code` | `reward_key_refusals` | `code` | `text` | not null | - | String |  |
| `source` | `reward_key_refusals` | `source` | `text` | not null | - | String |  |
| `createdAt` | `reward_key_refusals` | `created_at` | `timestamp with time zone` | not null | - | Date | A declared, required field: this collection has no Mongoose timestamps. |
| `_id` | `reward_key_refusals` | `id` | `text COLLATE "C"` | not null | `reward_key_refusals_pkey` | ObjectId | The document id. |
| `__v` | - | - | - | - | - | Number | Not stored: the Mongoose version key. |

### `reward_key_releases`

| Field | Table | Column | Type | Null | Unique key | MongoDB | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `idempotency_key` | `reward_key_releases` | `idempotency_key` | `text COLLATE "C"` | not null | `uniq_reward_key_release_key` | String |  |
| `user_id` | `reward_key_releases` | `user_id` | `text COLLATE "C"` | not null | - | ObjectId |  |
| `refusal_code` | `reward_key_releases` | `refusal_code` | `text` | not null | - | String |  |
| `asked_by_id` | `reward_key_releases` | `asked_by_id` | `text` | not null | - | String |  |
| `asked_by` | `reward_key_releases` | `asked_by` | `text` | not null | - | String |  |
| `released_by_id` | `reward_key_releases` | `released_by_id` | `text` | not null | - | String |  |
| `released_by` | `reward_key_releases` | `released_by` | `text` | not null | - | String |  |
| `reason` | `reward_key_releases` | `reason` | `text` | not null | - | String |  |
| `released_at` | `reward_key_releases` | `released_at` | `timestamp with time zone` | not null | - | Date |  |
| `_id` | `reward_key_releases` | `id` | `text COLLATE "C"` | not null | `reward_key_releases_pkey` | ObjectId | The document id. |
| `createdAt` | `reward_key_releases` | `created_at` | `timestamp with time zone` | null | - | Date | Mongoose timestamps. |
| `updatedAt` | `reward_key_releases` | `updated_at` | `timestamp with time zone` | null | - | Date | Mongoose timestamps. |
| `__v` | - | - | - | - | - | Number | Not stored: the Mongoose version key. |

### `withdraw_fee_coupons`

| Field | Table | Column | Type | Null | Unique key | MongoDB | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `code` | `withdraw_fee_coupons` | `code` | `text COLLATE "C"` | not null | `code_1` | String | The schema's `unique: true`. Mongoose uppercases and trims; the key compares case, as on MongoDB. |
| `name` | `withdraw_fee_coupons` | `name` | `text` | not null | - | String |  |
| `description` | `withdraw_fee_coupons` | `description` | `text` | null | - | String |  |
| `discount_mode` | `withdraw_fee_coupons` | `discount_mode` | `text` | not null | - | String |  |
| `discount_value` | `withdraw_fee_coupons` | `discount_value` | `exact_decimal` | not null | - | Number | A fixed amount or a percent, by `discount_mode`. Mongoose default 0. Exact decimal (D11). |
| `currency` | `withdraw_fee_coupons` | `currency` | `text` | not null | - | String | Mongoose default 'THB'. |
| `start_at` | `withdraw_fee_coupons` | `start_at` | `timestamp with time zone` | not null | - | Date |  |
| `end_at` | `withdraw_fee_coupons` | `end_at` | `timestamp with time zone` | not null | - | Date |  |
| `disabled` | `withdraw_fee_coupons` | `disabled` | `boolean` | null | - | Boolean | Mongoose default false. |
| `quantity` | `withdraw_fee_coupons` | `quantity` | `integer` | null | - | Number |  |
| `quantity_used` | `withdraw_fee_coupons` | `quantity_used` | `integer` | not null | - | Number | Mongoose default 0. |
| `unlimited_quantity` | `withdraw_fee_coupons` | `unlimited_quantity` | `boolean` | null | - | Boolean | Mongoose default true. |
| `usage_per_user` | `withdraw_fee_coupons` | `usage_per_user` | `integer` | not null | - | Number | Mongoose default 1. |
| `applies_to` | `withdraw_fee_coupons` | `applies_to` | `text[]` | null | - | [String] | Mongoose default ['bank_transfer']. |
| `min_withdraw_amount` | `withdraw_fee_coupons` | `min_withdraw_amount` | `exact_decimal` | null | - | Number | Exact decimal (D11). |
| `_id` | `withdraw_fee_coupons` | `id` | `text COLLATE "C"` | not null | `withdraw_fee_coupons_pkey` | ObjectId | The document id. |
| `createdAt` | `withdraw_fee_coupons` | `created_at` | `timestamp with time zone` | null | - | Date | Mongoose timestamps. |
| `updatedAt` | `withdraw_fee_coupons` | `updated_at` | `timestamp with time zone` | null | - | Date | Mongoose timestamps. |
| `__v` | - | - | - | - | - | Number | Not stored: the Mongoose version key. |

### `withdraw_fee_coupon_redemptions`

| Field | Table | Column | Type | Null | Unique key | MongoDB | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `coupon_id` | `withdraw_fee_coupon_redemptions` | `coupon_id` | `text COLLATE "C"` | not null | `coupon_id_1_user_id_1_withdraw_id_1` | ObjectId (Mixed path) | An ObjectId or a string in MongoDB; the hex text here. |
| `user_id` | `withdraw_fee_coupon_redemptions` | `user_id` | `text COLLATE "C"` | not null | `coupon_id_1_user_id_1_withdraw_id_1` | ObjectId (Mixed path) | An ObjectId or a string in MongoDB; the hex text here. |
| `withdraw_id` | `withdraw_fee_coupon_redemptions` | `withdraw_id` | `text COLLATE "C"` | not null | `coupon_id_1_user_id_1_withdraw_id_1` | ObjectId (Mixed path) | An ObjectId or a string in MongoDB; the hex text here. |
| `code_snapshot` | `withdraw_fee_coupon_redemptions` | `code_snapshot` | `text` | not null | - | String |  |
| `base_fee` | `withdraw_fee_coupon_redemptions` | `base_fee` | `exact_decimal` | not null | - | Number | Exact decimal (D11). |
| `discount_amount` | `withdraw_fee_coupon_redemptions` | `discount_amount` | `exact_decimal` | not null | - | Number | Exact decimal (D11). |
| `final_fee` | `withdraw_fee_coupon_redemptions` | `final_fee` | `exact_decimal` | not null | - | Number | Exact decimal (D11). |
| `_id` | `withdraw_fee_coupon_redemptions` | `id` | `text COLLATE "C"` | not null | `withdraw_fee_coupon_redemptions_pkey` | ObjectId | The document id. |
| `createdAt` | `withdraw_fee_coupon_redemptions` | `created_at` | `timestamp with time zone` | null | - | Date | Mongoose timestamps. |
| `updatedAt` | `withdraw_fee_coupon_redemptions` | `updated_at` | `timestamp with time zone` | null | - | Date | Mongoose timestamps. |
| `__v` | - | - | - | - | - | Number | Not stored: the Mongoose version key. |

### `gogopass_benefit_redemptions`

| Field | Table | Column | Type | Null | Unique key | MongoDB | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `user_id` | `gogopass_benefit_redemptions` | `user_id` | `text COLLATE "C"` | not null | `uniq_gogopass_monthly_benefit_slot` | ObjectId (Mixed path) | An ObjectId or a string in MongoDB; the hex text here. |
| `membership_id` | `gogopass_benefit_redemptions` | `membership_id` | `text COLLATE "C"` | not null | - | ObjectId (Mixed path) | An ObjectId or a string in MongoDB; the hex text here. |
| `withdraw_id` | `gogopass_benefit_redemptions` | `withdraw_id` | `text COLLATE "C"` | not null | `uniq_gogopass_withdraw_benefit` | ObjectId (Mixed path) | An ObjectId or a string in MongoDB; the hex text here. |
| `benefit_key` | `gogopass_benefit_redemptions` | `benefit_key` | `text COLLATE "C"` | not null | `uniq_gogopass_monthly_benefit_slot`, `uniq_gogopass_withdraw_benefit` | String |  |
| `period_start` | `gogopass_benefit_redemptions` | `period_start` | `timestamp with time zone` | not null | `uniq_gogopass_monthly_benefit_slot` | Date |  |
| `period_end` | `gogopass_benefit_redemptions` | `period_end` | `timestamp with time zone` | not null | - | Date |  |
| `slot` | `gogopass_benefit_redemptions` | `slot` | `integer` | not null | `uniq_gogopass_monthly_benefit_slot` | Number |  |
| `base_fee` | `gogopass_benefit_redemptions` | `base_fee` | `exact_decimal` | not null | - | Number | Exact decimal (D11). |
| `discount_amount` | `gogopass_benefit_redemptions` | `discount_amount` | `exact_decimal` | not null | - | Number | Exact decimal (D11). |
| `final_fee` | `gogopass_benefit_redemptions` | `final_fee` | `exact_decimal` | not null | - | Number | Exact decimal (D11). |
| `policy_version` | `gogopass_benefit_redemptions` | `policy_version` | `text` | not null | - | String | Mongoose default 'gogopass-v1'. |
| `_id` | `gogopass_benefit_redemptions` | `id` | `text COLLATE "C"` | not null | `gogopass_benefit_redemptions_pkey` | ObjectId | The document id. |
| `createdAt` | `gogopass_benefit_redemptions` | `created_at` | `timestamp with time zone` | null | - | Date | Mongoose timestamps. |
| `updatedAt` | `gogopass_benefit_redemptions` | `updated_at` | `timestamp with time zone` | null | - | Date | Mongoose timestamps. |
| `__v` | - | - | - | - | - | Number | Not stored: the Mongoose version key. |
