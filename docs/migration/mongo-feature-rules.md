# MongoDB-only features: one rule per kind

Part of the Neon move, Stage 0 (#6362, plan on #2137). The list of every use is [mongo-feature-inventory.md](mongo-feature-inventory.md), rebuilt by `npm run audit:mongo-feature-inventory -w gogocash-api`.

Each rule below says what the Postgres side does for one kind of MongoDB feature, with one example from the code. Line numbers are those of main at `e57f623e6`; the function name is the lasting reference. The SQL is plain SQL to show the shape. Table and column names in it are illustrative: the schema is not designed here, and no library is chosen here (that is D6, #6341).

No change stream, geo query, text index or graph lookup is used, so there is no rule for those.

## 1. An aggregation with a join or groups

**Rule:** one SQL query, owned by the adapter of the module that runs it. The pipeline is not translated stage by stage. A `$facet` becomes one query per facet, or one query with filtered aggregates when every facet reads the same rows.

**Example:** `OpsDailyReportService.readUnsentClaims`, `apps/api/src/ops-alert/ops-daily-report.service.ts:680`. Stages: `$match`, `$group`, `$lookup`, `$project`.

```sql
SELECT o.id,
       count(*)                                  AS count,
       min(m.created_at)                         AS oldest,
       coalesce(o.offer_name_display, o.offer_name) AS offer_name
FROM mission_orders m
LEFT JOIN offers o ON o.id = m.offer_id
WHERE m.status = 'pending'
GROUP BY o.id, o.offer_name_display, o.offer_name;
```

The pipeline also takes the first snapshot name per group (`$first`). In SQL that needs a stated order (`DISTINCT ON` or an ordered aggregate); the adapter's test fixes which row is "first".

## 2. A raw driver call

**Rule:** it moves behind the data-access layer like a model call. Nothing outside the layer holds a collection. The index migrations that read and create indexes through the driver do not move: they are replaced by the schema migrations.

**Example:** the same function, `ops-daily-report.service.ts:681`, reaches `missionorders` through `this.offerModel.db.collection(MISSION_ORDER_COLLECTION)`. It becomes a method on the adapter that owns that table, called by the report.

## 3. An expiry index

**Rule:** a scheduled delete with the same time, run under the job lock (#6357), with a test that a row past its time is gone after one run and a row inside its time is kept. Until the job runs, an expired row still exists, so every read that relies on expiry must also filter on the time. MongoDB's own deletion is also late by up to about a minute, so code that is correct today already filters or tolerates a late row; the adapter keeps that filter.

There are two forms, and the list shows which one each index is:

- **Time 0:** the field holds the moment of deletion. `DELETE FROM referral_link_opens WHERE expires_at <= now();` Example: `ReferralLinkOpenSchema`, `apps/api/src/user/schemas/referral-link-open.schema.ts:97`.
- **A fixed time after a date:** `DELETE FROM siwe_nonces WHERE created_at <= now() - interval '5 minutes';` Example: `SiweNonceSchema`, `apps/api/src/auth/schemas/siwe-nonce.schema.ts:56`, time `SIWE_NONCE_TTL_SECONDS` (5 minutes).

These times are the retention times the privacy notice states. The list goes to #6351 to be compared with it.

## 4. A pattern match or a case-insensitive match

**Rule:** state the operator and the index that serves it, per query. A case-insensitive "contains" search uses `ILIKE '%...%'` with a trigram index (`pg_trgm`) where the table is large enough to need one. A case-insensitive equality (today a collation) uses a `citext` column or an index on `lower(column)`, and a unique rule under a collation becomes a unique index on the same expression. The escaping of the member's input stays in the service.

**Examples:**

- Pattern match: `OfferService.findAll`, `apps/api/src/offer/offer.service.ts:1092`: `{ offer_name: { $regex: safeSearch, $options: 'i' } }` becomes `offer_name ILIKE '%' || $1 || '%'`, with `%` and `_` in `$1` escaped.
- Collation: `AdminInviteService.invite`, `apps/api/src/admin/admin-invite.service.ts:216`: `.collation({ locale: 'en', strength: 2 })` on an email lookup becomes `WHERE lower(email) = lower($1)` on a unique index over `lower(email)`.

## 5. A free-form field

**Rule:** a `jsonb` column. The adapter lists the keys the code reads, and a key that is filtered or sorted on becomes a real column. Nothing queries inside the JSON without that list.

**Example:** `MemberMerge`, `apps/api/src/admin/member-merge/schemas/member-merge.schema.ts:77`: `@Prop({ type: Object, required: true })`.

## 6. An increment or a find-and-update

**Rule:** one atomic statement: `UPDATE ... SET n = n + 1 WHERE <the same guard> RETURNING *`. The guard that is in the MongoDB filter stays in the `WHERE`. A read followed by a write is not an equivalent. "No row returned" keeps the meaning it has today (the guard did not hold). An upsert becomes `INSERT ... ON CONFLICT`.

**Example:** `apps/api/src/auth/otp.service.ts:262`: `findOneAndUpdate` with `{ $inc: { attempts: 1 } }`, guarded by `attempts < EMAIL_OTP_MAX_ATTEMPTS` and an unexpired code.

```sql
UPDATE email_otps
SET attempts = attempts + 1
WHERE email = $1 AND verified = false AND expires_at > now() AND attempts < $2
RETURNING *;
```

## 7. A populate

**Rule:** a join in the adapter's query, or a second query by the ids, chosen per call. The service receives the same shape it receives today.

**Example:** `MembershipService.getMembers`, `apps/api/src/admin/membership/membership.service.ts` (two calls in that function).

## Not decided here

- The library (D6, #6341) and the schema.
- Which large tables need a trigram index. That needs row counts from production.
- Whether any expiry time differs from the privacy notice (#6351).
