-- Tracking taps (#6413 Part 1a). The same data as the MongoDB collection
-- `tracking_taps` (tracking-tap/schemas/tracking-tap.schema.ts). DDL only:
-- no adapter writes this table yet.
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- The schema sets versionKey: false and declares no Mongoose timestamps, so
-- there is no __v, created_at or updated_at. Times are timestamptz. An
-- adapter binds toISOString()::timestamptz and reads them with
-- AT TIME ZONE 'UTC'. No column has a default, so a missing time stays
-- missing: the database clock never fills one.
--
-- Departures from the 0005 null rule (required is NOT NULL, and null is a
-- field that is not stored). Reader contracts store rows that omit fields
-- Mongoose marks required, so those columns are nullable and null still
-- means the field was not stored:
--   occurred_at, flow, partner, result
--     offer-delete stores taps with only offer_id and partner;
--     tap-reports stores taps with no flow;
--     the missing-order claim stores a qualifying tap with flow removed.
-- No reader contract stores an explicit null apart from a missing field, so
-- there is no marker column. countries and retention_orders have no default:
-- null stays apart from an empty list.
--
-- CHECKs repeat the Mongoose enum, match and maxlength (0005 leaves those to
-- the API). A value outside them is refused here. The service cannot send
-- one through the schema; a raw MongoDB insert still can, and those seeds
-- are named in the pull request.
--
-- id is the MongoDB _id, 24 lowercase hex, COLLATE "C". user_id is absent
-- only for a caller who is not a resolvable member: nullable, and 24
-- lowercase hex when set. Exact-text columns are COLLATE "C" so equality
-- matches bytes on a server whose default collation would fold case.
--
-- Indexes keep the MongoDB names, except the TTL. MongoDB's
-- tracking_tap_retention_expires_at_v1 expires a row when expires_at passes.
-- This file keeps the plain partial index on expires_at and does not delete
-- rows. The purge belongs to #6421.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE tracking_taps (
  id text COLLATE "C" PRIMARY KEY,
  occurred_at timestamptz,
  flow text COLLATE "C",
  partner text COLLATE "C",
  user_id text COLLATE "C",
  offer_id double precision,
  merchant_id double precision,
  shop_id text COLLATE "C",
  countries text[] COLLATE "C",
  result text COLLATE "C",
  failure_code text COLLATE "C",
  http_status double precision,
  upstream_status double precision,
  latency_ms double precision,
  client_platform text COLLATE "C",
  client_version text COLLATE "C",
  expires_at timestamptz,
  retention_orders jsonb,
  retention_hold boolean,
  retention_version double precision,
  CONSTRAINT tracking_taps_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT tracking_taps_user_id_objectid
    CHECK (user_id IS NULL OR user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT tracking_taps_flow_known
    CHECK (
      flow IS NULL OR flow IN (
        'involve_create_affiliate',
        'involve_create_affiliate_ai',
        'affiliate_tracking_link',
        'affiliate_tracking_link_backup',
        'involve_xtra_click',
        'involve_manual_click',
        'gototrack_activate',
        'sponsor_go'
      )
    ),
  CONSTRAINT tracking_taps_partner_present
    CHECK (partner IS NULL OR partner <> ''),
  CONSTRAINT tracking_taps_result_known
    CHECK (result IS NULL OR result IN ('success', 'failure')),
  CONSTRAINT tracking_taps_client_platform_known
    CHECK (
      client_platform IS NULL
      OR client_platform IN ('ios', 'android', 'web', 'miniapp')
    ),
  CONSTRAINT tracking_taps_client_version_shape
    CHECK (
      client_version IS NULL
      OR (
        char_length(client_version) <= 20
        AND client_version ~ '^[0-9]+(\.[0-9]+){0,3}$'
      )
    ),
  CONSTRAINT tracking_taps_retention_orders_array
    CHECK (
      retention_orders IS NULL
      OR jsonb_typeof(retention_orders) = 'array'
    )
);

-- #2878: yesterday's failed taps per shop and partner.
CREATE INDEX tracking_tap_result_time_v1
  ON tracking_taps (result, occurred_at);

-- #2880: the same member tapped the same shop again within a window.
-- MongoDB's partial filter is user_id: { $exists: true }, which still indexes
-- an explicit null. WHERE user_id IS NOT NULL does not. A tap with no member
-- stays out of this index.
CREATE INDEX tracking_tap_member_offer_time_v1
  ON tracking_taps (user_id, offer_id, occurred_at DESC)
  WHERE user_id IS NOT NULL;

-- The read side of the retention TTL. Not an expiry: a past expires_at stays
-- until #6421. A row with no expires_at (kept while an order is Pending) is
-- outside the index.
CREATE INDEX tracking_tap_expires_at_v1
  ON tracking_taps (expires_at)
  WHERE expires_at IS NOT NULL;
