-- Notification and notification-campaign tables absent from 0001..0042.
-- Excludes notification_deliveries, push_devices, notification_preferences, and
-- push_outbox (created by Batch 1 in 0045_user_identity_and_erasure_tables.sql).
-- Exact-text keys use COLLATE "C"; timestamps are timestamptz with no DEFAULT.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE expo_push_receipts (
  id text COLLATE "C" PRIMARY KEY,
  receipt_id text COLLATE "C" NOT NULL,
  device_id text COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  attempts integer NOT NULL,
  available_at timestamptz NOT NULL,
  lease_token text COLLATE "C",
  lease_expires_at timestamptz,
  completed_at timestamptz,
  error_class text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT expo_push_receipts_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT expo_push_receipts_device_id_objectid
    CHECK (device_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT expo_push_receipts_status_check CHECK (
    status IN ('pending', 'leased', 'retryable', 'completed', 'quarantined')
  ),
  CONSTRAINT expo_push_receipts_attempts_non_negative CHECK (attempts >= 0)
);

CREATE UNIQUE INDEX uniq_expo_push_receipt_id
  ON expo_push_receipts (receipt_id);

CREATE INDEX expo_push_receipt_reconcile
  ON expo_push_receipts (status, available_at, lease_expires_at);

CREATE INDEX expo_push_receipt_retention
  ON expo_push_receipts (status, completed_at);

CREATE TABLE notification_skip_counts (
  id text COLLATE "C" PRIMARY KEY,
  day text COLLATE "C" NOT NULL,
  event_key text COLLATE "C" NOT NULL,
  channel text COLLATE "C" NOT NULL,
  reason text COLLATE "C" NOT NULL,
  count bigint NOT NULL,
  CONSTRAINT notification_skip_counts_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT notification_skip_counts_count_non_negative CHECK (count >= 0)
);

CREATE UNIQUE INDEX notification_skip_count_unique_v1
  ON notification_skip_counts (day, event_key, channel, reason);

CREATE TABLE campaign_inbox_cursors (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  read_through_at timestamptz NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT campaign_inbox_cursors_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT campaign_inbox_cursors_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$')
);

CREATE UNIQUE INDEX uniq_campaign_inbox_cursor_user
  ON campaign_inbox_cursors (user_id);

CREATE TABLE campaign_inbox_items (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  campaign_id text COLLATE "C" NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT campaign_inbox_items_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT campaign_inbox_items_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT campaign_inbox_items_campaign_id_objectid
    CHECK (campaign_id ~ '^[0-9a-f]{24}$')
);

CREATE UNIQUE INDEX uniq_campaign_inbox_item
  ON campaign_inbox_items (campaign_id, user_id);

CREATE INDEX campaign_inbox_items_user_recent
  ON campaign_inbox_items (user_id, created_at DESC, id DESC);

CREATE TABLE campaign_outbox (
  id text COLLATE "C" PRIMARY KEY,
  campaign_id text COLLATE "C" NOT NULL,
  send_token text COLLATE "C" NOT NULL,
  batch_number integer NOT NULL,
  cursor_after text COLLATE "C",
  idempotency_key text COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  attempts integer NOT NULL,
  lease_token text COLLATE "C",
  lease_expires_at timestamptz,
  available_at timestamptz NOT NULL,
  completed_at timestamptz,
  dispatched integer,
  error_class text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT campaign_outbox_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT campaign_outbox_campaign_id_objectid
    CHECK (campaign_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT campaign_outbox_batch_number_min CHECK (batch_number >= 1),
  CONSTRAINT campaign_outbox_status_check CHECK (
    status IN ('retryable', 'leased', 'completed', 'quarantined')
  ),
  CONSTRAINT campaign_outbox_attempts_non_negative CHECK (attempts >= 0),
  CONSTRAINT campaign_outbox_dispatched_non_negative
    CHECK (dispatched IS NULL OR dispatched >= 0)
);

CREATE UNIQUE INDEX uniq_campaign_outbox_idempotency_key
  ON campaign_outbox (idempotency_key);

CREATE INDEX campaign_outbox_dispatch
  ON campaign_outbox (status, available_at, lease_expires_at);

CREATE INDEX campaign_outbox_by_campaign
  ON campaign_outbox (campaign_id, status);

CREATE INDEX campaign_outbox_retention
  ON campaign_outbox (status, completed_at);

CREATE TABLE campaign_recipients (
  id text COLLATE "C" PRIMARY KEY,
  campaign_id text COLLATE "C" NOT NULL,
  user_id text COLLATE "C" NOT NULL,
  send_token text COLLATE "C" NOT NULL,
  claimed_at timestamptz NOT NULL,
  dispatch_status text COLLATE "C",
  push_status text COLLATE "C",
  email_error_kind text COLLATE "C",
  CONSTRAINT campaign_recipients_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT campaign_recipients_campaign_id_objectid
    CHECK (campaign_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT campaign_recipients_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$')
);

CREATE UNIQUE INDEX uniq_campaign_recipient
  ON campaign_recipients (campaign_id, user_id);
