-- The mint lock (#6413 Part 5b). The same rows as the MongoDB collection
-- `affiliate_mint_reservations`
-- (involve/schemas/affiliate-mint-reservation.schema.ts). `autoIndex` is
-- false there; the indexes below are the ones production creates out of band.
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- `id` is the service's reservation text (`_id`), not an ObjectId, so it has
-- no hex CHECK. COLLATE "C" so equality matches bytes, as MongoDB does.
-- There are no Mongoose timestamps: `created_at` and `updated_at` are paths
-- the service writes.
--
-- Null is a field a reader stored as missing. The mint-ledger retention
-- contract and the PDPA gather contract both seed rows that omit paths
-- Mongoose marks required, so those columns are nullable. `user_id` is the
-- one required path both contracts always store, as 24 lowercase hex.
-- A stored null and a missing field are the same value here: no reader keeps
-- them apart, so there is no marker column.
--
-- The partial index on `expires_at` is the PostgreSQL twin of the MongoDB TTL
-- index `affiliate_mint_reservation_safe_expiry_v3`. PostgreSQL does not
-- expire rows. The purge belongs to #6421. `provider_started` and
-- `provider_succeeded` stay outside that index.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE affiliate_mint_reservations (
  id text COLLATE "C" PRIMARY KEY,
  source text COLLATE "C",
  user_id text COLLATE "C" NOT NULL,
  offer_id bigint,
  merchant_id bigint,
  destination_hash text COLLATE "C",
  destination_url text COLLATE "C",
  status text COLLATE "C",
  owner_token text COLLATE "C",
  attempt_token text COLLATE "C",
  lease_expires_at timestamptz,
  provider_started_at timestamptz,
  provider_succeeded_at timestamptz,
  provider_rejected_at timestamptz,
  provider_status_code integer,
  committed_at timestamptz,
  pre_mint_failed_at timestamptz,
  failure_code text COLLATE "C",
  tracked_deeplink text COLLATE "C",
  expires_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  ops_alerted_at timestamptz,
  CONSTRAINT affiliate_mint_reservations_id_present CHECK (id <> ''),
  CONSTRAINT affiliate_mint_reservations_user_id_objectid CHECK (
    user_id ~ '^[0-9a-f]{24}$'
  ),
  CONSTRAINT affiliate_mint_reservations_source CHECK (
    source IS NULL OR source = 'involve'
  ),
  CONSTRAINT affiliate_mint_reservations_status CHECK (
    status IS NULL
    OR status IN (
      'reserved',
      'pre_mint_failed',
      'provider_started',
      'provider_rejected',
      'provider_succeeded',
      'committed'
    )
  ),
  CONSTRAINT affiliate_mint_reservations_failure_code CHECK (
    failure_code IS NULL
    OR failure_code IN (
      'upstream_auth_failed',
      'provider_program_unavailable',
      'provider_offer_not_found',
      'provider_rate_limited',
      'provider_rejected',
      'provider_untrusted_tracking_url'
    )
  )
);

-- The TTL index's predicate, without expireAfterSeconds. The four statuses
-- are the partial filter on the MongoDB index.
CREATE INDEX affiliate_mint_reservation_safe_expiry_v3
  ON affiliate_mint_reservations (expires_at)
  WHERE status IN (
    'reserved',
    'committed',
    'pre_mint_failed',
    'provider_rejected'
  );

-- The stuck-reservation sweep: equality on status, then the lease, then
-- whether an ops alert was already sent.
CREATE INDEX affiliate_mint_reservation_stuck_sweep_v1
  ON affiliate_mint_reservations (status, lease_expires_at, ops_alerted_at);
