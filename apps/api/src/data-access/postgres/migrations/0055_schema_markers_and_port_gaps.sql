-- Companion markers, insertion-order tie-breakers, null-field markers,
-- partial/helper indexes, and nullable ledger columns to unblock remaining
-- Wave 3C/3D adapters (UserAccountPort, MemberGuardAccountsPort,
-- OfferCreatePort, OfferDeletePort, OfferFavoritePort,
-- OfferSearchCatalogueReadPort, OfferPublicCmsReadPort, ResendWebhookPort,
-- PersonProfileSyncPort, AdminMemberSummaryPort, AdminTopBrandsPort,
-- ClosedBetaInvitePort).
--
-- Existing 0001..0052 CHECK constraints and unique indexes remain intact so all
-- pinned schema specs stay green.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

-- 1. users (0005 + 0043): insertion-order tie-breaker, version, null-markers,
--    non-schema text/raw companions, and retired-password GIN / email indexes.
ALTER TABLE users
  ADD COLUMN seq bigint,
  ADD COLUMN version integer,
  ADD COLUMN stored_null_keys text[] COLLATE "C",
  ADD COLUMN disabled_text text COLLATE "C",
  ADD COLUMN session_version_text text COLLATE "C",
  ADD COLUMN merged_into_user_id_raw jsonb,
  ADD COLUMN email_verified_raw jsonb,
  ADD COLUMN anonymized_at_raw jsonb,
  ADD COLUMN verified_phone_e164_kind text COLLATE "C",
  ADD COLUMN verified_phone_e164_raw jsonb,
  ADD COLUMN firebase_uid_pending_delete_kind text COLLATE "C",
  ADD COLUMN firebase_uid_pending_delete_raw jsonb,
  ADD COLUMN firebase_uids_pending_delete_kind text COLLATE "C",
  ADD COLUMN firebase_uids_pending_delete_raw jsonb,
  ADD COLUMN country_kind text COLLATE "C",
  ADD COLUMN country_raw jsonb,
  ADD COLUMN locale_kind text COLLATE "C",
  ADD COLUMN locale_raw jsonb,
  ADD COLUMN merged_account_ids_raw jsonb,
  ADD COLUMN referred_by_kind text COLLATE "C",
  ADD COLUMN referred_by_raw jsonb,
  ADD COLUMN created_at_kind text COLLATE "C",
  ADD COLUMN created_at_raw jsonb,
  ADD COLUMN deletion_scheduled_for_raw jsonb;

CREATE SEQUENCE users_seq OWNED BY users.seq;
CREATE TRIGGER users_assign_seq
  BEFORE INSERT ON users
  FOR EACH ROW
  EXECUTE FUNCTION assign_row_seq();

-- squawk-ignore require-concurrent-index-creation -- apply-migration runs every migration in one transaction (CONCURRENTLY cannot run inside a transaction) and users has zero rows pre-cutover
CREATE INDEX IF NOT EXISTS user_retired_password_uids_v1
  ON users USING gin (retired_password_uids)
  WHERE retired_password_uids IS NOT NULL;

-- squawk-ignore require-concurrent-index-creation -- apply-migration runs every migration in one transaction (CONCURRENTLY cannot run inside a transaction) and users has zero rows pre-cutover
CREATE INDEX IF NOT EXISTS users_email_lower_idx
  ON users (lower(email))
  WHERE email IS NOT NULL;

-- 2. conversions (0006): insertion-order tie-breaker, version, null-markers,
--    non-ObjectId/string id/amount/date companions, and extra jsonb.
ALTER TABLE conversions
  ADD COLUMN seq bigint,
  ADD COLUMN version integer,
  ADD COLUMN stored_null_keys text[] COLLATE "C",
  ADD COLUMN user_id_kind text COLLATE "C",
  ADD COLUMN user_id_raw jsonb,
  ADD COLUMN tap_id_raw jsonb,
  ADD COLUMN offer_id_raw jsonb,
  ADD COLUMN conversion_id_kind text COLLATE "C",
  ADD COLUMN conversion_id_raw jsonb,
  ADD COLUMN datetime_conversion_kind text COLLATE "C",
  ADD COLUMN datetime_conversion_raw jsonb,
  ADD COLUMN payout_kind text COLLATE "C",
  ADD COLUMN payout_raw jsonb,
  ADD COLUMN locked_cashback_kind text COLLATE "C",
  ADD COLUMN locked_cashback_raw jsonb,
  ADD COLUMN merchant_id_raw jsonb,
  ADD COLUMN add_point_raw jsonb,
  ADD COLUMN sale_amount_kind text COLLATE "C",
  ADD COLUMN sale_amount_raw jsonb,
  ADD COLUMN conversion_status_raw jsonb,
  ADD COLUMN created_at_kind text COLLATE "C",
  ADD COLUMN created_at_raw jsonb,
  ADD COLUMN stored_absent_keys text[] COLLATE "C",
  ADD COLUMN legacy_point_amount_is_null boolean,
  ADD COLUMN raw_key_order jsonb,
  ADD COLUMN extra jsonb;

