-- The ops alert delivery ledger (#6416 Part 1a). The same rows as the
-- MongoDB collection `opsalertdeliveries`
-- (ops-alert/schemas/ops-alert-delivery.schema.ts), including Mongoose
-- `timestamps` (`created_at`, `updated_at`) and the webhook's
-- `provider_outcome` object.
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- Exact-text columns are COLLATE "C" so equality matches bytes, as MongoDB
-- does, on a server whose default collation would fold case. `failed` rows
-- stay: this file creates no expiry, and the adapter deletes nothing.
--
-- `idempotency_key` is unique only where it is a non-empty string, the
-- partial filter `{ idempotency_key: { $type: 'string', $gt: '' } }`. A
-- missing key and an empty key are outside the index, so those rows never
-- collide with each other or with a keyed row.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE ops_alert_deliveries (
  -- Write order. No port returns it. A read orders by it only so a predicate
  -- that was dropped returns the oldest row: the specs store the decoy first.
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_key text COLLATE "C" NOT NULL,
  -- The resolved ops mailbox at send time. An internal address.
  recipient text COLLATE "C" NOT NULL,
  channel text COLLATE "C" NOT NULL,
  -- `${event_key}:${channel}:${occurrenceId}`. Absent on a row a writer stored
  -- without a key; empty is stored and is not unique.
  idempotency_key text COLLATE "C",
  status text COLLATE "C" NOT NULL,
  provider_message_id text COLLATE "C",
  sent_at timestamptz,
  provider_error_kind text COLLATE "C",
  -- Present only when the caller set it. Zero is a stored count.
  batch_size integer,
  -- What Resend said after the send. The webhook writes it; these ports do not.
  provider_outcome jsonb,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT ops_alert_deliveries_status_known
    CHECK (status IN ('claimed', 'sent', 'failed')),
  CONSTRAINT ops_alert_deliveries_event_key_present CHECK (event_key <> ''),
  CONSTRAINT ops_alert_deliveries_recipient_present CHECK (recipient <> ''),
  CONSTRAINT ops_alert_deliveries_channel_present CHECK (channel <> ''),
  CONSTRAINT ops_alert_deliveries_batch_size_non_negative
    CHECK (batch_size IS NULL OR batch_size >= 0),
  CONSTRAINT ops_alert_deliveries_provider_outcome_object
    CHECK (
      provider_outcome IS NULL OR jsonb_typeof(provider_outcome) = 'object'
    )
);

-- The claim fence. The name is the one `claim` reads off SQLSTATE 23505.
-- Built here, in this file's transaction, on the table created above, so it
-- waits on no other session.
CREATE UNIQUE INDEX uniq_ops_alert_delivery_idempotency_key
  ON ops_alert_deliveries (idempotency_key)
  WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';

-- The count index `countIndexReady` checks: event_key, then created_at
-- descending, with no predicate. The same fields as the MongoDB index
-- `{ event_key: 1, createdAt: -1 }`.
CREATE INDEX ops_alert_deliveries_event_key_created_at_idx
  ON ops_alert_deliveries (event_key, created_at DESC);

-- `outcomeCountsByAlert`: equality on event_key and channel, then the
-- created_at window.
CREATE INDEX ops_alert_deliveries_event_key_channel_created_at_idx
  ON ops_alert_deliveries (event_key, channel, created_at);

-- The webhook's lookup by provider message id. No method of these two ports
-- reads it. Not partial: a null id is indexed and still matches nothing.
CREATE INDEX ops_alert_deliveries_provider_message_id_idx
  ON ops_alert_deliveries (provider_message_id);
