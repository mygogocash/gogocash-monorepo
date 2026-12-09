-- Live-production copy compatibility for user_mycashbacks and
-- email_otp_verifications (#6425, #6434):
-- - 1 legacy user_mycashbacks row (with balance) holds a 6,694-byte email
--   exceeding Postgres B-tree's 2,704-byte index limit; switch to a HASH
--   index (supports equality and `= ANY(...)` claim lookups at any length).
-- - Live production MongoDB buyerId_1 is non-unique with 3,263 duplicate
--   buyerId groups; replace the unique index with a regular B-tree index.
-- - 1 legacy user_mycashbacks row stores gender = 'Male'; drop the enum
--   CHECK so legacy data copies losslessly.
-- - 1 expired email_otp_verifications row holds a 20,020-byte email; scope
--   uniq_email_otp_email to `octet_length(email) <= 2048` (matching
--   PostgresEmailOtpAdapter's ON CONFLICT predicate).
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

-- squawk-ignore require-concurrent-index-deletion -- migration runner runs inside a transaction and user_mycashbacks is pre-cutover
DROP INDEX IF EXISTS user_mycashbacks_email_idx;
-- squawk-ignore require-concurrent-index-creation -- migration runner runs inside a transaction and user_mycashbacks is pre-cutover
CREATE INDEX user_mycashbacks_email_idx
  ON user_mycashbacks USING hash (email);

-- squawk-ignore require-concurrent-index-deletion -- migration runner runs inside a transaction and user_mycashbacks is pre-cutover
DROP INDEX IF EXISTS uniq_user_mycashback_buyer_id;
-- squawk-ignore require-concurrent-index-creation -- migration runner runs inside a transaction and user_mycashbacks is pre-cutover
CREATE INDEX user_mycashbacks_buyer_id_idx
  ON user_mycashbacks (buyer_id);

-- squawk-ignore ban-drop-constraint -- pre-cutover user_mycashbacks has zero rows on Neon; 1 legacy production row holds gender = 'Male'
ALTER TABLE user_mycashbacks DROP CONSTRAINT IF EXISTS user_mycashbacks_gender_known;

-- squawk-ignore require-concurrent-index-deletion -- migration runner runs inside a transaction and email_otp_verifications is pre-cutover
DROP INDEX IF EXISTS uniq_email_otp_email;
-- squawk-ignore require-concurrent-index-creation -- migration runner runs inside a transaction and email_otp_verifications is pre-cutover
CREATE UNIQUE INDEX uniq_email_otp_email
  ON email_otp_verifications (email)
  WHERE octet_length(email) <= 2048;
