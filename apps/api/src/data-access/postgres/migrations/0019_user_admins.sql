-- The admin accounts (#6417 Part 2a), DDL only. The same data as the MongoDB
-- collection `useradmins` (admin/user-admin/schemas/user-admin.schema.ts,
-- `UserAdmin`, `timestamps: true`). No adapter reads or writes this table
-- yet: AdminAccountsPort, AdminSessionPort and AdminInvitePort (#6417 Parts
-- 2b, 2d and 2e) and the alert digests' admin emails (#6416 Part 4a) come in
-- their own Parts.
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- The table holds authentication data. `password` is the admin password
-- hash, never the password, and only the two sign-in reads answer it (the
-- schema's `select: false`, kept by the adapters). `email` is the sign-in
-- name. `session_version` is the credential generation that every admin
-- token and reset token carries, so moving it on revokes every older
-- credential. `role` and the `scope_*` columns decide what an admin may do
-- and see. Nothing here copies them: no default, no trigger, and no index
-- beyond the email keys below.
--
-- The rules of 0005_core_users.sql hold, with these departures:
-- - Every column but `id` is nullable, the `required: true` ones included
--   (`username`, `password`, `email`, `session_version`): the readers'
--   contracts store accounts without each of them, and without `role`,
--   `scope` or the timestamps, and legacy accounts lack `role`,
--   `session_version` and `scope`. Null is a field that is not stored.
-- - `role` and `session_version` each have a marker that keeps a stored null
--   apart from a missing field, as 0003_points.sql keeps `user_id_kind`. The
--   ports answer a missing role as `viewer` and a missing generation as 0 (or
--   leave it out), and a stored null as null. A write at generation 0 matches
--   a missing generation and never a stored null.
-- - CHECKs repeat the schema's own rules: the `scope.kind` enum, `min: 0` on
--   the generation, and the refusal of an empty required string.
-- - No default: `viewer` and 0 stay the API's, as 0005 rules.
-- `__v`, Mongoose's version key, is not stored.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE user_admins (
  -- The MongoDB `_id`: an ObjectId's 24 lowercase hex characters. Every text
  -- column here is COLLATE "C", so equality and order go byte by byte, as
  -- MongoDB compares strings, whatever the database's default collation.
  id text COLLATE "C" PRIMARY KEY,
  username text COLLATE "C",
  password text COLLATE "C",
  -- Exactly as given: `Admin@Example.Invalid` and `admin@example.invalid` are
  -- two accounts, and both contracts store them. Unique as user_admins_email_1
  -- (below).
  email text COLLATE "C",
  -- The credential generation (`default: 0`, `min: 0`). NULL is an account
  -- without one, which reads as generation 0. bigint, as
  -- users.session_version: MongoDB's `$inc` can grow it past 32 bits, and a
  -- fraction is refused.
  session_version bigint,
  -- True only for a generation stored as null, which reads as null and which
  -- no generation write matches. NULL otherwise.
  session_version_stored_null boolean,
  -- The API's role ids, the admin page's, or a custom id from admin_roles: no
  -- enum, so any text persists. NULL is an account without one, which reads
  -- as `viewer`.
  role text COLLATE "C",
  -- True only for a role stored as null, which reads as null. NULL otherwise.
  role_stored_null boolean,
  -- `scope`, a sub-document without `_id`. All three NULL is an account
  -- without a scope, which the read path treats as head office. An empty list
  -- ('{}') stays apart from a list that was never stored (NULL).
  scope_kind text COLLATE "C",
  scope_region_ids text[] COLLATE "C",
  scope_country_codes text[] COLLATE "C",
  -- Mongoose `timestamps: true`, set by the API.
  created_at timestamptz,
  updated_at timestamptz,

  CONSTRAINT user_admins_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  -- `required: true` on a String refuses the empty string as well.
  CONSTRAINT user_admins_username_present CHECK (username <> ''),
  CONSTRAINT user_admins_password_present CHECK (password <> ''),
  CONSTRAINT user_admins_email_present CHECK (email <> ''),
  CONSTRAINT user_admins_session_version_min CHECK (session_version >= 0),
  -- A marker is true or NULL, and true only beside a NULL value.
  CONSTRAINT user_admins_session_version_stored_null CHECK (
    session_version_stored_null IS NULL
    OR (session_version_stored_null AND session_version IS NULL)
  ),
  CONSTRAINT user_admins_role_stored_null CHECK (
    role_stored_null IS NULL OR (role_stored_null AND role IS NULL)
  ),
  -- ADMIN_GEO_SCOPE_KINDS (admin/scope/admin-geo-scope.ts).
  CONSTRAINT user_admins_scope_kind CHECK (
    scope_kind IN ('hq', 'region', 'country')
  )
);

-- The MongoDB unique index `email_1` (the schema's `unique: true`, built on
-- production). It is named for the table because users already holds
-- `email_1` in the same schema. NULLS NOT DISTINCT: MongoDB indexes a missing
-- email as null and finds two nulls equal, so one account without an email
-- fits and a second does not.
CREATE UNIQUE INDEX user_admins_email_1 ON user_admins (email)
  NULLS NOT DISTINCT;

-- Not unique, and with no MongoDB twin: the invite's read that ignores case
-- (admin-invite.mongo.adapter.ts, collation `en` at strength 2), as
-- lower(email) = lower($1). Under COLLATE "C", lower() folds A to Z only,
-- while strength 2 ignores the case of every letter. The reader's Part pins
-- what that means for an address outside ASCII.
CREATE INDEX user_admins_email_lower ON user_admins (lower(email));