CREATE SEQUENCE conversions_seq OWNED BY conversions.seq;
CREATE TRIGGER conversions_assign_seq
  BEFORE INSERT ON conversions
  FOR EACH ROW
  EXECUTE FUNCTION assign_row_seq();

ALTER TABLE conversions
  ADD CONSTRAINT conversions_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

-- 3. withdraws (0007): user/parent kind & raw markers, null markers, extra.
ALTER TABLE withdraws
  ADD COLUMN user_id_kind text COLLATE "C",
  ADD COLUMN user_id_raw jsonb,
  ADD COLUMN parent_withdraw_id_kind text COLLATE "C",
  ADD COLUMN parent_withdraw_id_raw jsonb,
  ADD COLUMN status_kind text COLLATE "C",
  ADD COLUMN status_raw jsonb,
  ADD COLUMN currency_kind text COLLATE "C",
  ADD COLUMN currency_raw jsonb,
  ADD COLUMN amount_total_raw jsonb,
  ADD COLUMN amount_net_kind text COLLATE "C",
  ADD COLUMN amount_net_raw jsonb,
  ADD COLUMN percent_fee_raw jsonb,
  ADD COLUMN created_at_kind text COLLATE "C",
  ADD COLUMN created_at_raw jsonb,
  ADD COLUMN stored_absent_keys text[] COLLATE "C",
  ADD COLUMN stored_null_keys text[] COLLATE "C",
  ADD COLUMN extra jsonb;

ALTER TABLE withdraws
  ADD CONSTRAINT withdraws_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

-- 4. points (0003): raw value markers, null markers, extra jsonb.
ALTER TABLE points
  ADD COLUMN point_kind text COLLATE "C",
  ADD COLUMN point_raw jsonb,
  ADD COLUMN type_raw jsonb,
  ADD COLUMN created_at_kind text COLLATE "C",
  ADD COLUMN created_at_raw jsonb,
  ADD COLUMN stored_null_keys text[] COLLATE "C",
  ADD COLUMN extra jsonb;

ALTER TABLE points
  ADD CONSTRAINT points_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

-- 5. offers (0033 + 0043): version, null markers, array countries_raw, and
--    string/raw provider id companions.
ALTER TABLE offers
  ADD COLUMN version integer,
  ADD COLUMN stored_null_keys text[] COLLATE "C",
  ADD COLUMN countries_raw jsonb,
  ADD COLUMN offer_id_raw jsonb,
  ADD COLUMN provider_offer_id_kind text COLLATE "C",
  ADD COLUMN provider_offer_id_raw jsonb,
  ADD COLUMN provider_merchant_id_kind text COLLATE "C",
  ADD COLUMN provider_merchant_id_raw jsonb;

-- 6. brands (0032 + 0043): insertion-order tie-breaker, logo_raw, version, null markers.
ALTER TABLE brands
  ADD COLUMN seq bigint,
  ADD COLUMN logo_raw jsonb,
  ADD COLUMN stored_null_keys text[] COLLATE "C",
  ADD COLUMN version integer;

CREATE SEQUENCE brands_seq OWNED BY brands.seq;
CREATE TRIGGER brands_assign_seq
  BEFORE INSERT ON brands
  FOR EACH ROW
  EXECUTE FUNCTION assign_row_seq();

-- 7. favorite_offers (0050): offer_id presence/kind/raw markers, user_id kind/raw, extra.
ALTER TABLE favorite_offers
  ADD COLUMN offer_id_present boolean,
  ADD COLUMN offer_id_kind text COLLATE "C",
  ADD COLUMN offer_id_raw jsonb,
  ADD COLUMN user_id_kind text COLLATE "C",
  ADD COLUMN user_id_raw jsonb,
  ADD COLUMN created_at_kind text COLLATE "C",
  ADD COLUMN created_at_raw jsonb,
  ADD COLUMN stored_null_keys text[] COLLATE "C",
  ADD COLUMN extra jsonb;

ALTER TABLE favorite_offers
  ADD CONSTRAINT favorite_offers_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

