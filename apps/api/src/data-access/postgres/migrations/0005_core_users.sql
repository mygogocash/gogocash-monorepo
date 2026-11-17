-- The members of the money core (#6409, Neon S2.2): one row in `users` for
-- each MongoDB `users` document (user/schemas/user.schema.ts), and one row in
-- `user_mycashback_links` for each element of its `mycashback_linked_ids`.
-- docs/migration/postgres-core-mapping.md maps every field to its column and
-- lists every unique key with its source.
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- The rules of the money core files (0005, 0006 and 0007):
-- - Types. A Mongoose String is text, a Date is timestamptz, a Boolean is
--   boolean, an array of strings or ids is text[], and a Mixed (free-form)
--   value is jsonb. A Number that is an amount, a fee, a cap, a rate, a
--   percent or a score is exact_decimal (below). A Number that is an id is
--   bigint, and a count or a small bounded number is integer: stricter than
--   a Mongoose Number in one way, they refuse a fraction, which no writer
--   produces.
-- - Ids. `_id` and every ObjectId field hold the 24 character lowercase hex
--   form, checked. A field the audit lists as a Mixed id path
--   (audit/mixed-object-id-paths.ts) can hold a string in MongoDB, where an
--   ObjectId and the same 24 characters as a string are two values. Here
--   both are the same text. Stricter than MongoDB on purpose: a unique key
--   per member then holds whichever way the id was written, and a value that
--   is not an ObjectId's hex is refused, so the copy stops on it.
-- - Null. `required: true` is NOT NULL. Every other column is nullable, with
--   no default: null is a field that is not stored. The API writes every
--   value, as it does today, and a Mongoose default stays the API's.
-- - The other Mongoose validators (enum, min, max, match, maxlength, trim,
--   the case setters, and the refusal of an empty required String) run in
--   the API before a write, on either store. They are not repeated here, so
--   a new enum value or limit needs no migration.
-- - Unique keys. Each keeps its MongoDB name. A MongoDB unique index stores
--   a missing field as null and finds two nulls equal, so each key here is
--   NULLS NOT DISTINCT, and its WHERE is the partial filter (for a sparse
--   index: the field is present). Key columns are COLLATE "C", the byte
--   order in which MongoDB compares strings.
-- - No foreign key between collections: MongoDB has none. The one foreign
--   key, from user_mycashback_links to users, joins an array to the document
--   that holds it.

-- An exact decimal of any size and scale, D11 rule 1
-- (docs/migration/money-rule.md): a stored amount is the exact decimal it
-- prints as, never rounded or cut. numeric with no precision or scale keeps
-- every digit and the scale it was written with. It also takes NaN and
-- +-Infinity, which are not amounts: the CHECK refuses them (numeric sorts
-- NaN above Infinity, so `< 'Infinity'` leaves out both).
CREATE DOMAIN exact_decimal AS numeric
  CONSTRAINT exact_decimal_finite
  CHECK (VALUE > '-Infinity'::numeric AND VALUE < 'Infinity'::numeric);

CREATE TABLE users (
  id text COLLATE "C" PRIMARY KEY,
  -- The member locks (the money-write skill, section 1). MongoDB's `$inc` on
  -- a field that is not stored starts from 0, so an UPDATE here writes
  -- coalesce(n, 0) + 1.
  withdraw_lock_seq bigint,
  quest_task_award_lock_seq bigint,
  session_version bigint,
  sessions_revoked_at timestamptz,
  address text,
  id_crossmint text,
  id_firebase text COLLATE "C" NOT NULL,
  email text COLLATE "C",
  username text,
  id_twitter text,
  country text,
  market text,
  locale text,
  privilege text,
  mobile text COLLATE "C",
  -- Not in the Mongoose schema. Production keeps a unique sparse index on
  -- each (`phone_1`, `wallet_address_1`, #6348), so a stored value is kept
  -- here with its rule. Nothing in the API writes them.
  phone text COLLATE "C",
  wallet_address text COLLATE "C",
  verified_phone_e164 text COLLATE "C",
  birthdate text,
  gender text,
  provider text,
  disabled boolean,
  id_telegram text COLLATE "C",
  wallet_frozen boolean,
  wallet_frozen_at timestamptz,
  wallet_frozen_by text,
  referred_by text,
  referral_window_days integer,
  referral_bonus_eligible boolean,
  referral_code text COLLATE "C",
  credit_score exact_decimal,
  credit_tier text,
  revenuecat_app_user_id text COLLATE "C",
  membership_tier text,
  id_line text COLLATE "C",
  id_google text COLLATE "C",
  id_facebook text COLLATE "C",
  id_password text COLLATE "C",
  retired_password_uids text[],
  firebase_phone_uids text[],
  email_verified boolean,
  email_linked_at timestamptz,
  email_undeliverable_at timestamptz,
  email_undeliverable_reason text,
  email_undeliverable_fingerprint text,
  email_undeliverable_cleared_at timestamptz,
  legal_address text,
  state text,
  city text,
  zip text,
  email_mcb text,
  -- `mycashback_linked_ids` is the table user_mycashback_links, below.
  mycashback_linked_at timestamptz,
  mycashback_linked_by text,
  mycashback_link_released_at timestamptz,
  avatar_url text,
  consent jsonb,
  age_attested_at timestamptz,
  terms_version_accepted text,
  terms_content_sha256_accepted text,
  terms_accepted_at timestamptz,
  deletion_requested_at timestamptz,
  deletion_scheduled_for timestamptz,
  anonymized_at timestamptz,
  -- The merge pointer. Today any stored pointer reads as merged
  -- (refuseIfMerged), a malformed one included. Here only an ObjectId's hex
  -- can be stored, so a malformed pointer stops the copy for a person.
  merged_into_user_id text COLLATE "C",
  merged_account_ids text[],
  deletion_follows_user_id text COLLATE "C",
  firebase_uid_pending_delete text,
  firebase_uids_pending_delete text[],
  firebase_phones_pending_lookup text[],
  -- Mongoose `timestamps: true`, set by the API. Nullable: MongoDB allows a
  -- document without them. `__v` is not stored.
  created_at timestamptz,
  updated_at timestamptz,

  CONSTRAINT users_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT users_merged_into_user_id_objectid
    CHECK (merged_into_user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT users_deletion_follows_user_id_objectid
    CHECK (deletion_follows_user_id ~ '^[0-9a-f]{24}$')
);

-- `users.mycashback_linked_ids`, one row per element, in array order. A
-- member with no linked account has no row: MongoDB's empty array and a
-- missing field read the same ("no withdrawable MyCashBack balance").
CREATE TABLE user_mycashback_links (
  user_id text COLLATE "C" NOT NULL,
  -- The element's place in the array, from 0.
  array_index integer NOT NULL,
  mycashback_id text COLLATE "C" NOT NULL,

  CONSTRAINT user_mycashback_links_pkey PRIMARY KEY (user_id, array_index),
  CONSTRAINT user_mycashback_links_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT user_mycashback_links_array_index_min CHECK (array_index >= 0),
  CONSTRAINT user_mycashback_links_mycashback_id_objectid
    CHECK (mycashback_id ~ '^[0-9a-f]{24}$')
);

-- The unique keys of users (docs/migration/postgres-core-mapping.md lists
-- each with its source).

-- The schema's `unique: true` on `id_firebase`, under Mongoose's name. It is
-- not on production (#6348 lists no such index), so its duplicates there
-- were never counted: the copy's dry run counts them.
CREATE UNIQUE INDEX id_firebase_1 ON users (id_firebase) NULLS NOT DISTINCT;

-- Unique and sparse on production (#6348). The schema declares only the
-- last; user.schema.ts says why the other four stay undeclared. Sparse
-- leaves out a missing field only: the empty string is a value, and the
-- first row to store '' takes it. Looser than MongoDB in one way: a stored
-- null is indexed by a sparse index, and here null is a missing field. The
-- API clears these fields with $unset, never with null (#2812).
CREATE UNIQUE INDEX email_1 ON users (email) NULLS NOT DISTINCT
  WHERE email IS NOT NULL;
CREATE UNIQUE INDEX mobile_1 ON users (mobile) NULLS NOT DISTINCT
  WHERE mobile IS NOT NULL;
CREATE UNIQUE INDEX phone_1 ON users (phone) NULLS NOT DISTINCT
  WHERE phone IS NOT NULL;
CREATE UNIQUE INDEX wallet_address_1 ON users (wallet_address)
  NULLS NOT DISTINCT WHERE wallet_address IS NOT NULL;
CREATE UNIQUE INDEX uniq_user_verified_phone_e164 ON users (verified_phone_e164)
  NULLS NOT DISTINCT WHERE verified_phone_e164 IS NOT NULL;

-- One account per sign-in identity, and one referrer per referral code. Each
-- has the filter `{ $type: 'string', $gt: '' }`: `> ''` leaves out a
-- missing field and the empty string. `uniq_user_revenuecat_app_user_id` is
-- built by a migration on MongoDB (customer-billing/gogopass-index.contract.ts),
-- not by the schema.
CREATE UNIQUE INDEX uniq_user_id_telegram ON users (id_telegram)
  NULLS NOT DISTINCT WHERE id_telegram > '';
CREATE UNIQUE INDEX uniq_user_id_line ON users (id_line)
  NULLS NOT DISTINCT WHERE id_line > '';
CREATE UNIQUE INDEX uniq_user_id_google ON users (id_google)
  NULLS NOT DISTINCT WHERE id_google > '';
CREATE UNIQUE INDEX uniq_user_id_facebook ON users (id_facebook)
  NULLS NOT DISTINCT WHERE id_facebook > '';
CREATE UNIQUE INDEX uniq_user_id_password ON users (id_password)
  NULLS NOT DISTINCT WHERE id_password > '';
CREATE UNIQUE INDEX uniq_user_referral_code ON users (referral_code)
  NULLS NOT DISTINCT WHERE referral_code > '';
CREATE UNIQUE INDEX uniq_user_revenuecat_app_user_id
  ON users (revenuecat_app_user_id)
  NULLS NOT DISTINCT WHERE revenuecat_app_user_id > '';

-- `uniq_user_mycashback_linked_id`: one MyCashBack account is linked to at
-- most one member, because the link is what lets a member withdraw that
-- balance (#810). MongoDB's partial filter (`mycashback_linked_ids.0`
-- exists) leaves out a member with no link, who has no row here. Stricter
-- than the multikey index in one way: it also refuses one member listing
-- one account twice, which the index allows inside one document. The API
-- adds links with $addToSet, so it never writes that.
CREATE UNIQUE INDEX uniq_user_mycashback_linked_id
  ON user_mycashback_links (mycashback_id) NULLS NOT DISTINCT;
