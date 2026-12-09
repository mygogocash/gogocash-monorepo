import type { Schema } from 'mongoose';
import type { Pool } from 'pg';

import { QuestConversionScoreEventSchema } from 'src/quest-provisional-score/schemas/quest-conversion-score-event.schema';
import { QuestConversionScoreStateSchema } from 'src/quest-provisional-score/schemas/quest-conversion-score-state.schema';
import { QuestProvisionalScoreJobSchema } from 'src/quest-provisional-score/schemas/quest-provisional-score-job.schema';
import { QuestProvisionalScoreLeaseSchema } from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';
import { QuestUserScoreProjectionSchema } from 'src/quest-provisional-score/schemas/quest-user-score-projection.schema';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { applyAllMigrations } from './money-core.testing';

/**
 * #6418 Part 6a: the five quest provisional-score tables, DDL only.
 *
 * Every CHECK, unique key, NOT NULL, collation and default is pinned by the
 * answer (SQLSTATE, constraint name, or the stored rows). There is no port
 * in this Part. A refused insert leaves the row count unchanged, and the
 * accepted twin of that row is stored beside a decoy.
 *
 * `__v` is the only named exclusion. `createdAt` and `updatedAt` are
 * `created_at` and `updated_at`. Presence markers are extra columns: a
 * stored null and a missing field are two rows.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[quest provisional score schema] skipped: ${skipReason}`);
}

const TABLES = [
  'quest_conversion_score_events',
  'quest_conversion_score_states',
  'quest_provisional_score_jobs',
  'quest_provisional_score_leases',
  'quest_user_score_projections',
] as const;

type TableName = (typeof TABLES)[number];

const SCHEMAS: Record<TableName, Schema> = {
  quest_conversion_score_events: QuestConversionScoreEventSchema,
  quest_conversion_score_states: QuestConversionScoreStateSchema,
  quest_provisional_score_jobs: QuestProvisionalScoreJobSchema,
  quest_provisional_score_leases: QuestProvisionalScoreLeaseSchema,
  quest_user_score_projections: QuestUserScoreProjectionSchema,
};

/** Columns that are not a Mongoose path. They tell a stored null from a missing field. */
const MARKERS: Record<TableName, readonly string[]> = {
  quest_conversion_score_events: ['version'],
  quest_conversion_score_states: [
    'extra',
    'score_active_kind',
    'score_active_raw',
    'source_payload_hash_kind',
    'source_payload_hash_raw',
    'stored_absent_keys',
    'stored_null_keys',
    'version',
  ],
  quest_provisional_score_jobs: [
    'available_at_stored',
    'lease_expires_at_stored',
    'version',
  ],
  quest_provisional_score_leases: [
    'expires_at_stored',
    'last_completed_at_stored',
    'version',
  ],
  quest_user_score_projections: ['version'],
};

const RENAMES: Record<string, string> = {
  _id: 'id',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
};

/** `__v` is the Mongoose version key. It is not a column. */
function columnFor(path: string): string | null {
  if (path === '__v') return null;
  return RENAMES[path] ?? path;
}

function storedPaths(schema: Schema): string[] {
  const paths: string[] = [];
  schema.eachPath((name, type) => {
    const nested = (type as { schema?: Schema }).schema;
    if (type.instance === 'Embedded' && nested) {
      throw new Error(`unexpected sub-document ${name}`);
    }
    paths.push(name);
  });
  const versionKey = schema.get('versionKey');
  if (
    typeof versionKey === 'string' &&
    versionKey !== '' &&
    !paths.includes(versionKey)
  ) {
    paths.push(versionKey);
  }
  return paths;
}

function mappedColumns(table: TableName): string[] {
  const columns = new Set<string>(MARKERS[table]);
  for (const path of storedPaths(SCHEMAS[table])) {
    const column = columnFor(path);
    if (column !== null) columns.add(column);
  }
  return [...columns].sort();
}

type Row = Record<string, unknown>;

type Kind = 'text' | 'bool' | 'int' | 'bigint' | 'decimal' | 'time' | 'bigints';

const TIME_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

function isTimeColumn(name: string): boolean {
  return name.endsWith('_at') || name.endsWith('_until') || name === 'fx_as_of';
}

/** 24 lowercase hex. `n` fits in four hex digits. */
const hexId = (n: number): string =>
  `64186a00000000000000${n.toString(16).padStart(4, '0')}`;

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

function quote(name: string): string {
  if (!IDENTIFIER.test(name)) throw new Error(`not an identifier: ${name}`);
  return `"${name}"`;
}

interface CheckCase {
  name: string;
  table: TableName;
  decoy: Row;
  rejected: Row;
  accepted: Row;
  code: string;
  constraint?: string;
  /** Read back, in id order, after the decoy and the accepted twin. */
  stored: unknown[];
  mark: string;
}

interface NotNullCase {
  name: string;
  table: TableName;
  column: string;
  decoy: Row;
  rejected: Row;
  accepted: Row;
}

function eventRow(n: number, overrides: Row = {}): Row {
  return {
    id: hexId(n),
    event_key: `event-key-${n}`,
    quest_id: hexId(100 + n),
    conversion_id: hexId(200 + n),
    canonical_provider_identity: `identity-${n}`,
    user_id: hexId(300 + n),
    status: `status-${n}`,
    classification: `class-${n}`,
    reason: `reason-${n}`,
    frozen_score: '1.00',
    delta: '1.00',
    epoch: 1,
    fx_currency: 'THB',
    fx_rate_to_thb: '1.00',
    fx_source: `fx-${n}`,
    fx_as_of: '2026-01-01T00:00:00.000Z',
    source_payload_hash: `payload-${n}`,
    score_input_hash: `input-${n}`,
    score_conversion_at: '2026-01-01T00:00:00.000Z',
    observed_at: '2026-01-01T00:00:00.000Z',
    projection_version: 1,
    ...overrides,
  };
}

function stateRow(n: number, overrides: Row = {}): Row {
  return {
    id: hexId(n),
    quest_id: hexId(100 + n),
    conversion_id: hexId(200 + n),
    projection_version: 1,
    status: 'approved',
    ...overrides,
  };
}

function jobRow(n: number, overrides: Row = {}): Row {
  return {
    id: hexId(n),
    job_key: `job-key-${n}`,
    available_at_stored: false,
    lease_expires_at_stored: false,
    ...overrides,
  };
}

function leaseRow(n: number, overrides: Row = {}): Row {
  return {
    id: hexId(n),
    lease_key: `lease-key-${n}`,
    expires_at_stored: false,
    last_completed_at_stored: false,
    ...overrides,
  };
}

