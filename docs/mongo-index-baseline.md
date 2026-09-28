# MongoDB Production Index Baseline (attested 2026-08-16)

This document records the production `listIndexes` inventory attested on
2026-08-16 for the four collections that matter to the growth plan M0 work,
plus the schema-vs-production drift that attestation exposed.

**The rule: comments are not attestation — this document and a live
`listIndexes` are.** A schema declaration in this repo proves nothing about a
deployed collection: several schemas set `autoIndex: false` (declarations are
inert by design), and the `users` collection carries unique indexes that no
schema has ever declared. Before reasoning about any duplicate-key error,
query plan, or "missing" index, read the live indexes.

## Attested inventory

### `users` (~800 docs)

| Index | Key | Options |
| --- | --- | --- |
| `_id_` | `{ _id: 1 }` | — |
| `mobile_1` | `{ mobile: 1 }` | UNIQUE, sparse |
| `uniq_user_verified_phone_e164` | `{ verified_phone_e164: 1 }` | UNIQUE, sparse |
| `phone_1` | `{ phone: 1 }` | UNIQUE, sparse |
| `wallet_address_1` | `{ wallet_address: 1 }` | UNIQUE, sparse |
| `email_1` | `{ email: 1 }` | UNIQUE, sparse |
| `uniq_user_mycashback_linked_id` | `{ mycashback_linked_ids: 1 }` | UNIQUE, partial (`mycashback_linked_ids.0` exists) |
| `uniq_user_id_telegram` | `{ id_telegram: 1 }` | UNIQUE, partial (string `> ''`) |
| `uniq_user_id_line` | `{ id_line: 1 }` | UNIQUE, partial (string `> ''`) |
| `uniq_user_id_google` | `{ id_google: 1 }` | UNIQUE, partial (string `> ''`) |
| `uniq_user_id_facebook` | `{ id_facebook: 1 }` | UNIQUE, partial (string `> ''`) |

**Declared on `UserSchema` but missing from this attestation.** `UserSchema` is
auto-indexed, so these two build on every boot where they are absent. They are
listed here so the inventory is complete, but they are NOT attested: confirm
them with `listIndexes` at the next re-attestation.

