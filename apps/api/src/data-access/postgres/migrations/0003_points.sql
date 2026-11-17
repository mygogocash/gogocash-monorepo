-- The Point rows (#6602 Part 4). One row for each amount of points added to or
-- removed from a member, the same data as the MongoDB collection `points`
-- (point/schemas/point.schema.ts, `timestamps: true`).
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- Rules here are the ones the Mongoose schema enforces, no more. Where this
-- table is stricter or looser than MongoDB, a comment says so and why.

CREATE TABLE points (
  -- The MongoDB `_id`: the 24 character hex form of an ObjectId the adapter
  -- generates itself, converted back on read.
  id text PRIMARY KEY,

  -- `user_id` and `referral_id` are `@Prop({ type: Types.ObjectId })`, which
  -- Mongoose builds as a Mixed path (audit/mixed-object-id-paths.ts): MongoDB
  -- stores an ObjectId as an ObjectId and a string as a string, and the port
  -- contract pins that a string stays a string. One text column cannot tell
  -- the two apart, so each id has a kind column beside it. Looser than the
  -- port types (which say ObjectId), as MongoDB is. Stricter than MongoDB in
  -- one way: a Mixed path would also store a number or a sub-document, and
  -- the adapter refuses anything that is not an ObjectId or a string.
  -- Required on a Mixed path means not null (an empty string passes).
  user_id text NOT NULL,
  user_id_kind text NOT NULL,
  -- `required: false`. Null here is an absent field. Looser than MongoDB in
  -- one way only: MongoDB can tell an absent field from a stored null, this
  -- table cannot, and the port's types do not allow a null.
  referral_id text,
  referral_id_kind text,

  -- Mongoose `Number` is a double (a JS number), and the schema has no
  -- integer, min or max. `double precision` holds every value MongoDB gets
  -- from it: whole, fractional, negative, -0, +-Infinity, and an integer up to
  -- 2^53. `integer`, `bigint` and `numeric` would each refuse or change one of
  -- those, and `pg` returns the last two as strings. NaN is the one value
  -- Mongoose refuses (its Number cast), so a CHECK refuses it here too.
  -- The column keeps -0, but PointPostgresAdapter binds a number as its JS
  -- text, which is '0' for -0, so a Point written through it is stored as 0.
  -- Reads must receive the shortest text that reads back as the same double.
  -- That is what the server sends with extra_float_digits at its default of 1
  -- (seen on the PostgreSQL 18 the specs run on): a session must not lower
  -- it, or amounts are rounded on the way out.
  -- SUM over +Infinity and -Infinity is NaN in SQL, and the table refuses
  -- NaN on write. The application's own sum skips values that are not finite,
  -- so a later sum in SQL must skip them too.
  -- Two decisions are open and are the founder's, with the layer owner
  -- (point.port.ts, #6558): whether to refuse a fraction, and whether amounts
  -- become exact decimals. Either one changes the port's contract and needs
  -- the production values checked first; neither is taken here.
  point double precision NOT NULL,
  -- `required: false`, a Number as well. Null is an absent field.
  conversion_id double precision,

  -- `required: true` on a String: Mongoose refuses the empty string as well as
  -- a missing value, so NOT NULL alone is not enough. `type` is compared by
  -- the index below, so it is `COLLATE "C"`, the byte order MongoDB uses.
  type text COLLATE "C" NOT NULL,
  action text NOT NULL,

  -- `required: false`. Legacy rows have no key. A key is `COLLATE "C"`, so it
  -- compares byte by byte as MongoDB does on every server, whatever the
  -- database's default collation. Stricter than MongoDB in one way: text
  -- cannot hold a NUL character, which a MongoDB string can.
  idempotency_key text COLLATE "C",

  -- Mongoose `timestamps: true`: set on insert (both), and `updated_at` on
  -- each later update, from the application clock. Nullable because MongoDB
  -- allows a row without them (a raw or legacy write). The adapter always
  -- writes both. The `__v` version key of a Mongoose document is not stored:
  -- the port's row type has no such field.
  created_at timestamptz,
  updated_at timestamptz,

  -- `_id` is an ObjectId, and `type: ObjectId` ids are 24 hex characters.
  CONSTRAINT point_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  -- The encoding of the Mixed ids above, not a rule of the Mongoose schema.
  -- A kind is one of two words, an id and its kind are both set or both null,
  -- and an id of kind objectid is 24 hex characters, as the driver writes it.
  CONSTRAINT point_user_id_kind CHECK (user_id_kind IN ('objectid', 'string')),
  CONSTRAINT point_user_id_objectid
    CHECK (user_id_kind <> 'objectid' OR user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT point_referral_id_kind
    CHECK (referral_id_kind IN ('objectid', 'string')),
  CONSTRAINT point_referral_id_pair
    CHECK ((referral_id IS NULL) = (referral_id_kind IS NULL)),
  CONSTRAINT point_referral_id_objectid
    CHECK (referral_id_kind IS DISTINCT FROM 'objectid'
           OR referral_id ~ '^[0-9a-f]{24}$'),
  -- Mongoose's Number cast refuses NaN.
  CONSTRAINT point_point_not_nan CHECK (point <> 'NaN'),
  CONSTRAINT point_conversion_id_not_nan CHECK (conversion_id <> 'NaN'),
  -- `required: true` on a String refuses the empty string.
  CONSTRAINT point_type_present CHECK (type <> ''),
  CONSTRAINT point_action_present CHECK (action <> '')
);

-- The MongoDB unique index `uniq_point_idempotency_key`:
-- `{ idempotency_key: 1 }`, unique, `partialFilterExpression: { idempotency_key:
-- { $type: 'string', $gt: '' } }`. A row with no key, a null key or an empty
-- key is outside it, so any number of them can exist. The column is text, so
-- `$type: 'string'` is `IS NOT NULL`, which `> ''` already implies. A
-- duplicate is reported under this name (the adapter matches it whole).
CREATE UNIQUE INDEX uniq_point_idempotency_key
  ON points (idempotency_key)
  WHERE idempotency_key > '';

-- The MongoDB index `point_user_type_v1`: `{ user_id: 1, type: 1 }`, for the
-- per-member reads of a later Part. Not unique. The port has no such read yet.
-- MongoDB treats an ObjectId and a string of the same 24 characters as two
-- different values. Here both are the same text, told apart by user_id_kind,
-- so the kind is part of the index and every per-member read must name it.
CREATE INDEX point_user_type_v1 ON points (user_id, user_id_kind, type);