function projectionRow(n: number, overrides: Row = {}): Row {
  return {
    id: hexId(n),
    quest_id: hexId(100 + n),
    user_id: hexId(300 + n),
    projection_version: 1,
    conversion_points: '1.00',
    threshold_bonus_points: '2.00',
    referral_points: '3.00',
    social_points: '4.00',
    source_high_water: `src-${n}`,
    point_source_high_water: `pt-${n}`,
    ...overrides,
  };
}

const AT = '2026-06-01T00:00:00.000Z';
const LATER = '2026-06-02T00:00:00.000Z';

const CHECKS: CheckCase[] = [
  check(
    'quest_score_events_id_objectid',
    'quest_conversion_score_events',
    eventRow(1),
    eventRow(2, { id: '64186A000000000000000002' }),
    eventRow(3),
    'id',
  ),
  check(
    'quest_score_events_quest_id_objectid',
    'quest_conversion_score_events',
    eventRow(1),
    eventRow(2, { quest_id: '64186A000000000000000066' }),
    eventRow(3, { quest_id: hexId(4) }),
    'quest_id',
  ),
  check(
    'quest_score_events_conversion_id_objectid',
    'quest_conversion_score_events',
    eventRow(1),
    eventRow(2, { conversion_id: '64186A0000000000000000C8' }),
    eventRow(3),
    'conversion_id',
  ),
  check(
    'quest_score_events_user_id_objectid',
    'quest_conversion_score_events',
    eventRow(1),
    eventRow(2, { user_id: '64186A00000000000000012C' }),
    eventRow(3, { user_id: hexId(9) }),
    'user_id',
  ),
  check(
    'quest_score_events_frozen_score_min',
    'quest_conversion_score_events',
    eventRow(1),
    eventRow(2, { frozen_score: '-0.01' }),
    eventRow(3, { frozen_score: '0' }),
    'frozen_score',
    '23514',
  ),
  check(
    'exact_decimal_finite',
    'quest_conversion_score_events',
    eventRow(1),
    eventRow(2, { frozen_score: 'Infinity' }),
    eventRow(3, { frozen_score: '2.50' }),
    'frozen_score',
    '23514',
    'exact_decimal_finite',
  ),
  check(
    'quest_score_events_epoch_min',
    'quest_conversion_score_events',
    eventRow(1),
    eventRow(2, { epoch: -1 }),
    eventRow(3, { epoch: 0 }),
    'epoch',
  ),
  check(
    'quest_score_events_fx_rate_min',
    'quest_conversion_score_events',
    eventRow(1),
    eventRow(2, { fx_rate_to_thb: '-1' }),
    eventRow(3, { fx_rate_to_thb: '0' }),
    'fx_rate_to_thb',
  ),
  check(
    'quest_score_events_projection_version_min',
    'quest_conversion_score_events',
    eventRow(1),
    eventRow(2, { projection_version: 0 }),
    eventRow(3, { projection_version: 1 }),
    'projection_version',
  ),
  check(
    'quest_score_events_replay_generation_min',
    'quest_conversion_score_events',
    eventRow(1),
    eventRow(2, { replay_generation: 0 }),
    eventRow(3, { replay_generation: 1 }),
    'replay_generation',
  ),
  check(
    'quest_score_states_quest_id_objectid',
    'quest_conversion_score_states',
    stateRow(1),
    stateRow(2, { quest_id: '64186A000000000000000066' }),
    stateRow(3, { quest_id: hexId(7) }),
    'quest_id',
  ),
  check(
    'quest_score_states_projection_version_min',
    'quest_conversion_score_states',
    stateRow(1),
    stateRow(2, { projection_version: 0 }),
    stateRow(3, { projection_version: 1 }),
    'projection_version',
  ),
  check(
    'quest_score_states_frozen_score_min',
    'quest_conversion_score_states',
    stateRow(1),
    stateRow(2, { frozen_score: '-1' }),
    stateRow(3, { frozen_score: '0' }),
    'frozen_score',
  ),
  check(
    'quest_score_states_epoch_min',
    'quest_conversion_score_states',
    stateRow(1),
    stateRow(2, { epoch: -1 }),
    stateRow(3, { epoch: 0 }),
    'epoch',
  ),
  check(
    'quest_score_states_source_transition_version_min',
    'quest_conversion_score_states',
    stateRow(1),
    stateRow(2, { source_transition_version: 0 }),
    stateRow(3, { source_transition_version: 1 }),
    'source_transition_version',
  ),
  check(
    'quest_score_jobs_status',
    'quest_provisional_score_jobs',
    jobRow(1),
    jobRow(2, { status: 'nope' }),
    jobRow(3, { status: 'pending' }),
    'status',
  ),
  check(
    'quest_score_jobs_attempts_min',
    'quest_provisional_score_jobs',
    jobRow(1),
    jobRow(2, { attempts: -1 }),
    jobRow(3, { attempts: 0 }),
    'attempts',
  ),
  check(
    'quest_score_jobs_source_transition_version_min',
    'quest_provisional_score_jobs',
    jobRow(1),
    jobRow(2, { source_transition_version: 0 }),
    jobRow(3, { source_transition_version: 1 }),
    'source_transition_version',
  ),
  check(
    'quest_score_jobs_last_error_code_len',
    'quest_provisional_score_jobs',
    jobRow(1),
    jobRow(2, { last_error_code: 'e'.repeat(161) }),
    jobRow(3, { last_error_code: 'e'.repeat(160) }),
    'last_error_code',
  ),
  check(
    'quest_score_jobs_available_at_marker',
    'quest_provisional_score_jobs',
    jobRow(1),
    jobRow(2, { available_at: AT, available_at_stored: false }),
    jobRow(3, { available_at: LATER, available_at_stored: true }),
    'available_at_stored',
  ),
  check(
    'quest_score_jobs_lease_expires_at_marker',
    'quest_provisional_score_jobs',
    jobRow(1),
    jobRow(2, { lease_expires_at: AT, lease_expires_at_stored: false }),
    jobRow(3, { lease_expires_at: LATER, lease_expires_at_stored: true }),
    'lease_expires_at_stored',
  ),
  check(
    'quest_score_leases_expires_at_marker',
    'quest_provisional_score_leases',
    leaseRow(1),
    leaseRow(2, { expires_at: AT, expires_at_stored: false }),
    leaseRow(3, { expires_at: LATER, expires_at_stored: true }),
    'expires_at_stored',
  ),
  check(
    'quest_score_leases_last_completed_at_marker',
    'quest_provisional_score_leases',
    leaseRow(1),
    leaseRow(2, {
      last_completed_at: AT,
      last_completed_at_stored: false,
    }),
    leaseRow(3, {
      last_completed_at: LATER,
      last_completed_at_stored: true,
    }),
    'last_completed_at_stored',
  ),
  check(
    'quest_score_leases_backoff_attempts_min',
    'quest_provisional_score_leases',
    leaseRow(1),
    leaseRow(2, { backoff_attempts: -1 }),
    leaseRow(3, { backoff_attempts: 0 }),
    'backoff_attempts',
  ),
  check(
    'quest_score_leases_fenced_writes_min',
    'quest_provisional_score_leases',
    leaseRow(1),
    leaseRow(2, { fenced_writes: -1 }),
    leaseRow(3, { fenced_writes: 0 }),
    'fenced_writes',
  ),
  check(
    'quest_score_leases_last_error_code_len',
    'quest_provisional_score_leases',
    leaseRow(1),
    leaseRow(2, { last_error_code: 'e'.repeat(161) }),
    leaseRow(3, { last_error_code: 'ok' }),
    'last_error_code',
  ),
  check(
    'quest_score_leases_last_completed_id_objectid',
    'quest_provisional_score_leases',
    leaseRow(1),
    leaseRow(2, { last_completed_id: 'NOT-AN-OBJECT-ID-HEX' }),
    leaseRow(3, { last_completed_id: hexId(8) }),
    'last_completed_id',
  ),
  check(
    'quest_score_projections_score_min',
    'quest_user_score_projections',
    projectionRow(1),
    projectionRow(2, { score: '-1' }),
    projectionRow(3, { score: '0' }),
    'score',
  ),
  check(
    'quest_score_projections_conversion_points_min',
    'quest_user_score_projections',
    projectionRow(1),
    projectionRow(2, { conversion_points: '-1' }),
    projectionRow(3, { conversion_points: '0' }),
    'conversion_points',
  ),
  check(
    'quest_score_projections_merchant_bonus_points_min',
    'quest_user_score_projections',
    projectionRow(1),
    projectionRow(2, { merchant_bonus_points: '-1' }),
    projectionRow(3, { merchant_bonus_points: '0' }),
    'merchant_bonus_points',
  ),
  check(
    'quest_score_projections_user_id_objectid',
    'quest_user_score_projections',
    projectionRow(1),
    projectionRow(2, { user_id: '64186A00000000000000012E' }),
    projectionRow(3, { user_id: hexId(11) }),
    'user_id',
  ),
  check(
    'quest_score_projections_projection_version_min',
    'quest_user_score_projections',
    projectionRow(1),
    projectionRow(2, { projection_version: 0 }),
    projectionRow(3, { projection_version: 1 }),
    'projection_version',
  ),
  check(
    'quest_score_states_id_objectid',
    'quest_conversion_score_states',
    stateRow(1),
    stateRow(2, { id: '64186A000000000000000002' }),
    stateRow(3),
    'id',
  ),
  check(
    'quest_score_states_conversion_id_objectid',
    'quest_conversion_score_states',
    stateRow(1),
    stateRow(2, { conversion_id: '64186A0000000000000000C8' }),
    stateRow(3),
    'conversion_id',
  ),
  check(
    'quest_score_states_user_id_objectid',
    'quest_conversion_score_states',
    stateRow(1, { user_id: hexId(12) }),
    stateRow(2, { user_id: '64186A00000000000000000C' }),
    stateRow(3, { user_id: hexId(13) }),
    'user_id',
  ),
  check(
    'quest_score_states_fx_rate_min',
    'quest_conversion_score_states',
    stateRow(1),
    stateRow(2, { fx_rate_to_thb: '-1' }),
    stateRow(3, { fx_rate_to_thb: '0' }),
    'fx_rate_to_thb',
  ),
  check(
    'quest_score_jobs_id_objectid',
    'quest_provisional_score_jobs',
    jobRow(1),
    jobRow(2, { id: '64186A000000000000000002' }),
    jobRow(3),
    'id',
  ),
  check(
    'quest_score_jobs_quest_id_objectid',
    'quest_provisional_score_jobs',
    jobRow(1),
    jobRow(2, { quest_id: '64186A000000000000000066' }),
    jobRow(3, { quest_id: hexId(14) }),
    'quest_id',
  ),
  check(
    'quest_score_jobs_conversion_id_objectid',
    'quest_provisional_score_jobs',
    jobRow(1),
    jobRow(2, { conversion_id: 'NOT-HEX' }),
    jobRow(3, { conversion_id: hexId(16) }),
    'conversion_id',
  ),
  check(
    'quest_score_leases_id_objectid',
    'quest_provisional_score_leases',
    leaseRow(1),
    leaseRow(2, { id: '64186A000000000000000002' }),
    leaseRow(3),
    'id',
  ),
  check(
    'quest_score_leases_reconciliation_cursor_id_objectid',
    'quest_provisional_score_leases',
    leaseRow(1),
    leaseRow(2, { reconciliation_cursor_id: 'NOT-HEX' }),
    leaseRow(3, { reconciliation_cursor_id: hexId(17) }),
    'reconciliation_cursor_id',
  ),
  check(
    'quest_score_leases_reconciliation_high_water_id_objectid',
    'quest_provisional_score_leases',
    leaseRow(1),
    leaseRow(2, { reconciliation_high_water_id: 'NOT-HEX' }),
    leaseRow(3, { reconciliation_high_water_id: hexId(18) }),
    'reconciliation_high_water_id',
  ),
  check(
    'quest_score_projections_id_objectid',
    'quest_user_score_projections',
    projectionRow(1),
    projectionRow(2, { id: '64186A000000000000000002' }),
    projectionRow(3),
    'id',
  ),
  check(
    'quest_score_projections_quest_id_objectid',
    'quest_user_score_projections',
    projectionRow(1),
    projectionRow(2, { quest_id: '64186A000000000000000066' }),
    projectionRow(3, { quest_id: hexId(19) }),
    'quest_id',
  ),
  check(
    'quest_score_projections_threshold_bonus_points_min',
    'quest_user_score_projections',
    projectionRow(1),
    projectionRow(2, { threshold_bonus_points: '-1' }),
    projectionRow(3, { threshold_bonus_points: '0' }),
    'threshold_bonus_points',
  ),
  check(
    'quest_score_projections_referral_points_min',
    'quest_user_score_projections',
    projectionRow(1),
    projectionRow(2, { referral_points: '-1' }),
    projectionRow(3, { referral_points: '0' }),
    'referral_points',
  ),
  check(
    'quest_score_projections_social_points_min',
    'quest_user_score_projections',
    projectionRow(1),
    projectionRow(2, { social_points: '-1' }),
    projectionRow(3, { social_points: '0' }),
    'social_points',
  ),
];