| Index | Key | Options | Declared in |
| --- | --- | --- | --- |
| `uniq_user_referral_code` | `{ referral_code: 1 }` | UNIQUE, partial (string `> ''`) | `apps/api/src/user/schemas/user.schema.ts` (#1918) |
| `uniq_user_id_password` | `{ id_password: 1 }` | UNIQUE, partial (string `> ''`) | `apps/api/src/user/schemas/user.schema.ts` (the `uniq_user_${field}` loop) |

### `conversions` (~48.9k docs)

| Index | Key | Options |
| --- | --- | --- |
| `_id_` | `{ _id: 1 }` | — |
| `merchant_id_1` | `{ merchant_id: 1 }` | — |
| `user_id_1` | `{ user_id: 1 }` | — |
| `conversion_status_1` | `{ conversion_status: 1 }` | — |
| `datetime_conversion_1` | `{ datetime_conversion: 1 }` | — |
| `conversion_id_1` | `{ conversion_id: 1 }` | UNIQUE |
| `offer_id_1` | `{ offer_id: 1 }` | — |
| `uniq_conversion_reward_idempotency_key` | `{ reward_idempotency_key: 1 }` | UNIQUE, partial (string `> ''`) — **created 2026-09-11**, see below |

**`uniq_conversion_reward_idempotency_key` was created on 2026-09-11** by
`npm run migrate:reward-conversion-idempotency-index -w apps/api -- --apply ...`
run from a `railway ssh` shell on `gogocash-api` against
`mongodb.railway.internal:27017/gogocash`. The audit found zero duplicate
`reward_idempotency_key` values, and the script re-read `listIndexes` after
creating it (`action: "created", ready: true`). Only then was
`REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY=true` set on the production
`gogocash-api` service, which is what re-enables admin reward grants and quest
rank payouts. Preview has NOT been attested or flagged.

**NO compound `(user_id, conversion_status)` index exists in production**,
despite the declaration in
`apps/api/src/withdraw/schemas/conversion.schema.ts`.

### `user_identities` (0 docs)

| Index | Key | Options |
| --- | --- | --- |
| `_id_` | `{ _id: 1 }` | — |
| `uniq_user_identity` | `{ provider: 1, external_user_id: 1 }` | UNIQUE, partial (`released: false`) |
| `user_identity_user_id` | `{ user_id: 1 }` | — |

### `deeplinks` (~1.3k docs)

| Index | Key | Options |
| --- | --- | --- |
| `_id_` | `{ _id: 1 }` | — |
| `affiliate_destination_identity_unique_v1` | `{ source: 1, user_id: 1, offer_id: 1, merchant_id: 1, destination_hash: 1 }` | UNIQUE, partial (`destination_hash` string, `source` string) |
| `deeplink_owner_offer_merchant_v1` | `{ user_id: 1, offer_id: 1, merchant_id: 1 }` | — |

## Schema vs production drift

| Drift | Collection | Detail | Resolution |
| --- | --- | --- | --- |
| **Declared but ABSENT** | `conversions` | `ConversionSchema.index({ user_id: 1, conversion_status: 1 })` is declared in `conversion.schema.ts` but does not exist in production — `autoIndex: false` makes the declaration inert. The checkWithdraw hot path runs on the single-field `user_id_1` today. | Created only by the controlled migration `npm run migrate:conversion-user-status-index` (`apps/api/scripts/migrate-conversion-user-status-index.ts`; dry-run default, additive-only — it never drops `user_id_1` or `conversion_status_1`, which serve other queries). Not run as of this attestation. Also covered, with the identical name and definition, by `migrate:hot-query-indexes` below. |
| **Migration-owned, NOT created** | `users` | `referral_user_referred_by_v1` — `{ referred_by: 1 }`, partial (`referred_by` `$exists`). Five reads filter this field and all five scan the collection today (#2713): `findAll`, `friendTotals` and `getInsights` in `admin/referrals/referrals.service.ts`, `calculateScore` in `admin/credit-scores/credit-scores.service.ts`, and the customer-facing invited-friends list in `point/point.service.ts`. | Created only by `npm run migrate:referred-by-index -w apps/api -- --apply --confirm-target=<hosts>/<db>` (dry-run default), or by the combined `migrate:hot-query-indexes` runner below, which uses the identical definition. Deliberately NOT declared on `UserSchema`, which is auto-indexed — a declaration would build it unsupervised during a deploy. Not run as of this attestation. |
| **Present but UNDECLARED** | `users` | Four phantom prod-only UNIQUE sparse indexes: `mobile_1`, `phone_1`, `wallet_address_1`, `email_1`. `phone` and `wallet_address` are not even props on the schema. Email uniqueness IS enforced in prod despite no declaration. | Documented in `apps/api/src/user/schemas/user.schema.ts` next to the `mobile` prop. Do not declare them on the (auto-indexed) schema; do not write `''` to any of the four fields — sparse skips only MISSING fields, so `''` is a real value that the first writer claims and every later writer collides on (E11000). Registration dodges `mobile_1` and `email_1` by omitting blank values: `canonicalizeRegistrationUser` (`account-registration.service.ts`) drops any blank or non-string `email`/`mobile` for every registration caller (#2801). Clears go through `$unset`, never `''` or `null` (sparse indexes `null` too): the admin contact editor, admin `update-user`, and `UserService.update()` route blanks through `routeBlankContactsToUnset` (`src/user/unique-contact-fields.ts`, #2812). Blanks already written are reported by `npm run audit:blank-unique-contacts -w apps/api` (read-only) and removed by `npm run cleanup:blank-unique-contacts -w apps/api -- --apply --confirm-target=<hosts>/<db>` (dry-run default). Not run as of this attestation. |

Everything else attested above matches its schema declaration or its
migration-owned contract (`user_identities` indexes were built by migration;
`deeplinks` indexes match `deeplink.schema.ts` and the #1466
`deeplink-identity-index` migration — see
`deeplink-owner-offer-merchant-index-runbook.md`).

## `hasIssuedMint` index check (report only — no code change)

`ConversionIngestService.hasIssuedMint`
(`apps/api/src/involve/conversion-ingest.service.ts`) runs on every postback
ingest with this query shape against `deeplinks`:

```js
{
  // source predicate: for involve it is
  //   { $or: [{ source: 'involve' }, { source: { $exists: false } }, { source: XTRA_CLICK_SOURCE }] }
  // for optimise/accesstrade it is a plain { source } equality
  user_id: ObjectId(userId),   // equality
  offer_id: offerId,           // equality
  merchant_id: merchantId,     // equality
}
```

**Verdict: `deeplink_owner_offer_merchant_v1` serves this query; no new index
is needed for festival-scale postbacks.** The three equality predicates
(`user_id`, `offer_id`, `merchant_id`) are exactly the full key of that plain,
non-partial index, so the planner can satisfy the lookup with an index seek
and apply the `source` predicate as a residual filter on the handful of rows a
single `(user, offer, merchant)` tuple can hold (the deeplink writer upserts
one row per tuple per source rather than one per click). The partial unique
index `affiliate_destination_identity_unique_v1` remains ineligible for the
involve branch — its `partialFilterExpression` requires `source` to be a
string, which the `source: { $exists: false }` legacy branch violates — but
that no longer matters now that the owner index exists.

Note: the doc comment above `hasIssuedMint` in `conversion-ingest.service.ts`
still calls the lookup "**unindexed**" and asks for a follow-up
`(user_id, offer_id)` index. That comment predates the #1466 migration; the
attestation above proves `deeplink_owner_offer_merchant_v1` is live in
production, so the comment is stale (out of scope for this change — flagged
here for a follow-up correction in that file).

## `referred_by` partial filter — why `$exists`, not `$type`/`$gt` (#2713)

`referral_user_referred_by_v1` uses `partialFilterExpression: { referred_by: {
$exists: true } }`, which does **not** match the `{ $type: 'string', $gt: '' }`
convention every unique index on `users` follows. That is deliberate.

MongoDB uses a partial index only when the query predicate contains the filter
expression or a subset of it. Two of the five reads filter
`{ referred_by: { $exists: true, $nin: [null, ''] } }`. That contains
`$exists: true` literally, but it does not imply `$type: 'string'` — a numeric
value would satisfy the `$nin` and fail the `$type`. Under the stricter filter
those two reads would keep collection-scanning while `listIndexes` showed an
index that looked correct.

This is the same trap already recorded above for
`affiliate_destination_identity_unique_v1`, whose `source` string requirement
makes it ineligible for the `source: { $exists: false }` legacy branch. A
partial index is only as useful as the predicates that can reach it.

**Verify after applying, do not assume.** On the target database:

```js
db.users.find({ referred_by: { $exists: true, $nin: [null, ''] }, market: 'TH' })
  .explain('queryPlanner').queryPlanner.winningPlan
```

Expect an `IXSCAN` on `referral_user_referred_by_v1`. A `COLLSCAN` means the
planner rejected it and the index is not earning its write cost.

Check the equality shape too — the other three reads use it, and it reaches the
index by a different rule. `$exists: true` is satisfied by any *non-null match*
on the field rather than by a literal `$exists` clause, and the MongoDB manual
demonstrates that rule with `$regex`, not with equality:

```js
db.users.find({ referred_by: '<some inviter hex id>' })
  .explain('queryPlanner').queryPlanner.winningPlan
```

On a throwaway local MongoDB 8.0.28 database (2026-09-28) the equality shape
did pick `referral_user_referred_by_v1`. That is supporting evidence, not
attestation: repeat the check on the target after applying.

If that one comes back `COLLSCAN` while the `$exists` shape does not, the fix is
to add `referred_by: { $exists: true }` alongside the equality at those three
call sites — a semantic no-op, since equality on a non-null value already
requires the field to exist.

## Pending owner apply: 2026-09 hot-query audit

**Status: pending owner apply. None of these has been created in preview or
production.** The 2026-09 audit found the reads below scanning their
collections. Every index is plain and non-unique except
`referral_user_referred_by_v1`, which is partial. None is unique, so no data
state can block a build and no duplicate audit is needed.

| Collection | Index | Key | Options | Declared | Reads it serves |
| --- | --- | --- | --- | --- | --- |
| `favoriteoffers` | `favorite_offer_user_offer_v1` | `{ user_id: 1, offer_id: 1 }` | — | `FavoriteOfferSchema` (auto-indexed) | `OfferService.favoriteOfferByUser` `findOne`/`deleteOne` `{ user_id, offer_id }`; `getFavoriteOfferByUser` `find`/`countDocuments` `{ user_id }`. The collection had no index beyond `_id`. |
| `offers` | `offer_provider_offer_id_source_v1` | `{ provider_offer_id: 1, source: 1 }` | — | `OfferSchema` (auto-indexed) | Postback fallback `ConversionIngestService.resolveMerchantId` and `hasIssuedMint` (`$or` branch `provider_offer_id`), and `hasManualProviderBinding`. |
| `offers` | `offer_provider_merchant_id_source_v1` | `{ provider_merchant_id: 1, source: 1 }` | — | `OfferSchema` (auto-indexed) | The other `$or` branch of the same two reads. An `$or` is index-served only when every branch has an index. |
| `users` | `referral_user_referred_by_v1` | `{ referred_by: 1 }` | partial (`referred_by` `$exists`) | migration-only (#2713, see above) | The five `referred_by` reads listed in the drift table. |
| `points` | `point_user_type_v1` | `{ user_id: 1, type: 1 }` | — | `PointSchema` (auto-indexed) | `PointService.getPoint` (the `type: 'add'` and `type: 'remove'` sums), per-user quest sums, and the purchase-credit duplicate check. |
| `points` | `point_action_type_created_at_v1` | `{ action: 1, type: 1, createdAt: 1 }` | — | `PointSchema` (auto-indexed) | Quest leaderboard referral-bonus sum `{ action: 'referral', type: 'add', createdAt: range }`. |
| `conversions` | `user_id_1_conversion_status_1` | `{ user_id: 1, conversion_status: 1 }` | — | `ConversionSchema` (`autoIndex: false`, inert) | checkWithdraw (see the drift table). Same contract as `migrate:conversion-user-status-index`. |
| `conversions` | `market_1_conversion_status_1` | `{ market: 1, conversion_status: 1 }` | — | `ConversionSchema` (`autoIndex: false`, inert) | Market-scoped admin ledger (#1890). Same contract as `migrate:money-collection-indexes`. |

The existing `points` index `dashboard_point_created_action_v1` (`{ createdAt: 1,
action: 1 }`, from `migrate:dashboard-indexes`) leads with the range field, so
it does not serve the equality-first leaderboard read above.

**Deploy order matters for the auto-indexed rows.** `favoriteoffers`, `offers`
and `points` are auto-indexed, so the first deploy that contains these
declarations builds any that are missing, unsupervised, at boot. Run the
migration BEFORE promoting that deploy to each environment. The schema
declarations use the same names, so after the migration the boot-time pass is
a no-op rather than an `IndexOptionsConflict`.

**Commands.** Run from a shell that can reach the target (for example
`railway ssh` on `gogocash-api`), with `MONGO_URI` already set in the
environment and an explicit database name in it:

```sh
# 1. Dry run (default). Prints collection, key, name, whether it exists, and
#    approximate size for every index, then the build-impact note. Creates nothing.
npm run migrate:hot-query-indexes -w apps/api

# 2. Apply. The confirm target is printed by the dry run ("Target: ...") and by
#    the refusal message; it is <hosts>/<database> with credentials removed.
npm run migrate:hot-query-indexes -w apps/api -- \
  --apply --confirm-target=<hosts>/<database>

# 3. Re-run the dry run: every row must read READY (or EQUIVALENT).
npm run migrate:hot-query-indexes -w apps/api
```

`--apply` calls `createIndex` only, one index at a time, and re-reads
`listIndexes` after each build before starting the next. It never drops,
hides, or rebuilds an index. It refuses, before creating anything, when any
row is `CONFLICT` (the name is taken by a different definition) or `BLOCKED`
(the collection has a non-simple default collation). A second run is a no-op.

**Build impact.** Index builds on MongoDB 4.2+ hold an exclusive collection
lock only briefly at the start and end, so reads and writes continue during
the scan. Each build scans the whole collection and can use up to
`maxIndexBuildMemoryUsageMegabytes` (200 MB default), which is why the runner
builds one at a time. On a replica set a build commits only when every
data-bearing voting member has finished, so a lagging secondary delays it.
`conversions` (~48.9k docs at the 2026-08-16 attestation) is the largest and
runs last. Run in a low-traffic window.

**Rollback.** None is expected: the change is additive and no query depends on
an index existing. If an index has to go, drop it by name in a reviewed window,
and remove its schema declaration first so the next boot does not rebuild it.

**After applying**, record the date, target and the final dry-run output here,
and move the rows into the attested inventory above.

## How to re-attest

Run `listIndexes` (or `db.<collection>.getIndexes()`) against the production
database for `users`, `conversions`, `user_identities` and `deeplinks` (plus
`points`, `favoriteoffers` and `offers` once the pending rows above are
applied), and update this document with the date and any drift. Do not trust schema
declarations or code comments as a substitute.
