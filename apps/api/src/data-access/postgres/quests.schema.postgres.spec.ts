import type { Schema } from 'mongoose';
import type { Pool } from 'pg';

import { QuestSchema } from 'src/point/schemas/quest.schema';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { applyAllMigrations } from './money-core.testing';

/**
 * #6418 Part 8a: the `quests` table, DDL only. Every CHECK, unique key and
 * missing default is pinned by the SQLSTATE, the constraint name and the
 * rows that remain. The path list is the Mongoose schema, walked through
 * sub-documents, so a new field fails here until it has a column, a jsonb
 * key or a named exclusion.
 *
 * There is no port. A refused insert is checked by the row count before and
 * after it, and the accepted twin of that row is stored beside a decoy.
 */

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[quests schema] skipped: ${skipReason}`);
}

const TIME_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

/** Columns, in table order. The marker is not a Mongoose path. */
const COLUMNS = [
  'id',
  'revision_of',
  'revision_number',
  'revision_source_campaign_revision',
  'revision_source_config_revision',
  'revision_reason',
  'revision_created_by',
  'revision_request_key',
  'revision_payload_hash',
  'publication_status',
  'published_at',
  'published_by',
  'publish_request_key',
  'publish_payload_hash',
  'blocked_decisions',
  'campaign_revision',
  'config_revision',
  'reward_model',
  'quest_type',
  'description_en',
  'description_th',
  'hidden_backup_offer_ids',
  'timezone',
  'audience_kind',
  'audience_tier_ids',
  'reward_caps_max_awards_per_user',
  'reward_caps_max_referrals_per_user',
  'task_v2_state_frozen_at',
  'task_v2_state_frozen_revision',
  'task_v2_state_frozen_reason',
  'legacy_payout_reconciliation_status',
  'legacy_payout_reconciliation_version',
  'legacy_payout_reconciled_at',
  'legacy_payout_config_checksum',
  'legacy_payout_resolution_command_key',
  'legacy_payout_resolution_plan_checksum',
  'legacy_payout_resolution_started_at',
  'legacy_special_point_completed_at',
  'legacy_special_point_completed_at_is_null',
  'legacy_rank_payout_completed_at',
  'media_command_key',
  'media_attempt_token',
  'qa_marker',
  'name',
  'start_date',
  'end_date',
  'status',
  'reward_status',
  'reward_distribution_mode',
  'reward_distribution_delay_days',
  'reward_distribution_scheduled_at',
  'facebook_post',
  'facebook_page',
  'line',
  'banner_en',
  'banner_th',
  'sub_banner_en',
  'sub_banner_th',
  'sub_banner_right_en',
  'sub_banner_right_th',
  'card_banner_en',
  'card_banner_th',
  'banner_assets',
  'tasks',
  'rewards',
  'provisional_scoring_policy',
  'provisional_scoring_state',
  'provisional_scoring_projection_version',
  'provisional_scoring_window_start_at',
  'provisional_scoring_window_end_exclusive_at',
  'provisional_scoring_window_end_exclusive_at_is_null',
  'provisional_scoring_arrival_grace_end_at',
  'provisional_scoring_frozen_at',
  'provisional_scoring_economics_epoch',
  'created_at',
  'updated_at',
  'extra',
  'title',
  'provisional_scoring_frozen_at_is_null',
  'start_date_kind',
  'start_date_raw',
  'end_date_kind',
  'end_date_raw',
  'reward_caps_max_referrals_per_user_kind',
  'reward_caps_max_referrals_per_user_raw',
] as const;

type Column = (typeof COLUMNS)[number];

const TIME_COLUMNS = [
  'published_at',
  'task_v2_state_frozen_at',
  'legacy_payout_reconciled_at',
  'legacy_payout_resolution_started_at',
  'legacy_special_point_completed_at',
  'legacy_rank_payout_completed_at',
  'start_date',
  'end_date',
  'reward_distribution_scheduled_at',
  'provisional_scoring_window_start_at',
  'provisional_scoring_window_end_exclusive_at',
  'provisional_scoring_arrival_grace_end_at',
  'provisional_scoring_frozen_at',
  'created_at',
  'updated_at',
] as const satisfies readonly Column[];

const JSONB_COLUMNS = ['banner_assets', 'tasks', 'rewards'] as const;

const EXACT_TEXT = [
  'id',
  'revision_of',
  'revision_request_key',
  'revision_payload_hash',
  'publication_status',
  'publish_request_key',
  'publish_payload_hash',
  'reward_model',
  'quest_type',
  'timezone',
  'audience_kind',
  'task_v2_state_frozen_reason',
  'legacy_payout_reconciliation_status',
  'legacy_payout_config_checksum',
  'legacy_payout_resolution_command_key',
  'legacy_payout_resolution_plan_checksum',
  'media_command_key',
  'media_attempt_token',
  'qa_marker',
  'status',
  'reward_distribution_mode',
  'provisional_scoring_policy',
  'provisional_scoring_state',
  'start_date_kind',
  'end_date_kind',
  'reward_caps_max_referrals_per_user_kind',
] as const satisfies readonly Column[];

/**
 * Not schema paths. Each is true only when that timestamp is stored null.
 * Both the timestamp and the marker null means the field is missing.
 */
const WINDOW_END_MARKER = 'provisional_scoring_window_end_exclusive_at_is_null';
const SPECIAL_POINT_STAMP_MARKER = 'legacy_special_point_completed_at_is_null';
const FROZEN_AT_MARKER = 'provisional_scoring_frozen_at_is_null';
const MARKERS = [
  WINDOW_END_MARKER,
  SPECIAL_POINT_STAMP_MARKER,
  FROZEN_AT_MARKER,
] as const;
const UNSCHEMED = [
  'extra',
  'title',
  'start_date_kind',
  'start_date_raw',
  'end_date_kind',
  'end_date_raw',
  'reward_caps_max_referrals_per_user_kind',
  'reward_caps_max_referrals_per_user_raw',
] as const;

const TASK_KEYS = [
  'task_key',
  'task_type',
  'offer',
  'offer_id',
  'merchant_id',
  'partner_key',
  'action_key',
  'source_offer_remediation_required',
  'extra_point',
  'points',
  'completion_rule',
  'spend_scope',
  'target_thb_minor',
  'sort_order',
  'enabled',
  'wording',
  'wording_en',
  'wording_th',
  'notes',
] as const;

const REWARD_KEYS = ['rank', 'reward', 'currency'] as const;

const ASSET_SLOTS = [
  'banner_en',
  'banner_th',
  'sub_banner_en',
  'sub_banner_th',
  'sub_banner_right_en',
  'sub_banner_right_th',
  'card_banner_en',
  'card_banner_th',
] as const;

const ASSET_KEYS = [
  'provider',
  'ownership',
  'owner_key',
  'owner_attempt_token',
  'url',
  'bucket',
  'object_key',
  'sha256',
  'original_name',
  'content_type',
  'uploaded_at',
] as const;

const CHECKSUM_COLUMNS = [
  'revision_payload_hash',
  'publish_payload_hash',
  'legacy_payout_config_checksum',
  'legacy_payout_resolution_plan_checksum',
] as const satisfies readonly Column[];

interface IndexFact {
  name: string;
  unique: boolean;
  nullsNotDistinct: boolean;
  /** `pg_get_expr` of the predicate, or null when every row is indexed. */
  predicate: string | null;
  /** `pg_get_indexdef` with the test schema name removed. */
  definition: string;
}

const INDEXES: IndexFact[] = [
  {
    name: 'revision_request_key_1',
    unique: true,
    nullsNotDistinct: true,
    predicate: '(revision_request_key IS NOT NULL)',
    definition:
      'CREATE UNIQUE INDEX revision_request_key_1 ON quests USING btree (revision_request_key) NULLS NOT DISTINCT WHERE (revision_request_key IS NOT NULL)',
  },
  {
    name: 'publish_request_key_1',
    unique: true,
    nullsNotDistinct: true,
    predicate: '(publish_request_key IS NOT NULL)',
    definition:
      'CREATE UNIQUE INDEX publish_request_key_1 ON quests USING btree (publish_request_key) NULLS NOT DISTINCT WHERE (publish_request_key IS NOT NULL)',
  },
  {
    name: 'revision_of_1_revision_number_1',
    unique: true,
    nullsNotDistinct: true,
    predicate: '((revision_of IS NOT NULL) OR (revision_number IS NOT NULL))',
    definition:
      'CREATE UNIQUE INDEX revision_of_1_revision_number_1 ON quests USING btree (revision_of, revision_number) NULLS NOT DISTINCT WHERE ((revision_of IS NOT NULL) OR (revision_number IS NOT NULL))',
  },
  {
    name: 'publication_status_1_start_date_1_end_date_1',
    unique: false,
    nullsNotDistinct: false,
    predicate: null,
    definition:
      'CREATE INDEX publication_status_1_start_date_1_end_date_1 ON quests USING btree (publication_status, start_date, end_date)',
  },
  {
    name: 'media_command_key_1',
    unique: false,
    nullsNotDistinct: false,
    predicate: null,
    definition:
      'CREATE INDEX media_command_key_1 ON quests USING btree (media_command_key)',
  },
  {
    name: 'media_attempt_token_1',
    unique: false,
    nullsNotDistinct: false,
    predicate: null,
    definition:
      'CREATE INDEX media_attempt_token_1 ON quests USING btree (media_attempt_token)',
  },
  {
    name: 'qa_marker_1',
    unique: false,
    nullsNotDistinct: false,
    predicate: null,
    definition: 'CREATE INDEX qa_marker_1 ON quests USING btree (qa_marker)',
  },
];

const INTEGER_COLUMNS = [
  'revision_number',
  'revision_source_campaign_revision',
  'revision_source_config_revision',
  'campaign_revision',
  'config_revision',
  'reward_caps_max_awards_per_user',
  'reward_caps_max_referrals_per_user',
  'task_v2_state_frozen_revision',
  'legacy_payout_reconciliation_version',
  'reward_distribution_delay_days',
  'provisional_scoring_projection_version',
  'provisional_scoring_economics_epoch',
] as const satisfies readonly Column[];

const TEXT_ARRAY_COLUMNS = [
  'blocked_decisions',
  'hidden_backup_offer_ids',
  'audience_tier_ids',
] as const satisfies readonly Column[];

const BOOLEAN_COLUMNS = [
  'reward_status',
  WINDOW_END_MARKER,
  SPECIAL_POINT_STAMP_MARKER,
  FROZEN_AT_MARKER,
] as const satisfies readonly Column[];

function columnType(name: Column): string {
  if (
    name === 'extra' ||
    name === 'start_date_raw' ||
    name === 'end_date_raw' ||
    name === 'reward_caps_max_referrals_per_user_raw'
  ) {
    return 'jsonb';
  }
  if ((TIME_COLUMNS as readonly string[]).includes(name)) {
    return 'timestamp with time zone';
  }
  if ((JSONB_COLUMNS as readonly string[]).includes(name)) return 'jsonb';
  if ((TEXT_ARRAY_COLUMNS as readonly string[]).includes(name)) return 'text[]';
  if ((BOOLEAN_COLUMNS as readonly string[]).includes(name)) return 'boolean';
  if ((INTEGER_COLUMNS as readonly string[]).includes(name)) return 'integer';
  return 'text';
}

type Row = Record<string, unknown>;

interface PathType {
  instance: string;
  schema?: Schema;
  $isMongooseDocumentArray?: boolean;
}

/** Sub-documents and document arrays are walked. A plain array stays one path. */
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

type Destination =
  | { kind: 'column'; column: string }
  | {
      kind: 'jsonb';
      column: 'tasks' | 'rewards' | 'banner_assets';
      key: string;
    }
  | { kind: 'exclusion'; name: string };

function destination(path: string): Destination {
  if (path === '__v') return { kind: 'exclusion', name: '__v' };
  if (path === '_id') return { kind: 'column', column: 'id' };
  if (path === 'createdAt') return { kind: 'column', column: 'created_at' };
  if (path === 'updatedAt') return { kind: 'column', column: 'updated_at' };
  if (path.startsWith('tasks.')) {
    return { kind: 'jsonb', column: 'tasks', key: path.slice('tasks.'.length) };
  }
  if (path.startsWith('rewards.')) {
    return {
      kind: 'jsonb',
      column: 'rewards',
      key: path.slice('rewards.'.length),
    };
  }
  if (path.startsWith('banner_assets.')) {
    return {
      kind: 'jsonb',
      column: 'banner_assets',
      key: path.slice('banner_assets.'.length),
    };
  }
  if (path.startsWith('audience.')) {
    return {
      kind: 'column',
      column: `audience_${path.slice('audience.'.length)}`,
    };
  }
  if (path.startsWith('reward_caps.')) {
    return {
      kind: 'column',
      column: `reward_caps_${path.slice('reward_caps.'.length)}`,
    };
  }
  if (path.startsWith('provisional_scoring.')) {
    return {
      kind: 'column',
      column: `provisional_scoring_${path.slice('provisional_scoring.'.length)}`,
    };
  }
  return { kind: 'column', column: path };
}

const SCHEMA_PATHS = [
  ...storedPaths(QuestSchema),
  ...(QuestSchema.get('versionKey')
    ? [QuestSchema.get('versionKey') as string]
    : []),
];

const idOf = (n: number): string => `6418${n.toString(16).padStart(20, '0')}`;
const DECOY_ID = idOf(1);
const hashOf = (digit: string): string => digit.repeat(64);
const instant = (ms: number): Date =>
  new Date(Date.UTC(2026, 10, 15, 5, 0, 0, ms));

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

function quoted(name: string): string {
  if (!IDENTIFIER.test(name)) throw new Error(`not an identifier: ${name}`);
  return `"${name}"`;
}

const TIME_SET = new Set<string>(TIME_COLUMNS);
const JSONB_SET = new Set<string>(JSONB_COLUMNS);

function placeholder(column: string, index: number, value: unknown): string {
  const slot = `$${index + 1}`;
  if (JSONB_SET.has(column)) return `${slot}::jsonb`;
  if (TIME_SET.has(column) && value !== null && value !== undefined) {
    return `${slot}::text::timestamptz`;
  }
  return slot;
}

function bind(column: string, value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (JSONB_SET.has(column) && value !== null && value !== undefined) {
    return JSON.stringify(value);
  }
  return value;
}

function selectList(): string {
  return COLUMNS.map((column) => {
    if (TIME_SET.has(column)) {
      return `to_char(${quoted(column)} AT TIME ZONE 'UTC', '${TIME_FORMAT}') AS ${quoted(column)}`;
    }
    return quoted(column);
  }).join(', ');
}

describe('QuestSchema paths on the quests table (#6418 Part 8a)', () => {
  const mapped = SCHEMA_PATHS.map((path) => ({ path, to: destination(path) }));

  it('walks every stored path, including the document arrays, and excludes only __v', () => {
    expect(SCHEMA_PATHS.filter((path) => path === '__v')).toEqual(['__v']);
    expect(mapped.filter((row) => row.to.kind === 'exclusion')).toEqual([
      { path: '__v', to: { kind: 'exclusion', name: '__v' } },
    ]);
    expect(
      mapped
        .filter((row) => row.to.kind === 'jsonb' && row.to.column === 'tasks')
        .map((row) => (row.to.kind === 'jsonb' ? row.to.key : '')),
    ).toEqual([...TASK_KEYS]);
    expect(
      mapped
        .filter((row) => row.to.kind === 'jsonb' && row.to.column === 'rewards')
        .map((row) => (row.to.kind === 'jsonb' ? row.to.key : '')),
    ).toEqual([...REWARD_KEYS]);
    const assetKeys = mapped
      .filter(
        (row) => row.to.kind === 'jsonb' && row.to.column === 'banner_assets',
      )
      .map((row) => (row.to.kind === 'jsonb' ? row.to.key : ''));
    expect(assetKeys).toEqual(
      ASSET_SLOTS.flatMap((slot) => ASSET_KEYS.map((key) => `${slot}.${key}`)),
    );
  });

  it('gives every other path a column or a jsonb key, and every column a path except the window-end marker', () => {
    const columns = mapped
      .filter((row) => row.to.kind === 'column')
      .map((row) => (row.to.kind === 'column' ? row.to.column : ''));
    const jsonbColumns = [
      ...new Set(
        mapped
          .filter((row) => row.to.kind === 'jsonb')
          .map((row) => (row.to.kind === 'jsonb' ? row.to.column : '')),
      ),
    ];
    expect(new Set(columns).size).toBe(columns.length);
    expect(jsonbColumns.sort()).toEqual([...JSONB_COLUMNS].sort());
    expect(
      [...columns, ...jsonbColumns, ...MARKERS, ...UNSCHEMED].sort(),
    ).toEqual([...COLUMNS].sort());
  });
});

describeLive('the quests table on PostgreSQL (#6418 Part 8a)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('quests');
    pool = server.newPool(2);
    await applyAllMigrations(pool, schema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    await pool.query(`TRUNCATE ${quoted(schema)}.quests`);
  });

  async function insert(row: Row): Promise<void> {
    const columns = Object.keys(row);
    await pool.query(
      `INSERT INTO ${quoted(schema)}.quests (${columns.map(quoted).join(', ')})
       VALUES (${columns.map((column, index) => placeholder(column, index, row[column])).join(', ')})`,
      columns.map((column) => bind(column, row[column])),
    );
  }

  async function count(): Promise<number> {
    const result = await pool.query(
      `SELECT count(*)::int AS n FROM ${quoted(schema)}.quests`,
    );
    return (result.rows[0] as { n: number }).n;
  }

  async function stored(): Promise<Row[]> {
    const result = await pool.query(
      `SELECT ${selectList()} FROM ${quoted(schema)}.quests ORDER BY id`,
    );
    return result.rows as Row[];
  }

  function bare(id: string, extra: Row = {}): Row {
    return { id, ...extra };
  }

  async function expectRefused(
    row: Row,
    code: string,
    constraint: string,
  ): Promise<void> {
    const before = await count();
    await expect(insert(row)).rejects.toMatchObject({ code, constraint });
    expect(await count()).toBe(before);
  }

  const decoy = (): Row =>
    bare(DECOY_ID, {
      name: 'decoy',
      revision_request_key: 'decoy-request',
      publish_request_key: 'decoy-publish',
      media_command_key: 'decoy-media',
      media_attempt_token: 'decoy-token',
      qa_marker: 'decoy-qa',
      publication_status: 'draft',
      start_date: instant(1),
      end_date: instant(2),
    });

  it('builds the columns in order, with their types, no default, and NOT NULL only on id', async () => {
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
        WHERE n.nspname = $1 AND c.relname = 'quests' AND a.attnum > 0
          AND NOT a.attisdropped
        ORDER BY a.attnum`,
      [schema],
    );
    const rows = result.rows as Array<{
      name: string;
      not_null: boolean;
      type: string;
      default_expr: string | null;
      collation: string | null;
    }>;
    expect(rows.map((row) => row.name)).toEqual([...COLUMNS]);
    expect(rows.map((row) => row.type)).toEqual(COLUMNS.map(columnType));
    expect(rows.filter((row) => row.not_null).map((row) => row.name)).toEqual([
      'id',
    ]);
    expect(rows.filter((row) => row.default_expr !== null)).toEqual([]);
    expect(
      rows
        .filter((row) => row.collation !== null)
        .map((row) => [row.name, row.collation]),
    ).toEqual(EXACT_TEXT.map((name) => [name, 'C']));
  });

  it('builds the seven MongoDB indexes, and no other index besides the primary key', async () => {
    const result = await pool.query(
      `SELECT c.relname AS name, i.indisunique AS unique,
              i.indnullsnotdistinct AS nulls_not_distinct,
              i.indisprimary AS primary,
              pg_get_expr(i.indpred, i.indrelid) AS predicate,
              replace(pg_get_indexdef(i.indexrelid), n.nspname || '.', '') AS definition
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_class t ON t.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = 'quests'
        ORDER BY c.relname`,
      [schema],
    );
    const rows = result.rows as Array<{
      name: string;
      unique: boolean;
      nulls_not_distinct: boolean;
      primary: boolean;
      predicate: string | null;
      definition: string;
    }>;
    expect(rows.filter((row) => row.primary)).toEqual([
      {
        name: 'quests_pkey',
        unique: true,
        nulls_not_distinct: false,
        primary: true,
        predicate: null,
        definition:
          'CREATE UNIQUE INDEX quests_pkey ON quests USING btree (id)',
      },
    ]);
    expect(rows.filter((row) => !row.primary)).toEqual(
      [...INDEXES]
        .sort((left, right) => left.name.localeCompare(right.name))
        .map((index) => ({
          name: index.name,
          unique: index.unique,
          nulls_not_distinct: index.nullsNotDistinct,
          primary: false,
          predicate: index.predicate,
          definition: index.definition,
        })),
    );
  });

  it('reads every column back from one row, and a row that omits them stores null', async () => {
    const task: Row = {};
    for (const [index, key] of TASK_KEYS.entries()) {
      task[key] = `task:${key}:${index}`;
    }
    task.points = 5;
    task.extra_point = 6;
    task.sort_order = 7;
    task.enabled = true;
    task.offer_id = 8;
    task.merchant_id = 9;
    task.target_thb_minor = 10;
    task.source_offer_remediation_required = false;
    const reward: Row = { rank: 11, reward: 12.25, currency: 'reward:THB' };
    const banner: Row = {};
    for (const [slotIndex, slot] of ASSET_SLOTS.entries()) {
      const asset: Row = {};
      for (const [keyIndex, key] of ASSET_KEYS.entries()) {
        asset[key] =
          key === 'uploaded_at'
            ? instant(100 + slotIndex * 20 + keyIndex).toISOString()
            : `${slot}:${key}`;
      }
      banner[slot] = asset;
    }
    const full: Row = {
      id: idOf(2),
      revision_of: idOf(90),
      revision_number: 101,
      revision_source_campaign_revision: 102,
      revision_source_config_revision: 103,
      revision_reason: 'reason:revision_reason',
      revision_created_by: 'by:revision_created_by',
      revision_request_key: 'key:revision_request_key',
      revision_payload_hash: hashOf('a'),
      publication_status: 'published',
      published_at: instant(11),
      published_by: 'by:published_by',
      publish_request_key: 'key:publish_request_key',
      publish_payload_hash: hashOf('b'),
      blocked_decisions: ['decision:blocked'],
      campaign_revision: 104,
      config_revision: 105,
      reward_model: 'task_v2',
      quest_type: 'sponsor',
      description_en: 'text:description_en',
      description_th: 'text:description_th',
      hidden_backup_offer_ids: ['offer:hidden'],
      timezone: 'Asia/Bangkok',
      audience_kind: 'membership_tiers',
      audience_tier_ids: ['tier:gold'],
      reward_caps_max_awards_per_user: 106,
      reward_caps_max_referrals_per_user: 107,
      task_v2_state_frozen_at: instant(12),
      task_v2_state_frozen_revision: 108,
      task_v2_state_frozen_reason: 'award',
      legacy_payout_reconciliation_status: 'ready',
      legacy_payout_reconciliation_version: 109,
      legacy_payout_reconciled_at: instant(13),
      legacy_payout_config_checksum: hashOf('c'),
      legacy_payout_resolution_command_key: 'key:legacy_resolution',
      legacy_payout_resolution_plan_checksum: hashOf('d'),
      legacy_payout_resolution_started_at: instant(14),
      legacy_special_point_completed_at: instant(15),
      legacy_rank_payout_completed_at: instant(16),
      media_command_key: 'key:media_command',
      media_attempt_token: 'key:media_attempt',
      qa_marker: 'key:qa_marker',
      name: 'name:operator',
      start_date: instant(17),
      end_date: instant(18),
      status: 'open',
      reward_status: true,
      reward_distribution_mode: 'after_days',
      reward_distribution_delay_days: 110,
      reward_distribution_scheduled_at: instant(19),
      facebook_post: 'text:facebook_post',
      facebook_page: 'text:facebook_page',
      line: 'text:line',
      banner_en: 'text:banner_en',
      banner_th: 'text:banner_th',
      sub_banner_en: 'text:sub_banner_en',
      sub_banner_th: 'text:sub_banner_th',
      sub_banner_right_en: 'text:sub_banner_right_en',
      sub_banner_right_th: 'text:sub_banner_right_th',
      card_banner_en: 'text:card_banner_en',
      card_banner_th: 'text:card_banner_th',
      banner_assets: banner,
      tasks: [task],
      rewards: [reward],
      provisional_scoring_policy: 'tracked_pending_v1',
      provisional_scoring_state: 'live',
      provisional_scoring_projection_version: 111,
      provisional_scoring_window_start_at: instant(20),
      provisional_scoring_window_end_exclusive_at: instant(21),
      provisional_scoring_arrival_grace_end_at: instant(22),
      provisional_scoring_frozen_at: instant(23),
      provisional_scoring_economics_epoch: 112,
      created_at: instant(24),
      updated_at: instant(25),
    };
    const omitted = bare(idOf(3));
    await insert(decoy());
    await insert(full);
    await insert(omitted);
    const expectedFull: Row = {
      ...full,
      [WINDOW_END_MARKER]: null,
      [SPECIAL_POINT_STAMP_MARKER]: null,
      [FROZEN_AT_MARKER]: null,
      extra: null,
      title: null,
      start_date_kind: null,
      start_date_raw: null,
      end_date_kind: null,
      end_date_raw: null,
      reward_caps_max_referrals_per_user_kind: null,
      reward_caps_max_referrals_per_user_raw: null,
    };
    for (const column of TIME_COLUMNS) {
      const value = full[column];
      expectedFull[column] =
        value instanceof Date ? value.toISOString() : value;
    }
    const expectedOmitted: Row = {};
    for (const column of COLUMNS) expectedOmitted[column] = null;
    expectedOmitted.id = idOf(3);
    const rows = await stored();
    expect(rows).toEqual([
      expect.objectContaining({ id: DECOY_ID, name: 'decoy' }),
      expectedFull,
      expectedOmitted,
    ]);
    const numbers = new Set(
      Object.entries(expectedFull)
        .filter((entry) => typeof entry[1] === 'number')
        .map((entry) => entry[1]),
    );
    expect(numbers.size).toBe(
      Object.values(expectedFull).filter((value) => typeof value === 'number')
        .length,
    );
  });

  it('stores reward_status true and false, and leaves it null when the row omits it', async () => {
    await insert(decoy());
    await insert(bare(idOf(4), { reward_status: true }));
    await insert(bare(idOf(5), { reward_status: false }));
    await insert(bare(idOf(6)));
    const rows = await stored();
    expect(rows.map((row) => [row.id, row.reward_status])).toEqual([
      [DECOY_ID, null],
      [idOf(4), true],
      [idOf(5), false],
      [idOf(6), null],
    ]);
  });

  it('keeps a null hidden_backup_offer_ids apart from an empty array', async () => {
    await insert(decoy());
    await insert(bare(idOf(7), { hidden_backup_offer_ids: null }));
    await insert(bare(idOf(8), { hidden_backup_offer_ids: [] }));
    expect(
      (await stored())
        .filter((row) => row.id !== DECOY_ID)
        .map((row) => [row.id, row.hidden_backup_offer_ids]),
    ).toEqual([
      [idOf(7), null],
      [idOf(8), []],
    ]);
  });

  it('keeps a window end, a stored null and a missing window end as three rows', async () => {
    await insert(decoy());
    await insert(
      bare(idOf(9), {
        provisional_scoring_window_end_exclusive_at: instant(30),
      }),
    );
    await insert(
      bare(idOf(10), {
        provisional_scoring_window_end_exclusive_at_is_null: true,
      }),
    );
    await insert(bare(idOf(11)));
    expect(
      (await stored())
        .filter((row) => row.id !== DECOY_ID)
        .map((row) => [
          row.id,
          row.provisional_scoring_window_end_exclusive_at,
          row.provisional_scoring_window_end_exclusive_at_is_null,
        ]),
    ).toEqual([
      [idOf(9), instant(30).toISOString(), null],
      [idOf(10), null, true],
      [idOf(11), null, null],
    ]);
  });

  it.each([
    ['revision_request_key', 'revision_request_key_1'],
    ['publish_request_key', 'publish_request_key_1'],
  ] as const)(
    'refuses a second %s and keeps a different case, a trailing space and a missing key',
    async (column, constraint) => {
      await insert(decoy());
      const before = await count();
      await insert(bare(idOf(20), { [column]: 'SameKey' }));
      await insert(bare(idOf(21), { [column]: 'samekey' }));
      await insert(bare(idOf(22), { [column]: 'SameKey ' }));
      await insert(bare(idOf(23)));
      await insert(bare(idOf(24)));
      await insert(bare(idOf(27), { [column]: '' }));
      expect(await count()).toBe(before + 6);
      await expectRefused(
        bare(idOf(25), { [column]: 'SameKey' }),
        '23505',
        constraint,
      );
      await expectRefused(
        bare(idOf(26), { [column]: '' }),
        '23505',
        constraint,
      );
      const keys = (await stored()).map((row) => row[column]);
      expect(keys).toEqual([
        column === 'revision_request_key' ? 'decoy-request' : 'decoy-publish',
        'SameKey',
        'samekey',
        'SameKey ',
        null,
        null,
        '',
      ]);
    },
  );

  it('refuses the same revision pair when either field is set, and keeps a pair that is missing both', async () => {
    const parent = idOf(91);
    const other = idOf(92);
    await insert(decoy());
    await insert(bare(idOf(30), { revision_of: parent, revision_number: 1 }));
    await insert(bare(idOf(31), { revision_of: parent }));
    await insert(bare(idOf(32), { revision_number: 4 }));
    await insert(bare(idOf(33)));
    await insert(bare(idOf(34)));
    await expectRefused(
      bare(idOf(35), { revision_of: parent, revision_number: 1 }),
      '23505',
      'revision_of_1_revision_number_1',
    );
    await expectRefused(
      bare(idOf(36), { revision_of: parent }),
      '23505',
      'revision_of_1_revision_number_1',
    );
    await expectRefused(
      bare(idOf(37), { revision_number: 4 }),
      '23505',
      'revision_of_1_revision_number_1',
    );
    await insert(bare(idOf(38), { revision_of: other, revision_number: 1 }));
    await insert(bare(idOf(39), { revision_of: parent, revision_number: 2 }));
    await insert(bare(idOf(40), { revision_number: 5 }));
    const rows = (await stored()).filter((row) => row.id !== DECOY_ID);
    expect(
      rows.map((row) => [row.id, row.revision_of, row.revision_number]),
    ).toEqual([
      [idOf(30), parent, 1],
      [idOf(31), parent, null],
      [idOf(32), null, 4],
      [idOf(33), null, null],
      [idOf(34), null, null],
      [idOf(38), other, 1],
      [idOf(39), parent, 2],
      [idOf(40), null, 5],
    ]);
  });

  it('keeps two rows that share a publication window or a media key', async () => {
    const window = {
      publication_status: 'published',
      start_date: instant(40),
      end_date: instant(41),
      media_command_key: 'same-command',
      media_attempt_token: 'same-token',
      qa_marker: 'same-qa',
    };
    await insert(decoy());
    await insert(bare(idOf(41), window));
    await insert(bare(idOf(42), window));
    const rows = (await stored()).filter((row) => row.id !== DECOY_ID);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.media_command_key)).toEqual([
      'same-command',
      'same-command',
    ]);
    expect(rows.map((row) => row.start_date)).toEqual([
      instant(40).toISOString(),
      instant(40).toISOString(),
    ]);
  });

  it('refuses an id or revision_of that is not 24 lowercase hex, and stores the hex twin', async () => {
    await insert(decoy());
    await expectRefused(
      bare('6418ABCDEF00000000000001'),
      '23514',
      'quests_id_objectid',
    );
    await expectRefused(bare('6418'), '23514', 'quests_id_objectid');
    await expectRefused(bare(`${idOf(94)}a`), '23514', 'quests_id_objectid');
    await expectRefused(bare(`x${idOf(95)}`), '23514', 'quests_id_objectid');
    await expectRefused(
      bare(idOf(50), { revision_of: '6418ABCDEF00000000000002' }),
      '23514',
      'quests_revision_of_objectid',
    );
    await expectRefused(
      bare(idOf(51), { revision_of: `${idOf(93)} ` }),
      '23514',
      'quests_revision_of_objectid',
    );
    await expectRefused(
      bare(idOf(53), { revision_of: `${idOf(96)}a` }),
      '23514',
      'quests_revision_of_objectid',
    );
    await expectRefused(
      bare(idOf(54), { revision_of: `x${idOf(97)}` }),
      '23514',
      'quests_revision_of_objectid',
    );
    await insert(bare(idOf(52), { revision_of: idOf(93) }));
    expect((await stored()).filter((row) => row.id !== DECOY_ID)).toEqual([
      expect.objectContaining({ id: idOf(52), revision_of: idOf(93) }),
    ]);
  });

  it.each(CHECKSUM_COLUMNS)(
    'refuses a %s that is not 64 lowercase hex and stores the matching twin',
    async (column) => {
      await insert(decoy());
      await expectRefused(
        bare(idOf(60), { [column]: 'ABC'.repeat(20).slice(0, 64) }),
        '23514',
        `quests_${column}_match`,
      );
      await expectRefused(
        bare(idOf(61), { [column]: hashOf('e').slice(0, 63) }),
        '23514',
        `quests_${column}_match`,
      );
      await expectRefused(
        bare(idOf(63), { [column]: `${hashOf('e')}a` }),
        '23514',
        `quests_${column}_match`,
      );
      await expectRefused(
        bare(idOf(64), { [column]: `x${hashOf('e')}` }),
        '23514',
        `quests_${column}_match`,
      );
      await insert(bare(idOf(62), { [column]: hashOf('e') }));
      expect(
        (await stored()).find((row) => row.id === idOf(62))?.[column],
      ).toBe(hashOf('e'));
    },
  );

  it('refuses a tasks value that is not an array, a rewards value that is not an array, and banner assets that are not an object', async () => {
    await insert(decoy());
    await expectRefused(
      bare(idOf(70), { tasks: { task_key: 'not-an-array' } }),
      '23514',
      'quests_tasks_array',
    );
    await expectRefused(
      bare(idOf(71), { rewards: { rank: 1 } }),
      '23514',
      'quests_rewards_array',
    );
    await expectRefused(
      bare(idOf(72), { banner_assets: [] }),
      '23514',
      'quests_banner_assets_object',
    );
    await insert(
      bare(idOf(73), {
        tasks: [],
        rewards: [],
        banner_assets: {},
      }),
    );
    expect((await stored()).find((row) => row.id === idOf(73))).toMatchObject({
      tasks: [],
      rewards: [],
      banner_assets: {},
    });
  });

  it('refuses a window-end marker that disagrees with the timestamp', async () => {
    await insert(decoy());
    await expectRefused(
      bare(idOf(80), {
        provisional_scoring_window_end_exclusive_at: instant(80),
        provisional_scoring_window_end_exclusive_at_is_null: true,
      }),
      '23514',
      'quests_window_end_null_marker',
    );
    await expectRefused(
      bare(idOf(81), {
        provisional_scoring_window_end_exclusive_at_is_null: false,
      }),
      '23514',
      'quests_window_end_null_marker',
    );
    await insert(
      bare(idOf(82), {
        provisional_scoring_window_end_exclusive_at_is_null: true,
      }),
    );
    expect(await count()).toBe(2);
  });

  it('keeps a paid stamp, a stored null and a missing stamp as three rows', async () => {
    await insert(decoy());
    await insert(
      bare(idOf(12), {
        legacy_special_point_completed_at: instant(31),
      }),
    );
    await insert(
      bare(idOf(13), {
        legacy_special_point_completed_at_is_null: true,
      }),
    );
    await insert(bare(idOf(14)));
    expect(
      (await stored())
        .filter((row) => row.id !== DECOY_ID)
        .map((row) => [
          row.id,
          row.legacy_special_point_completed_at,
          row.legacy_special_point_completed_at_is_null,
        ]),
    ).toEqual([
      [idOf(12), instant(31).toISOString(), null],
      [idOf(13), null, true],
      [idOf(14), null, null],
    ]);
  });

  it('refuses a paid-stamp marker that disagrees with the timestamp', async () => {
    await insert(decoy());
    await expectRefused(
      bare(idOf(83), {
        legacy_special_point_completed_at: instant(83),
        legacy_special_point_completed_at_is_null: true,
      }),
      '23514',
      'quests_special_point_stamp_null_marker',
    );
    await expectRefused(
      bare(idOf(84), {
        legacy_special_point_completed_at_is_null: false,
      }),
      '23514',
      'quests_special_point_stamp_null_marker',
    );
    await insert(
      bare(idOf(89), {
        legacy_special_point_completed_at_is_null: true,
      }),
    );
    expect(await count()).toBe(2);
  });

  it('refuses a fraction in an integer column and keeps the row count', async () => {
    await insert(decoy());
    const before = await count();
    await expect(
      insert(bare(idOf(88), { revision_number: 1.5 })),
    ).rejects.toMatchObject({ code: '22P02' });
    expect(await count()).toBe(before);
    expect((await stored()).find((row) => row.id === DECOY_ID)?.name).toBe(
      'decoy',
    );
  });

  it('stores the enums, mins, max lengths and untrimmed name a Mongoose save would change or refuse', async () => {
    await insert(decoy());
    const raw: Row = bare(idOf(85), {
      name: `  ${'n'.repeat(121)}`,
      revision_number: 0,
      revision_source_campaign_revision: -1,
      revision_source_config_revision: -1,
      campaign_revision: -1,
      config_revision: -1,
      reward_caps_max_awards_per_user: 0,
      reward_caps_max_referrals_per_user: 0,
      description_en: 'e'.repeat(161),
      description_th: 'd'.repeat(161),
      revision_reason: 'r'.repeat(501),
      reward_model: 'legacy',
      quest_type: 'nope',
      timezone: 'UTC',
      audience_kind: 'everyone',
      publication_status: 'secret',
      task_v2_state_frozen_reason: 'nope',
      legacy_payout_reconciliation_status: 'nope',
      reward_distribution_mode: 'nope',
      provisional_scoring_policy: 'other',
      provisional_scoring_state: 'final',
      provisional_scoring_projection_version: 0,
      provisional_scoring_economics_epoch: 0,
      tasks: [
        {
          points: 0,
          extra_point: 1,
          task_type: 'visit',
          completion_rule: 'nope',
          spend_scope: 'nope',
          target_thb_minor: 0,
          partner_key: 'p'.repeat(65),
          action_key: 'a'.repeat(65),
          sort_order: -1,
          wording: 'w'.repeat(141),
          wording_en: 'e'.repeat(141),
          wording_th: 't'.repeat(141),
        },
      ],
      rewards: [{ rank: 0, reward: -1, currency: '' }],
      blocked_decisions: null,
    });
    await insert(raw);
    const storedRow = (await stored()).find((row) => row.id === idOf(85));
    expect(storedRow).toMatchObject({
      name: `  ${'n'.repeat(121)}`,
      revision_number: 0,
      revision_source_campaign_revision: -1,
      revision_source_config_revision: -1,
      campaign_revision: -1,
      config_revision: -1,
      reward_caps_max_awards_per_user: 0,
      reward_caps_max_referrals_per_user: 0,
      description_en: 'e'.repeat(161),
      description_th: 'd'.repeat(161),
      revision_reason: 'r'.repeat(501),
      reward_model: 'legacy',
      quest_type: 'nope',
      timezone: 'UTC',
      audience_kind: 'everyone',
      publication_status: 'secret',
      task_v2_state_frozen_reason: 'nope',
      legacy_payout_reconciliation_status: 'nope',
      reward_distribution_mode: 'nope',
      provisional_scoring_policy: 'other',
      provisional_scoring_state: 'final',
      provisional_scoring_projection_version: 0,
      provisional_scoring_economics_epoch: 0,
      tasks: [
        {
          points: 0,
          extra_point: 1,
          task_type: 'visit',
          completion_rule: 'nope',
          spend_scope: 'nope',
          target_thb_minor: 0,
          partner_key: 'p'.repeat(65),
          action_key: 'a'.repeat(65),
          sort_order: -1,
          wording: 'w'.repeat(141),
          wording_en: 'e'.repeat(141),
          wording_th: 't'.repeat(141),
        },
      ],
      rewards: [{ rank: 0, reward: -1, currency: '' }],
      blocked_decisions: null,
    });
    expect((await stored()).find((row) => row.id === DECOY_ID)?.name).toBe(
      'decoy',
    );
  });

  it('stores an ISO date string as that instant and refuses a string that is not a timestamp', async () => {
    await insert(decoy());
    const before = await count();
    await insert(bare(idOf(86), { start_date: '2026-11-15T05:00:00.000Z' }));
    expect(
      (await stored()).find((row) => row.id === idOf(86))?.start_date,
    ).toBe('2026-11-15T05:00:00.000Z');
    await expect(
      insert(bare(idOf(87), { end_date: 'not-a-date' })),
    ).rejects.toMatchObject({ code: '22007' });
    expect(await count()).toBe(before + 1);
    expect((await stored()).find((row) => row.id === DECOY_ID)?.name).toBe(
      'decoy',
    );
  });
});
