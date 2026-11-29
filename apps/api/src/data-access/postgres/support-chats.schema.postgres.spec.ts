import type { Schema } from 'mongoose';
import type { Pool } from 'pg';

import {
  SUPPORT_CHANNELS,
  SUPPORT_DELIVERY_STATES,
  SUPPORT_MESSAGE_KINDS,
  SUPPORT_SELF_SERVE_OUTCOMES,
  SUPPORT_THREAD_STATUSES,
  SUPPORT_TOPICS,
} from '@gogocash/contracts';

import {
  SUPPORT_DIRECTIONS,
  SupportMessageSchema,
} from 'src/support-inbox/schemas/support-message.schema';
import { SupportThreadSchema } from 'src/support-inbox/schemas/support-thread.schema';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { applyAllMigrations } from './money-core.testing';
import { uniqueViolationName } from './unique-violation-name';

/**
 * #6415 Part 8a: `support_threads` and `support_messages`, DDL only. Every
 * CHECK, unique key and missing default is pinned by the SQLSTATE, the
 * constraint name and the rows that remain. The path list is the Mongoose
 * schema, walked through sub-documents, so a new field fails here until it
 * has a column or a named exclusion.
 *
 * There is no port. A refused insert is checked by the rows before and after
 * it. Each refusal first stores a full row in each table and reads it back.
 */

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[support chats schema] skipped: ${skipReason}`);
}

const TIME_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

const THREAD_COLUMNS = [
  'id',
  'channel',
  'channel_user_id',
  'gogocash_user_id',
  'gogocash_user_id_kind',
  'gogocash_user_id_is_null',
  'linked_how',
  'linked_how_is_null',
  'status',
  'last_inbound_at',
  'last_inbound_at_text',
  'messaging_window_ends_at',
  'last_message_at',
  'last_message_at_is_null',
  'member_last_read_at',
  'member_last_read_at_is_null',
  'member_last_read_id',
  'member_last_read_id_is_null',
  'staff_last_read_at',
  'staff_last_read_at_is_null',
  'last_member_push_at',
  'last_member_push_at_is_null',
  'last_auto_ack_at',
  'last_auto_ack_at_text',
  'last_auto_ack_at_is_null',
  'closed_at',
  'closed_at_is_null',
  'closed_by_admin_id',
  'closed_by_admin_id_is_null',
  'resolved_via',
  'resolved_via_is_null',
  'csat_score',
  'csat_reason',
  'csat_at',
  'csat_is_null',
  'support_blocked_until',
  'support_blocked_until_is_null',
  'support_block_reason',
  'support_block_at',
  'support_block_by_admin_id',
  'support_block_by_label',
  'support_block_present',
  'support_block_is_null',
  'staff_marked_unread',
  'staff_marked_unread_is_null',
  'staff_following',
  'staff_following_is_null',
  'staff_alerts_muted',
  'staff_alerts_muted_is_null',
  'retain_until',
  'assigned_admin_id',
  'assigned_admin_id_is_null',
  'created_at',
  'updated_at',
] as const;

const MESSAGE_COLUMNS = [
  'id',
  'thread_id',
  'channel',
  'provider_message_id',
  'provider_retry_key',
  'direction',
  'body',
  'sent_by_admin_id',
  'sent_by_admin_id_is_null',
  'kind',
  'kind_is_null',
  'system_code',
  'system_code_is_null',
  'system_vars',
  'topic',
  'topic_is_null',
  'context_type',
  'context_ref_id',
  'context_is_null',
  'snapshot_shop_name',
  'snapshot_shop_name_is_null',
  'snapshot_source_status',
  'snapshot_source_status_is_null',
  'snapshot_amount_minor',
  'snapshot_amount_minor_is_null',
  'snapshot_currency',
  'snapshot_currency_is_null',
  'snapshot_occurred_at',
  'snapshot_occurred_at_is_null',
  'snapshot_is_null',
  'outcome',
  'outcome_is_null',
  'attachment_ids',
  'attachment_ids_is_null',
  'sender_display_name',
  'sender_display_name_is_null',
  'delivery_kind',
  'delivery_kind_is_null',
  'delivery_state',
  'delivery_state_is_null',
  'created_at',
  'created_at_is_null',
  'updated_at',
] as const;

type ThreadColumn = (typeof THREAD_COLUMNS)[number];
type MessageColumn = (typeof MESSAGE_COLUMNS)[number];
type Table = 'support_threads' | 'support_messages';

const THREAD_TIME = [
  'last_inbound_at',
  'messaging_window_ends_at',
  'last_message_at',
  'member_last_read_at',
  'staff_last_read_at',
  'last_member_push_at',
  'last_auto_ack_at',
  'closed_at',
  'csat_at',
  'support_blocked_until',
  'support_block_at',
  'retain_until',
  'created_at',
  'updated_at',
] as const satisfies readonly ThreadColumn[];

const MESSAGE_TIME = [
  'snapshot_occurred_at',
  'created_at',
  'updated_at',
] as const satisfies readonly MessageColumn[];

/** Not a Mongoose path. A stored null stays apart from a missing field. */
const THREAD_EXTRAS = [
  'gogocash_user_id_kind',
  'gogocash_user_id_is_null',
  'last_message_at_is_null',
  'member_last_read_at_is_null',
  'member_last_read_id_is_null',
  'staff_last_read_at_is_null',
  'last_member_push_at_is_null',
  'support_blocked_until_is_null',
  'linked_how_is_null',
  'last_auto_ack_at_is_null',
  'closed_at_is_null',
  'closed_by_admin_id_is_null',
  'resolved_via_is_null',
  'csat_is_null',
  'support_block_present',
  'support_block_is_null',
  'staff_marked_unread_is_null',
  'staff_following_is_null',
  'staff_alerts_muted_is_null',
  'assigned_admin_id_is_null',
  'last_inbound_at_text',
  'last_auto_ack_at_text',
] as const satisfies readonly ThreadColumn[];

const MESSAGE_EXTRAS = [
  'sent_by_admin_id_is_null',
  'kind_is_null',
  'system_code_is_null',
  'topic_is_null',
  'context_is_null',
  'snapshot_shop_name_is_null',
  'snapshot_source_status_is_null',
  'snapshot_amount_minor_is_null',
  'snapshot_currency_is_null',
  'snapshot_occurred_at_is_null',
  'snapshot_is_null',
  'outcome_is_null',
  'attachment_ids_is_null',
  'sender_display_name_is_null',
  'delivery_kind_is_null',
  'delivery_state_is_null',
  'created_at_is_null',
] as const satisfies readonly MessageColumn[];

const THREAD_EXACT = [
  'id',
  'channel',
  'channel_user_id',
  'gogocash_user_id',
  'gogocash_user_id_kind',
  'linked_how',
  'status',
  'member_last_read_id',
  'closed_by_admin_id',
  'resolved_via',
  'csat_score',
  'csat_reason',
  'support_block_by_admin_id',
  'assigned_admin_id',
] as const satisfies readonly ThreadColumn[];

const MESSAGE_EXACT = [
  'id',
  'thread_id',
  'channel',
  'provider_message_id',
  'provider_retry_key',
  'direction',
  'sent_by_admin_id',
  'kind',
  'system_code',
  'topic',
  'context_type',
  'context_ref_id',
  'snapshot_source_status',
  'snapshot_currency',
  'outcome',
  'attachment_ids',
  'delivery_kind',
  'delivery_state',
] as const satisfies readonly MessageColumn[];

const INDEX_DEFS = [
  'CREATE UNIQUE INDEX channel_1_channel_user_id_1 ON support_threads USING btree (channel, channel_user_id) NULLS NOT DISTINCT',
  'CREATE INDEX "last_message_at_-1__id_-1" ON support_threads USING btree (last_message_at DESC NULLS LAST, id DESC NULLS LAST)',
  'CREATE INDEX "status_1_last_message_at_-1" ON support_threads USING btree (status NULLS FIRST, last_message_at DESC NULLS LAST)',
  'CREATE INDEX gogocash_user_id_1 ON support_threads USING btree (gogocash_user_id NULLS FIRST)',
  'CREATE INDEX retain_until_1__id_1 ON support_threads USING btree (retain_until NULLS FIRST, id NULLS FIRST)',
  'CREATE INDEX "last_inbound_at_-1" ON support_threads USING btree (last_inbound_at DESC NULLS LAST)',
  'CREATE UNIQUE INDEX support_threads_pkey ON support_threads USING btree (id)',
  'CREATE UNIQUE INDEX channel_1_provider_message_id_1 ON support_messages USING btree (channel, provider_message_id) NULLS NOT DISTINCT',
  'CREATE INDEX "thread_id_1_createdAt_1__id_1" ON support_messages USING btree (thread_id NULLS FIRST, created_at NULLS FIRST, id NULLS FIRST)',
  'CREATE UNIQUE INDEX support_messages_pkey ON support_messages USING btree (id)',
];

type Row = Record<string, unknown>;

interface PathType {
  instance: string;
  schema?: Schema;
  $isMongooseDocumentArray?: boolean;
}

interface EnumCase {
  table: Table;
  column: string;
  constraint: string;
  values: readonly string[];
}

const ENUM_CASES: EnumCase[] = [
  {
    table: 'support_threads',
    column: 'status',
    constraint: 'support_threads_status',
    values: SUPPORT_THREAD_STATUSES,
  },
  {
    table: 'support_messages',
    column: 'channel',
    constraint: 'support_messages_channel',
    values: SUPPORT_CHANNELS,
  },
  {
    table: 'support_messages',
    column: 'direction',
    constraint: 'support_messages_direction',
    values: SUPPORT_DIRECTIONS,
  },
  {
    table: 'support_messages',
    column: 'kind',
    constraint: 'support_messages_kind',
    values: SUPPORT_MESSAGE_KINDS,
  },
  {
    table: 'support_messages',
    column: 'topic',
    constraint: 'support_messages_topic',
    values: SUPPORT_TOPICS,
  },
  {
    table: 'support_messages',
    column: 'outcome',
    constraint: 'support_messages_outcome',
    values: SUPPORT_SELF_SERVE_OUTCOMES,
  },
  {
    table: 'support_messages',
    column: 'delivery_state',
    constraint: 'support_messages_delivery_state',
    values: SUPPORT_DELIVERY_STATES,
  },
];

/** A jsonb null, which is not a SQL NULL. */
const JSON_NULL = Symbol('json-null');

function storedPaths(schema: Schema, prefix = ''): string[] {
  const paths: string[] = [];
  schema.eachPath((name, type) => {
    const pathType = type as unknown as PathType;
    if (
      pathType.schema &&
      (pathType.instance === 'Embedded' || pathType.$isMongooseDocumentArray)
    ) {
      paths.push(...storedPaths(pathType.schema, `${prefix}${name}.`));
      return;
    }
    paths.push(`${prefix}${name}`);
  });
  return paths;
}

function withVersion(schema: Schema): string[] {
  const version = schema.get('versionKey');
  return [
    ...storedPaths(schema),
    ...(typeof version === 'string' && version !== '' ? [version] : []),
  ];
}

type Destination =
  { kind: 'column'; column: string } | { kind: 'exclusion'; name: string };

function threadDestination(path: string): Destination {
  if (path === '__v') return { kind: 'exclusion', name: '__v' };
  if (path === '_id') return { kind: 'column', column: 'id' };
  if (path === 'createdAt') return { kind: 'column', column: 'created_at' };
  if (path === 'updatedAt') return { kind: 'column', column: 'updated_at' };
  if (path.startsWith('csat.')) {
    return { kind: 'column', column: `csat_${path.slice('csat.'.length)}` };
  }
  if (path.startsWith('support_block.')) {
    return {
      kind: 'column',
      column: `support_block_${path.slice('support_block.'.length)}`,
    };
  }
  return { kind: 'column', column: path };
}

function messageDestination(path: string): Destination {
  if (path === '__v') return { kind: 'exclusion', name: '__v' };
  if (path === '_id') return { kind: 'column', column: 'id' };
  if (path === 'createdAt') return { kind: 'column', column: 'created_at' };
  if (path === 'updatedAt') return { kind: 'column', column: 'updated_at' };
  if (path === 'context.type')
    return { kind: 'column', column: 'context_type' };
  if (path === 'context.ref_id') {
    return { kind: 'column', column: 'context_ref_id' };
  }
  if (path.startsWith('context.snapshot.')) {
    return {
      kind: 'column',
      column: `snapshot_${path.slice('context.snapshot.'.length)}`,
    };
  }
  return { kind: 'column', column: path };
}

const THREAD_PATHS = withVersion(SupportThreadSchema);
const MESSAGE_PATHS = withVersion(SupportMessageSchema);

const idOf = (prefix: string, n: number): string =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const threadId = (n: number): string => idOf('6415a', n);
const messageId = (n: number): string => idOf('6415b', n);
const otherId = (n: number): string => idOf('6415c', n);
const instant = (ms: number): Date =>
  new Date(Date.UTC(2026, 10, 15, 5, 0, 0, ms));

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;
const SCHEMA_NAME = /^[a-z0-9_]+$/;

function quoteIdent(name: string): string {
  if (!IDENTIFIER.test(name)) throw new Error(`not an identifier: ${name}`);
  return `"${name}"`;
}

function quoteSchema(name: string): string {
  if (!SCHEMA_NAME.test(name)) throw new Error(`not a schema name: ${name}`);
  return `"${name}"`;
}

const THREAD_TIME_SET = new Set<string>(THREAD_TIME);
const MESSAGE_TIME_SET = new Set<string>(MESSAGE_TIME);

function bind(column: string, value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (column === 'system_vars' && value !== null && value !== undefined) {
    return JSON.stringify(value);
  }
  return value;
}

function placeholder(column: string, slot: string, value: unknown): string {
  if (column === 'system_vars' && value !== null && value !== undefined) {
    return `${slot}::jsonb`;
  }
  const times = THREAD_TIME_SET.has(column) || MESSAGE_TIME_SET.has(column);
  if (times && value !== null && value !== undefined) {
    return `${slot}::text::timestamptz`;
  }
  return slot;
}

function columnType(column: string): string {
  if (
    (THREAD_TIME as readonly string[]).includes(column) ||
    (MESSAGE_TIME as readonly string[]).includes(column)
  ) {
    return 'timestamp with time zone';
  }
  if (column === 'system_vars') return 'jsonb';
  if (column === 'snapshot_amount_minor') return 'bigint';
  if (column === 'attachment_ids') return 'text[]';
  if (
    column.endsWith('_is_null') ||
    column.startsWith('staff_') ||
    column === 'support_block_present'
  ) {
    return 'boolean';
  }
  return 'text';
}

describe('support chat schema paths (#6415 Part 8a)', () => {
  function expectCovered(
    paths: string[],
    destination: (path: string) => Destination,
    columns: readonly string[],
    extras: readonly string[],
  ): void {
    const mapped = paths.map((path) => ({ path, to: destination(path) }));
    expect(mapped.filter((row) => row.to.kind === 'exclusion')).toEqual([
      { path: '__v', to: { kind: 'exclusion', name: '__v' } },
    ]);
    const pathColumns = mapped
      .filter((row) => row.to.kind === 'column')
      .map((row) => (row.to.kind === 'column' ? row.to.column : ''));
    expect(new Set(pathColumns).size).toBe(pathColumns.length);
    expect([...pathColumns, ...extras].sort()).toEqual([...columns].sort());
  }

  it('maps every SupportThread path onto a column and excludes only __v', () => {
    expectCovered(
      THREAD_PATHS,
      threadDestination,
      THREAD_COLUMNS,
      THREAD_EXTRAS,
    );
  });

  it('maps every SupportMessage path onto a column and excludes only __v', () => {
    expectCovered(
      MESSAGE_PATHS,
      messageDestination,
      MESSAGE_COLUMNS,
      MESSAGE_EXTRAS,
    );
  });
});

describeLive(
  'support_threads and support_messages on PostgreSQL (#6415 Part 8a)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let pool: Pool;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('supportchats');
      pool = server.newPool(2);
      await applyAllMigrations(pool, schema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    beforeEach(async () => {
      await pool.query(
        `TRUNCATE ${quoteSchema(schema)}.support_threads, ${quoteSchema(schema)}.support_messages`,
      );
    });

    async function insert(table: Table, row: Row): Promise<void> {
      const columns = Object.keys(row);
      const values: unknown[] = [];
      const slots = columns.map((column) => {
        const value = row[column];
        if (value === JSON_NULL) return `'null'::jsonb`;
        values.push(bind(column, value));
        return placeholder(column, `$${values.length}`, value);
      });
      await pool.query(
        `INSERT INTO ${quoteSchema(schema)}.${quoteIdent(table)} (${columns
          .map(quoteIdent)
          .join(', ')}) VALUES (${slots.join(', ')})`,
        values,
      );
    }

    function selectList(columns: readonly string[]): string {
      return columns
        .map((column) => {
          if (THREAD_TIME_SET.has(column) || MESSAGE_TIME_SET.has(column)) {
            return `to_char(${quoteIdent(column)} AT TIME ZONE 'UTC', '${TIME_FORMAT}') AS ${quoteIdent(column)}`;
          }
          if (column === 'snapshot_amount_minor') {
            return `${quoteIdent(column)}::text AS ${quoteIdent(column)}`;
          }
          return quoteIdent(column);
        })
        .join(', ');
    }

    async function stored(table: Table): Promise<Row[]> {
      const columns =
        table === 'support_threads' ? THREAD_COLUMNS : MESSAGE_COLUMNS;
      const result = await pool.query(
        `SELECT ${selectList(columns)} FROM ${quoteSchema(schema)}.${quoteIdent(table)} ORDER BY id`,
      );
      return result.rows as Row[];
    }

    async function snapshot(): Promise<{ threads: Row[]; messages: Row[] }> {
      return {
        threads: await stored('support_threads'),
        messages: await stored('support_messages'),
      };
    }

    function filled(table: Table, row: Row): Row {
      const columns =
        table === 'support_threads' ? THREAD_COLUMNS : MESSAGE_COLUMNS;
      const out: Row = {};
      for (const column of columns) out[column] = null;
      for (const [key, value] of Object.entries(row)) {
        if (value instanceof Date) out[key] = value.toISOString();
        else if (key === 'snapshot_amount_minor' && typeof value === 'number') {
          out[key] = String(value);
        } else out[key] = value;
      }
      return out;
    }

    function decoyThread(): Row {
      return {
        id: threadId(1),
        channel: 'messenger',
        channel_user_id: 'channel-user:synthetic-decoy',
        status: 'open',
      };
    }

    function fullThread(): Row {
      return {
        id: threadId(2),
        channel: 'line_oa',
        channel_user_id: 'channel-user:synthetic-full',
        gogocash_user_id: otherId(1),
        gogocash_user_id_kind: 'objectid',
        linked_how: 'linked-how:synthetic',
        status: 'waiting_customer',
        last_inbound_at: instant(1),
        messaging_window_ends_at: instant(2),
        last_message_at: instant(3),
        member_last_read_at: instant(4),
        member_last_read_id: otherId(2),
        staff_last_read_at: instant(5),
        last_member_push_at: instant(6),
        last_auto_ack_at: instant(7),
        closed_at: instant(8),
        closed_by_admin_id: 'closed-by:synthetic',
        resolved_via: 'staff',
        csat_score: 'helpful',
        csat_reason: 'too_slow',
        csat_at: instant(9),
        support_blocked_until: instant(10),
        support_block_reason: 'block-reason:synthetic',
        support_block_at: instant(11),
        support_block_by_admin_id: 'block-admin:synthetic',
        support_block_by_label: 'block-label:synthetic',
        support_block_present: true,
        staff_marked_unread: true,
        staff_following: false,
        staff_alerts_muted: true,
        retain_until: instant(12),
        assigned_admin_id: 'assigned:synthetic',
        created_at: instant(13),
        updated_at: instant(14),
      };
    }

    function decoyMessage(): Row {
      return {
        id: messageId(1),
        thread_id: threadId(1),
        channel: 'messenger',
        provider_message_id: 'provider-message:synthetic-decoy',
        direction: 'inbound',
        body: 'body:synthetic decoy',
      };
    }

    /** A row whose channel key is its own, so a null field under test is not a second empty key. */
    function openThread(n: number, extra: Row = {}): Row {
      return {
        id: threadId(n),
        channel: 'in_app',
        channel_user_id: `channel-user:${n}`,
        ...extra,
      };
    }

    function openMessage(n: number, extra: Row = {}): Row {
      return {
        id: messageId(n),
        channel: 'messenger',
        provider_message_id: `provider-message:${n}`,
        ...extra,
      };
    }

    function fullMessage(): Row {
      return {
        id: messageId(2),
        thread_id: threadId(2),
        channel: 'in_app',
        provider_message_id: 'provider-message:synthetic-full',
        provider_retry_key: 'retry-key:synthetic',
        direction: 'outbound',
        body: 'body:synthetic member text',
        sent_by_admin_id: 'sent-by:synthetic',
        kind: 'context',
        system_code: 'system-code:synthetic',
        system_vars: { hours: 'vars:hours', count: 7, flag: true },
        topic: 'coupon',
        context_type: 'missing_order',
        context_ref_id: otherId(3),
        snapshot_shop_name: 'shop:synthetic',
        snapshot_source_status: 'source-status:synthetic',
        snapshot_amount_minor: 424242,
        snapshot_currency: 'currency:synthetic',
        snapshot_occurred_at: instant(21),
        outcome: 'helped',
        attachment_ids: ['attachment:one', 'attachment:two'],
        sender_display_name: 'sender:synthetic',
        delivery_kind: 'line_push',
        delivery_state: 'pending',
        created_at: instant(22),
        updated_at: instant(23),
      };
    }

    async function seedFull(): Promise<{ threads: Row[]; messages: Row[] }> {
      await insert('support_threads', decoyThread());
      await insert('support_threads', fullThread());
      await insert('support_messages', decoyMessage());
      await insert('support_messages', fullMessage());
      const rows = {
        threads: [
          filled('support_threads', decoyThread()),
          filled('support_threads', fullThread()),
        ],
        messages: [
          filled('support_messages', decoyMessage()),
          filled('support_messages', fullMessage()),
        ],
      };
      expect(await snapshot()).toEqual(rows);
      return rows;
    }

    async function expectRefused(
      table: Table,
      row: Row,
      code: string,
      constraint?: string,
    ): Promise<void> {
      const before = await snapshot();
      let caught: unknown;
      try {
        await insert(table, row);
      } catch (error) {
        caught = error;
      }
      expect(caught).toMatchObject({ code });
      expect(uniqueViolationName(caught)).toBe(constraint);
      expect(await snapshot()).toEqual(before);
    }

    async function expectKept(table: Table, row: Row): Promise<void> {
      let caught: unknown;
      try {
        await insert(table, row);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeUndefined();
    }

    function enumRow(spec: EnumCase, value: string, n: number): Row {
      const thread = spec.table === 'support_threads';
      const id = thread ? threadId(n) : messageId(n);
      const row: Row = { id, [spec.column]: value };
      if (thread) {
        row.channel = spec.column === 'channel' ? value : 'line_oa';
        row.channel_user_id = `enum-user:${spec.column}:${n}`;
        if (spec.column === 'csat_score' || spec.column === 'csat_reason') {
          if (spec.column !== 'csat_score') row.csat_score = 'helpful';
          row.csat_at = instant(40);
        }
        return row;
      }
      row.channel = spec.column === 'channel' ? value : 'line_oa';
      row.provider_message_id = `enum-provider:${spec.column}:${n}`;
      row.thread_id = otherId(n);
      row.direction = spec.column === 'direction' ? value : 'inbound';
      if (spec.column === 'context_type') row.context_ref_id = otherId(100 + n);
      return row;
    }

    it('builds both tables with no defaults, NOT NULL only on id, and COLLATE "C" on the exact keys', async () => {
      for (const [table, columns, exact] of [
        ['support_threads', THREAD_COLUMNS, THREAD_EXACT],
        ['support_messages', MESSAGE_COLUMNS, MESSAGE_EXACT],
      ] as const) {
        const result = await pool.query(
          `SELECT a.attname AS name, a.attnotnull AS not_null,
                format_type(a.atttypid, a.atttypmod) AS type,
                pg_get_expr(d.adbin, d.adrelid) AS default_expr,
                CASE WHEN a.attcollation <> ty.typcollation THEN co.collname END AS collation
           FROM pg_attribute a
           JOIN pg_class c ON c.oid = a.attrelid
           JOIN pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_type ty ON ty.oid = a.atttypid
           LEFT JOIN pg_collation co ON co.oid = a.attcollation
           LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
          WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0
            AND NOT a.attisdropped
          ORDER BY a.attnum`,
          [schema, table],
        );
        const rows = result.rows as Array<{
          name: string;
          not_null: boolean;
          type: string;
          default_expr: string | null;
          collation: string | null;
        }>;
        expect(rows.map((row) => row.name)).toEqual([...columns]);
        expect(rows.map((row) => row.type)).toEqual(columns.map(columnType));
        expect(
          rows.filter((row) => row.not_null).map((row) => row.name),
        ).toEqual(['id']);
        expect(rows.filter((row) => row.default_expr !== null)).toEqual([]);
        expect(
          rows
            .filter((row) => row.collation !== null)
            .map((row) => [row.name, row.collation]),
        ).toEqual(exact.map((name) => [name, 'C']));
      }
    });

    it('builds every MongoDB index by name, including the keyset order', async () => {
      const result = await pool.query(
        `SELECT pg_get_indexdef(i.indexrelid) AS def
         FROM pg_index i
         JOIN pg_class t ON t.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname IN ('support_threads', 'support_messages')
        ORDER BY pg_get_indexdef(i.indexrelid)`,
        [schema],
      );
      const defs = (result.rows as Array<{ def: string }>).map((row) =>
        row.def.replaceAll(`"${schema}".`, '').replaceAll(`${schema}.`, ''),
      );
      expect(defs).toEqual([...INDEX_DEFS].sort());
    });

    it('reads every column of both tables back, and a row that omits them stores null', async () => {
      await insert('support_threads', decoyThread());
      await insert('support_threads', fullThread());
      await insert('support_threads', { id: threadId(3) });
      await insert('support_messages', decoyMessage());
      await insert('support_messages', fullMessage());
      await insert('support_messages', { id: messageId(3) });
      const rows = await snapshot();
      expect(rows).toEqual({
        threads: [
          filled('support_threads', decoyThread()),
          filled('support_threads', fullThread()),
          filled('support_threads', { id: threadId(3) }),
        ],
        messages: [
          filled('support_messages', decoyMessage()),
          filled('support_messages', fullMessage()),
          filled('support_messages', { id: messageId(3) }),
        ],
      });
      const vars = rows.messages[1]?.system_vars as Record<string, unknown>;
      expect(Object.keys(vars).sort()).toEqual(['count', 'flag', 'hours']);
      const amounts = rows.messages.map((row) => row.snapshot_amount_minor);
      expect(amounts).toEqual([null, '424242', null]);
      expect(new Set(amounts.filter((value) => value !== null)).size).toBe(1);
    });

    it.each([
      'staff_marked_unread',
      'staff_following',
      'staff_alerts_muted',
    ] as const)(
      'stores %s true and false, and leaves it null when the row omits it',
      async (column) => {
        await seedFull();
        await insert('support_threads', openThread(4, { [column]: true }));
        await insert('support_threads', openThread(5, { [column]: false }));
        await insert('support_threads', openThread(6));
        expect(
          (await stored('support_threads'))
            .filter((row) => row.id !== threadId(1) && row.id !== threadId(2))
            .map((row) => [row.id, row[column]]),
        ).toEqual([
          [threadId(4), true],
          [threadId(5), false],
          [threadId(6), null],
        ]);
        const marker = `${column}_is_null`;
        await insert('support_threads', openThread(7, { [marker]: true }));
        expect(
          (await stored('support_threads')).find(
            (row) => row.id === threadId(7),
          ),
        ).toMatchObject({ [column]: null, [marker]: true });
        await expectRefused(
          'support_threads',
          openThread(8, { [marker]: false }),
          '23514',
          `support_threads_${column}_null_marker`,
        );
        await expectRefused(
          'support_threads',
          openThread(9, { [column]: true, [marker]: true }),
          '23514',
          `support_threads_${column}_null_marker`,
        );
      },
    );

    it.each([
      ['last_message_at', 'last_message_at_is_null', instant(30)],
      ['member_last_read_at', 'member_last_read_at_is_null', instant(31)],
      ['staff_last_read_at', 'staff_last_read_at_is_null', instant(32)],
      ['last_member_push_at', 'last_member_push_at_is_null', instant(33)],
      ['support_blocked_until', 'support_blocked_until_is_null', instant(34)],
      ['last_auto_ack_at', 'last_auto_ack_at_is_null', instant(35)],
      ['closed_at', 'closed_at_is_null', instant(36)],
    ] as const)(
      'keeps a %s value, a stored null and a missing %s apart',
      async (column, marker, value) => {
        await seedFull();
        await insert('support_threads', openThread(4, { [column]: value }));
        await insert('support_threads', openThread(5, { [marker]: true }));
        await insert('support_threads', openThread(6));
        expect(
          (await stored('support_threads'))
            .filter((row) =>
              [threadId(4), threadId(5), threadId(6)].includes(String(row.id)),
            )
            .map((row) => [row.id, row[column], row[marker]]),
        ).toEqual([
          [threadId(4), value.toISOString(), null],
          [threadId(5), null, true],
          [threadId(6), null, null],
        ]);
        await expectRefused(
          'support_threads',
          openThread(7, { [marker]: false }),
          '23514',
          `support_threads_${column}_null_marker`,
        );
        await expectRefused(
          'support_threads',
          openThread(8, { [column]: value, [marker]: true }),
          '23514',
          `support_threads_${column}_null_marker`,
        );
      },
    );

    it('keeps a member read id, a stored null and a missing id apart, and refuses a marker that disagrees', async () => {
      await seedFull();
      await insert(
        'support_threads',
        openThread(4, { member_last_read_id: otherId(4) }),
      );
      await insert(
        'support_threads',
        openThread(5, { member_last_read_id_is_null: true }),
      );
      await insert('support_threads', openThread(6));
      expect(
        (await stored('support_threads'))
          .filter((row) => row.id !== threadId(1) && row.id !== threadId(2))
          .map((row) => [
            row.id,
            row.member_last_read_id,
            row.member_last_read_id_is_null,
          ]),
      ).toEqual([
        [threadId(4), otherId(4), null],
        [threadId(5), null, true],
        [threadId(6), null, null],
      ]);
      await expectRefused(
        'support_threads',
        openThread(7, { member_last_read_id_is_null: false }),
        '23514',
        'support_threads_member_last_read_id_null_marker',
      );
      await expectRefused(
        'support_threads',
        openThread(8, {
          member_last_read_id: otherId(8),
          member_last_read_id_is_null: true,
        }),
        '23514',
        'support_threads_member_last_read_id_null_marker',
      );
      await expectRefused(
        'support_threads',
        openThread(9, { member_last_read_id: '6415C0000000000000000009' }),
        '23514',
        'support_threads_member_last_read_id_objectid',
      );
    });

    it('stores an ObjectId link, a text link, a stored null and a missing link as four rows', async () => {
      await seedFull();
      await insert(
        'support_threads',
        openThread(4, {
          gogocash_user_id: otherId(4),
          gogocash_user_id_kind: 'objectid',
        }),
      );
      await insert(
        'support_threads',
        openThread(5, {
          gogocash_user_id: 'Synthetic-Text-Link',
          gogocash_user_id_kind: 'string',
        }),
      );
      await insert(
        'support_threads',
        openThread(6, { gogocash_user_id_is_null: true }),
      );
      await insert('support_threads', openThread(7));
      const linkIds = [threadId(4), threadId(5), threadId(6), threadId(7)];
      expect(
        (await stored('support_threads'))
          .filter((row) => linkIds.includes(String(row.id)))
          .map((row) => [
            row.gogocash_user_id,
            row.gogocash_user_id_kind,
            row.gogocash_user_id_is_null,
          ]),
      ).toEqual([
        [otherId(4), 'objectid', null],
        ['Synthetic-Text-Link', 'string', null],
        [null, null, true],
        [null, null, null],
      ]);
      await expectRefused(
        'support_threads',
        openThread(8, {
          gogocash_user_id: '6415C0000000000000000008',
          gogocash_user_id_kind: 'objectid',
        }),
        '23514',
        'support_threads_gogocash_user_id_objectid',
      );
      await expectRefused(
        'support_threads',
        openThread(9, { gogocash_user_id_kind: 'nope' }),
        '23514',
        'support_threads_gogocash_user_id_kind',
      );
      await expectRefused(
        'support_threads',
        openThread(10, { gogocash_user_id: otherId(10) }),
        '23514',
        'support_threads_gogocash_user_id_pair',
      );
      await expectRefused(
        'support_threads',
        openThread(11, { gogocash_user_id_is_null: false }),
        '23514',
        'support_threads_gogocash_user_id_null_marker',
      );
      await expectRefused(
        'support_threads',
        openThread(12, {
          gogocash_user_id: otherId(12),
          gogocash_user_id_kind: 'objectid',
          gogocash_user_id_is_null: true,
        }),
        '23514',
        'support_threads_gogocash_user_id_null_marker',
      );
    });

    it.each([
      ['sent_by_admin_id', 'sent_by_admin_id_is_null', 'sent-by:other'],
      ['kind', 'kind_is_null', 'text'],
      ['system_code', 'system_code_is_null', 'system-code:other'],
      ['topic', 'topic_is_null', 'withdrawal'],
      ['outcome', 'outcome_is_null', 'need_help'],
      ['sender_display_name', 'sender_display_name_is_null', 'sender:other'],
      ['delivery_kind', 'delivery_kind_is_null', 'in_app'],
      ['delivery_state', 'delivery_state_is_null', 'sent'],
    ] as const)(
      'keeps a %s value, a stored null and a missing %s apart',
      async (column, marker, value) => {
        await seedFull();
        await expectKept(
          'support_messages',
          openMessage(4, { [column]: value }),
        );
        await expectKept(
          'support_messages',
          openMessage(5, { [marker]: true }),
        );
        await expectKept('support_messages', openMessage(6));
        expect(
          (await stored('support_messages'))
            .filter((row) =>
              [messageId(4), messageId(5), messageId(6)].includes(
                String(row.id),
              ),
            )
            .map((row) => [row.id, row[column], row[marker]]),
        ).toEqual([
          [messageId(4), value, null],
          [messageId(5), null, true],
          [messageId(6), null, null],
        ]);
        await expectRefused(
          'support_messages',
          openMessage(7, { [marker]: false }),
          '23514',
          `support_messages_${column}_null_marker`,
        );
        await expectRefused(
          'support_messages',
          openMessage(8, { [column]: value, [marker]: true }),
          '23514',
          `support_messages_${column}_null_marker`,
        );
      },
    );

    it('keeps system_vars as an object, a jsonb null and a missing field, and refuses any other shape', async () => {
      await seedFull();
      await insert(
        'support_messages',
        openMessage(4, {
          system_vars: { hours: 'vars:other', count: 8, flag: false },
        }),
      );
      await insert(
        'support_messages',
        openMessage(5, { system_vars: JSON_NULL }),
      );
      await insert('support_messages', openMessage(6, { system_vars: {} }));
      const types = await pool.query(
        `SELECT id, system_vars, jsonb_typeof(system_vars) AS system_vars_type
         FROM ${quoteSchema(schema)}.support_messages
        WHERE id IN ($1, $2, $3)
        ORDER BY id`,
        [messageId(4), messageId(5), messageId(6)],
      );
      expect(types.rows).toEqual([
        {
          id: messageId(4),
          system_vars: { hours: 'vars:other', count: 8, flag: false },
          system_vars_type: 'object',
        },
        { id: messageId(5), system_vars: null, system_vars_type: 'null' },
        { id: messageId(6), system_vars: {}, system_vars_type: 'object' },
      ]);
      await expectRefused(
        'support_messages',
        openMessage(7, { system_vars: ['not-an-object'] }),
        '23514',
        'support_messages_system_vars_shape',
      );
      await expectRefused(
        'support_messages',
        openMessage(8, { system_vars: { nested: { hours: 'no' } } }),
        '23514',
        'support_messages_system_vars_shape',
      );
      expect(
        (await stored('support_messages')).find(
          (row) => row.id === messageId(2),
        )?.body,
      ).toBe('body:synthetic member text');
    });

    it('stores a context, a snapshot, a stored null and a missing context, with amount_minor as digits', async () => {
      await seedFull();
      await insert(
        'support_messages',
        openMessage(4, {
          context_type: 'withdrawal',
          context_ref_id: otherId(4),
          snapshot_shop_name: 'shop:partial',
          snapshot_amount_minor: 1250,
        }),
      );
      await insert(
        'support_messages',
        openMessage(5, {
          context_type: 'missing_order',
          context_ref_id: otherId(5),
          snapshot_is_null: true,
        }),
      );
      await insert(
        'support_messages',
        openMessage(6, {
          context_type: 'withdrawal',
          context_ref_id: otherId(6),
          snapshot_amount_minor_is_null: true,
          snapshot_shop_name_is_null: true,
        }),
      );
      await insert(
        'support_messages',
        openMessage(7, { context_is_null: true }),
      );
      await insert('support_messages', openMessage(8));
      expect(
        (await stored('support_messages'))
          .filter((row) =>
            [
              messageId(4),
              messageId(5),
              messageId(6),
              messageId(7),
              messageId(8),
            ].includes(String(row.id)),
          )
          .map((row) => [
            row.id,
            row.context_type,
            row.context_ref_id,
            row.context_is_null,
            row.snapshot_shop_name,
            row.snapshot_shop_name_is_null,
            row.snapshot_amount_minor,
            row.snapshot_amount_minor_is_null,
            row.snapshot_is_null,
          ]),
      ).toEqual([
        [
          messageId(4),
          'withdrawal',
          otherId(4),
          null,
          'shop:partial',
          null,
          '1250',
          null,
          null,
        ],
        [
          messageId(5),
          'missing_order',
          otherId(5),
          null,
          null,
          null,
          null,
          null,
          true,
        ],
        [
          messageId(6),
          'withdrawal',
          otherId(6),
          null,
          null,
          true,
          null,
          true,
          null,
        ],
        [messageId(7), null, null, true, null, null, null, null, null],
        [messageId(8), null, null, null, null, null, null, null, null],
      ]);
      await expectRefused(
        'support_messages',
        openMessage(9, {
          context_type: 'missing_order',
          context_ref_id: otherId(9),
          snapshot_is_null: true,
          snapshot_shop_name: 'shop:no',
        }),
        '23514',
        'support_messages_snapshot_null_marker',
      );
      await expectRefused(
        'support_messages',
        openMessage(10, { snapshot_shop_name: 'shop:orphan' }),
        '23514',
        'support_messages_snapshot_requires_context',
      );
      await expectRefused(
        'support_messages',
        openMessage(11, {
          context_is_null: true,
          context_type: 'withdrawal',
          context_ref_id: otherId(11),
        }),
        '23514',
        'support_messages_context_null_marker',
      );
      await expectRefused(
        'support_messages',
        openMessage(12, { context_type: 'withdrawal' }),
        '23514',
        'support_messages_context_null_marker',
      );
      await expectRefused(
        'support_messages',
        openMessage(13, {
          context_type: 'missing_order',
          context_ref_id: 'not-hex',
        }),
        '23514',
        'support_messages_context_ref_objectid',
      );
      await expectRefused(
        'support_messages',
        openMessage(14, { context_ref_id: otherId(14) }),
        '23514',
        'support_messages_context_null_marker',
      );
    });

    it.each([
      ['snapshot_shop_name', 'snapshot_shop_name_is_null', 'shop:refused'],
      [
        'snapshot_source_status',
        'snapshot_source_status_is_null',
        'source-status:refused',
      ],
      ['snapshot_amount_minor', 'snapshot_amount_minor_is_null', 99],
      ['snapshot_currency', 'snapshot_currency_is_null', 'currency:refused'],
      ['snapshot_occurred_at', 'snapshot_occurred_at_is_null', instant(70)],
    ] as const)(
      'refuses a %s marker that disagrees with the value',
      async (column, marker, value) => {
        await seedFull();
        const context = {
          context_type: 'missing_order',
          context_ref_id: otherId(4),
        };
        await expectRefused(
          'support_messages',
          openMessage(4, { ...context, [marker]: false }),
          '23514',
          `support_messages_${column}_null_marker`,
        );
        await expectRefused(
          'support_messages',
          openMessage(5, { ...context, [column]: value, [marker]: true }),
          '23514',
          `support_messages_${column}_null_marker`,
        );
      },
    );

    it('keeps a missing attachment list, a stored null, an empty list and a list apart', async () => {
      await seedFull();
      await expectKept('support_messages', openMessage(4));
      await expectKept(
        'support_messages',
        openMessage(5, { attachment_ids_is_null: true }),
      );
      await expectKept(
        'support_messages',
        openMessage(6, { attachment_ids: [] }),
      );
      await expectKept(
        'support_messages',
        openMessage(7, { attachment_ids: ['attachment:only'] }),
      );
      expect(
        (await stored('support_messages'))
          .filter((row) =>
            [messageId(4), messageId(5), messageId(6), messageId(7)].includes(
              String(row.id),
            ),
          )
          .map((row) => [
            row.id,
            row.attachment_ids,
            row.attachment_ids_is_null,
          ]),
      ).toEqual([
        [messageId(4), null, null],
        [messageId(5), null, true],
        [messageId(6), [], null],
        [messageId(7), ['attachment:only'], null],
      ]);
      await expectRefused(
        'support_messages',
        openMessage(8, { attachment_ids_is_null: false }),
        '23514',
        'support_messages_attachment_ids_null_marker',
      );
      await expectRefused(
        'support_messages',
        openMessage(9, {
          attachment_ids: ['attachment:no'],
          attachment_ids_is_null: true,
        }),
        '23514',
        'support_messages_attachment_ids_null_marker',
      );
    });

    it('refuses a second thread of one channel user and keeps the same user on another channel', async () => {
      await seedFull();
      await expectKept('support_threads', {
        id: threadId(4),
        channel: 'messenger',
        channel_user_id: 'channel-user:synthetic-full',
      });
      await expectKept('support_threads', {
        id: threadId(5),
        channel: 'line_oa',
        channel_user_id: 'channel-user:synthetic-full-extra',
      });
      await expectRefused(
        'support_threads',
        {
          id: threadId(6),
          channel: 'line_oa',
          channel_user_id: 'channel-user:synthetic-full',
        },
        '23505',
        'channel_1_channel_user_id_1',
      );
      const users = (await stored('support_threads')).map((row) => [
        row.channel,
        row.channel_user_id,
      ]);
      expect(users).toEqual([
        ['messenger', 'channel-user:synthetic-decoy'],
        ['line_oa', 'channel-user:synthetic-full'],
        ['messenger', 'channel-user:synthetic-full'],
        ['line_oa', 'channel-user:synthetic-full-extra'],
      ]);
    });

    it('keeps a channel user id that differs only by letter case', async () => {
      await seedFull();
      await expectKept('support_threads', {
        id: threadId(4),
        channel: 'line_oa',
        channel_user_id: 'Channel-User:Synthetic-Full',
      });
      expect(
        (await stored('support_threads')).map((row) => row.channel_user_id),
      ).toEqual([
        'channel-user:synthetic-decoy',
        'channel-user:synthetic-full',
        'Channel-User:Synthetic-Full',
      ]);
    });

    it('refuses a second null channel user on one channel, and keeps a null channel with another user', async () => {
      await seedFull();
      await expectKept('support_threads', {
        id: threadId(4),
        channel: 'line_oa',
      });
      await expectRefused(
        'support_threads',
        { id: threadId(5), channel: 'line_oa' },
        '23505',
        'channel_1_channel_user_id_1',
      );
      await expectKept('support_threads', {
        id: threadId(6),
        channel_user_id: 'channel-user:no-channel',
      });
      await expectRefused(
        'support_threads',
        { id: threadId(7), channel_user_id: 'channel-user:no-channel' },
        '23505',
        'channel_1_channel_user_id_1',
      );
      await expectKept('support_threads', {
        id: threadId(8),
        channel_user_id: 'channel-user:no-channel-other',
      });
      await expectKept('support_threads', { id: threadId(9) });
      await expectRefused(
        'support_threads',
        { id: threadId(10) },
        '23505',
        'channel_1_channel_user_id_1',
      );
    });

    it('refuses a second message of one provider id and keeps the same id on another channel', async () => {
      await seedFull();
      await expectKept('support_messages', {
        id: messageId(4),
        channel: 'line_oa',
        provider_message_id: 'provider-message:synthetic-full',
      });
      await expectKept('support_messages', {
        id: messageId(5),
        channel: 'in_app',
        provider_message_id: 'provider-message:synthetic-full-extra',
      });
      await expectRefused(
        'support_messages',
        {
          id: messageId(6),
          channel: 'in_app',
          provider_message_id: 'provider-message:synthetic-full',
        },
        '23505',
        'channel_1_provider_message_id_1',
      );
      expect(
        (await stored('support_messages')).map((row) => [
          row.channel,
          row.provider_message_id,
        ]),
      ).toEqual([
        ['messenger', 'provider-message:synthetic-decoy'],
        ['in_app', 'provider-message:synthetic-full'],
        ['line_oa', 'provider-message:synthetic-full'],
        ['in_app', 'provider-message:synthetic-full-extra'],
      ]);
    });

    it('keeps a provider message id that differs only by letter case', async () => {
      await seedFull();
      await expectKept('support_messages', {
        id: messageId(4),
        channel: 'in_app',
        provider_message_id: 'Provider-Message:Synthetic-Full',
      });
      expect(
        (await stored('support_messages')).map(
          (row) => row.provider_message_id,
        ),
      ).toEqual([
        'provider-message:synthetic-decoy',
        'provider-message:synthetic-full',
        'Provider-Message:Synthetic-Full',
      ]);
    });

    it('refuses a second null provider id on one channel', async () => {
      await seedFull();
      await expectKept('support_messages', {
        id: messageId(4),
        channel: 'in_app',
      });
      await expectRefused(
        'support_messages',
        { id: messageId(5), channel: 'in_app' },
        '23505',
        'channel_1_provider_message_id_1',
      );
      await expectKept('support_messages', {
        id: messageId(6),
        provider_message_id: 'provider-message:no-channel',
      });
      await expectRefused(
        'support_messages',
        {
          id: messageId(7),
          provider_message_id: 'provider-message:no-channel',
        },
        '23505',
        'channel_1_provider_message_id_1',
      );
    });

    it.each(ENUM_CASES)(
      'stores every $column value and refuses one outside the list ($constraint)',
      async (spec) => {
        await seedFull();
        for (const [index, value] of spec.values.entries()) {
          await expectKept(spec.table, enumRow(spec, value, index + 4));
        }
        const bad = enumRow(spec, 'not-a-value', 40);
        await expectRefused(spec.table, bad, '23514', spec.constraint);
        const keptIds = spec.values.map((_, index) =>
          spec.table === 'support_threads'
            ? threadId(index + 4)
            : messageId(index + 4),
        );
        const storedValues = (await stored(spec.table))
          .filter((row) => keptIds.includes(String(row.id)))
          .map((row) => row[spec.column]);
        expect(storedValues).toEqual([...spec.values]);
      },
    );

    it('refuses an id that is not 24 lowercase hex, and a second copy of one id', async () => {
      await seedFull();
      await expectRefused(
        'support_threads',
        { id: '6415A00000000000000000AA' },
        '23514',
        'support_threads_id_objectid',
      );
      await expectRefused(
        'support_threads',
        { id: '6415a' },
        '23514',
        'support_threads_id_objectid',
      );
      await expectRefused(
        'support_threads',
        { id: `${threadId(2)} ` },
        '23514',
        'support_threads_id_objectid',
      );
      await expectRefused(
        'support_threads',
        { channel: 'line_oa', channel_user_id: 'channel-user:no-id' },
        '23502',
      );
      await expectRefused(
        'support_threads',
        {
          id: threadId(2),
          channel: 'messenger',
          channel_user_id: 'channel-user:copy',
        },
        '23505',
        'support_threads_pkey',
      );
      await expectRefused(
        'support_messages',
        openMessage(4, { thread_id: 'not-a-thread' }),
        '23514',
        'support_messages_thread_id_objectid',
      );
      await expectRefused(
        'support_messages',
        { id: messageId(2), provider_message_id: 'provider-message:copy' },
        '23505',
        'support_messages_pkey',
      );
      await expectRefused(
        'support_messages',
        {
          id: '6415B00000000000000000BB',
          channel: 'line_oa',
          provider_message_id: 'provider-message:capital-id',
        },
        '23514',
        'support_messages_id_objectid',
      );
      await expectRefused(
        'support_messages',
        {
          id: '6415b',
          channel: 'line_oa',
          provider_message_id: 'provider-message:short-id',
        },
        '23514',
        'support_messages_id_objectid',
      );
      await expectRefused(
        'support_messages',
        {
          id: `${messageId(8)} `,
          channel: 'line_oa',
          provider_message_id: 'provider-message:spaced-id',
        },
        '23514',
        'support_messages_id_objectid',
      );
      expect((await stored('support_threads')).map((row) => row.id)).toEqual([
        threadId(1),
        threadId(2),
      ]);
    });

    it('refuses a rating that is missing its time or its score, and keeps a stored null apart from a missing rating', async () => {
      await seedFull();
      await expectRefused(
        'support_threads',
        openThread(4, { csat_score: 'not_helpful' }),
        '23514',
        'support_threads_csat_pair',
      );
      await expectRefused(
        'support_threads',
        openThread(5, { csat_at: instant(61) }),
        '23514',
        'support_threads_csat_pair',
      );
      await expectRefused(
        'support_threads',
        openThread(8, { csat_reason: 'unclear' }),
        '23514',
        'support_threads_csat_pair',
      );
      await expectKept(
        'support_threads',
        openThread(6, { csat_score: 'not_helpful', csat_at: instant(60) }),
      );
      await expectKept(
        'support_threads',
        openThread(9, { csat_is_null: true }),
      );
      await expectKept('support_threads', openThread(10));
      await expectRefused(
        'support_threads',
        openThread(11, { csat_is_null: false }),
        '23514',
        'support_threads_csat_null_marker',
      );
      await expectRefused(
        'support_threads',
        openThread(12, {
          csat_score: 'helpful',
          csat_at: instant(62),
          csat_is_null: true,
        }),
        '23514',
        'support_threads_csat_null_marker',
      );
      const rows = await stored('support_threads');
      expect(rows.find((row) => row.id === threadId(6))).toMatchObject({
        csat_score: 'not_helpful',
        csat_reason: null,
        csat_at: instant(60).toISOString(),
        csat_is_null: null,
      });
      expect(rows.find((row) => row.id === threadId(9))).toMatchObject({
        csat_score: null,
        csat_at: null,
        csat_is_null: true,
      });
      expect(rows.find((row) => row.id === threadId(10))).toMatchObject({
        csat_score: null,
        csat_at: null,
        csat_is_null: null,
      });
    });

    it('keeps an empty block, a partial block, a stored null and a missing block apart', async () => {
      await seedFull();
      await expectKept(
        'support_threads',
        openThread(4, { support_block_present: true }),
      );
      await expectKept(
        'support_threads',
        openThread(5, {
          support_block_present: true,
          support_block_reason: 'block-reason:partial',
        }),
      );
      await expectKept(
        'support_threads',
        openThread(6, { support_block_is_null: true }),
      );
      await expectKept('support_threads', openThread(7));
      const rows = (await stored('support_threads')).filter((row) =>
        [threadId(4), threadId(5), threadId(6), threadId(7)].includes(
          String(row.id),
        ),
      );
      expect(
        rows.map((row) => [
          row.id,
          row.support_block_present,
          row.support_block_is_null,
          row.support_block_reason,
        ]),
      ).toEqual([
        [threadId(4), true, null, null],
        [threadId(5), true, null, 'block-reason:partial'],
        [threadId(6), null, true, null],
        [threadId(7), null, null, null],
      ]);
      await expectRefused(
        'support_threads',
        openThread(8, { support_block_reason: 'block-reason:only' }),
        '23514',
        'support_threads_support_block_present',
      );
      await expectRefused(
        'support_threads',
        openThread(9, { support_block_present: false }),
        '23514',
        'support_threads_support_block_present',
      );
      await expectRefused(
        'support_threads',
        openThread(10, { support_block_is_null: false }),
        '23514',
        'support_threads_support_block_null_marker',
      );
    });

    it('stores the legacy values a closed enum list would refuse', async () => {
      await seedFull();
      await expectKept('support_threads', {
        id: threadId(4),
        channel: 'fax',
        channel_user_id: 'channel-user:fax',
      });
      await expectKept(
        'support_threads',
        openThread(5, { resolved_via: 'admin' }),
      );
      await expectKept(
        'support_threads',
        openThread(6, { resolved_via: 'made-up-way' }),
      );
      await expectKept(
        'support_threads',
        openThread(7, {
          csat_score: 'helpful',
          csat_reason: 'made_up',
          csat_at: instant(80),
        }),
      );
      await expectKept(
        'support_messages',
        openMessage(4, { delivery_kind: 'messenger' }),
      );
      const threads = await stored('support_threads');
      expect(threads.find((row) => row.id === threadId(4))?.channel).toBe(
        'fax',
      );
      expect(
        threads
          .filter((row) => [threadId(5), threadId(6)].includes(String(row.id)))
          .map((row) => row.resolved_via),
      ).toEqual(['admin', 'made-up-way']);
      expect(threads.find((row) => row.id === threadId(7))?.csat_reason).toBe(
        'made_up',
      );
      expect(
        (await stored('support_messages')).find(
          (row) => row.id === messageId(4),
        )?.delivery_kind,
      ).toBe('messenger');
    });

    it.each([
      ['linked_how', 'linked_how_is_null', 'linked:other'],
      ['closed_by_admin_id', 'closed_by_admin_id_is_null', 'admin:other'],
      ['resolved_via', 'resolved_via_is_null', 'staff'],
      ['assigned_admin_id', 'assigned_admin_id_is_null', 'assigned:other'],
    ] as const)(
      'keeps a %s value, a stored null and a missing %s apart',
      async (column, marker, value) => {
        await seedFull();
        await expectKept('support_threads', openThread(4, { [column]: value }));
        await expectKept('support_threads', openThread(5, { [marker]: true }));
        await expectKept('support_threads', openThread(6));
        expect(
          (await stored('support_threads'))
            .filter((row) =>
              [threadId(4), threadId(5), threadId(6)].includes(String(row.id)),
            )
            .map((row) => [row.id, row[column], row[marker]]),
        ).toEqual([
          [threadId(4), value, null],
          [threadId(5), null, true],
          [threadId(6), null, null],
        ]);
        await expectRefused(
          'support_threads',
          openThread(7, { [marker]: false }),
          '23514',
          `support_threads_${column}_null_marker`,
        );
        await expectRefused(
          'support_threads',
          openThread(8, { [column]: value, [marker]: true }),
          '23514',
          `support_threads_${column}_null_marker`,
        );
      },
    );

    it('keeps a created_at value, a stored null and a missing created_at apart', async () => {
      await seedFull();
      await expectKept(
        'support_messages',
        openMessage(4, { created_at: instant(40) }),
      );
      await expectKept(
        'support_messages',
        openMessage(5, { created_at_is_null: true }),
      );
      await expectKept('support_messages', openMessage(6));
      expect(
        (await stored('support_messages'))
          .filter((row) =>
            [messageId(4), messageId(5), messageId(6)].includes(String(row.id)),
          )
          .map((row) => [row.id, row.created_at, row.created_at_is_null]),
      ).toEqual([
        [messageId(4), instant(40).toISOString(), null],
        [messageId(5), null, true],
        [messageId(6), null, null],
      ]);
      await expectRefused(
        'support_messages',
        openMessage(7, { created_at_is_null: false }),
        '23514',
        'support_messages_created_at_null_marker',
      );
      await expectRefused(
        'support_messages',
        openMessage(8, { created_at: instant(41), created_at_is_null: true }),
        '23514',
        'support_messages_created_at_null_marker',
      );
    });

    it('keeps a string ack time and inbound time as text, and a real time as a time', async () => {
      await seedFull();
      await expectKept(
        'support_threads',
        openThread(4, {
          last_auto_ack_at_text: '2026-11-14T00:00:00.000Z',
        }),
      );
      await expectKept(
        'support_threads',
        openThread(5, { last_auto_ack_at_text: 'yesterday' }),
      );
      await expectKept(
        'support_threads',
        openThread(6, {
          last_inbound_at_text: '2026-11-15T02:00:00.000Z',
        }),
      );
      await expectKept(
        'support_threads',
        openThread(7, {
          last_inbound_at: instant(41),
          last_auto_ack_at: instant(42),
        }),
      );
      const rows = await stored('support_threads');
      expect(rows.find((row) => row.id === threadId(4))).toMatchObject({
        last_auto_ack_at: null,
        last_auto_ack_at_text: '2026-11-14T00:00:00.000Z',
        last_auto_ack_at_is_null: null,
      });
      expect(rows.find((row) => row.id === threadId(5))).toMatchObject({
        last_auto_ack_at: null,
        last_auto_ack_at_text: 'yesterday',
        last_auto_ack_at_is_null: null,
      });
      expect(rows.find((row) => row.id === threadId(6))).toMatchObject({
        last_inbound_at: null,
        last_inbound_at_text: '2026-11-15T02:00:00.000Z',
      });
      expect(rows.find((row) => row.id === threadId(7))).toMatchObject({
        last_inbound_at: instant(41).toISOString(),
        last_inbound_at_text: null,
        last_auto_ack_at: instant(42).toISOString(),
        last_auto_ack_at_text: null,
      });
      await expectRefused(
        'support_threads',
        openThread(8, {
          last_inbound_at: instant(43),
          last_inbound_at_text: '2026-11-15T02:00:00.000Z',
        }),
        '23514',
        'support_threads_last_inbound_at_text',
      );
      await expectRefused(
        'support_threads',
        openThread(9, {
          last_auto_ack_at: instant(44),
          last_auto_ack_at_text: 'yesterday',
        }),
        '23514',
        'support_threads_last_auto_ack_at_null_marker',
      );
      await expectRefused(
        'support_threads',
        openThread(10, {
          last_auto_ack_at_text: 'yesterday',
          last_auto_ack_at_is_null: true,
        }),
        '23514',
        'support_threads_last_auto_ack_at_null_marker',
      );
    });

    it.each([
      ['support_block_at', instant(50)],
      ['support_block_by_admin_id', 'block-admin:only'],
      ['support_block_by_label', 'block-label:only'],
    ] as const)(
      'refuses a block %s with no presence marker',
      async (column, value) => {
        await seedFull();
        await expectRefused(
          'support_threads',
          openThread(4, { [column]: value }),
          '23514',
          'support_threads_support_block_present',
        );
      },
    );

    it('refuses a link kind with no link, a false context marker, a null system_vars member, and a context type outside the list', async () => {
      await seedFull();
      await expectRefused(
        'support_threads',
        openThread(4, { gogocash_user_id_kind: 'objectid' }),
        '23514',
        'support_threads_gogocash_user_id_pair',
      );
      await expectRefused(
        'support_messages',
        openMessage(4, { context_is_null: false }),
        '23514',
        'support_messages_context_null_marker',
      );
      await expectRefused(
        'support_messages',
        openMessage(5, { system_vars: { k: null } }),
        '23514',
        'support_messages_system_vars_shape',
      );
      await expectKept(
        'support_threads',
        openThread(5, {
          csat_score: 'not-a-score',
          csat_at: instant(90),
        }),
      );
      await expectKept(
        'support_messages',
        openMessage(6, {
          context_type: 'not-a-type',
          context_ref_id: otherId(6),
        }),
      );
      expect(
        (await stored('support_threads')).find((row) => row.id === threadId(5))
          ?.csat_score,
      ).toBe('not-a-score');
      expect(
        (await stored('support_messages')).find(
          (row) => row.id === messageId(6),
        )?.context_type,
      ).toBe('not-a-type');
    });

    it.each([
      ['snapshot_source_status', 'source-status:held'],
      ['snapshot_amount_minor', 77],
      ['snapshot_currency', 'currency:held'],
      ['snapshot_occurred_at', instant(71)],
      ['snapshot_shop_name_is_null', true],
      ['snapshot_source_status_is_null', true],
      ['snapshot_amount_minor_is_null', true],
      ['snapshot_currency_is_null', true],
      ['snapshot_occurred_at_is_null', true],
    ] as const)(
      'refuses a stored-null snapshot beside %s',
      async (column, value) => {
        await seedFull();
        await expectRefused(
          'support_messages',
          openMessage(4, {
            context_type: 'missing_order',
            context_ref_id: otherId(4),
            snapshot_is_null: true,
            [column]: value,
          }),
          '23514',
          'support_messages_snapshot_null_marker',
        );
        await expectRefused(
          'support_messages',
          openMessage(5, { snapshot_is_null: true }),
          '23514',
          'support_messages_snapshot_null_marker',
        );
      },
    );

    it.each([
      ['snapshot_source_status', 'source-status:loose'],
      ['snapshot_amount_minor', 78],
      ['snapshot_currency', 'currency:loose'],
      ['snapshot_occurred_at', instant(72)],
      ['snapshot_shop_name_is_null', true],
      ['snapshot_source_status_is_null', true],
      ['snapshot_amount_minor_is_null', true],
      ['snapshot_currency_is_null', true],
      ['snapshot_occurred_at_is_null', true],
    ] as const)(
      'refuses a snapshot %s with no context',
      async (column, value) => {
        await seedFull();
        await expectRefused(
          'support_messages',
          openMessage(4, { [column]: value }),
          '23514',
          'support_messages_snapshot_requires_context',
        );
      },
    );

    it('refuses a thread id of the wrong length or case, and a context ref in capitals', async () => {
      await seedFull();
      await expectRefused(
        'support_messages',
        openMessage(4, { thread_id: 'a'.repeat(23) }),
        '23514',
        'support_messages_thread_id_objectid',
      );
      await expectRefused(
        'support_messages',
        openMessage(5, { thread_id: 'a'.repeat(25) }),
        '23514',
        'support_messages_thread_id_objectid',
      );
      await expectRefused(
        'support_messages',
        openMessage(6, { thread_id: 'A'.repeat(24) }),
        '23514',
        'support_messages_thread_id_objectid',
      );
      await expectRefused(
        'support_messages',
        openMessage(7, {
          context_type: 'missing_order',
          context_ref_id: '6415C0000000000000000007',
        }),
        '23514',
        'support_messages_context_ref_objectid',
      );
    });

    it('stores an ISO time as that instant and refuses a string that is not a time', async () => {
      await seedFull();
      await expectKept(
        'support_threads',
        openThread(4, { last_inbound_at: '2026-11-15T05:00:00.000Z' }),
      );
      expect(
        (await stored('support_threads')).find((row) => row.id === threadId(4))
          ?.last_inbound_at,
      ).toBe('2026-11-15T05:00:00.000Z');
      await expectRefused(
        'support_threads',
        openThread(5, { closed_at: 'not-a-time' }),
        '22007',
      );
      expect((await stored('support_messages')).map((row) => row.id)).toEqual([
        messageId(1),
        messageId(2),
      ]);
    });
  },
);
