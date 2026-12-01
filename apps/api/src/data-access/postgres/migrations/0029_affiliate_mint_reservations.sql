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
-- An empty id is allowed: MongoDB can store one. There are no Mongoose
-- timestamps: `created_at` and `updated_at` are paths the service writes,
-- and they are nullable because a reader can omit them.
--
-- `user_id` is nullable. The alert-sweeps contract, the admin-bell contract
-- and the mint-reservation port contract all seed a row without it
-- (#6416 Part 2b runs the sweeps contract on this table). A 24-hex value is
-- still checked. Anything else is refused.
--
-- Ten paths keep a stored null apart from a missing field
-- (involve-mint-reservation.port.contract.ts). Each has a kind and a raw
-- jsonb column beside the typed column:
--   missing:      kind SQL null, typed null, raw SQL null
--   stored null:  kind 'null',   typed null, raw JSON null
--   typed value:  kind 'value',  typed set,  raw SQL null
-- The ten are user_id, source, offer_id, merchant_id, destination_hash,
-- destination_url, lease_expires_at, provider_started_at,
-- provider_status_code and tracked_deeplink. Each presence CHECK is
-- written `(...) IS TRUE`, so a NULL kind cannot slip through.
--
-- `offer_id` and `merchant_id` are exact_decimal. CreateAffiliateAiDto
-- marks both `@IsNumber()` with no integer bound, and
-- createAffiliateForUser stores that number on the reservation. A fraction
-- and a whole number above 2^63-1 must survive. `provider_status_code`
-- stays integer: its writer passes an HTTP status. exact_decimal refuses
-- NaN and the infinities; that DTO's `@IsNumber()` does not admit them.
--
-- `source` is unconstrained text. The same contract seeds
-- `involve_xtra_click`, so the enum is not a closed set. `status` and
-- `failure_code` stay CHECKs: no reader, contract or recording stores
-- another value.
--
-- The partial index on `expires_at` is the PostgreSQL twin of the MongoDB
-- TTL index `affiliate_mint_reservation_safe_expiry_v3`. PostgreSQL does not
-- expire rows. The purge belongs to #6421. `provider_started` and
-- `provider_succeeded` stay outside that index.
-- The stuck-sweep index sorts `lease_expires_at` NULLS FIRST, which is the
-- order MongoDB uses for a missing lease.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE affiliate_mint_reservations (
  id text COLLATE "C" PRIMARY KEY,
  source text COLLATE "C",
  source_kind text COLLATE "C",
  source_raw jsonb,
  user_id text COLLATE "C",
  user_id_kind text COLLATE "C",
  user_id_raw jsonb,
  offer_id exact_decimal,
  offer_id_kind text COLLATE "C",
  offer_id_raw jsonb,
  merchant_id exact_decimal,
  merchant_id_kind text COLLATE "C",
  merchant_id_raw jsonb,
  destination_hash text COLLATE "C",
  destination_hash_kind text COLLATE "C",
  destination_hash_raw jsonb,
  destination_url text COLLATE "C",
  destination_url_kind text COLLATE "C",
  destination_url_raw jsonb,
  status text COLLATE "C",
  owner_token text COLLATE "C",
  attempt_token text COLLATE "C",
  lease_expires_at timestamptz,
  lease_expires_at_kind text COLLATE "C",
  lease_expires_at_raw jsonb,
  provider_started_at timestamptz,
  provider_started_at_kind text COLLATE "C",
  provider_started_at_raw jsonb,
  provider_succeeded_at timestamptz,
  provider_rejected_at timestamptz,
  provider_status_code integer,
  provider_status_code_kind text COLLATE "C",
  provider_status_code_raw jsonb,
  committed_at timestamptz,
  pre_mint_failed_at timestamptz,
  failure_code text COLLATE "C",
  tracked_deeplink text COLLATE "C",
  tracked_deeplink_kind text COLLATE "C",
  tracked_deeplink_raw jsonb,
  expires_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  ops_alerted_at timestamptz,
  CONSTRAINT affiliate_mint_reservations_user_id_objectid CHECK (
    user_id IS NULL OR user_id ~ '^[0-9a-f]{24}$'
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
  ),
  CONSTRAINT affiliate_mint_reservations_source_presence CHECK ((
    (
      source_kind IS NULL
      AND source IS NULL
      AND source_raw IS NULL
    )
    OR (
      source_kind = 'null'
      AND source IS NULL
      AND source_raw = 'null'::jsonb
    )
    OR (
      source_kind = 'value'
      AND source IS NOT NULL
      AND source_raw IS NULL
    )
  ) IS TRUE),
  CONSTRAINT affiliate_mint_reservations_user_id_presence CHECK ((
    (
      user_id_kind IS NULL
      AND user_id IS NULL
      AND user_id_raw IS NULL
    )
    OR (
      user_id_kind = 'null'
      AND user_id IS NULL
      AND user_id_raw = 'null'::jsonb
    )
    OR (
      user_id_kind = 'value'
      AND user_id IS NOT NULL
      AND user_id_raw IS NULL
    )
  ) IS TRUE),
  CONSTRAINT affiliate_mint_reservations_offer_id_presence CHECK ((
    (
      offer_id_kind IS NULL
      AND offer_id IS NULL
      AND offer_id_raw IS NULL
    )
    OR (
      offer_id_kind = 'null'
      AND offer_id IS NULL
      AND offer_id_raw = 'null'::jsonb
    )
    OR (
      offer_id_kind = 'value'
      AND offer_id IS NOT NULL
      AND offer_id_raw IS NULL
    )
  ) IS TRUE),
  CONSTRAINT affiliate_mint_reservations_merchant_id_presence CHECK ((
    (
      merchant_id_kind IS NULL
      AND merchant_id IS NULL
      AND merchant_id_raw IS NULL
    )
    OR (
      merchant_id_kind = 'null'
      AND merchant_id IS NULL
      AND merchant_id_raw = 'null'::jsonb
    )
    OR (
      merchant_id_kind = 'value'
      AND merchant_id IS NOT NULL
      AND merchant_id_raw IS NULL
    )
  ) IS TRUE),
  CONSTRAINT affiliate_mint_reservations_destination_hash_presence CHECK ((
    (
      destination_hash_kind IS NULL
      AND destination_hash IS NULL
      AND destination_hash_raw IS NULL
    )
    OR (
      destination_hash_kind = 'null'
      AND destination_hash IS NULL
      AND destination_hash_raw = 'null'::jsonb
    )
    OR (
      destination_hash_kind = 'value'
      AND destination_hash IS NOT NULL
      AND destination_hash_raw IS NULL
    )
  ) IS TRUE),
  CONSTRAINT affiliate_mint_reservations_destination_url_presence CHECK ((
    (
      destination_url_kind IS NULL
      AND destination_url IS NULL
      AND destination_url_raw IS NULL
    )
    OR (
      destination_url_kind = 'null'
      AND destination_url IS NULL
      AND destination_url_raw = 'null'::jsonb
    )
    OR (
      destination_url_kind = 'value'
      AND destination_url IS NOT NULL
      AND destination_url_raw IS NULL
    )
  ) IS TRUE),
  CONSTRAINT affiliate_mint_reservations_lease_expires_at_presence CHECK ((
    (
      lease_expires_at_kind IS NULL
      AND lease_expires_at IS NULL
      AND lease_expires_at_raw IS NULL
    )
    OR (
      lease_expires_at_kind = 'null'
      AND lease_expires_at IS NULL
      AND lease_expires_at_raw = 'null'::jsonb
    )
    OR (
      lease_expires_at_kind = 'value'
      AND lease_expires_at IS NOT NULL
      AND lease_expires_at_raw IS NULL
    )
  ) IS TRUE),
  CONSTRAINT affiliate_mint_reservations_provider_started_at_presence CHECK ((
    (
      provider_started_at_kind IS NULL
      AND provider_started_at IS NULL
      AND provider_started_at_raw IS NULL
    )
    OR (
      provider_started_at_kind = 'null'
      AND provider_started_at IS NULL
      AND provider_started_at_raw = 'null'::jsonb
    )
    OR (
      provider_started_at_kind = 'value'
      AND provider_started_at IS NOT NULL
      AND provider_started_at_raw IS NULL
    )
  ) IS TRUE),
  CONSTRAINT affiliate_mint_reservations_provider_status_code_presence CHECK ((
    (
      provider_status_code_kind IS NULL
      AND provider_status_code IS NULL
      AND provider_status_code_raw IS NULL
    )
    OR (
      provider_status_code_kind = 'null'
      AND provider_status_code IS NULL
      AND provider_status_code_raw = 'null'::jsonb
    )
    OR (
      provider_status_code_kind = 'value'
      AND provider_status_code IS NOT NULL
      AND provider_status_code_raw IS NULL
    )
  ) IS TRUE),
  CONSTRAINT affiliate_mint_reservations_tracked_deeplink_presence CHECK ((
    (
      tracked_deeplink_kind IS NULL
      AND tracked_deeplink IS NULL
      AND tracked_deeplink_raw IS NULL
    )
    OR (
      tracked_deeplink_kind = 'null'
      AND tracked_deeplink IS NULL
      AND tracked_deeplink_raw = 'null'::jsonb
    )
    OR (
      tracked_deeplink_kind = 'value'
      AND tracked_deeplink IS NOT NULL
      AND tracked_deeplink_raw IS NULL
    )
  ) IS TRUE)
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

-- The stuck-reservation sweep: equality on status, then the lease
-- (a missing lease sorts first, as MongoDB does), then whether an ops
-- alert was already sent.
CREATE INDEX affiliate_mint_reservation_stuck_sweep_v1
  ON affiliate_mint_reservations (
    status,
    lease_expires_at NULLS FIRST,
    ops_alerted_at
  );
