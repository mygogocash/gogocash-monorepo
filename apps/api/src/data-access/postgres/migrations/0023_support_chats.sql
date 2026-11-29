-- Support threads and messages (#6415 Part 8a). The same documents as the
-- MongoDB collections `support_threads` and `support_messages`
-- (support-inbox/schemas/support-thread.schema.ts and support-message.schema.ts).
-- No port writes these tables yet. Eight readers seed rows that omit fields
-- Mongoose marks required, so every column but `id` is nullable and has no
-- default: null is a field that is not stored (0005). Each departure is named
-- in the pull request.
--
-- Names are not qualified: the runner picks the schema through search_path.
--
-- `id` is the document `_id`, 24 lowercase hex. Exact-text keys are
-- COLLATE "C" so equality matches bytes, as MongoDB does. `created_at` and
-- `updated_at` are Mongoose `timestamps`. Raw seeds omit them, so they are
-- nullable. `__v` is not a column.
--
-- A reader's contract keeps a stored null apart from a missing field on the
-- columns that have an `*_is_null` marker (0003's kind column is the same
-- idea). The marker is true only for a stored null. A missing field leaves
-- both the value and the marker null. `false` is neither.
--
-- `gogocash_user_id` is an ObjectId in the schema and a `{ text }` object in
-- the thread contract. `gogocash_user_id_kind` tells those apart: `objectid`
-- or `string`. A stored null uses the marker and no kind.
--
-- `system_vars` is jsonb. SQL NULL is a missing field. A jsonb null is a
-- stored null. An object holds only strings, numbers and booleans.
-- `context` is columns. `snapshot_amount_minor` is bigint, minor units.
-- `attachment_ids` null, an empty array and a missing list are three rows:
-- the marker is the stored null, `'{}'` is the empty list.
--
-- An enum is a CHECK only when nothing on main stores another value.
-- `channel` on a thread, `resolved_via`, `csat_reason` and `delivery_kind`
-- stay free text: contracts and recordings store values outside the lists.
-- The closed lists (`status`, message `channel`, `direction`, `kind`,
-- `topic`, `outcome`, `delivery_state`, `context_type`, `csat_score`) are
-- CHECKs. A missing value stays NULL.
-- Mongoose defaults (`status` `open`, `kind` `text`) stay in the API. A SQL
-- DEFAULT would fill a raw row that omits the key, and that row has to stay
-- omitted.
--
-- Indexes use the names MongoDB gives `SUPPORT_THREAD_INDEXES`,
-- `SUPPORT_MESSAGE_INDEXES`, and the extra `{ last_inbound_at: -1 }`.
-- `{ thread_id: 1, createdAt: 1 }` is not created: the three-key index's
-- prefix serves it. A descending key says NULLS LAST and an ascending key
-- says NULLS FIRST: MongoDB sorts a missing value as the lowest, and
-- PostgreSQL's default DESC puts nulls first.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE support_threads (
  id text COLLATE "C" NOT NULL,
  channel text COLLATE "C",
  channel_user_id text COLLATE "C",
  gogocash_user_id text COLLATE "C",
  gogocash_user_id_kind text COLLATE "C",
  gogocash_user_id_is_null boolean,
  linked_how text COLLATE "C",
  linked_how_is_null boolean,
  status text COLLATE "C",
  last_inbound_at timestamptz,
  -- Set only when the stored value is a string. The time column stays null.
  last_inbound_at_text text,
  messaging_window_ends_at timestamptz,
  last_message_at timestamptz,
  last_message_at_is_null boolean,
  member_last_read_at timestamptz,
  member_last_read_at_is_null boolean,
  member_last_read_id text COLLATE "C",
  member_last_read_id_is_null boolean,
  staff_last_read_at timestamptz,
  staff_last_read_at_is_null boolean,
  last_member_push_at timestamptz,
  last_member_push_at_is_null boolean,
  last_auto_ack_at timestamptz,
  -- Set only when the stored value is a string. The time column stays null.
  last_auto_ack_at_text text,
  last_auto_ack_at_is_null boolean,
  closed_at timestamptz,
  closed_at_is_null boolean,
  closed_by_admin_id text COLLATE "C",
  closed_by_admin_id_is_null boolean,
  resolved_via text COLLATE "C",
  resolved_via_is_null boolean,
  csat_score text COLLATE "C",
  csat_reason text COLLATE "C",
  csat_at timestamptz,
  csat_is_null boolean,
  support_blocked_until timestamptz,
  support_blocked_until_is_null boolean,
  support_block_reason text,
  support_block_at timestamptz,
  support_block_by_admin_id text COLLATE "C",
  support_block_by_label text,
  -- True when a block object is stored, including {} and a partial object.
  -- MongoDB reads any stored object as blocked.
  support_block_present boolean,
  support_block_is_null boolean,
  staff_marked_unread boolean,
  staff_marked_unread_is_null boolean,
  staff_following boolean,
  staff_following_is_null boolean,
  staff_alerts_muted boolean,
  staff_alerts_muted_is_null boolean,
  retain_until timestamptz,
  assigned_admin_id text COLLATE "C",
  assigned_admin_id_is_null boolean,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT support_threads_pkey PRIMARY KEY (id),
  CONSTRAINT support_threads_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  -- `channel` is free text. Recordings store `fax`.
  CONSTRAINT support_threads_status CHECK (
    status IS NULL
    OR status IN (
      'open',
      'awaiting_draft',
      'draft_ready',
      'waiting_customer',
      'closed',
      'self_serve'
    )
  ),
  -- `resolved_via` and `csat_reason` are free text. Contracts store
  -- `admin`, `made-up-way` and `made_up`. `csat_score` is free text too:
  -- the task does not name that enum.
  -- A present rating has a score and a time together. A reason only sits on
  -- a rating. A stored null rating is the marker, with every csat column null.
  CONSTRAINT support_threads_csat_pair CHECK (
    ((csat_score IS NULL) = (csat_at IS NULL))
    AND (csat_reason IS NULL OR csat_score IS NOT NULL)
  ),
  CONSTRAINT support_threads_csat_null_marker CHECK (
    (csat_is_null IS NULL OR csat_is_null)
    AND (
      csat_is_null IS DISTINCT FROM TRUE
      OR (csat_score IS NULL AND csat_reason IS NULL AND csat_at IS NULL)
    )
    AND (
      (csat_score IS NULL AND csat_reason IS NULL AND csat_at IS NULL)
      OR csat_is_null IS NULL
    )
  ),
  -- {} and a partial object are present, so they stay blocked. A stored null
  -- is the other marker. A missing block leaves both markers null.
  CONSTRAINT support_threads_support_block_null_marker CHECK (
    (support_block_is_null IS NULL OR support_block_is_null)
    AND (
      support_block_is_null IS DISTINCT FROM TRUE
      OR (
        support_block_present IS NULL
        AND support_block_reason IS NULL
        AND support_block_at IS NULL
        AND support_block_by_admin_id IS NULL
        AND support_block_by_label IS NULL
      )
    )
  ),
  CONSTRAINT support_threads_support_block_present CHECK (
    (support_block_present IS NULL OR support_block_present)
    AND (
      support_block_present IS DISTINCT FROM TRUE
      OR support_block_is_null IS NULL
    )
    AND (
      (
        support_block_reason IS NULL
        AND support_block_at IS NULL
        AND support_block_by_admin_id IS NULL
        AND support_block_by_label IS NULL
      )
      OR support_block_present IS TRUE
    )
  ),
  CONSTRAINT support_threads_gogocash_user_id_kind CHECK (
    gogocash_user_id_kind IS NULL
    OR gogocash_user_id_kind IN ('objectid', 'string')
  ),
  CONSTRAINT support_threads_gogocash_user_id_pair CHECK (
    (gogocash_user_id IS NULL) = (gogocash_user_id_kind IS NULL)
  ),
  CONSTRAINT support_threads_gogocash_user_id_objectid CHECK (
    gogocash_user_id_kind IS DISTINCT FROM 'objectid'
    OR gogocash_user_id ~ '^[0-9a-f]{24}$'
  ),
  CONSTRAINT support_threads_gogocash_user_id_null_marker CHECK (
    (gogocash_user_id_is_null IS NULL OR gogocash_user_id_is_null)
    AND (
      gogocash_user_id_is_null IS DISTINCT FROM TRUE
      OR (gogocash_user_id IS NULL AND gogocash_user_id_kind IS NULL)
    )
  ),
  CONSTRAINT support_threads_member_last_read_id_objectid CHECK (
    member_last_read_id IS NULL
    OR member_last_read_id ~ '^[0-9a-f]{24}$'
  ),
  CONSTRAINT support_threads_last_message_at_null_marker CHECK (
    (last_message_at_is_null IS NULL OR last_message_at_is_null)
    AND (last_message_at IS NULL OR last_message_at_is_null IS NULL)
  ),
  CONSTRAINT support_threads_member_last_read_at_null_marker CHECK (
    (member_last_read_at_is_null IS NULL OR member_last_read_at_is_null)
    AND (member_last_read_at IS NULL OR member_last_read_at_is_null IS NULL)
  ),
  CONSTRAINT support_threads_member_last_read_id_null_marker CHECK (
    (member_last_read_id_is_null IS NULL OR member_last_read_id_is_null)
    AND (member_last_read_id IS NULL OR member_last_read_id_is_null IS NULL)
  ),
  CONSTRAINT support_threads_staff_last_read_at_null_marker CHECK (
    (staff_last_read_at_is_null IS NULL OR staff_last_read_at_is_null)
    AND (staff_last_read_at IS NULL OR staff_last_read_at_is_null IS NULL)
  ),
  CONSTRAINT support_threads_last_member_push_at_null_marker CHECK (
    (last_member_push_at_is_null IS NULL OR last_member_push_at_is_null)
    AND (last_member_push_at IS NULL OR last_member_push_at_is_null IS NULL)
  ),
  CONSTRAINT support_threads_support_blocked_until_null_marker CHECK (
    (support_blocked_until_is_null IS NULL OR support_blocked_until_is_null)
    AND (
      support_blocked_until IS NULL
      OR support_blocked_until_is_null IS NULL
    )
  ),
  CONSTRAINT support_threads_linked_how_null_marker CHECK (
    (linked_how_is_null IS NULL OR linked_how_is_null)
    AND (linked_how IS NULL OR linked_how_is_null IS NULL)
  ),
  CONSTRAINT support_threads_last_inbound_at_text CHECK (
    last_inbound_at IS NULL OR last_inbound_at_text IS NULL
  ),
  CONSTRAINT support_threads_last_auto_ack_at_null_marker CHECK (
    (last_auto_ack_at_is_null IS NULL OR last_auto_ack_at_is_null)
    AND (last_auto_ack_at IS NULL OR last_auto_ack_at_is_null IS NULL)
    AND (last_auto_ack_at_text IS NULL OR last_auto_ack_at IS NULL)
    AND (
      last_auto_ack_at_text IS NULL
      OR last_auto_ack_at_is_null IS DISTINCT FROM TRUE
    )
  ),
  CONSTRAINT support_threads_closed_at_null_marker CHECK (
    (closed_at_is_null IS NULL OR closed_at_is_null)
    AND (closed_at IS NULL OR closed_at_is_null IS NULL)
  ),
  CONSTRAINT support_threads_closed_by_admin_id_null_marker CHECK (
    (closed_by_admin_id_is_null IS NULL OR closed_by_admin_id_is_null)
    AND (closed_by_admin_id IS NULL OR closed_by_admin_id_is_null IS NULL)
  ),
  CONSTRAINT support_threads_resolved_via_null_marker CHECK (
    (resolved_via_is_null IS NULL OR resolved_via_is_null)
    AND (resolved_via IS NULL OR resolved_via_is_null IS NULL)
  ),
  CONSTRAINT support_threads_assigned_admin_id_null_marker CHECK (
    (assigned_admin_id_is_null IS NULL OR assigned_admin_id_is_null)
    AND (assigned_admin_id IS NULL OR assigned_admin_id_is_null IS NULL)
  ),
  CONSTRAINT support_threads_staff_marked_unread_null_marker CHECK (
    (staff_marked_unread_is_null IS NULL OR staff_marked_unread_is_null)
    AND (staff_marked_unread IS NULL OR staff_marked_unread_is_null IS NULL)
  ),
  CONSTRAINT support_threads_staff_following_null_marker CHECK (
    (staff_following_is_null IS NULL OR staff_following_is_null)
    AND (staff_following IS NULL OR staff_following_is_null IS NULL)
  ),
  CONSTRAINT support_threads_staff_alerts_muted_null_marker CHECK (
    (staff_alerts_muted_is_null IS NULL OR staff_alerts_muted_is_null)
    AND (staff_alerts_muted IS NULL OR staff_alerts_muted_is_null IS NULL)
  )
);

