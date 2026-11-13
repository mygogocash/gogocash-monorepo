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
| `market_1_conversion_status_1` | `{ market: 1, conversion_status: 1 }` | — **created 2026-10-28**, see below |
| `uniq_referral_bonus_payout` | `{ referral_bonus_payout_key: 1 }` | UNIQUE, partial (`referral_bonus_payout_key` is a string) — **created 2026-10-28**, see below |
| `conversion_order_number_keys_v1` | `{ order_number_keys: 1 }` | multikey (an array of upper-case order numbers); no unique, sparse or partial option — **created 2026-11-13**, see below |

**`uniq_conversion_reward_idempotency_key` was created on 2026-09-11** by
`npm run migrate:reward-conversion-idempotency-index -w apps/api -- --apply ...`
run from a `railway ssh` shell on `gogocash-api` against
`mongodb.railway.internal:27017/gogocash`. The audit found zero duplicate
`reward_idempotency_key` values, and the script re-read `listIndexes` after
creating it (`action: "created", ready: true`). Only then was
`REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY=true` set on the production
`gogocash-api` service, which is what re-enables admin reward grants and quest
rank payouts. Preview has NOT been attested or flagged.

**`market_1_conversion_status_1` and `uniq_referral_bonus_payout` were created on
2026-10-28** by `migrate:money-collection-indexes`, run in the `gogocash-api`
container over `railway ssh` against `mongodb.railway.internal:27017/gogocash`:
a dry run first (both `missing`, no `conflict`; the 12 declared `withdraws`
indexes already `ready`), then `--apply --confirm-audit-reviewed
--confirm-target=mongodb.railway.internal:27017/gogocash` (`applied: true`,
`ready: true`). There were 0 referral bonus rows. `uniq_referral_bonus_payout` is
the referral bonus mint's declared guard against a double payout (#3484).

