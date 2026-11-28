-- Partner order notices (#6416 Part 1b). The same data as the MongoDB
-- collection `partner_order_notices`
-- (ops-alert/schemas/partner-order-notice.schema.ts).
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- `partner`, `outcome`, `reason`, `conversion_id` and `conversion_status` are
-- COLLATE "C" so equality matches bytes, as MongoDB does, on a server whose
-- default collation would fold case. The service writes those strings already
-- checked; the table does not re-check the vocabulary. An outcome this code
-- does not know is stored, the way a raw insert on the collection is: the
-- Mongoose enum applies to `create`, not to every document.
--
-- Required strings are `NOT NULL` and not blank. Mongoose `required` on a
-- String refuses an empty string. Optional fields are nullable: MongoDB omits
-- a key the insert did not set, and PostgreSQL stores NULL.
--
-- Nothing here deletes a row. The MongoDB TTL index expires `received_at`
-- after 365 days. The read filter that mirrors that expiry lives in the
-- adapter. The batch delete is #6421.

CREATE TABLE partner_order_notices (
  -- Write order. The service never sees it. A read orders by it only after
  -- `received_at`, so two notices at the same instant have a stable order.
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- When the notice arrived. The 365-day read filter keys on this.
  received_at timestamptz NOT NULL,
  -- Affiliate network, lower case when the service writes it.
  partner text COLLATE "C" NOT NULL,
  outcome text COLLATE "C" NOT NULL,
  reason text COLLATE "C" NOT NULL,
  -- The partner's conversion id. Not member data. Absent when the notice
  -- named no order.
  conversion_id text COLLATE "C",
  offer_id bigint,
  conversion_status text COLLATE "C",
  CONSTRAINT partner_order_notices_partner_present CHECK (partner <> ''),
  CONSTRAINT partner_order_notices_outcome_present CHECK (outcome <> ''),
  CONSTRAINT partner_order_notices_reason_present CHECK (reason <> '')
);

-- The silence alert's newest notice for one partner, and the daily totals'
-- one-partner time range. Built in this file's transaction, so the index
-- waits on no other session. The timeouts are set because building it takes
-- a share lock.
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';
CREATE INDEX idx_partner_order_notices_partner_received_at
  ON partner_order_notices (partner, received_at DESC);
-- The time-range aggregates filter `received_at` before they group, and the
-- partner predicate is applied to each group. This index is that range.
CREATE INDEX idx_partner_order_notices_received_at
  ON partner_order_notices (received_at);
