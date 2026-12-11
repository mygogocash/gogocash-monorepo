-- Batch 5 final compatibility markers and nullable relaxations (#396, #400,
-- #401, #417) unblocking ResendWebhookPort and PdpaGatherPort while preserving
-- all 0001..0059 tables and money-core constraints.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

-- 1. ops_alert_deliveries (0011 + 0055): unblock ResendWebhookPort (#400)
--    for ledgerRow() omitting recipient, ledgerRowWithoutStatus() omitting
--    status, and full round-trip _id / absent-key / extra preservation.
-- squawk-ignore ban-drop-not-null -- pre-cutover ops_alert_deliveries has zero rows and unblocks ResendWebhookPort ledgerRowWithoutStatus bare email rows
ALTER TABLE ops_alert_deliveries ALTER COLUMN status DROP NOT NULL;
-- squawk-ignore ban-drop-not-null -- pre-cutover ops_alert_deliveries has zero rows and unblocks ResendWebhookPort ledgerRow rows omitting recipient
ALTER TABLE ops_alert_deliveries ALTER COLUMN recipient DROP NOT NULL;

ALTER TABLE ops_alert_deliveries
  ADD COLUMN object_id_hex text COLLATE "C",
  ADD COLUMN stored_absent_keys text[] COLLATE "C",
  ADD COLUMN stored_null_keys text[] COLLATE "C",
  ADD COLUMN extra jsonb;

ALTER TABLE ops_alert_deliveries
  ADD CONSTRAINT ops_alert_deliveries_object_id_hex
    CHECK (object_id_hex IS NULL OR object_id_hex ~ '^[0-9a-f]{24}$') NOT VALID;

ALTER TABLE ops_alert_deliveries
  ADD CONSTRAINT ops_alert_deliveries_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

-- squawk-ignore require-concurrent-index-creation -- apply-migration runs every migration in one transaction (CONCURRENTLY cannot run inside a transaction) and ops_alert_deliveries has zero rows pre-cutover
CREATE INDEX IF NOT EXISTS ops_alert_deliveries_provider_message_id_idx
  ON ops_alert_deliveries (provider_message_id);

-- 2. notification_deliveries (0045 + 0055): full round-trip extra and
--    absent/null key markers for ResendWebhookPort (#400).
ALTER TABLE notification_deliveries
  ADD COLUMN stored_absent_keys text[] COLLATE "C",
  ADD COLUMN stored_null_keys text[] COLLATE "C",
  ADD COLUMN extra jsonb;

ALTER TABLE notification_deliveries
  ADD CONSTRAINT notification_deliveries_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

-- 3. terms_acceptances & terms_decisions (0044): unblock PdpaGatherPort (#396)
--    synthetic PDPA rows omitting legal-document fields, ObjectId vs string
--    user_id distinction, extra jsonb, and absent/null key preservation.
-- squawk-ignore ban-drop-not-null -- pre-cutover terms_acceptances has zero rows and unblocks PdpaGatherPort rows omitting legal-document fields
ALTER TABLE terms_acceptances ALTER COLUMN version DROP NOT NULL;
-- squawk-ignore ban-drop-not-null -- pre-cutover terms_acceptances has zero rows and unblocks PdpaGatherPort rows omitting legal-document fields
ALTER TABLE terms_acceptances ALTER COLUMN content_sha256 DROP NOT NULL;
-- squawk-ignore ban-drop-not-null -- pre-cutover terms_acceptances has zero rows and unblocks PdpaGatherPort rows omitting legal-document fields
ALTER TABLE terms_acceptances ALTER COLUMN accepted_at DROP NOT NULL;

ALTER TABLE terms_acceptances
  ADD COLUMN user_id_kind text COLLATE "C",
  ADD COLUMN stored_absent_keys text[] COLLATE "C",
  ADD COLUMN stored_null_keys text[] COLLATE "C",
  ADD COLUMN extra jsonb;

ALTER TABLE terms_acceptances
  ADD CONSTRAINT terms_acceptances_user_id_kind_check
    CHECK (user_id_kind IS NULL OR user_id_kind IN ('objectid', 'string')) NOT VALID;

ALTER TABLE terms_acceptances
  ADD CONSTRAINT terms_acceptances_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

-- squawk-ignore ban-drop-not-null -- pre-cutover terms_decisions has zero rows and unblocks PdpaGatherPort rows omitting legal-document fields
ALTER TABLE terms_decisions ALTER COLUMN version DROP NOT NULL;
-- squawk-ignore ban-drop-not-null -- pre-cutover terms_decisions has zero rows and unblocks PdpaGatherPort rows omitting legal-document fields
ALTER TABLE terms_decisions ALTER COLUMN content_sha256 DROP NOT NULL;
-- squawk-ignore ban-drop-not-null -- pre-cutover terms_decisions has zero rows and unblocks PdpaGatherPort rows omitting legal-document fields
ALTER TABLE terms_decisions ALTER COLUMN decision DROP NOT NULL;
-- squawk-ignore ban-drop-not-null -- pre-cutover terms_decisions has zero rows and unblocks PdpaGatherPort rows omitting legal-document fields
ALTER TABLE terms_decisions ALTER COLUMN decided_at DROP NOT NULL;
-- squawk-ignore ban-drop-not-null -- pre-cutover terms_decisions has zero rows and unblocks PdpaGatherPort rows omitting legal-document fields
ALTER TABLE terms_decisions ALTER COLUMN source DROP NOT NULL;

ALTER TABLE terms_decisions
  ADD COLUMN user_id_kind text COLLATE "C",
  ADD COLUMN stored_absent_keys text[] COLLATE "C",
  ADD COLUMN stored_null_keys text[] COLLATE "C",
  ADD COLUMN extra jsonb;

ALTER TABLE terms_decisions
  ADD CONSTRAINT terms_decisions_user_id_kind_check
    CHECK (user_id_kind IS NULL OR user_id_kind IN ('objectid', 'string')) NOT VALID;

ALTER TABLE terms_decisions
  ADD CONSTRAINT terms_decisions_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

-- 4. points (0003 + 0055), user_mycashbacks (0026 + 0043), and
--    gogosense_user_settings (0038): stored_absent_keys for PdpaGatherPort (#396).
ALTER TABLE points
  ADD COLUMN stored_absent_keys text[] COLLATE "C";

ALTER TABLE user_mycashbacks
  ADD COLUMN stored_absent_keys text[] COLLATE "C";

ALTER TABLE gogosense_user_settings
  ADD COLUMN stored_absent_keys text[] COLLATE "C";

-- 5. missingorders (0057): absent/null key markers for DailyReportPort (#425/#428)
--    so omitted offer_id stays distinct from offer_id: null.
ALTER TABLE missingorders
  ADD COLUMN stored_absent_keys text[] COLLATE "C",
  ADD COLUMN stored_null_keys text[] COLLATE "C";

-- 6. quest_conversion_score_states (0018): compat markers for
--    QuestProvisionalScoreOperatorPort (#433/#434) while keeping status NOT NULL.
ALTER TABLE quest_conversion_score_states
  ADD COLUMN score_active_kind text COLLATE "C",
  ADD COLUMN score_active_raw jsonb,
  ADD COLUMN source_payload_hash_kind text COLLATE "C",
  ADD COLUMN source_payload_hash_raw jsonb,
  ADD COLUMN stored_absent_keys text[] COLLATE "C",
  ADD COLUMN stored_null_keys text[] COLLATE "C",
  ADD COLUMN extra jsonb;

ALTER TABLE quest_conversion_score_states
  ADD CONSTRAINT quest_score_states_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;