-- MongoDB's unique index treats a missing field as null and two nulls as
-- equal, so the key is NULLS NOT DISTINCT and has no WHERE.
CREATE UNIQUE INDEX channel_1_channel_user_id_1
  ON support_threads (channel, channel_user_id) NULLS NOT DISTINCT;

CREATE INDEX "last_message_at_-1__id_-1"
  ON support_threads (last_message_at DESC NULLS LAST, id DESC NULLS LAST);

CREATE INDEX "status_1_last_message_at_-1"
  ON support_threads (status NULLS FIRST, last_message_at DESC NULLS LAST);

CREATE INDEX gogocash_user_id_1
  ON support_threads (gogocash_user_id NULLS FIRST);

CREATE INDEX retain_until_1__id_1
  ON support_threads (retain_until NULLS FIRST, id NULLS FIRST);

CREATE INDEX "last_inbound_at_-1"
  ON support_threads (last_inbound_at DESC NULLS LAST);

CREATE TABLE support_messages (
  id text COLLATE "C" NOT NULL,
  thread_id text COLLATE "C",
  channel text COLLATE "C",
  provider_message_id text COLLATE "C",
  provider_retry_key text COLLATE "C",
  direction text COLLATE "C",
  body text,
  sent_by_admin_id text COLLATE "C",
  sent_by_admin_id_is_null boolean,
  kind text COLLATE "C",
  kind_is_null boolean,
  system_code text COLLATE "C",
  system_code_is_null boolean,
  system_vars jsonb,
  topic text COLLATE "C",
  topic_is_null boolean,
  context_type text COLLATE "C",
  context_ref_id text COLLATE "C",
  context_is_null boolean,
  snapshot_shop_name text,
  snapshot_shop_name_is_null boolean,
  snapshot_source_status text COLLATE "C",
  snapshot_source_status_is_null boolean,
  snapshot_amount_minor bigint,
  snapshot_amount_minor_is_null boolean,
  snapshot_currency text COLLATE "C",
  snapshot_currency_is_null boolean,
  snapshot_occurred_at timestamptz,
  snapshot_occurred_at_is_null boolean,
  snapshot_is_null boolean,
  outcome text COLLATE "C",
  outcome_is_null boolean,
  attachment_ids text[] COLLATE "C",
  attachment_ids_is_null boolean,
  sender_display_name text,
  sender_display_name_is_null boolean,
  delivery_kind text COLLATE "C",
  delivery_kind_is_null boolean,
  delivery_state text COLLATE "C",
  delivery_state_is_null boolean,
  created_at timestamptz,
  created_at_is_null boolean,
  updated_at timestamptz,
  CONSTRAINT support_messages_pkey PRIMARY KEY (id),
  CONSTRAINT support_messages_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT support_messages_thread_id_objectid CHECK (
    thread_id IS NULL OR thread_id ~ '^[0-9a-f]{24}$'
  ),
  CONSTRAINT support_messages_channel CHECK (
    channel IS NULL OR channel IN ('line_oa', 'messenger', 'in_app')
  ),
  CONSTRAINT support_messages_direction CHECK (
    direction IS NULL OR direction IN ('inbound', 'outbound')
  ),
  CONSTRAINT support_messages_kind CHECK (
    kind IS NULL
    OR kind IN (
      'text',
      'topic',
      'context',
      'self_serve_outcome',
      'system',
      'auto_reply',
      'csat_prompt'
    )
  ),
  CONSTRAINT support_messages_topic CHECK (
    topic IS NULL
    OR topic IN (
      'missing_cashback',
      'withdrawal',
      'coupon',
      'account',
      'other'
    )
  ),
  CONSTRAINT support_messages_outcome CHECK (
    outcome IS NULL OR outcome IN ('helped', 'need_help')
  ),
  -- `delivery_kind` is free text. Recordings store `messenger`.
  CONSTRAINT support_messages_delivery_state CHECK (
    delivery_state IS NULL
    OR delivery_state IN ('pending', 'sent', 'failed')
  ),
  -- `context_type` is free text. The task does not name that enum.
  CONSTRAINT support_messages_context_ref_objectid CHECK (
    context_ref_id IS NULL OR context_ref_id ~ '^[0-9a-f]{24}$'
  ),
  CONSTRAINT support_messages_system_vars_shape CHECK (
    system_vars IS NULL
    OR jsonb_typeof(system_vars) = 'null'
    OR (
      jsonb_typeof(system_vars) = 'object'
      AND NOT jsonb_path_exists(
        system_vars,
        '$.* ? (@.type() != "string" && @.type() != "number" && @.type() != "boolean")'
      )
    )
  ),
  CONSTRAINT support_messages_context_null_marker CHECK (
    (context_is_null IS NULL OR context_is_null)
    AND (
      context_is_null IS DISTINCT FROM TRUE
      OR (
        context_type IS NULL
        AND context_ref_id IS NULL
        AND snapshot_is_null IS NULL
        AND snapshot_shop_name IS NULL
        AND snapshot_shop_name_is_null IS NULL
        AND snapshot_source_status IS NULL
        AND snapshot_source_status_is_null IS NULL
        AND snapshot_amount_minor IS NULL
        AND snapshot_amount_minor_is_null IS NULL
        AND snapshot_currency IS NULL
        AND snapshot_currency_is_null IS NULL
        AND snapshot_occurred_at IS NULL
        AND snapshot_occurred_at_is_null IS NULL
      )
    )
    AND (
      context_type IS NULL
      OR (context_is_null IS NULL AND context_ref_id IS NOT NULL)
    )
    AND (context_ref_id IS NULL OR context_type IS NOT NULL)
  ),
  CONSTRAINT support_messages_snapshot_null_marker CHECK (
    (snapshot_is_null IS NULL OR snapshot_is_null)
    AND (
      snapshot_is_null IS DISTINCT FROM TRUE
      OR (
        context_type IS NOT NULL
        AND snapshot_shop_name IS NULL
        AND snapshot_shop_name_is_null IS NULL
        AND snapshot_source_status IS NULL
        AND snapshot_source_status_is_null IS NULL
        AND snapshot_amount_minor IS NULL
        AND snapshot_amount_minor_is_null IS NULL
        AND snapshot_currency IS NULL
        AND snapshot_currency_is_null IS NULL
        AND snapshot_occurred_at IS NULL
        AND snapshot_occurred_at_is_null IS NULL
      )
    )
  ),
  CONSTRAINT support_messages_snapshot_requires_context CHECK (
    (
      snapshot_is_null IS NULL
      AND snapshot_shop_name IS NULL
      AND snapshot_shop_name_is_null IS NULL
      AND snapshot_source_status IS NULL
      AND snapshot_source_status_is_null IS NULL
      AND snapshot_amount_minor IS NULL
      AND snapshot_amount_minor_is_null IS NULL
      AND snapshot_currency IS NULL
      AND snapshot_currency_is_null IS NULL
      AND snapshot_occurred_at IS NULL
      AND snapshot_occurred_at_is_null IS NULL
    )
    OR (
      context_type IS NOT NULL
      AND context_is_null IS NULL
      AND snapshot_is_null IS NULL
    )
    OR snapshot_is_null IS TRUE
  ),
  CONSTRAINT support_messages_sent_by_admin_id_null_marker CHECK (
    (sent_by_admin_id_is_null IS NULL OR sent_by_admin_id_is_null)
    AND (sent_by_admin_id IS NULL OR sent_by_admin_id_is_null IS NULL)
  ),
  CONSTRAINT support_messages_kind_null_marker CHECK (
    (kind_is_null IS NULL OR kind_is_null)
    AND (kind IS NULL OR kind_is_null IS NULL)
  ),
  CONSTRAINT support_messages_system_code_null_marker CHECK (
    (system_code_is_null IS NULL OR system_code_is_null)
    AND (system_code IS NULL OR system_code_is_null IS NULL)
  ),
  CONSTRAINT support_messages_topic_null_marker CHECK (
    (topic_is_null IS NULL OR topic_is_null)
    AND (topic IS NULL OR topic_is_null IS NULL)
  ),
  CONSTRAINT support_messages_outcome_null_marker CHECK (
    (outcome_is_null IS NULL OR outcome_is_null)
    AND (outcome IS NULL OR outcome_is_null IS NULL)
  ),
  CONSTRAINT support_messages_attachment_ids_null_marker CHECK (
    (attachment_ids_is_null IS NULL OR attachment_ids_is_null)
    AND (attachment_ids IS NULL OR attachment_ids_is_null IS NULL)
  ),
  CONSTRAINT support_messages_sender_display_name_null_marker CHECK (
    (sender_display_name_is_null IS NULL OR sender_display_name_is_null)
    AND (sender_display_name IS NULL OR sender_display_name_is_null IS NULL)
  ),
  CONSTRAINT support_messages_delivery_kind_null_marker CHECK (
    (delivery_kind_is_null IS NULL OR delivery_kind_is_null)
    AND (delivery_kind IS NULL OR delivery_kind_is_null IS NULL)
  ),
  CONSTRAINT support_messages_delivery_state_null_marker CHECK (
    (delivery_state_is_null IS NULL OR delivery_state_is_null)
    AND (delivery_state IS NULL OR delivery_state_is_null IS NULL)
  ),
  CONSTRAINT support_messages_snapshot_shop_name_null_marker CHECK (
    (snapshot_shop_name_is_null IS NULL OR snapshot_shop_name_is_null)
    AND (snapshot_shop_name IS NULL OR snapshot_shop_name_is_null IS NULL)
  ),
  CONSTRAINT support_messages_snapshot_source_status_null_marker CHECK (
    (snapshot_source_status_is_null IS NULL OR snapshot_source_status_is_null)
    AND (
      snapshot_source_status IS NULL
      OR snapshot_source_status_is_null IS NULL
    )
  ),
  CONSTRAINT support_messages_snapshot_amount_minor_null_marker CHECK (
    (snapshot_amount_minor_is_null IS NULL OR snapshot_amount_minor_is_null)
    AND (
      snapshot_amount_minor IS NULL
      OR snapshot_amount_minor_is_null IS NULL
    )
  ),
  CONSTRAINT support_messages_snapshot_currency_null_marker CHECK (
    (snapshot_currency_is_null IS NULL OR snapshot_currency_is_null)
    AND (snapshot_currency IS NULL OR snapshot_currency_is_null IS NULL)
  ),
  CONSTRAINT support_messages_snapshot_occurred_at_null_marker CHECK (
    (snapshot_occurred_at_is_null IS NULL OR snapshot_occurred_at_is_null)
    AND (
      snapshot_occurred_at IS NULL
      OR snapshot_occurred_at_is_null IS NULL
    )
  ),
  CONSTRAINT support_messages_created_at_null_marker CHECK (
    (created_at_is_null IS NULL OR created_at_is_null)
    AND (created_at IS NULL OR created_at_is_null IS NULL)
  )
);

CREATE UNIQUE INDEX channel_1_provider_message_id_1
  ON support_messages (channel, provider_message_id) NULLS NOT DISTINCT;

CREATE INDEX "thread_id_1_createdAt_1__id_1"
  ON support_messages (
    thread_id NULLS FIRST,
    created_at NULLS FIRST,
    id NULLS FIRST
  );
