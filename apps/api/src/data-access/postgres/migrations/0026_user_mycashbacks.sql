-- The legacy MyCashBack accounts (#6414 Part 4d, DDL only): one row in
-- `user_mycashbacks` for each MongoDB `usermycashbacks` document
-- (user/schemas/user-my-cashback.schema.ts, `UserMyCashback`, `timestamps:
-- true`), and one row in `user_mycashback_balances` for each element of its
-- `balance` array. The readers come in their own slices (#6417 Parts 10b,
-- 14e and 15a, the admin transactions reads, #6414 Part 2c). The API only
-- reads these documents; two operator scripts write them:
-- minimise-usermycashbacks.ts (#2229, `$unset` only) and
-- migrate-mycashback-buyer-id-hash.ts (`$set` of `buyerId`).
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- The rules are those of 0005_core_users.sql (lines 10 to 39), with each
-- departure named where it is made:
-- - Types. A String is text, a Date is timestamptz, a Boolean is boolean.
--   Every Number is exact_decimal: an amount or a score as in 0005, and the
--   small code `creditScoreType` too, because no DTO on main limits it to
--   integers (the coordinator's ruling 1, corrected 29 Nov 2026).
-- - Ids. `_id`, a balance entry's `_id` and `publisherId` (a Mixed id path,
--   audit/mixed-object-id-paths.ts) hold an ObjectId's 24 character
--   lowercase hex, checked. An ObjectId and the same 24 characters stored as
--   a string are one value here.
-- - Null is a field that is not stored, and no column has a default: every
--   Mongoose default (`balance` [], `metadata` and `flags` {}, the false
--   flags, the '' texts, the 0 numbers, the null times) stays the API's.
-- - Departure: two presence markers, `banned_stored` and `balance_stored`.
--   The admin MyCashback users reader (#6417 Part 10b) answers a stored
--   `banned: null` apart from no `banned` (27 recordings) and a stored
--   `balance: []` apart from no `balance` (4 recordings), so NULL, or no
--   entry row, cannot stand for both. Each marker is true when the document
--   holds the key. Like 0003's `user_id_kind`, each is NOT NULL with no
--   default, so a write must say which state it stores.
-- - Departure: nullable although Mongoose says `required`, because a
--   reader's tests store rows without them (the seeds rule of the #6414 Plan
--   addendum) or the legacy rows lack them: `buyerId`, `buyerToken`, and a
--   balance entry's `amount` and `currency`.
-- - The other Mongoose validators and setters stay in the API. `lowercase` on
--   `email` is not repeated: production stores mixed case
--   (mycashback-claim.service.ts reads both casings). Departure: the
--   `gender` enum is a CHECK, as the Plan asks.
-- - Exact-text keys and ids are COLLATE "C", the byte order in which MongoDB
--   compares strings.
-- - `metadata` and `flags` are flattened into prefixed columns. A missing
--   sub-document, an empty one and one holding nulls all read as nulls.
-- - `__v`, the Mongoose version key, is not stored. Fields the schema does
--   not declare are not stored either.
--
-- Sensitive columns. `buyer_token` (a legacy credential-shaped token; admin
-- shows only its last 4 characters) and `withdrawal_password` (a legacy
-- credential) are kept as the copy finds them, in no index and with no
-- default; each reader leaves them out of its default reads. `buyer_id`
-- carries a phone number until migrate-mycashback-buyer-id-hash.ts replaces
-- it. The personal fields minimise-usermycashbacks.ts strips (phone, email,
-- names, the four social handles, address, city, zip code, gender, birth
-- date, picture, note, ban note) and the withdrawal password it clears are
-- all nullable, so its `$unset` is a NULL here.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE user_mycashbacks (
  id text COLLATE "C" PRIMARY KEY,
  -- `tmn.` and a phone number, or that id's keyed hash (`tmn.` and 32
  -- digits, HASHED_BUYER_ID_REGEX in scripts/mycashback-buyer-id-hash.ts).
  -- The readers' tests and the legacy rows also hold other spellings, which
  -- that script classes as look-alike, other prefix, tmn other and other and
  -- leaves for a person to decide, so the only shape rule is "not empty".
  -- Departure: nullable. MongoDB's unique index lets one account lack it, and
  -- the admin MyCashback users recordings store one that does.
  buyer_id text COLLATE "C",
  -- Departure: nullable. The member activity, dashboard, transactions and
  -- PDPA gather contracts store accounts without it.
  buyer_token text,
  phone_number text COLLATE "C",
  email text COLLATE "C",
  publisher_id text COLLATE "C",
  -- True when the document holds a `balance` array, empty or not; its
  -- elements are the rows of user_mycashback_balances. So `balance: []` is
  -- true with no entry row, and no `balance` field is false. A stored null,
  -- which no reader's test or recording holds, is false too, as 0005 folds a
  -- null. The entries' foreign key ties it to the entries (see below).
  balance_stored boolean NOT NULL,
  binded boolean,
  first_name text,
  last_name text,
  facebook_identity text,
  instagram_identity text,
  twitter_identity text,
  line_identity text,
  -- `metadata`, flattened.
  metadata_current_language text,
  metadata_first_time_bonus_amount exact_decimal,
  metadata_got_first_time_bonus boolean,
  metadata_joined_stair_sequence_bonus boolean,
  metadata_joined_stair_sequence_bonus_at timestamptz,
  metadata_joined_vip_bonus boolean,
  metadata_joined_vip_bonus_at timestamptz,
  rating exact_decimal,
  address text,
  city text,
  zip_code text,
  -- `banned_stored` is true when the document holds a `banned` key, so the
  -- four states MongoDB keeps apart are (banned_stored, banned) = (false,
  -- NULL) for no field, (true, NULL) for a stored null, (true, false) and
  -- (true, true).
  banned boolean,
  banned_stored boolean NOT NULL,
  banned_note text,
  note text,
  -- COLLATE "C" so the CHECK below is the schema's enum, byte for byte.
  gender text COLLATE "C",
  -- A small code with no bound in the schema and no DTO on main, so a
  -- legacy fraction is stored as it is, not refused.
  credit_score_type exact_decimal,
  is_re_seller boolean,
  date_of_birth timestamptz,
  email_verified boolean,
  phone_number_verified boolean,
  -- `flags`, flattened.
  flags_has_request_tngd_token boolean,
  flags_is_redirected_from_browser boolean,
  picture_profile text,
  withdrawal_password text,
  -- Mongoose `timestamps: true`. Nullable: a raw or legacy write has none.
  created_at timestamptz,
  updated_at timestamptz,

  CONSTRAINT user_mycashbacks_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT user_mycashbacks_publisher_id_objectid
    CHECK (publisher_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT user_mycashbacks_buyer_id_present CHECK (buyer_id <> ''),
  CONSTRAINT user_mycashbacks_gender_known
    CHECK (gender IN ('M', 'F', 'O', '')),
  -- A row that says `banned` is not stored holds no value. The marker is NOT
  -- NULL because a CHECK passes on NULL.
  CONSTRAINT user_mycashbacks_banned_stored
    CHECK (banned_stored OR banned IS NULL),
  -- True of every row, as `id` is the key: the target of the entries'
  -- foreign key, which ties `balance_stored` to the entries.
  CONSTRAINT user_mycashbacks_id_balance_stored_key
    UNIQUE (id, balance_stored)
);

-- `balance`, one row per element, in array order. A CHECK cannot read
-- another table, so the foreign key carries the tie: each entry holds its
-- account's `balance_stored`, which must be true. The table so refuses an
-- entry under an account whose `balance` is not stored (23503), and refuses
-- to mark an account not stored while it has an entry (23503). `Balance`
-- keeps Mongoose's `_id` and `timestamps: true`, so an entry stores six keys:
-- `_id`, `amount`, `currency`, `lastUpdated`, `createdAt` and `updatedAt`.
CREATE TABLE user_mycashback_balances (
  user_mycashback_id text COLLATE "C" NOT NULL,
  -- The account's `balance_stored`: always true. NOT NULL, because a NULL
  -- would pass the CHECK and skip the foreign key.
  balance_stored boolean NOT NULL,
  -- The element's place in the array, from 0.
  array_index integer NOT NULL,
  -- The entry's own `_id`. Absent on an entry written without Mongoose.
  entry_id text COLLATE "C",
  -- Departure: nullable. The admin MyCashback users contract and recordings
  -- store an entry without an amount: a sum counts it as 0, and the admin
  -- lists answer the entry without the key.
  amount exact_decimal,
  -- Departure: nullable. Legacy rows often omit it, and the readers count a
  -- missing currency as THB (mycashback-link-gaps.ts, sumMyCashbackThb).
  currency text COLLATE "C",
  last_updated timestamptz,
  created_at timestamptz,
  updated_at timestamptz,

  CONSTRAINT user_mycashback_balances_pkey
    PRIMARY KEY (user_mycashback_id, array_index),
  CONSTRAINT user_mycashback_balances_user_mycashback_id_fkey
    FOREIGN KEY (user_mycashback_id, balance_stored)
    REFERENCES user_mycashbacks (id, balance_stored)
    ON DELETE CASCADE,
  CONSTRAINT user_mycashback_balances_balance_stored CHECK (balance_stored),
  CONSTRAINT user_mycashback_balances_array_index_min
    CHECK (array_index >= 0),
  CONSTRAINT user_mycashback_balances_entry_id_objectid
    CHECK (entry_id ~ '^[0-9a-f]{24}$')
);

-- The schema's `unique: true` on `buyerId` (MongoDB name `buyerId_1`).
-- Departure: named as the Stage 2 keys are, because production's own
-- `buyerId_1` is not unique (#6348), so its repeats were never counted: the
-- copy counts them first. NULLS NOT DISTINCT, as MongoDB finds two missing
-- buyer ids equal: one account may lack it, a second may not. COLLATE "C"
-- keeps the key exact: another letter case, a longer or shorter id and a
-- padded id are other keys.
CREATE UNIQUE INDEX uniq_user_mycashback_buyer_id
  ON user_mycashbacks (buyer_id) NULLS NOT DISTINCT;

-- The schema's `index: true` on `email` and on `phoneNumber`. Both MyCashBack
-- claim flows look an account up by exact email and by exact phone number
-- (`$in`). Every other index on production (#6348) waits until a reader
-- slice records the query that needs it as a decision in its PR body; #6414,
-- which owns this table, then builds it (the #6414 Plan addendum's "Tables
-- owned elsewhere").
CREATE INDEX user_mycashbacks_email_idx ON user_mycashbacks (email);
CREATE INDEX user_mycashbacks_phone_number_idx
  ON user_mycashbacks (phone_number);
