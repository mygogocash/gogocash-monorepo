-- The daily check-in first-claim fence (#6602 Part 3, #6610). One row for each
-- member who has ever started a first claim, the same data as the MongoDB
-- collection `daily_checkin_first_claim_fences`
-- (schemas/daily-checkin-fence.schema.ts).
--
-- Only a member's FIRST claim (one with no earlier check-in row) writes it,
-- inside the claim's transaction. Two first claims for adjacent days have no
-- earlier row to write in common, so nothing made them conflict and both
-- planned Day 1. Both now write this member's one row, so the second must
-- wait for the first and then fail with a serialization error, which the
-- transaction adapter re-runs (see fenceFirstClaim in
-- daily-checkin.postgres.adapter.ts).
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path, as for 0002. There is no time column on purpose: the
-- row carries nothing a claim reads.

CREATE TABLE daily_checkin_first_claim_fences (
  -- The member, an ObjectId in MongoDB (a ref to User), stored in the same
  -- hex form as daily_checkins.user_id. No foreign key: the MongoDB schema has
  -- none, and the member's check-in rows may not exist yet.
  --
  -- The primary key takes the role of the MongoDB unique index
  -- `uniq_daily_checkin_fence_user` (user_id), under the same name, so
  -- `INSERT ... ON CONFLICT (user_id)` has a unique index to arbitrate on and
  -- a second row for one member is impossible.
  user_id text NOT NULL,
  -- How many first-claim transactions have written this row. The statement
  -- increments it, so every claim writes a changed value, as the MongoDB
  -- `$inc` on the `claims` field does. (PostgreSQL writes a new row version
  -- even for an update that changes nothing; the counter keeps the intent
  -- explicit and the two stores alike.)
  claims integer NOT NULL,

  CONSTRAINT uniq_daily_checkin_fence_user PRIMARY KEY (user_id),
  -- `type: ObjectId`: Mongoose casts to a 24 character hex value.
  CONSTRAINT daily_checkin_fence_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  -- `min: 0` on `claims`.
  CONSTRAINT daily_checkin_fence_claims_min CHECK (claims >= 0)
);