**`conversion_order_number_keys_v1` was created on 2026-11-13** (#3132) by
`migrate:conversion-order-number-keys-index`, run with `--apply
--confirm-target=mongodb.railway.internal:27017/gogocash` in the run that began
at 07:42 and ended at 07:44 ICT (00:42 to 00:44 UTC). The script read the
indexes back after creating this one and reported `action: "created", ready:
true`, which its check gives only for the exact shape: key
`{ order_number_keys: 1 }`, the simple collation, and no unique, sparse,
partial, hidden or expiry option. A second run reported `action: "ready"`. The
field holds the order numbers a row names, upper case, as `orderNumberKeysOf`
builds them (the key builder the compensation hold and claim-attach share). The
ingest sets it on every write it makes through `storeConversion`.

The backfill came next, after a verified `mongodump` of `gogocash.conversions`:
86,799 documents, equal to the live count before and after the dump, a gzip
integrity check that passed, and a `mongorestore --dryRun` that parsed the
archive. It is kept on the MongoDB volume as
`/data/db/backups/conversions-pre-3132-20261113T0043Z.archive.gz`.
`backfill:conversion-order-number-keys` selects only rows with no
`order_number_keys` field, so it scanned 48,134 of those 86,799 documents (the
rest were already keyed by the ingest). The dry run and the `--apply
--confirm-target` run agreed: 48,040 rows keyed, 94 rows that name no order
number given an empty list, 0 skipped, 0 errors. A second dry run scanned 0
rows.

The admin universal search and the command palette lookup read order numbers on
partner records through this index, each hinted to it by name. If the index is
missing, the hinted read fails, the answer says order numbers could not be read
instead of showing none, and nothing is scanned. The key never finds the 94
empty-list rows. They stay reachable by partner record id, by member, or through
a claim that links them. Rollback, on its own founder go: drop the index, and
`$unset` `order_number_keys` on the keyed rows if needed, or restore from the
dump above. Evidence: the scripts' output as posted on #3132 (2026-11-13, 00:50
UTC). Nothing here was read from production by this change.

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
| **Declared but ABSENT** | `conversions` | `ConversionSchema.index({ user_id: 1, conversion_status: 1 })` is declared in `conversion.schema.ts` but does not exist in production — `autoIndex: false` makes the declaration inert. The checkWithdraw hot path runs on the single-field `user_id_1` today. | Created only by the controlled migration `npm run migrate:conversion-user-status-index` (`apps/api/scripts/migrate-conversion-user-status-index.ts`; dry-run default, additive-only — it never drops `user_id_1` or `conversion_status_1`, which serve other queries). Not run as of this attestation. |
| **Declared but ABSENT** (added 2026-10-17) | `conversions` | `ConversionSchema.index({ aff_sub1: 1, conversion_status: 1 })`. The wallet reads (`POST /withdraw/check`, `POST /withdraw/list-check` and their admin twins) match `$or: [{ user_id }, { aff_sub1 }]`. MongoDB plans an `$or` from indexes only when every branch has one, and no production index starts with `aff_sub1`, so each wallet read scans all ~49k rows. | Created only by `npm run migrate:conversion-aff-sub1-status-index -w apps/api` (`apps/api/scripts/migrate-conversion-aff-sub1-status-index.ts`; dry-run default, additive-only; apply needs `--apply --confirm-audit-reviewed --confirm-target=<hosts>/<db>`). Not run as of 2026-10-17. |
| **Migration-owned, NOT created** | `users` | `referral_user_referred_by_v1` — `{ referred_by: 1 }`, partial (`referred_by` `$exists`). Five reads filter this field and all five scan the collection today (#2713): `findAll`, `friendTotals` and `getInsights` in `admin/referrals/referrals.service.ts`, `calculateScore` in `admin/credit-scores/credit-scores.service.ts`, and the customer-facing invited-friends list in `point/point.service.ts`. | Created only by `npm run migrate:referred-by-index -w apps/api -- --apply --confirm-target=<hosts>/<db>` (dry-run default). Deliberately NOT declared on `UserSchema`, which is auto-indexed — a declaration would build it unsupervised during a deploy. Not run as of this attestation. |
| **Migration-owned, NOT created** (added 2026-10-29) | `users` | `user_retired_password_uids_v1`: `{ retired_password_uids: 1 }` (multikey), partial (`retired_password_uids` `$type: 'string'`), not unique. Registration's #4430 check of retired password logins is hinted to it by name and runs only while `RETIRED_PASSWORD_UIDS_INDEX_READY=true`; without the index that hinted query fails (registration refused), it never scans. | Created only by `npm run migrate:retired-password-uids-index -w apps/api -- --apply --confirm-target=<hosts>/<db>` (dry-run default, additive-only; it also runs the registration lookup once with a probe uid and reports `unusable` if the server refuses it). Deliberately NOT declared on `UserSchema`, which is auto-indexed. Set the flag only after a `ready: true` receipt for that database. Not run as of 2026-10-29. |
| **Migration-owned, NOT created** (added 2026-11-07) | `notificationdeliveries` | `event_key_1_channel_1_createdAt_-1`: `{ event_key: 1, channel: 1, createdAt: -1 }`, not unique. Transactional emails' 30-day counts (`GET /admin/emails/counts`, #5723 slice 2.3) group the member delivery ledger by message and channel over 30 Bangkok days; the ledger's own indexes all lead with `user_id` or the idempotency key, so without this one the read scans the ledger. The ops ledger's declared `{ event_key: 1, createdAt: -1 }` (`opsalertdeliveries`) serves its half. Until both exist the route answers 503 `EMAIL_COUNTS_INDEX_NOT_READY` and reads nothing. | Created only by `npm run migrate:email-count-index -w apps/api -- --apply --confirm-target=<hosts>/<db>` (dry-run default, additive-only; also builds the ops ledger's index if it is somehow missing). Deliberately NOT declared on `NotificationDeliverySchema`, which is auto-indexed: a declaration would build it unsupervised during a deploy. Not run as of this attestation. |
| **Migration-owned, NOT created** (added 2026-11-11) | `notification_skip_counts` | New collection (#5813): how many sends were skipped, and why (opted out, no verified email, a repeat, push not in the rollout, ...), which write no ledger row. One document per Bangkok day, message, channel and reason, raised with `$inc` on an upsert; it holds a day, a catalog key, a channel, a closed-vocabulary reason and a count, never a member id. `NotificationSkipCountSchema` (`autoIndex: false`, `autoCreate: false`) declares no index. Its one index, `notification_skip_count_unique_v1`: `{ day: 1, event_key: 1, channel: 1, reason: 1 }`, UNIQUE, is owned by the migration. Without that unique key two concurrent first skips of one key could each insert a document and the counts would split, so the writer (`NotificationSkipCounterService`) fails closed: it writes nothing and creates no collection until the key exists (it looks again every minute while the key is missing, and re-checks a seen key every five), and `GET /admin/emails/counts` answers `skips_recorded: false` with no skip field. The counts read the key's `day` prefix, bounded by a time limit. | Created only by `npm run migrate:notification-skip-count-index -w apps/api -- --apply --confirm-target=<hosts>/<db>` (dry-run default, additive-only; safe before the collection exists, which it then creates; no audit step, since nothing wrote to it without the key). Running it in an environment is what starts skips being counted there: there is no env switch, on purpose (the notice log, `partner_order_notices`, ships the same way). To stop counting, drop `notification_skip_count_unique_v1`: every writer notices within five minutes and stops, while `GET /admin/emails/counts` keeps showing what was already counted until each API instance restarts (it trusts a key it has seen, as it does the ledgers' indexes) and then answers `skips_recorded: false`. Or revert the PR. The documents are harmless to leave, and running the migration again keeps them and turns counting back on. Not run as of this attestation. |
| **Migration-owned, NOT created** (added 2026-11-10) | `referralvisits` | `referral_visit_code_converted_at`: `{ referral_code: 1, converted_at: -1, _id: -1 }`, partial (`converted_at` `$exists`), not unique. The Invite funnel's code search (`GET /admin/referral-funnel/journeys`, #4971, #5359) reads one invite's joined visits for the last 90 days, newest first, and stops at 500. The declared `referral_visit_code_last_seen` (`{ referral_code, last_seen_at }`) serves neither that filter nor that sort, so without this index MongoDB walks every visit for the code, joined or not, and sorts them in memory. The read is hinted to this index by name. Until it exists the route answers 503 `INVITE_CODE_JOURNEYS_INDEX_NOT_READY` and reads nothing; if it is dropped later the hinted read errors, it never scans. | Created only by `npm run migrate:referral-visit-converted-index -w apps/api -- --apply --confirm-target=<hosts>/<db>` (dry-run default, additive-only: it never drops `referral_visit_code_last_seen`, and a same-name or same-key index with other options is reported as a conflict). Deliberately NOT declared on `ReferralVisitSchema`, which is auto-indexed: a declaration would build it unsupervised during a deploy. Run it before promoting the API that hints it, or the search answers 503 until it runs. See the section below to verify. Not run as of this attestation. |
| **Declared but ABSENT** (added 2026-10-20) | `tracking_taps` | New collection (#2873, #3096). `TrackingTapSchema` (`autoIndex: false`) declares `tracking_tap_retention_expires_at_v1` (TTL on `expires_at`, `expireAfterSeconds: 0`, partial `expires_at` exists; #3109 status-based retention), `tracking_tap_result_time_v1` and `tracking_tap_member_offer_time_v1` (partial, `user_id` exists). Until the TTL exists, tap rows do not expire. The claim tracer hints the other two, and without them it leaves failed taps out. #3109 replaced the earlier `tracking_tap_retention_90d_v1` (TTL 90 days on `occurred_at`), which would delete a tap whose order is still Pending. | Created only by `npm run migrate:tracking-tap-indexes -w apps/api -- --apply --confirm-target=<hosts>/<db>` (dry-run default; safe before the collection exists). After the indexes are verified it stamps `expires_at = occurred_at + 90 days` on rows written before #3109 and then drops `tracking_tap_retention_90d_v1`, the only index it ever drops. Run it with the release that ships tap recording, and before `TRACKING_TAP_ID_SLOT_ENABLED=1`. |
| **Declared but ABSENT** (added 2026-10-20) | `shop_links` | New collection (#2835, admin Shops page). `ShopLinkSchema` (`autoIndex: false`) declares `shop_link_key_unique_v1` (UNIQUE on `shop_key`), `shop_link_involve_shop_unique_v1` (UNIQUE on `involve_shop_id`, partial: `source: 'involve_xtra'` and a numeric id), `shop_link_market_country_enabled_v1` and `shop_link_offer_v1`. Admin shop-link writes and the Xtra import apply answer 503 until both unique indexes exist, so no shop can be saved or imported twice. | Created only by `npm run migrate:shop-link-indexes -w apps/api -- --apply --confirm-target=<hosts>/<db>` (dry-run default, additive-only; safe before the collection exists). Run it with the release that ships the Shops page. |
| **Declared but ABSENT** (added 2026-10-21) | `partner_order_notices` | New collection (#3133, Involve order-notice log). `PartnerOrderNoticeSchema` (`autoIndex: false`) declares `partner_order_notice_retention_365d_v1` (TTL 365 days on `received_at`) and `partner_order_notice_partner_time_v1` (`partner`, `received_at` desc; the 24-hour silence check and the daily totals). Until the TTL exists, notice rows do not expire; until the read index exists, both reads scan this small collection. | Created only by `npm run migrate:partner-order-notice-indexes -w apps/api -- --apply --confirm-target=<hosts>/<db>` (dry-run default, additive-only; safe before the collection exists). Run it with the release that ships the notice log. |
| **Declared but ABSENT** (added 2026-10-21) | `unmapped_rejection_notes`, `rejection_reason_note_maps` | New collections (#3131, rejection reason types). `UnmappedRejectionNoteSchema` and `RejectionReasonNoteMapSchema` (`autoIndex: false`) declare `uniq_unmapped_rejection_note_key` (UNIQUE on `note_key`), `unmapped_rejection_notes_open_recent` (`{ open: 1, last_seen_at: -1 }`) and `uniq_rejection_reason_note_map_key` (UNIQUE on `note_key`). Until the unique indexes exist, a pull and a postback that queue the same note at once can write two list rows for it; mapping the note closes both. Ingest never waits for them. | Created only by `npm run migrate:rejection-reason-indexes -w apps/api -- --apply --confirm-target=<hosts>/<db>` (dry-run default, additive-only; safe before the collections exist). Run it with the release that ships #3131. |
| **Present but UNDECLARED** | `users` | Four phantom prod-only UNIQUE sparse indexes: `mobile_1`, `phone_1`, `wallet_address_1`, `email_1`. `phone` and `wallet_address` are not even props on the schema. Email uniqueness IS enforced in prod despite no declaration. | Documented in `apps/api/src/user/schemas/user.schema.ts` next to the `mobile` prop. Do not declare them on the (auto-indexed) schema; do not write `''` to any of the four fields — sparse skips only MISSING fields, so `''` is a real value that the first writer claims and every later writer collides on (E11000). Registration dodges `mobile_1` and `email_1` by omitting blank values: `canonicalizeRegistrationUser` (`account-registration.service.ts`) drops any blank or non-string `email`/`mobile` for every registration caller (#2801). Clears go through `$unset`, never `''` or `null` (sparse indexes `null` too): the admin contact editor (`UserContactOtpService`) removes cleared fields with `$unset`, and `UserService.update()` routes blanks through `routeBlankContactsToUnset` (`src/user/unique-contact-fields.ts`, #2812). Blanks already written are reported by `npm run audit:blank-unique-contacts -w apps/api` (read-only) and removed by `npm run cleanup:blank-unique-contacts -w apps/api -- --apply --confirm-target=<hosts>/<db>` (dry-run default); the cleanup skips array-valued rows and reports them as `arrayValued`, and never writes them. Not run as of this attestation. |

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

If that one comes back `COLLSCAN` while the `$exists` shape does not, the fix is
to add `referred_by: { $exists: true }` alongside the equality at those three
call sites — a semantic no-op, since equality on a non-null value already
requires the field to exist.

## `referral_visit_code_converted_at` — key, partial and verification (#5359)

The key is `{ referral_code: 1, converted_at: -1, _id: -1 }`. Each part has a job:

- `referral_code` is the equality prefix. The read asks for the code and, when a
  member holds it, that member's id (friends who arrived on a `referral_id`
  link are recorded under it). MongoDB serves two values as one scan each,
  merged in index order (`SORT_MERGE`).
- `converted_at` is the range (the 90-day window) and the sort.
- `_id` is the sort's tiebreak. Without it the plan adds a blocking `SORT` and
  reads every joined row in the window, whatever the 500-row bound. Checked on
  MongoDB 8.3.7 with 700 joined visits for one code: the key without `_id`
  examined all 700 and sorted in memory; with `_id` the read examined 501, the
  limit plus one.

The partial predicate is `converted_at: { $exists: true }`. `$ne: null` cannot
be a partial predicate (the server refuses the index). The one writer of
`converted_at` (`referral-visit-conversion.ts`) sets it with
`converted_user_id` at sign-in and removes `expires_at` in the same write, so
the index holds exactly the converted visits: the TTL deletes strangers' rows
after 90 days, and nothing in this index ever has to be written for them.

**Verify after applying, do not assume.** On the target database, with a real
code and its inviter's member id:

```js
db.referralvisits.find({
  referral_code: { $in: ['<code>', '<inviter hex id>'] },
  converted_user_id: { $ne: null },
  converted_at: { $gte: ISODate('<90 days ago>'), $exists: true },
}).sort({ converted_at: -1, _id: -1 })
  .hint('referral_visit_code_converted_at')
  .limit(501)
  .explain('executionStats')
```

Expect an `IXSCAN` on `referral_visit_code_converted_at` (a `SORT_MERGE` of two
for two values), no `SORT` and no `COLLSCAN`, and `totalDocsExamined` no higher
than 501. A `SORT` stage means the index is not the one in this document.

Size it first with a read-only `db.referralvisits.countDocuments({ converted_at:
{ $exists: true } })`: the build covers only those rows and is online, so
readers and writers carry on.

## How to re-attest

Run `listIndexes` (or `db.<collection>.getIndexes()`) against the production
database for `users`, `conversions`, `user_identities`, and `deeplinks`, and
update this document with the date and any drift. Do not trust schema
declarations or code comments as a substitute.