-- 8. search_boost_rules (0050): relax required columns for legacy/partial
--    contract fixtures and add raw/text companions for non-enum values ('pin').
-- squawk-ignore ban-drop-not-null -- pre-cutover search_boost_rules has zero rows and unblocks OfferSearchCatalogueReadPort legacy fixtures omitting these fields
ALTER TABLE search_boost_rules ALTER COLUMN treatment DROP NOT NULL;
-- squawk-ignore ban-drop-not-null -- pre-cutover search_boost_rules has zero rows and unblocks OfferSearchCatalogueReadPort legacy fixtures omitting these fields
ALTER TABLE search_boost_rules ALTER COLUMN keywords DROP NOT NULL;
-- squawk-ignore ban-drop-not-null -- pre-cutover search_boost_rules has zero rows and unblocks OfferSearchCatalogueReadPort legacy fixtures omitting these fields
ALTER TABLE search_boost_rules ALTER COLUMN boost_weight DROP NOT NULL;
-- squawk-ignore ban-drop-not-null -- pre-cutover search_boost_rules has zero rows and unblocks OfferSearchCatalogueReadPort legacy fixtures omitting these fields
ALTER TABLE search_boost_rules ALTER COLUMN is_active DROP NOT NULL;

ALTER TABLE search_boost_rules
  ADD COLUMN treatment_text text COLLATE "C",
  ADD COLUMN keywords_raw jsonb,
  ADD COLUMN is_active_raw jsonb,
  ADD COLUMN stored_null_keys text[] COLLATE "C",
  ADD COLUMN extra jsonb;

ALTER TABLE search_boost_rules
  ADD CONSTRAINT search_boost_rules_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

-- 9. notification_deliveries (0045) & ops_alert_deliveries (0011):
--    unblock ResendWebhookPort (#260): nullable fields for bare email rows,
--    provider_outcome_is_null marker, and provider_message_id index.
-- squawk-ignore ban-drop-not-null -- pre-cutover notification_deliveries has zero rows and unblocks ResendWebhookPort findMemberSend bare email rows
ALTER TABLE notification_deliveries ALTER COLUMN user_id DROP NOT NULL;
-- squawk-ignore ban-drop-not-null -- pre-cutover notification_deliveries has zero rows and unblocks ResendWebhookPort findMemberSend bare email rows
ALTER TABLE notification_deliveries ALTER COLUMN event_key DROP NOT NULL;
-- squawk-ignore ban-drop-not-null -- pre-cutover notification_deliveries has zero rows and unblocks ResendWebhookPort findMemberSend bare email rows
ALTER TABLE notification_deliveries ALTER COLUMN idempotency_key DROP NOT NULL;
-- squawk-ignore ban-drop-not-null -- pre-cutover notification_deliveries has zero rows and unblocks ResendWebhookPort findMemberSend bare email rows
ALTER TABLE notification_deliveries ALTER COLUMN status DROP NOT NULL;

ALTER TABLE notification_deliveries
  ADD COLUMN provider_outcome_is_null boolean;

-- squawk-ignore require-concurrent-index-creation -- apply-migration runs every migration in one transaction (CONCURRENTLY cannot run inside a transaction) and notification_deliveries has zero rows pre-cutover
CREATE INDEX IF NOT EXISTS notification_deliveries_provider_message_id_idx
  ON notification_deliveries (provider_message_id);

ALTER TABLE ops_alert_deliveries
  ADD COLUMN provider_outcome_is_null boolean;

-- 10. pdpa_consents (0049): allow omitted method for PersonProfileSyncPort (#249).
-- squawk-ignore ban-drop-not-null -- pre-cutover pdpa_consents has zero rows and unblocks PersonProfileSyncPort fixtures omitting method
ALTER TABLE pdpa_consents ALTER COLUMN method DROP NOT NULL;

ALTER TABLE pdpa_consents
  ADD COLUMN extra jsonb;

ALTER TABLE pdpa_consents
  ADD CONSTRAINT pdpa_consents_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

-- 11. wallet_adjustments (0007), user_mycashbacks (0026), quests (0030):
--     TEXT_DATE and legacy companion columns for Dashboard/MemberActivity/UniversalSearch (#279).
ALTER TABLE wallet_adjustments
  ADD COLUMN created_at_kind text COLLATE "C",
  ADD COLUMN created_at_raw jsonb,
  ADD COLUMN compensation_order_raw jsonb,
  ADD COLUMN extra jsonb;

ALTER TABLE wallet_adjustments
  ADD CONSTRAINT wallet_adjustments_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

ALTER TABLE user_mycashbacks
  ADD COLUMN created_at_kind text COLLATE "C",
  ADD COLUMN created_at_raw jsonb;

ALTER TABLE quests
  ADD COLUMN start_date_kind text COLLATE "C",
  ADD COLUMN start_date_raw jsonb,
  ADD COLUMN end_date_kind text COLLATE "C",
  ADD COLUMN end_date_raw jsonb;
