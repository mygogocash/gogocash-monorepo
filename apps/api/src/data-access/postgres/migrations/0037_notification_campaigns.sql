-- #6415 Part 7a: the notification_campaigns collection, DDL only. The runner
-- selects the target schema through search_path.
--
-- Raw reader seeds omit required Mongoose fields and timestamps. Only id
-- is required here. No SQL defaults: the API supplies Mongoose defaults
-- and casts, and legacy rows keep missing values. version holds a stored
-- __v, including 0. A row without __v leaves version NULL.
--
-- NULL usually means missing. Six time fields use a true marker for a stored
-- null. In particular the scheduler's $exists: false accepts a missing
-- schedule_lease_expires_at but rejects a stored null. The four default-null
-- fields and retracted_at also need the distinction in whole rows.
--
-- The three mixed objects stay jsonb. The caller serializes the BSON Date in
-- audience_audit.audited_at as ISO UTC text. The send-back subdocument is
-- flattened so its timestamp uses the same timestamptz mapping as the rest.
--
-- The save path accepts whole scheduled counts past bigint, so that counter
-- uses exact_decimal. The other counters come from counts or increments.
-- status and schedule_review_reason are open text for the legacy seeds.
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE notification_campaigns (
  id text COLLATE "C" NOT NULL,
  name text,
  market text COLLATE "C",
  status text COLLATE "C",
  copy jsonb,
  audience jsonb,
  channels text[] COLLATE "C",
  path text,
  scheduled_at timestamptz,
  scheduled_at_is_null boolean,
  scheduled_recipient_count exact_decimal,
  schedule_actual_recipient_count bigint,
  schedule_review_reason text COLLATE "C",
  schedule_lease_token text COLLATE "C",
  schedule_lease_expires_at timestamptz,
  schedule_lease_expires_at_is_null boolean,
  schedule_attempts bigint,
  send_token text COLLATE "C",
  send_started_at timestamptz,
  send_started_at_is_null boolean,
  sent_at timestamptz,
  sent_at_is_null boolean,
  cancelled_at timestamptz,
  cancelled_at_is_null boolean,
  recipient_count bigint,
  dispatched_count bigint,
  sent_by text COLLATE "C",
  category text COLLATE "C",
  expires_at timestamptz,
  retracted_at timestamptz,
  retracted_at_is_null boolean,
  retracted_by text COLLATE "C",
  retract_reason text,
  created_by text COLLATE "C",
  updated_by text COLLATE "C",
  approved_by text COLLATE "C",
  approved_at timestamptz,
  approved_content_hash text COLLATE "C",
  send_back_note text,
  send_back_by text COLLATE "C",
  send_back_at timestamptz,
  approval_required boolean,
  audience_audit jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  CONSTRAINT notification_campaigns_pkey PRIMARY KEY (id),
  CONSTRAINT notification_campaigns_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT notification_campaigns_channels_valid
    CHECK (channels <@ ARRAY['push', 'email', 'inbox']::text[]),
  CONSTRAINT notification_campaigns_category_valid
    CHECK (category IN ('service', 'promotional')),
  CONSTRAINT notification_campaigns_scheduled_recipient_count_min
    CHECK (scheduled_recipient_count >= 0),
  CONSTRAINT notification_campaigns_scheduled_recipient_count_whole
    CHECK (scheduled_recipient_count = trunc(scheduled_recipient_count)),
  CONSTRAINT notification_campaigns_schedule_actual_recipient_count_min
    CHECK (schedule_actual_recipient_count >= 0),
  CONSTRAINT notification_campaigns_schedule_attempts_min
    CHECK (schedule_attempts >= 0),
  CONSTRAINT notification_campaigns_recipient_count_min
    CHECK (recipient_count >= 0),
  CONSTRAINT notification_campaigns_dispatched_count_min
    CHECK (dispatched_count >= 0),
  CONSTRAINT notification_campaigns_scheduled_at_null_marker CHECK (
    scheduled_at_is_null IS NULL
    OR (scheduled_at_is_null IS TRUE AND scheduled_at IS NULL)
  ),
  CONSTRAINT notification_campaigns_schedule_lease_expires_at_null_marker CHECK (
    schedule_lease_expires_at_is_null IS NULL
    OR (schedule_lease_expires_at_is_null IS TRUE AND schedule_lease_expires_at IS NULL)
  ),
  CONSTRAINT notification_campaigns_send_started_at_null_marker CHECK (
    send_started_at_is_null IS NULL
    OR (send_started_at_is_null IS TRUE AND send_started_at IS NULL)
  ),
  CONSTRAINT notification_campaigns_sent_at_null_marker CHECK (
    sent_at_is_null IS NULL
    OR (sent_at_is_null IS TRUE AND sent_at IS NULL)
  ),
  CONSTRAINT notification_campaigns_cancelled_at_null_marker CHECK (
    cancelled_at_is_null IS NULL
    OR (cancelled_at_is_null IS TRUE AND cancelled_at IS NULL)
  ),
  CONSTRAINT notification_campaigns_retracted_at_null_marker CHECK (
    retracted_at_is_null IS NULL
    OR (retracted_at_is_null IS TRUE AND retracted_at IS NULL)
  )
);

CREATE INDEX notification_campaigns_market_recent
  ON notification_campaigns (market, created_at DESC NULLS LAST);

CREATE INDEX notification_campaigns_schedule_due
  ON notification_campaigns (status, scheduled_at, schedule_lease_expires_at);
