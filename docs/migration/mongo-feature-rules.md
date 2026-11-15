# MongoDB-only features: one rule per kind

Part of the Neon move, Stage 0 (#6362, plan on #2137). The list of every use is [mongo-feature-inventory.md](mongo-feature-inventory.md), rebuilt by `npm run audit:mongo-feature-inventory -w gogocash-api`.

Each rule below says what the Postgres side does for one kind of MongoDB feature, with one example from the code. Line numbers are those of main at `e57f623e6`; the function name is the lasting reference. The SQL is plain SQL to show the shape. Table and column names in it are illustrative: the schema is not designed here, and no library is chosen here (that is D6, #6341).

No change stream, geo query, text index or graph lookup is used, so there is no rule for those.

## 1. An aggregation with a join or groups

**Rule:** one SQL query, owned by the adapter of the module that runs it. The pipeline is not translated stage by stage. A `$facet` becomes one query per facet, or one query with filtered aggregates when every facet reads the same rows. A `$unionWith` becomes a `UNION ALL` of the two tables' queries, with each side cut to its page before the union where the pipeline does that. The list gives the stages of every pipeline in production today, also of one that is built in a variable, by a helper, or handed to a function that runs it (the caller's row then names that function). A row marked `not followed` holds only what the scan could read: read that pipeline in the code. What the scan cannot follow is listed in S0.22 of [stage-0-evidence.md](stage-0-evidence.md).

**Example:** `OpsDailyReportService.readUnsentClaims`, `apps/api/src/ops-alert/ops-daily-report.service.ts:680`. Stages: `$match`, `$group`, `$lookup`, `$project`, `$sort`.

```sql
SELECT m.offer_id,
       count(*)                                     AS count,
       min(m.created_at)                            AS oldest,
       coalesce(o.offer_name_display, o.offer_name) AS offer_name
FROM mission_orders m
LEFT JOIN offers o ON o.id = m.offer_id
WHERE m.status = 'pending'
GROUP BY m.offer_id, o.offer_name_display, o.offer_name;
```

The group key is the order's own `offer_id`, as in the pipeline, so orders whose offer no longer exists stay in their own groups. The sketch leaves out two things the adapter must keep: the sort the pipeline applies after the group, and the snapshot name and source it takes from the first row of each group (`$first`). In SQL "first" needs a stated order (`DISTINCT ON` or an ordered aggregate); the adapter's parity test fixes which row that is.

## 2. A raw driver call

**Rule:** it moves behind the data-access layer like a model call. Nothing outside the layer holds a collection. The index migrations that read and create indexes through the driver do not move: they are replaced by the schema migrations.

**Example:** the same function, `ops-daily-report.service.ts:682`, reaches `missionorders` through `this.offerModel.db.collection(MISSION_ORDER_COLLECTION)`. It becomes a method on the adapter that owns that table, called by the report.

## 3. An expiry index

**Rule:** a scheduled delete with the same time, run under the job lock (#6357), with a test that a row past its time is gone after one run and a row inside its time is kept. Until the job runs, an expired row still exists, so every read that relies on expiry must also filter on the time. MongoDB does not delete at the exact moment either (its documentation says the background task runs every 60 seconds and can fall behind), so each Part checks whether the read already filters on the time and adds the filter where it does not.

**A partial index expires only the rows its filter matches.** Three indexes are partial (the list's last column shows the filter): `AffiliateMintReservationSchema` (only four statuses, `apps/api/src/involve/schemas/affiliate-mint-reservation.schema.ts:172`), `GototrackActivationEventSchema` (one source only, `apps/api/src/gototrack/schemas/gototrack-activation-event.schema.ts:103`) and `TrackingTapSchema` (`apps/api/src/tracking-tap/schemas/tracking-tap.schema.ts:205`). The delete keeps that filter in its `WHERE`, and the test includes a row past its time that the filter leaves out and that must stay.

There are two forms, and the list shows which one each index is:

- **Time 0:** the field holds the moment of deletion. `DELETE FROM referral_link_opens WHERE expires_at <= now();` Example: `ReferralLinkOpenSchema`, `apps/api/src/user/schemas/referral-link-open.schema.ts:97`.
- **A fixed time after a date:** `DELETE FROM siwe_nonces WHERE created_at <= now() - interval '5 minutes';` Example: `SiweNonceSchema`, `apps/api/src/auth/schemas/siwe-nonce.schema.ts:56`, time `SIWE_NONCE_TTL_SECONDS` (5 minutes).

These times are the retention times the privacy notice states. The list goes to #6351 to be compared with it.

## 4. A pattern match or a case-insensitive match

**Rule:** state the operator and the index that serves it, per query. A case-insensitive "contains" search uses `ILIKE '%...%'` with a trigram index (`pg_trgm`) where the table is large enough to need one. A case-insensitive equality (today a collation) uses a `citext` column or an index on `lower(column)`, and a unique rule under a collation becomes a unique index on the same expression. The escaping of the member's input stays in the service but changes: today it escapes the characters of a regular expression; for `LIKE` it must escape `%`, `_` and the escape character.

**Examples:**

- Pattern match: `OfferService.findAll`, `apps/api/src/offer/offer.service.ts:1092`: `{ offer_name: { $regex: safeSearch, $options: 'i' } }` becomes `offer_name ILIKE '%' || $1 || '%'`, with `%` and `_` in `$1` escaped.
- Collation: `AdminInviteService.invite`, `apps/api/src/admin/admin-invite.service.ts:216`: `.collation({ locale: 'en', strength: 2 })` on an email lookup becomes `WHERE lower(email) = lower($1)` on a unique index over `lower(email)`.

## 5. A free-form field

**Rule:** a `jsonb` column. The adapter lists the keys the code reads, and a key that is filtered or sorted on becomes a real column. Nothing queries inside the JSON without that list.

**Example:** `MemberMerge`, `apps/api/src/admin/member-merge/schemas/member-merge.schema.ts:77`: `@Prop({ type: Object, required: true })`.

## 6. An increment or a find-and-update

**Rule:** one atomic statement that changes **at most one row**, as `findOneAndUpdate` does. A read followed by a write is not an equivalent. "No row returned" keeps the meaning it has today (the guard did not hold). An upsert becomes `INSERT ... ON CONFLICT`.

`findOneAndUpdate` changes one document, the first in the `sort` order when there is one. A plain `UPDATE ... WHERE <guard>` changes every row the guard matches. So there are three cases, and each Part says which one its call is:

- **The guard includes a unique key.** Then at most one row can match, and `UPDATE ... SET n = n + 1 WHERE <the same guard> RETURNING *` is the same thing. The Part names the unique key.
- **The guard can match many rows and every worker must act on the same row (a "latest" pointer, a counter row picked by a sort).** Pick the one row first with `FOR UPDATE`, without `SKIP LOCKED`: a second worker then waits for the first. With `SKIP LOCKED` it would get no row, or a different one. After the wait Postgres checks the guard again on that row, so the second worker can get no row where MongoDB would have looked for the next match: the Part states which of the two the caller needs, and tests it with two workers. The sorted leases named below were read for this page and none is of this kind; the other find-and-update calls were not all read, so a Part that meets one says so.
- **The guard can match many rows and any one will do (a lease, a queue, "the oldest due").** Pick the one row first, in the same statement, in the same order, skipping rows another worker holds:

```sql
UPDATE t SET ...
WHERE id = (
  SELECT id FROM t
  WHERE <the same guard>
  ORDER BY <the same sort>
  LIMIT 1
  FOR UPDATE SKIP LOCKED
)
RETURNING *;
```

**Example, unique key:** `apps/api/src/auth/otp.service.ts:262`: `findOneAndUpdate` with `{ $inc: { attempts: 1 } }`, guarded by `attempts < EMAIL_OTP_MAX_ATTEMPTS` and an unexpired code. It is safe as one `UPDATE` only because `email` is unique (`apps/api/src/auth/schemas/email-otp.schema.ts:9`). The code compares the expiry with the API's clock (`new Date()`); the sketch uses the database's `now()`. Each Part says which clock it uses and keeps one per table.

```sql
UPDATE email_otps
SET attempts = attempts + 1
WHERE email = $1 AND verified = false AND expires_at > now() AND attempts < $2
RETURNING *;
```

**Example, a lease (a money path):** `ScheduledRewardPayoutService.claim`, `apps/api/src/admin/rewards/scheduled-reward-payout.service.ts:253`: it takes the oldest due payout no worker holds, sets a lease and counts the try, with `sort: { pay_at: 1, _id: 1 }`. Written as a plain `UPDATE ... WHERE status = 'scheduled' AND pay_at <= $1 ...` it would lease every due payout with one token and raise `attempts` on all of them.

```sql
UPDATE scheduled_rewards
SET lease_token = $1, lease_expires_at = $2, attempts = attempts + 1
WHERE id = (
  SELECT id FROM scheduled_rewards
  WHERE status = 'scheduled' AND pay_at <= $3 AND id <> ALL($4)
    AND (lease_expires_at IS NULL OR lease_expires_at <= $5)
  ORDER BY pay_at, id
  LIMIT 1
  FOR UPDATE SKIP LOCKED
)
RETURNING *;
```

**The other calls counted with this kind.** `findOneAndDelete` and `findByIdAndDelete` (15 calls, for example the one-time use of a sign-in nonce at `apps/api/src/auth/auth.service.ts:2865`) become `DELETE ... WHERE <the same guard> RETURNING *` when the guard includes a unique key, and the `WHERE id = (SELECT ... LIMIT 1 FOR UPDATE ...)` form when it does not. A `findOneAndUpdate` with `upsert: true` becomes `INSERT ... ON CONFLICT (<key>) DO UPDATE ... RETURNING *`: `ON CONFLICT` needs a unique index on exactly the key the MongoDB filter matches on, so the Part names that key and the migration creates the index. No production file calls `findOneAndReplace` today.

A cross-review found this sorted lease in at least 11 files: the scheduled reward payout, the analytics, quest, campaign and push outbox consumers, the notification campaign service, the PostHog person deletion, the Expo receipt reconciler, the provisional score worker, the member-merge late sweep and the Involve tracking liveness check. Table and column names in the sketches are illustrations; Stage 1 names them.

## 7. A populate

**Rule:** a join in the adapter's query, or a second query by the ids, chosen per call. The service receives the same shape it receives today.

**Example:** `MembershipService.getMembers`, `apps/api/src/admin/membership/membership.service.ts:413` and `:414` (two calls in that function).

## 8. The kinds with no rule of their own

The scan also counts upserts, bulk writes, `distinct`, array matches (`$elemMatch`, `arrayFilters`) and expression filters (`$expr`). They follow rule 6 (an upsert is `INSERT ... ON CONFLICT`), a multi-row statement or a batch inside one transaction (a bulk write), `SELECT DISTINCT`, and a plain `WHERE` on a child table or a JSON path (an array match, an expression). No worked example is given here; #6344 samples them.

Transactions are listed by #6347, not here.

## Not in the list

A cross-review named three MongoDB-specific forms the scan does not look for. Each needs its own answer in Stage 1:

- **Mongoose query middleware.** `apps/api/src/pdpa/schemas/pdpa-consent.schema.ts:95` and `apps/api/src/legal-documents/schemas/terms-decision.schema.ts:55` refuse updates and deletes with `pre(...)` hooks, which makes those rows append-only. Postgres needs a trigger, or `UPDATE` and `DELETE` revoked from the application's role.
- **The audit helpers.** The scan skips `apps/api/src/audit/`, so two driver uses in count helpers that run against production are not rows: `audit/mixed-object-id-strings.ts` and `audit/sign-in-field-non-strings.ts`.
- **Update pipelines and server time limits.** An update written as a pipeline (`$$NOW`, `$cond`, as the scheduler lock does) and `.maxTimeMS(...)` fit no kind here. The first becomes a `CASE` in the `UPDATE`; the second becomes `statement_timeout` for that query.

## Not decided here

- The library (D6, #6341) and the schema.
- Which large tables need a trigram index. That needs row counts from production.
- Whether any expiry time differs from the privacy notice (#6351).
