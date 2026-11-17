-- The daily check-in rows (#6602 Part 3). One row for each member for each
-- Bangkok day they claimed Daily Rewards, the same data as the MongoDB
-- collection `daily_checkins` (schemas/daily-checkin.schema.ts).
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- Rules here are the ones the Mongoose schema enforces, no more. Rules the
-- MongoDB side does not have are left out on purpose, so a row that one store
-- accepts the other accepts too.

CREATE TABLE daily_checkins (
  -- The MongoDB `_id`. The port's row type carries ObjectId values and this
  -- Part does not change the port, so the adapter writes the 24 character
  -- hex form of an ObjectId it generates itself, and converts back on read.
  id text PRIMARY KEY,
  -- The member, an ObjectId in MongoDB (a ref to User), stored in the same
  -- hex form. No foreign key: the MongoDB schema has none.
  user_id text NOT NULL,
  -- Asia/Bangkok calendar day, `YYYY-MM-DD`. MongoDB compares and sorts these
  -- strings byte by byte (its default collation), and the adapter's `<=` bound
  -- and `ORDER BY day_key` rely on that. The throwaway test server uses the C
  -- locale, but a hosted database may default to another collation, which
  -- orders by language rules. The column is declared COLLATE "C" so every
  -- server orders and compares it as MongoDB does.
  day_key text COLLATE "C" NOT NULL,
  -- Day key of the cycle's Day 1. Same collation, so it compares like day_key.
  cycle_id text COLLATE "C" NOT NULL,
  -- The three counts are whole numbers. Stricter than MongoDB in one way:
  -- Mongoose `Number` would store 1.5 or a value above 2^31, and `integer`
  -- refuses both. The service only writes whole numbers from the schedule.
  cycle_day integer NOT NULL,
  -- Consecutive claimed days including this one (spans cycles).
  streak_length integer NOT NULL,
  -- Base points granted.
  points integer NOT NULL,
  schedule_version text NOT NULL,
  -- `daily_checkin:{userId}:{dayKey}`, the points row's idempotency key.
  point_idempotency_key text NOT NULL,
  -- The claim's fence: the day key of the claim planned from this row. Null
  -- means the field is not stored; the adapter leaves the key out of the row
  -- it returns then, as MongoDB does.
  -- Stricter than MongoDB in one way: the fence is written there by an
  -- update that runs no validators, so MongoDB would store a malformed value;
  -- the format CHECK below refuses one. The service writes a Bangkok day key.
  next_day_key text COLLATE "C",
  -- Mongoose `timestamps: { createdAt: true, updatedAt: false }`: set once, on
  -- insert, from the application clock. There is no updated_at, as in
  -- MongoDB. Nullable because the port's row type has an optional createdAt
  -- and MongoDB allows a row without one. The adapter always writes it.
  created_at timestamptz,

  -- The role of the MongoDB unique index `uniq_daily_checkin_user_day`
  -- (user_id, day_key). It also serves the adapter's reads of one member's
  -- rows ordered by day, in either direction.
  CONSTRAINT uniq_daily_checkin_user_day UNIQUE (user_id, day_key),

  -- `type: ObjectId`: Mongoose casts to a 24 character hex value.
  CONSTRAINT daily_checkin_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT daily_checkin_user_id_objectid CHECK (user_id ~ '^[0-9a-f]{24}$'),
  -- `match: /^\d{4}-\d{2}-\d{2}$/` on day_key, cycle_id and next_day_key.
  CONSTRAINT daily_checkin_day_key_format
    CHECK (day_key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  CONSTRAINT daily_checkin_cycle_id_format
    CHECK (cycle_id ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  CONSTRAINT daily_checkin_next_day_key_format
    CHECK (next_day_key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  -- `min`/`max` of the schema.
  CONSTRAINT daily_checkin_cycle_day_range CHECK (cycle_day BETWEEN 1 AND 7),
  CONSTRAINT daily_checkin_streak_length_min CHECK (streak_length >= 1),
  CONSTRAINT daily_checkin_points_range CHECK (points BETWEEN 1 AND 50),
  -- `required: true` on a String: Mongoose refuses the empty string as well as
  -- a missing value, so NOT NULL alone is not enough.
  CONSTRAINT daily_checkin_schedule_version_present
    CHECK (schedule_version <> ''),
  CONSTRAINT daily_checkin_point_key_present
    CHECK (point_idempotency_key <> '')
);
