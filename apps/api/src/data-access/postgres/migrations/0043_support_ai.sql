-- The inbox AI's store (stage 3, drafts first). The same data as the MongoDB
-- collections `support_ai_drafts` and `support_ai_spend`
-- (support-ai/schemas/support-ai-draft.schema.ts and
-- support-ai-spend.schema.ts), behind `SupportAiStorePort`.
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path. Text keys are COLLATE "C" so equality and the unique
-- fences match bytes, as MongoDB does.
--
-- Drafts hold customer-derived text. MongoDB deletes them with a TTL index on
-- `expire_at`; here the store has no TTL, so the port's deleteExpiredDrafts
-- does it, on the `expire_at` index below.
--
-- Spend is integer micro-dollars (1 USD = 1,000,000), never a float.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE support_ai_drafts (
  -- Write order. A latest-draft read breaks a created_at tie on it, as
  -- MongoDB breaks it on _id.
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  thread_id text COLLATE "C" NOT NULL,
  message_id text COLLATE "C" NOT NULL,
  kind text COLLATE "C" NOT NULL,
  decision text COLLATE "C",
  bubbles jsonb NOT NULL,
  sticker boolean NOT NULL,
  handoff_reason text,
  handoff_priority text COLLATE "C",
  summary_for_staff text,
  recheck jsonb NOT NULL,
  confidence text COLLATE "C",
  lookups_used jsonb NOT NULL,
  cost_micros bigint NOT NULL,
  created_at timestamptz NOT NULL,
  expire_at timestamptz NOT NULL,
  -- One draft per customer message: the role of the MongoDB unique index.
  CONSTRAINT uniq_support_ai_draft_message UNIQUE (thread_id, message_id),
  CONSTRAINT support_ai_drafts_kind CHECK (kind IN ('draft', 'handoff')),
  CONSTRAINT support_ai_drafts_cost CHECK (cost_micros >= 0),
  CONSTRAINT support_ai_drafts_bubbles_array CHECK (jsonb_typeof(bubbles) = 'array'),
  CONSTRAINT support_ai_drafts_recheck_array CHECK (jsonb_typeof(recheck) = 'array'),
  CONSTRAINT support_ai_drafts_lookups_array CHECK (jsonb_typeof(lookups_used) = 'array')
);

-- The tables are created above, in this file's transaction, so these
-- indexes wait on no other session.
CREATE INDEX support_ai_draft_thread_latest
  ON support_ai_drafts (thread_id, created_at DESC, id DESC);
CREATE INDEX support_ai_draft_expiry
  ON support_ai_drafts (expire_at);

CREATE TABLE support_ai_spend (
  -- Bangkok month, YYYY-MM.
  month text COLLATE "C" PRIMARY KEY,
  cost_micros bigint NOT NULL,
  CONSTRAINT support_ai_spend_month_shape CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT support_ai_spend_cost CHECK (cost_micros >= 0)
);
