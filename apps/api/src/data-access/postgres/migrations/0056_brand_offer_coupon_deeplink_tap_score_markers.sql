-- Companion markers and extra jsonb columns discovered in final Wave 3C/3D
-- adapter audits:
-- - deeplinks (0027): share & extra jsonb (OfferCatalogueReadPort #287)
-- - coupons (0028): offer_id_kind, offer_id_raw, extra jsonb, version
--   (OfferCouponWritePort #287)
-- - tracking_taps (0022): client_platform_*/client_version_* companions and
--   extra jsonb (MissingOrderClaimPort #287) without relaxing existing CHECKs
-- - brands (0032): countries_kind/countries_raw & asset raw companions
--   (BrandCountriesPort / BrandReadPort #284)
-- - offers (0033): countries_kind, offer_id_kind, max_cap_*/commission_store_*/
--   upsize_max_cap_* kind/raw markers (BrandReadPort / BrandRoutesPort #284)
-- - users (0005): mycashback_linked_ids_kind/raw (QuestProvisionalScore* #284)
--   & deletion_scheduled_for_kind/text, disabled_kind (LegacyPurchasePort #283)
-- - quest_provisional_score_leases & quest_user_score_projections (0018):
--   version integer for __v persistence (#284).

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

ALTER TABLE deeplinks
  ADD COLUMN share jsonb,
  ADD COLUMN extra jsonb,
  ADD COLUMN version integer;

ALTER TABLE deeplinks
  ADD CONSTRAINT deeplinks_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

ALTER TABLE coupons
  ADD COLUMN offer_id_kind text COLLATE "C",
  ADD COLUMN offer_id_raw jsonb,
  ADD COLUMN extra jsonb,
  ADD COLUMN version integer;

ALTER TABLE coupons
  ADD CONSTRAINT coupons_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

ALTER TABLE tracking_taps
  ADD COLUMN client_platform_kind text COLLATE "C",
  ADD COLUMN client_platform_raw jsonb,
  ADD COLUMN client_version_kind text COLLATE "C",
  ADD COLUMN client_version_raw jsonb,
  ADD COLUMN extra jsonb;

ALTER TABLE tracking_taps
  ADD CONSTRAINT tracking_taps_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

ALTER TABLE brands
  ADD COLUMN countries_kind text COLLATE "C",
  ADD COLUMN countries_raw jsonb,
  ADD COLUMN logo_asset_raw jsonb,
  ADD COLUMN logo_circle_asset_raw jsonb,
  ADD COLUMN banner_asset_raw jsonb;

ALTER TABLE offers
  ADD COLUMN countries_kind text COLLATE "C",
  ADD COLUMN offer_id_kind text COLLATE "C",
  ADD COLUMN max_cap_kind text COLLATE "C",
  ADD COLUMN max_cap_raw jsonb,
  ADD COLUMN commission_store_kind text COLLATE "C",
  ADD COLUMN commission_store_raw jsonb,
  ADD COLUMN upsize_max_cap_kind text COLLATE "C",
  ADD COLUMN upsize_max_cap_raw jsonb,
  ADD COLUMN source_kind text COLLATE "C",
  ADD COLUMN brand_id_kind text COLLATE "C",
  ADD COLUMN brand_id_raw jsonb,
  ADD COLUMN validation_terms_kind text COLLATE "C",
  ADD COLUMN validation_terms_raw jsonb,
  ADD COLUMN payment_terms_kind text COLLATE "C",
  ADD COLUMN payment_terms_raw jsonb,
  ADD COLUMN upsize_special_commission_kind text COLLATE "C",
  ADD COLUMN upsize_special_commission_raw jsonb;

ALTER TABLE conversions
  ADD COLUMN activation_event_id_kind text COLLATE "C",
  ADD COLUMN activation_event_id_raw jsonb;

ALTER TABLE mission_orders
  ADD COLUMN offer_name text COLLATE "C",
  ADD COLUMN extra jsonb;

ALTER TABLE mission_orders
  ADD CONSTRAINT mission_orders_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

ALTER TABLE users
  ADD COLUMN mycashback_linked_ids_kind text COLLATE "C",
  ADD COLUMN mycashback_linked_ids_raw jsonb,
  ADD COLUMN deletion_scheduled_for_kind text COLLATE "C",
  ADD COLUMN deletion_scheduled_for_text text COLLATE "C",
  ADD COLUMN disabled_kind text COLLATE "C";

ALTER TABLE quest_provisional_score_leases
  ADD COLUMN version integer;

ALTER TABLE quest_user_score_projections
  ADD COLUMN version integer;