function check(
  constraint: string,
  table: TableName,
  decoy: Row,
  rejected: Row,
  accepted: Row,
  mark: string,
  code = '23514',
  constraintName = constraint,
): CheckCase {
  return {
    name: constraint,
    table,
    decoy,
    rejected,
    accepted,
    code,
    constraint: constraintName,
    stored: [decoy[mark] ?? null, accepted[mark] ?? null],
    mark,
  };
}

const NOT_NULL: NotNullCase[] = [
  omit('quest_conversion_score_events', 'id', eventRow),
  omit('quest_conversion_score_events', 'event_key', eventRow),
  omit('quest_conversion_score_events', 'quest_id', eventRow),
  omit('quest_conversion_score_events', 'conversion_id', eventRow),
  omit(
    'quest_conversion_score_events',
    'canonical_provider_identity',
    eventRow,
  ),
  omit('quest_conversion_score_events', 'user_id', eventRow),
  omit('quest_conversion_score_events', 'status', eventRow),
  omit('quest_conversion_score_events', 'classification', eventRow),
  omit('quest_conversion_score_events', 'reason', eventRow),
  omit('quest_conversion_score_events', 'frozen_score', eventRow),
  omit('quest_conversion_score_events', 'delta', eventRow),
  omit('quest_conversion_score_events', 'epoch', eventRow),
  omit('quest_conversion_score_events', 'fx_currency', eventRow),
  omit('quest_conversion_score_events', 'fx_rate_to_thb', eventRow),
  omit('quest_conversion_score_events', 'fx_source', eventRow),
  omit('quest_conversion_score_events', 'fx_as_of', eventRow),
  omit('quest_conversion_score_events', 'source_payload_hash', eventRow),
  omit('quest_conversion_score_events', 'score_input_hash', eventRow),
  omit('quest_conversion_score_events', 'score_conversion_at', eventRow),
  omit('quest_conversion_score_events', 'observed_at', eventRow),
  omit('quest_conversion_score_events', 'projection_version', eventRow),
  omit('quest_conversion_score_states', 'id', stateRow),
  omit('quest_conversion_score_states', 'status', stateRow),
  omit('quest_provisional_score_jobs', 'id', jobRow),
  omit('quest_provisional_score_jobs', 'job_key', jobRow),
  omit('quest_provisional_score_jobs', 'available_at_stored', jobRow),
  omit('quest_provisional_score_jobs', 'lease_expires_at_stored', jobRow),
  omit('quest_provisional_score_leases', 'id', leaseRow),
  omit('quest_provisional_score_leases', 'expires_at_stored', leaseRow),
  omit('quest_provisional_score_leases', 'last_completed_at_stored', leaseRow),
  omit('quest_user_score_projections', 'id', projectionRow),
  omit('quest_user_score_projections', 'conversion_points', projectionRow),
  omit('quest_user_score_projections', 'threshold_bonus_points', projectionRow),
  omit('quest_user_score_projections', 'referral_points', projectionRow),
  omit('quest_user_score_projections', 'social_points', projectionRow),
  omit('quest_user_score_projections', 'source_high_water', projectionRow),
  omit(
    'quest_user_score_projections',
    'point_source_high_water',
    projectionRow,
  ),
];

