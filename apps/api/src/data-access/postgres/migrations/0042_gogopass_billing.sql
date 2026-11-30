-- GoGoPass billing and pilot enrollment (#6419 Part 4a).
-- Raw reader fixtures can omit fields required by Mongoose: only the ledger
-- event id and the two document ids are required here. The API still owns
-- defaults, string setters, timestamps and ledger immutability.
-- The five unique fences keep their migration-owned MongoDB names and scope.
-- Missing components in an indexed key compare equal, as in MongoDB.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE gogopass_billing_events (
  id text COLLATE "C" PRIMARY KEY,
  provider text COLLATE "C",
  verification text COLLATE "C",
  event_id text COLLATE "C" NOT NULL,
  provider_event_type text COLLATE "C",
  event_type text COLLATE "C",
  store text COLLATE "C",
  store_transaction_id text COLLATE "C",
  original_transaction_id text COLLATE "C",
  product_id text COLLATE "C",
  new_product_id text COLLATE "C",
  period_type text COLLATE "C",
  environment text COLLATE "C",
  -- The writer sends signed safe integers. A reader fixture stores 12.5.
  price_minor exact_decimal,
  currency text COLLATE "C",
  reason text COLLATE "C",
  is_family_share boolean,
  purchased_at timestamptz,
  expires_at timestamptz,
  observed_at timestamptz,
  received_at timestamptz,
  app_user_id text COLLATE "C",
  user_id text COLLATE "C",
  created_at timestamptz,
  version integer,
  -- True marks an explicit BSON null. Omitted fields have no marker.
  user_id_is_null boolean,
  price_minor_is_null boolean,
  environment_is_null boolean,
  purchased_at_is_null boolean,
  CONSTRAINT gogopass_billing_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT gogopass_billing_user_id_objectid CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT gogopass_billing_provider_check CHECK (provider = 'revenuecat'),
  CONSTRAINT gogopass_billing_verification_check CHECK (verification = 'reported'),
  -- Raw summary rows store event_type 'Renewal' and 'INITIAL' and environment
  -- 'Production'. Their predicates compare exact text.
  CONSTRAINT gogopass_billing_period_type_check CHECK (
    period_type IN ('trial', 'intro', 'normal', 'promotional', 'prepaid')
  ),
  CONSTRAINT gogopass_billing_store_check CHECK (store ~ '^[a-z0-9_]{1,32}$'),
  CONSTRAINT gogopass_billing_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT gogopass_billing_reason_check CHECK (reason ~ '^[a-z0-9_]{1,64}$'),
  CONSTRAINT gogopass_billing_null_fields CHECK ((
    (user_id_is_null IS NULL OR (user_id_is_null AND user_id IS NULL))
    AND (price_minor_is_null IS NULL OR (price_minor_is_null AND price_minor IS NULL))
    AND (environment_is_null IS NULL OR (environment_is_null AND environment IS NULL))
    AND (purchased_at_is_null IS NULL OR (purchased_at_is_null AND purchased_at IS NULL))
  ) IS TRUE)
);

CREATE UNIQUE INDEX uniq_gogopass_billing_event_id
  ON gogopass_billing_events (event_id)
  NULLS NOT DISTINCT;

CREATE UNIQUE INDEX uniq_gogopass_billing_store_transaction_event
  ON gogopass_billing_events (store, store_transaction_id, event_type)
  NULLS NOT DISTINCT
  WHERE event_type IN ('initial', 'renewal', 'refund', 'refund_reversed');

-- MongoDB sorts a missing observation first ascending and last descending.
CREATE INDEX gogopass_billing_user_events
  ON gogopass_billing_events (user_id, event_type, observed_at ASC NULLS FIRST)
  WHERE user_id IS NOT NULL;

CREATE INDEX gogopass_billing_app_user
  ON gogopass_billing_events (app_user_id)
  WHERE app_user_id IS NOT NULL;

CREATE TABLE gogopass_enrollment_permits (
  id text COLLATE "C" PRIMARY KEY,
  -- A raw export seed has no slot and a capacity fixture stores slot 101.
  slot exact_decimal,
  status text COLLATE "C",
  user_id text COLLATE "C",
  user_id_kind text COLLATE "C",
  app_user_id text COLLATE "C",
  -- The refresh recorder stores a numeric decoy. Its string query and the
  -- string-only unique fence must both leave that row out.
  app_user_id_number exact_decimal,
  reserved_until timestamptz,
  reservation_attempt_id text COLLATE "C",
  activated_at timestamptz,
  purchase_started_at timestamptz,
  -- The current writer increments the count without running validators.
  provider_inactive_observations exact_decimal,
  last_provider_inactive_at timestamptz,
  last_provider_inactive_at_is_null boolean,
  last_provider_status text COLLATE "C",
  -- Preserve array order, legacy object keys and any stored JSON null. SQL
  -- NULL represents an omitted history, distinct from the API default [].
  reconciliation_history jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  -- The PDPA port returns undeclared top-level keys. Keep them as Extended
  -- JSON when BSON types also need to survive the move.
  extra_fields jsonb,
  CONSTRAINT gogopass_permit_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT gogopass_permit_slot_min CHECK (slot >= 1),
  CONSTRAINT gogopass_permit_status_check CHECK (
    status IN ('available', 'reserved', 'purchase_started', 'activated')
  ),
  CONSTRAINT gogopass_permit_user_id_kind CHECK ((
    (user_id IS NULL AND (user_id_kind IS NULL OR user_id_kind = 'null'))
    OR (user_id IS NOT NULL AND user_id_kind IN ('objectid', 'string'))
  ) IS TRUE),
  CONSTRAINT gogopass_permit_user_id_objectid CHECK (
    user_id_kind IS DISTINCT FROM 'objectid' OR user_id ~ '^[0-9a-f]{24}$'
  ),
  CONSTRAINT gogopass_permit_app_user_type CHECK (
    app_user_id IS NULL OR app_user_id_number IS NULL
  ),
  CONSTRAINT gogopass_permit_last_inactive_null CHECK ((
    last_provider_inactive_at_is_null IS NULL
    OR (last_provider_inactive_at_is_null AND last_provider_inactive_at IS NULL)
  ) IS TRUE),
  CONSTRAINT gogopass_permit_history_array CHECK (
    jsonb_typeof(reconciliation_history) IN ('array', 'null')
  ),
  CONSTRAINT gogopass_permit_extra_object CHECK (jsonb_typeof(extra_fields) = 'object')
);

CREATE UNIQUE INDEX uniq_gogopass_permit_slot
  ON gogopass_enrollment_permits (slot)
  NULLS NOT DISTINCT;

CREATE UNIQUE INDEX uniq_gogopass_permit_user
  ON gogopass_enrollment_permits (user_id, user_id_kind)
  NULLS NOT DISTINCT
  WHERE user_id_kind = 'objectid';

CREATE UNIQUE INDEX uniq_gogopass_permit_app_user
  ON gogopass_enrollment_permits (app_user_id)
  NULLS NOT DISTINCT
  WHERE app_user_id > '';

CREATE INDEX gogopass_permit_status_expiry
  ON gogopass_enrollment_permits (status, reserved_until ASC NULLS FIRST);

CREATE INDEX gogopass_purchase_started_reconciliation
  ON gogopass_enrollment_permits (status, purchase_started_at ASC NULLS FIRST, id);
