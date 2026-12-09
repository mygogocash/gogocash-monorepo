-- Live-production copy compatibility (#6425, #6434):
-- 58 legacy production users omit id_firebase (production MongoDB has no
-- id_firebase_1 index, per 0005_core_users.sql). Allow NULL id_firebase and
-- scope uniqueness to non-null values while still rejecting duplicate
-- non-null Firebase UIDs.
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

-- squawk-ignore ban-drop-not-null -- pre-cutover users table has zero rows on Neon; 58 legacy prod MongoDB users omit id_firebase
ALTER TABLE users ALTER COLUMN id_firebase DROP NOT NULL;

-- squawk-ignore require-concurrent-index-deletion -- migration runner runs inside a transaction and users is pre-cutover
DROP INDEX IF EXISTS id_firebase_1;

-- squawk-ignore require-concurrent-index-creation -- migration runner runs inside a transaction and users is pre-cutover
CREATE UNIQUE INDEX id_firebase_1 ON users (id_firebase)
  NULLS NOT DISTINCT WHERE id_firebase IS NOT NULL;