function omit(
  table: TableName,
  column: string,
  factory: (n: number, overrides?: Row) => Row,
): NotNullCase {
  const rejected = factory(2);
  delete rejected[column];
  return {
    name: `${table}.${column}`,
    table,
    column,
    decoy: factory(1),
    rejected,
    accepted: factory(3),
  };
}

describe('quest provisional-score schema paths (#6418 Part 6a)', () => {
  it.each(TABLES)('%s maps every stored path to a column or __v', (table) => {
    const paths = storedPaths(SCHEMAS[table]).sort();
    expect(paths).toContain('__v');
    const excluded = paths.filter((path) => columnFor(path) === null);
    expect(excluded).toEqual(['__v']);
    const columns = paths
      .map((path) => columnFor(path))
      .filter((column): column is string => column !== null);
    expect(new Set(columns).size).toBe(columns.length);
  });

  it('counts 83 Mongoose props across the five schemas, plus timestamps and __v', () => {
    const props = TABLES.reduce((sum, table) => {
      const paths = storedPaths(SCHEMAS[table]);
      return (
        sum +
        paths.filter(
          (path) =>
            path !== '_id' &&
            path !== '__v' &&
            path !== 'createdAt' &&
            path !== 'updatedAt',
        ).length
      );
    }, 0);
    expect(props).toBe(83);
  });
});

describeLive(
  'quest provisional-score tables on PostgreSQL (#6418 Part 6a)',
  () => {
    jest.setTimeout(180_000);
    let server: TestPostgres;
    let schema: string;
    let pool: Pool;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('questscore');
      pool = server.newPool(2);
      await applyAllMigrations(pool, schema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    beforeEach(async () => {
      await pool.query(
        `TRUNCATE ${TABLES.map((table) => `${quote(schema)}.${quote(table)}`).join(', ')}`,
      );
    });

    function qualified(table: string): string {
      return `${quote(schema)}.${quote(table)}`;
    }

    async function insert(table: TableName, row: Row): Promise<void> {
      const names = Object.keys(row);
      const values = names.map((name, index) => placeholder(name, index));
      await pool.query(
        `INSERT INTO ${qualified(table)} (${names.map(quote).join(', ')})
       VALUES (${values.join(', ')})`,
        names.map((name) => row[name]),
      );
    }

    function placeholder(name: string, index: number): string {
      return isTimeColumn(name)
        ? `$${index + 1}::timestamptz`
        : `$${index + 1}`;
    }

    async function count(table: TableName): Promise<number> {
      const result = await pool.query(
        `SELECT count(*)::int AS n FROM ${qualified(table)}`,
      );
      return (result.rows[0] as { n: number }).n;
    }

    async function columnValues(
      table: TableName,
      column: string,
      kind: Kind,
    ): Promise<unknown[]> {
      const result = await pool.query(
        `SELECT ${selectExpr(column, kind)} AS value
         FROM ${qualified(table)}
        ORDER BY id`,
      );
      return (result.rows as Array<{ value: unknown }>).map((row) => row.value);
    }

    function selectExpr(column: string, kind: Kind): string {
      switch (kind) {
        case 'time':
          return `to_char(${quote(column)} AT TIME ZONE 'UTC', '${TIME_FORMAT}')`;
        case 'decimal':
        case 'bigint':
        case 'bigints':
          return `${quote(column)}::text`;
        case 'text':
        case 'bool':
        case 'int':
          return quote(column);
        default: {
          const unexpected: never = kind;
          throw new Error(`unexpected kind ${String(unexpected)}`);
        }
      }
    }

    async function refuseThenStore(spec: {
      table: TableName;
      decoy: Row;
      rejected: Row;
      accepted: Row;
      code: string;
      constraint?: string;
      mark: string;
      kind: Kind;
      stored: unknown[];
    }): Promise<void> {
      expect(await count(spec.table)).toBe(0);
      await insert(spec.table, spec.decoy);
      expect(await count(spec.table)).toBe(1);
      const error = await insert(spec.table, spec.rejected).then(
        () => undefined,
        (reason: unknown) => reason,
      );
      const expected: { code: string; constraint?: string } = {
        code: spec.code,
      };
      if (spec.constraint !== undefined) expected.constraint = spec.constraint;
      expect(error).toMatchObject(expected);
      expect(await count(spec.table)).toBe(1);
      expect(await columnValues(spec.table, spec.mark, spec.kind)).toEqual([
        spec.stored[0],
      ]);
      await insert(spec.table, spec.accepted);
      expect(await count(spec.table)).toBe(2);
      expect(await columnValues(spec.table, spec.mark, spec.kind)).toEqual(
        spec.stored,
      );
    }

    function kindOf(column: string): Kind {
      if (isTimeColumn(column)) return 'time';
      if (
        column.endsWith('_stored') ||
        column === 'score_active' ||
        column === 'source_authoritative'
      ) {
        return 'bool';
      }
      if (
        column === 'epoch' ||
        column === 'projection_version' ||
        column === 'replay_generation' ||
        column === 'attempts' ||
        column === 'source_transition_version' ||
        column === 'backoff_attempts' ||
        column === 'fenced_writes'
      ) {
        return 'int';
      }
      if (column === 'merchant_id') return 'bigint';
      if (column === 'active_merchant_ids') return 'bigints';
      if (
        column.endsWith('_score') ||
        column.endsWith('_points') ||
        column === 'delta' ||
        column === 'fx_rate_to_thb' ||
        column === 'score'
      ) {
        return 'decimal';
      }
      return 'text';
    }

    it.each(CHECKS)(
      'refuses $name and stores the accepted twin beside the decoy',
      async (spec) => {
        await refuseThenStore({
          ...spec,
          kind: kindOf(spec.mark),
          constraint: spec.constraint,
        });
      },
    );

    it.each(NOT_NULL)(
      'refuses a missing $name and stores the row that has it',
      async (spec) => {
        await refuseThenStore({
          table: spec.table,
          decoy: spec.decoy,
          rejected: spec.rejected,
          accepted: spec.accepted,
          code: '23502',
          mark: 'id',
          kind: 'text',
          stored: [spec.decoy.id, spec.accepted.id],
        });
      },
    );

    it('uniq_quest_conversion_score_event keeps a different case and a trailing space, and refuses the same key', async () => {
      const decoy = eventRow(1, { event_key: 'Event-Key' });
      await refuseThenStore({
        table: 'quest_conversion_score_events',
        decoy,
        rejected: eventRow(2, { event_key: 'Event-Key' }),
        accepted: eventRow(3, { event_key: 'event-key' }),
        code: '23505',
        constraint: 'uniq_quest_conversion_score_event',
        mark: 'event_key',
        kind: 'text',
        stored: ['Event-Key', 'event-key'],
      });
      await insert(
        'quest_conversion_score_events',
        eventRow(4, { event_key: 'event-key ' }),
      );
      await insert(
        'quest_conversion_score_events',
        eventRow(5, { event_key: 'event-key-longer' }),
      );
      expect(
        await columnValues(
          'quest_conversion_score_events',
          'event_key',
          'text',
        ),
      ).toEqual(['Event-Key', 'event-key', 'event-key ', 'event-key-longer']);
    });

    it('uniq_quest_conversion_score_state keeps another version and refuses the same key, nulls included', async () => {
      const quest = hexId(50);
      const conversion = hexId(60);
      const decoy = stateRow(1, {
        quest_id: quest,
        projection_version: 2,
        conversion_id: conversion,
      });
      await refuseThenStore({
        table: 'quest_conversion_score_states',
        decoy,
        rejected: stateRow(2, {
          quest_id: quest,
          projection_version: 2,
          conversion_id: conversion,
        }),
        accepted: stateRow(3, {
          quest_id: quest,
          projection_version: 3,
          conversion_id: conversion,
        }),
        code: '23505',
        constraint: 'uniq_quest_conversion_score_state',
        mark: 'projection_version',
        kind: 'int',
        stored: [2, 3],
      });
      await insert(
        'quest_conversion_score_states',
        stateRow(4, {
          quest_id: null,
          projection_version: null,
          conversion_id: null,
        }),
      );
      const secondNull = insert(
        'quest_conversion_score_states',
        stateRow(5, {
          quest_id: null,
          projection_version: null,
          conversion_id: null,
        }),
      );
      await expect(secondNull).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_quest_conversion_score_state',
      });
      expect(await count('quest_conversion_score_states')).toBe(3);
    });

    it('uniq_quest_provisional_score_job keeps another case and refuses the same job key', async () => {
      await refuseThenStore({
        table: 'quest_provisional_score_jobs',
        decoy: jobRow(1, { job_key: 'Job-Key' }),
        rejected: jobRow(2, { job_key: 'Job-Key' }),
        accepted: jobRow(3, { job_key: 'job-key' }),
        code: '23505',
        constraint: 'uniq_quest_provisional_score_job',
        mark: 'job_key',
        kind: 'text',
        stored: ['Job-Key', 'job-key'],
      });
    });

    it('uniq_quest_provisional_score_lease keeps another case and treats two missing keys as one', async () => {
      await refuseThenStore({
        table: 'quest_provisional_score_leases',
        decoy: leaseRow(1, { lease_key: 'Lease-Key' }),
        rejected: leaseRow(2, { lease_key: 'Lease-Key' }),
        accepted: leaseRow(3, { lease_key: 'lease-key' }),
        code: '23505',
        constraint: 'uniq_quest_provisional_score_lease',
        mark: 'lease_key',
        kind: 'text',
        stored: ['Lease-Key', 'lease-key'],
      });
      await insert(
        'quest_provisional_score_leases',
        leaseRow(4, { lease_key: null }),
      );
      await expect(
        insert(
          'quest_provisional_score_leases',
          leaseRow(5, { lease_key: null }),
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_quest_provisional_score_lease',
      });
      expect(await count('quest_provisional_score_leases')).toBe(3);
    });

    it('uniq_quest_user_score_projection keeps another user and another version', async () => {
      const quest = hexId(70);
      const user = hexId(80);
      await refuseThenStore({
        table: 'quest_user_score_projections',
        decoy: projectionRow(1, {
          quest_id: quest,
          projection_version: 2,
          user_id: user,
        }),
        rejected: projectionRow(2, {
          quest_id: quest,
          projection_version: 2,
          user_id: user,
        }),
        accepted: projectionRow(3, {
          quest_id: quest,
          projection_version: 2,
          user_id: hexId(81),
        }),
        code: '23505',
        constraint: 'uniq_quest_user_score_projection',
        mark: 'user_id',
        kind: 'text',
        stored: [user, hexId(81)],
      });
      await insert(
        'quest_user_score_projections',
        projectionRow(4, {
          quest_id: quest,
          projection_version: 9,
          user_id: user,
        }),
      );
      expect(
        await columnValues(
          'quest_user_score_projections',
          'projection_version',
          'int',
        ),
      ).toEqual([2, 2, 9]);
      expect(await count('quest_user_score_projections')).toBe(3);
    });

    it('stores a time, a stored null, and a missing availability as three jobs', async () => {
      await insert(
        'quest_provisional_score_jobs',
        jobRow(1, { available_at: AT, available_at_stored: true }),
      );
      await insert(
        'quest_provisional_score_jobs',
        jobRow(2, { available_at: null, available_at_stored: true }),
      );
      await insert(
        'quest_provisional_score_jobs',
        jobRow(3, { available_at: null, available_at_stored: false }),
      );
      const result = await pool.query(
        `SELECT available_at_stored AS stored,
              to_char(available_at AT TIME ZONE 'UTC', '${TIME_FORMAT}') AS at
         FROM ${qualified('quest_provisional_score_jobs')}
        ORDER BY id`,
      );
      expect(result.rows).toEqual([
        { stored: true, at: AT },
        { stored: true, at: null },
        { stored: false, at: null },
      ]);
    });

    it('stores a time, a stored null, and a missing lease expiry and cursor time', async () => {
      await insert(
        'quest_provisional_score_leases',
        leaseRow(1, {
          expires_at: AT,
          expires_at_stored: true,
          last_completed_at: LATER,
          last_completed_at_stored: true,
        }),
      );
      await insert(
        'quest_provisional_score_leases',
        leaseRow(2, {
          expires_at: null,
          expires_at_stored: true,
          last_completed_at: null,
          last_completed_at_stored: true,
        }),
      );
      await insert(
        'quest_provisional_score_leases',
        leaseRow(3, {
          expires_at: null,
          expires_at_stored: false,
          last_completed_at: null,
          last_completed_at_stored: false,
        }),
      );
      const result = await pool.query(
        `SELECT expires_at_stored,
              to_char(expires_at AT TIME ZONE 'UTC', '${TIME_FORMAT}') AS expires_at,
              last_completed_at_stored,
              to_char(last_completed_at AT TIME ZONE 'UTC', '${TIME_FORMAT}') AS last_completed_at
         FROM ${qualified('quest_provisional_score_leases')}
        ORDER BY id`,
      );
      expect(result.rows).toEqual([
        {
          expires_at_stored: true,
          expires_at: AT,
          last_completed_at_stored: true,
          last_completed_at: LATER,
        },
        {
          expires_at_stored: true,
          expires_at: null,
          last_completed_at_stored: true,
          last_completed_at: null,
        },
        {
          expires_at_stored: false,
          expires_at: null,
          last_completed_at_stored: false,
          last_completed_at: null,
        },
      ]);
    });

    it('reads every timestamptz through to_char, including a +07 offset', async () => {
      await insert(
        'quest_conversion_score_events',
        eventRow(1, {
          observed_at: '2026-11-15T19:30:00.000+07:00',
          fx_as_of: '2026-11-15T19:31:00.000+07:00',
          score_conversion_at: '2026-11-15T19:32:00.000+07:00',
        }),
      );
      await insert(
        'quest_provisional_score_jobs',
        jobRow(1, {
          observed_at: '2026-11-15T19:33:00.000+07:00',
          available_at: '2026-11-15T19:34:00.000+07:00',
          available_at_stored: true,
          lease_expires_at: '2026-11-15T19:35:00.000+07:00',
          lease_expires_at_stored: true,
          completed_at: '2026-11-15T19:36:00.000+07:00',
        }),
      );
      await insert(
        'quest_provisional_score_leases',
        leaseRow(1, {
          expires_at: '2026-11-15T19:37:00.000+07:00',
          expires_at_stored: true,
        }),
      );
      await insert(
        'quest_user_score_projections',
        projectionRow(1, { projected_at: '2026-11-15T19:38:00.000+07:00' }),
      );
      expect(
        await columnValues(
          'quest_conversion_score_events',
          'observed_at',
          'time',
        ),
      ).toEqual(['2026-11-15T12:30:00.000Z']);
      expect(
        await columnValues(
          'quest_provisional_score_jobs',
          'available_at',
          'time',
        ),
      ).toEqual(['2026-11-15T12:34:00.000Z']);
      expect(
        await columnValues(
          'quest_provisional_score_jobs',
          'lease_expires_at',
          'time',
        ),
      ).toEqual(['2026-11-15T12:35:00.000Z']);
      expect(
        await columnValues(
          'quest_provisional_score_jobs',
          'completed_at',
          'time',
        ),
      ).toEqual(['2026-11-15T12:36:00.000Z']);
      expect(
        await columnValues(
          'quest_provisional_score_leases',
          'expires_at',
          'time',
        ),
      ).toEqual(['2026-11-15T12:37:00.000Z']);
      expect(
        await columnValues(
          'quest_user_score_projections',
          'projected_at',
          'time',
        ),
      ).toEqual(['2026-11-15T12:38:00.000Z']);
    });

    it('stores an update of an immutable event field and an immutable job key', async () => {
      await insert('quest_conversion_score_events', eventRow(1));
      await insert('quest_provisional_score_jobs', jobRow(1));
      await pool.query(
        `UPDATE ${qualified('quest_conversion_score_events')}
          SET frozen_score = '99.00', event_key = 'event-key-rewritten'
        WHERE id = $1`,
        [hexId(1)],
      );
      await pool.query(
        `UPDATE ${qualified('quest_provisional_score_jobs')}
          SET job_key = 'job-key-rewritten', quest_id = $2
        WHERE id = $1`,
        [hexId(1), hexId(15)],
      );
      expect(
        await columnValues(
          'quest_conversion_score_events',
          'frozen_score',
          'decimal',
        ),
      ).toEqual(['99.00']);
      expect(
        await columnValues(
          'quest_conversion_score_events',
          'event_key',
          'text',
        ),
      ).toEqual(['event-key-rewritten']);
      expect(
        await columnValues('quest_provisional_score_jobs', 'job_key', 'text'),
      ).toEqual(['job-key-rewritten']);
      expect(
        await columnValues('quest_provisional_score_jobs', 'quest_id', 'text'),
      ).toEqual([hexId(15)]);
    });

    it('does not apply the Mongoose defaults for status, attempts, authority or the lease counter', async () => {
      await insert('quest_provisional_score_jobs', jobRow(1));
      await insert('quest_provisional_score_leases', leaseRow(1));
      expect(
        await columnValues('quest_provisional_score_jobs', 'status', 'text'),
      ).toEqual([null]);
      expect(
        await columnValues('quest_provisional_score_jobs', 'attempts', 'int'),
      ).toEqual([null]);
      expect(
        await columnValues(
          'quest_provisional_score_jobs',
          'source_authoritative',
          'bool',
        ),
      ).toEqual([null]);
      expect(
        await columnValues(
          'quest_provisional_score_leases',
          'backoff_attempts',
          'int',
        ),
      ).toEqual([null]);
    });

    it('stores an empty merchant list when active_merchant_ids is omitted', async () => {
      const row = projectionRow(1);
      expect(row).not.toHaveProperty('active_merchant_ids');
      await insert('quest_user_score_projections', row);
      expect(
        await columnValues(
          'quest_user_score_projections',
          'active_merchant_ids',
          'bigints',
        ),
      ).toEqual(['{}']);
    });

    it('stores the board string score 850 as a number and refuses a non-numeric score', async () => {
      await insert(
        'quest_user_score_projections',
        projectionRow(1, { score: '850' }),
      );
      expect(await count('quest_user_score_projections')).toBe(1);
      expect(
        await columnValues('quest_user_score_projections', 'score', 'decimal'),
      ).toEqual(['850']);
      const before = await count('quest_user_score_projections');
      const error = await insert(
        'quest_user_score_projections',
        projectionRow(2, { score: '850x' }),
      ).then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(error).toMatchObject({ code: '22P02' });
      expect(await count('quest_user_score_projections')).toBe(before);
    });

    it('refuses a fractional epoch', async () => {
      await insert('quest_conversion_score_events', eventRow(1));
      const error = await insert(
        'quest_conversion_score_events',
        eventRow(2, { epoch: '1.5' }),
      ).then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(error).toMatchObject({ code: '22P02' });
      expect(await count('quest_conversion_score_events')).toBe(1);
    });

    it('reads every column of an event back with a value no neighbour holds', async () => {
      const row: Row = {
        id: hexId(1),
        event_key: 'event-key-full',
        quest_id: hexId(2),
        conversion_id: hexId(3),
        canonical_provider_identity: 'identity-full',
        user_id: hexId(4),
        status: 'tracked-full',
        classification: 'class-full',
        reason: 'reason-full',
        frozen_score: '11.10',
        delta: '-3.30',
        epoch: 4,
        fx_currency: 'USD',
        fx_rate_to_thb: '33.250',
        fx_source: 'fx-full',
        fx_as_of: '2026-01-02T03:04:05.006Z',
        source_payload_hash: 'payload-full',
        score_input_hash: 'input-full',
        score_conversion_at: '2026-02-03T04:05:06.007Z',
        observed_at: '2026-03-04T05:06:07.008Z',
        projection_version: 5,
        event_kind: 'kind-full',
        replay_generation: 6,
        created_at: '2026-04-05T06:07:08.009Z',
        updated_at: '2026-05-06T07:08:09.010Z',
      };
      await insert('quest_conversion_score_events', row);
      await expectColumn(row, 'quest_conversion_score_events');
      const sparse = eventRow(20);
      await insert('quest_conversion_score_events', sparse);
      expect(
        await columnValues(
          'quest_conversion_score_events',
          'event_kind',
          'text',
        ),
      ).toEqual(['kind-full', null]);
      expect(
        await columnValues(
          'quest_conversion_score_events',
          'replay_generation',
          'int',
        ),
      ).toEqual([6, null]);
      expect(
        await columnValues(
          'quest_conversion_score_events',
          'created_at',
          'time',
        ),
      ).toEqual(['2026-04-05T06:07:08.009Z', null]);
    });

    it('reads every column of a state, a job, a lease and a projection', async () => {
      const state: Row = {
        id: hexId(1),
        quest_id: hexId(2),
        conversion_id: hexId(3),
        canonical_provider_identity: 'state-identity',
        user_id: hexId(4),
        projection_version: 6,
        status: 'state-status',
        classification: 'state-class',
        reason: 'state-reason',
        score_active: true,
        frozen_score: '7.70',
        fx_currency: 'EUR',
        fx_rate_to_thb: '38.125',
        fx_source: 'state-fx',
        fx_as_of: '2026-06-07T08:09:10.011Z',
        epoch: 8,
        merchant_id: '4242',
        source_payload_hash: 'state-payload',
        score_input_hash: 'state-input',
        score_conversion_at: '2026-07-08T09:10:11.012Z',
        last_observed_at: '2026-08-09T10:11:12.013Z',
        source_transition_version: 9,
        created_at: '2026-09-10T11:12:13.014Z',
        updated_at: '2026-10-11T12:13:14.015Z',
      };
      const job: Row = {
        id: hexId(1),
        job_key: 'job-key-full',
        quest_id: hexId(2),
        conversion_id: hexId(3),
        source_payload_hash: 'job-payload',
        observed_at: '2026-01-02T03:04:05.016Z',
        source_authoritative: true,
        source_transition_version: 3,
        status: 'leased',
        attempts: 4,
        lease_token: 'token-full',
        lease_expires_at: '2026-02-03T04:05:06.017Z',
        lease_expires_at_stored: true,
        available_at: '2026-03-04T05:06:07.018Z',
        available_at_stored: true,
        completed_at: '2026-04-05T06:07:08.019Z',
        last_error_code: 'err-full',
        created_at: '2026-05-06T07:08:09.020Z',
        updated_at: '2026-06-07T08:09:10.021Z',
      };
      const lease: Row = {
        id: hexId(1),
        lease_key: 'lease-key-full',
        owner_token: 'owner-full',
        expires_at: '2026-01-02T03:04:05.022Z',
        expires_at_stored: true,
        last_completed_at: '2026-02-03T04:05:06.023Z',
        last_completed_at_stored: true,
        point_scan_completed_at: '2026-03-04T05:06:07.024Z',
        last_completed_id: hexId(5),
        reconciliation_cursor_id: hexId(6),
        reconciliation_high_water_id: hexId(7),
        last_reconciliation_at: '2026-04-05T06:07:08.025Z',
        backoff_until: '2026-05-06T07:08:09.026Z',
        backoff_attempts: 2,
        last_error_code: 'lease-err',
        fenced_writes: 3,
        created_at: '2026-06-07T08:09:10.027Z',
        updated_at: '2026-07-08T09:10:11.028Z',
      };
      const projection: Row = {
        id: hexId(1),
        quest_id: hexId(2),
        user_id: hexId(3),
        projection_version: 4,
        conversion_points: '10.10',
        merchant_bonus_points: '1.20',
        threshold_bonus_points: '2.30',
        referral_points: '3.40',
        social_points: '4.50',
        score: '21.50',
        active_merchant_ids: [77, 88],
        source_high_water: 'high-full',
        point_source_high_water: 'point-full',
        projected_at: '2026-08-09T10:11:12.029Z',
        created_at: '2026-09-10T11:12:13.030Z',
        updated_at: '2026-10-11T12:13:14.031Z',
      };
      await insert('quest_conversion_score_states', state);
      await insert('quest_provisional_score_jobs', job);
      await insert('quest_provisional_score_leases', lease);
      await insert('quest_user_score_projections', projection);
      await expectColumn(state, 'quest_conversion_score_states');
      await expectColumn(job, 'quest_provisional_score_jobs');
      await expectColumn(lease, 'quest_provisional_score_leases');
      await expectColumn(
        { ...projection, active_merchant_ids: '{77,88}' },
        'quest_user_score_projections',
      );
    });

    async function expectColumn(row: Row, table: TableName): Promise<void> {
      for (const [column, value] of Object.entries(row)) {
        const kind =
          column === 'active_merchant_ids' ? 'bigints' : kindOf(column);
        const read = await columnValues(table, column, kind);
        const expected =
          kind === 'decimal'
            ? String(value)
            : kind === 'bigint'
              ? String(value)
              : value;
        expect(read).toEqual([expected]);
      }
    }

    it('builds the nine MongoDB indexes and no others on these tables', async () => {
      const result = await pool.query(
        `SELECT t.relname AS table,
              i.relname AS name,
              ix.indisunique AS unique,
              ix.indnullsnotdistinct AS nulls_not_distinct,
              pg_get_expr(ix.indpred, ix.indrelid) AS predicate,
              (
                SELECT json_agg(
                         json_build_object(
                           'column', a.attname,
                           'desc', (ix.indoption[u.ord - 1] & 1) <> 0
                         )
                         ORDER BY u.ord
                       )
                  FROM unnest(ix.indkey) WITH ORDINALITY AS u(attnum, ord)
                  JOIN pg_attribute a
                    ON a.attrelid = t.oid AND a.attnum = u.attnum
              ) AS columns
         FROM pg_index ix
         JOIN pg_class i ON i.oid = ix.indexrelid
         JOIN pg_class t ON t.oid = ix.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1
          AND t.relname = ANY($2::text[])
          AND NOT ix.indisprimary
        ORDER BY i.relname`,
        [schema, TABLES],
      );
      expect(result.rows).toEqual([
        indexRow(
          'quest_provisional_score_jobs',
          'quest_provisional_score_job_dispatch',
          false,
          ['status', 'available_at', 'lease_expires_at', 'created_at'],
        ),
        indexRow(
          'quest_conversion_score_events',
          'quest_score_event_user_timeline',
          false,
          ['quest_id', 'projection_version', 'user_id', 'observed_at'],
        ),
        indexRow(
          'quest_conversion_score_states',
          'quest_score_state_active_user',
          false,
          ['quest_id', 'projection_version', 'user_id', 'score_active'],
        ),
        indexRow(
          'quest_user_score_projections',
          'quest_user_score_rank',
          false,
          ['quest_id', 'projection_version', 'score', 'user_id'],
          [false, false, true, false],
        ),
        indexRow(
          'quest_conversion_score_events',
          'uniq_quest_conversion_score_event',
          true,
          ['event_key'],
        ),
        indexRow(
          'quest_conversion_score_states',
          'uniq_quest_conversion_score_state',
          true,
          ['quest_id', 'projection_version', 'conversion_id'],
        ),
        indexRow(
          'quest_provisional_score_jobs',
          'uniq_quest_provisional_score_job',
          true,
          ['job_key'],
        ),
        indexRow(
          'quest_provisional_score_leases',
          'uniq_quest_provisional_score_lease',
          true,
          ['lease_key'],
        ),
        indexRow(
          'quest_user_score_projections',
          'uniq_quest_user_score_projection',
          true,
          ['quest_id', 'projection_version', 'user_id'],
        ),
      ]);
    });

    it('collates every text column C, not the type default', async () => {
      const result = await pool.query(
        `SELECT t.relname AS table, a.attname AS column,
              CASE WHEN a.attcollation <> ty.typcollation THEN co.collname END
                AS collation
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_type ty ON ty.oid = a.atttypid
         LEFT JOIN pg_collation co ON co.oid = a.attcollation
        WHERE n.nspname = $1
          AND t.relname = ANY($2::text[])
          AND a.attnum > 0
          AND NOT a.attisdropped
          AND ty.typname = 'text'
        ORDER BY t.relname, a.attname`,
        [schema, TABLES],
      );
      expect(result.rows.length).toBeGreaterThan(0);
      expect(
        (result.rows as Array<{ collation: string | null }>).every(
          (row) => row.collation === 'C',
        ),
      ).toBe(true);
    });

    it('has a column for every mapped path, and only the presence markers besides', async () => {
      const result = await pool.query(
        `SELECT table_name, column_name
         FROM information_schema.columns
        WHERE table_schema = $1
          AND table_name = ANY($2::text[])
        ORDER BY table_name, column_name`,
        [schema, TABLES],
      );
      const actual = new Map<string, string[]>();
      for (const row of result.rows as Array<{
        table_name: string;
        column_name: string;
      }>) {
        const list = actual.get(row.table_name) ?? [];
        list.push(row.column_name);
        actual.set(row.table_name, list);
      }
      for (const table of TABLES) {
        expect(actual.get(table)).toEqual(mappedColumns(table));
      }
    });
  },
);

function indexRow(
  table: string,
  name: string,
  unique: boolean,
  columns: string[],
  desc: boolean[] = columns.map(() => false),
): Record<string, unknown> {
  return {
    table,
    name,
    unique,
    nulls_not_distinct: unique,
    predicate: null,
    columns: columns.map((column, index) => ({
      column,
      desc: desc[index],
    })),
  };
}
