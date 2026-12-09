import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import {
  describeQueuePortContract,
  type QueueCollection,
} from './quest-provisional-score.queue.port.contract';
import {
  decodeQueueConversionRow,
  decodeScoreJobRow,
  decodeScoreLeaseRow,
  PostgresQuestProvisionalScoreQueueAdapter,
} from './quest-provisional-score.queue.postgres.adapter';
import {
  pgUtcSelect,
  requireObjectIdHex,
} from './quest-provisional-score.postgres.helpers';

/**
 * `QuestProvisionalScoreQueuePort` on PostgreSQL 19 (`0018`, `0030`, `0006`,
 * `0043`, `0055`, `0056`), running the shared contract plus `America/New_York`
 * TimeZone UTC verification and broken-view checks.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[quest-provisional-score queue postgres spec] skipped: ${skipReason}`,
  );
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;
let sentinelSeq = 1;
const seedOrder: Record<QueueCollection, string[]> = {
  quests: [],
  conversions: [],
  jobs: [],
  leases: [],
  states: [],
};

function sortBySeedOrder(rows: Row[], order: readonly string[]): Row[] {
  if (order.length === 0) return rows;
  const index = new Map<string, number>();
  order.forEach((hex, idx) => {
    if (!index.has(hex)) index.set(hex, idx);
  });
  return [...rows].sort((a, b) => {
    const aHex = requireObjectIdHex(a._id);
    const bHex = requireObjectIdHex(b._id);
    const aIdx = index.get(aHex) ?? Number.MAX_SAFE_INTEGER;
    const bIdx = index.get(bHex) ?? Number.MAX_SAFE_INTEGER;
    if (aIdx !== bIdx) return aIdx - bIdx;
    return aHex.localeCompare(bHex);
  });
}

function isoOrNull(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) return v.toISOString();
  return new Date(String(v)).toISOString();
}

const CONVERSION_ABSENT_DEFAULTS = [
  'offer_id',
  'offer_name',
  'merchant_id',
  'datetime_conversion',
  'currency',
  'sale_amount',
  'payout',
] as const;

async function seedQueueCollection(
  db: PgQueryExecutor,
  schema: string,
  collection: QueueCollection,
  rows: Row[],
): Promise<void> {
  for (const row of rows) {
    seedOrder[collection].push(requireObjectIdHex(row._id));
    switch (collection) {
      case 'quests': {
        const quests = pgTable('quests', schema);
        const scoring =
          row.provisional_scoring && typeof row.provisional_scoring === 'object'
            ? (row.provisional_scoring as Row)
            : null;
        const windowEndIsNull =
          scoring !== null &&
          Object.prototype.hasOwnProperty.call(
            scoring,
            'window_end_exclusive_at',
          ) &&
          scoring.window_end_exclusive_at === null
            ? true
            : null;
        await db.execute(pgSql`
          INSERT INTO ${quests} (
            id,
            title,
            provisional_scoring_policy,
            provisional_scoring_state,
            provisional_scoring_projection_version,
            provisional_scoring_window_start_at,
            provisional_scoring_window_end_exclusive_at,
            provisional_scoring_window_end_exclusive_at_is_null,
            provisional_scoring_arrival_grace_end_at,
            provisional_scoring_frozen_at,
            provisional_scoring_economics_epoch
          ) VALUES (
            ${requireObjectIdHex(row._id)},
            ${typeof row.title === 'string' ? row.title : null},
            ${typeof scoring?.policy === 'string' ? scoring.policy : null},
            ${typeof scoring?.state === 'string' ? scoring.state : null},
            ${typeof scoring?.projection_version === 'number' ? scoring.projection_version : null}::int,
            ${isoOrNull(scoring?.window_start_at)}::timestamptz,
            ${isoOrNull(scoring?.window_end_exclusive_at)}::timestamptz,
            ${windowEndIsNull},
            ${isoOrNull(scoring?.arrival_grace_end_at)}::timestamptz,
            ${isoOrNull(scoring?.frozen_at)}::timestamptz,
            ${typeof scoring?.economics_epoch === 'number' ? scoring.economics_epoch : null}::int
          )
        `);
        break;
      }
      case 'conversions': {
        const conversions = pgTable('conversions', schema);
        const seq = sentinelSeq++;
        const absentKeys: string[] = [];
        const nullKeys: string[] = [];
        for (const k of CONVERSION_ABSENT_DEFAULTS) {
          if (!Object.prototype.hasOwnProperty.call(row, k)) {
            absentKeys.push(k);
          }
        }
        if (!Object.prototype.hasOwnProperty.call(row, 'updatedAt')) {
          absentKeys.push('updatedAt');
        } else if (row.updatedAt === null) {
          nullKeys.push('updatedAt');
        }
        if (!Object.prototype.hasOwnProperty.call(row, 'createdAt')) {
          absentKeys.push('createdAt');
        } else if (row.createdAt === null) {
          nullKeys.push('createdAt');
        }
        if (!Object.prototype.hasOwnProperty.call(row, 'conversion_status')) {
          absentKeys.push('conversion_status');
          absentKeys.push('conversion_status_absent');
        }
        const hasConvStatus = Object.prototype.hasOwnProperty.call(
          row,
          'conversion_status',
        );
        if (!hasConvStatus) {
          absentKeys.splice(
            0,
            absentKeys.length,
            ...absentKeys.filter((k) => k !== 'conversion_status_absent'),
          );
        }

        const hasConvId = Object.prototype.hasOwnProperty.call(
          row,
          'conversion_id',
        );
        let convIdNum: number;
        let convIdKind: string | null = null;
        if (!hasConvId) {
          convIdNum = -seq;
          convIdKind = 'absent';
          absentKeys.push('conversion_id');
        } else if (row.conversion_id === null) {
          convIdNum = -seq;
          convIdKind = 'null';
          nullKeys.push('conversion_id');
        } else {
          convIdNum = Number(row.conversion_id);
          convIdKind = 'number';
        }

        if (
          Object.prototype.hasOwnProperty.call(row, 'source') &&
          row.source === null
        ) {
          nullKeys.push('source');
        }
        if (
          Object.prototype.hasOwnProperty.call(row, 'user_id') &&
          row.user_id === null
        ) {
          nullKeys.push('user_id');
        }

        const userIsHex =
          row.user_id instanceof Types.ObjectId ||
          (typeof row.user_id === 'string' &&
            /^[0-9a-f]{24}$/i.test(row.user_id));

        await db.execute(pgSql`
          INSERT INTO ${conversions} (
            id,
            conversion_id,
            conversion_id_kind,
            provider_conversion_id,
            provider_account,
            offer_id,
            offer_name,
            merchant_id,
            source,
            user_id,
            user_id_kind,
            conversion_status,
            datetime_conversion,
            currency,
            sale_amount,
            payout,
            updated_at,
            created_at,
            stored_null_keys,
            stored_absent_keys
          ) VALUES (
            ${requireObjectIdHex(row._id)},
            ${String(convIdNum)}::bigint,
            ${convIdKind},
            ${typeof row.provider_conversion_id === 'string' ? row.provider_conversion_id : null},
            ${typeof row.provider_account === 'string' ? row.provider_account : null},
            ${row.offer_id !== undefined ? String(row.offer_id) : '1'}::bigint,
            ${typeof row.offer_name === 'string' ? row.offer_name : 'Seed'},
            ${row.merchant_id !== undefined ? String(row.merchant_id) : '1'}::bigint,
            ${typeof row.source === 'string' ? row.source : null},
            ${userIsHex ? requireObjectIdHex(row.user_id) : typeof row.user_id === 'string' ? row.user_id : null},
            ${userIsHex ? 'objectid' : row.user_id !== undefined && row.user_id !== null ? 'string' : null},
            ${typeof row.conversion_status === 'string' ? row.conversion_status : 'pending'},
            ${isoOrNull(row.datetime_conversion ?? '2026-11-15T05:00:00.000Z')}::timestamptz,
            ${typeof row.currency === 'string' ? row.currency : 'THB'},
            ${row.sale_amount !== undefined ? String(row.sale_amount) : '0'}::numeric,
            ${row.payout !== undefined ? String(row.payout) : '0'}::numeric,
            ${isoOrNull(row.updatedAt)}::timestamptz,
            ${isoOrNull(row.createdAt)}::timestamptz,
            ${nullKeys.length > 0 ? nullKeys : null}::text[],
            ${absentKeys.length > 0 ? absentKeys : null}::text[]
          )
        `);
        break;
      }
      case 'states': {
        const states = pgTable('quest_conversion_score_states', schema);
        await db.execute(pgSql`
          INSERT INTO ${states} (
            id,
            quest_id,
            conversion_id,
            user_id,
            projection_version,
            score_active,
            status
          ) VALUES (
            ${requireObjectIdHex(row._id)},
            ${row.quest_id ? requireObjectIdHex(row.quest_id) : null},
            ${row.conversion_id ? requireObjectIdHex(row.conversion_id) : null},
            ${row.user_id ? requireObjectIdHex(row.user_id) : null},
            ${typeof row.projection_version === 'number' ? row.projection_version : null}::int,
            ${typeof row.score_active === 'boolean' ? row.score_active : null},
            ${typeof row.status === 'string' ? row.status : 'approved'}
          )
        `);
        break;
      }
      case 'jobs': {
        const jobs = pgTable('quest_provisional_score_jobs', schema);
        const hasAvail = Object.prototype.hasOwnProperty.call(
          row,
          'available_at',
        );
        const hasLeaseExp = Object.prototype.hasOwnProperty.call(
          row,
          'lease_expires_at',
        );
        await db.execute(pgSql`
          INSERT INTO ${jobs} (
            id,
            job_key,
            quest_id,
            conversion_id,
            source_payload_hash,
            observed_at,
            source_authoritative,
            source_transition_version,
            status,
            attempts,
            lease_token,
            lease_expires_at,
            lease_expires_at_stored,
            available_at,
            available_at_stored,
            completed_at,
            last_error_code,
            created_at,
            updated_at,
            version
          ) VALUES (
            ${requireObjectIdHex(row._id)},
            ${String(row.job_key)},
            ${row.quest_id ? requireObjectIdHex(row.quest_id) : null},
            ${row.conversion_id ? requireObjectIdHex(row.conversion_id) : null},
            ${typeof row.source_payload_hash === 'string' ? row.source_payload_hash : null},
            ${isoOrNull(row.observed_at)}::timestamptz,
            ${typeof row.source_authoritative === 'boolean' ? row.source_authoritative : null},
            ${typeof row.source_transition_version === 'number' ? row.source_transition_version : null}::int,
            ${typeof row.status === 'string' ? row.status : null},
            ${typeof row.attempts === 'number' ? row.attempts : null}::int,
            ${typeof row.lease_token === 'string' ? row.lease_token : null},
            ${isoOrNull(row.lease_expires_at)}::timestamptz,
            ${hasLeaseExp},
            ${isoOrNull(row.available_at)}::timestamptz,
            ${hasAvail},
            ${isoOrNull(row.completed_at)}::timestamptz,
            ${typeof row.last_error_code === 'string' ? row.last_error_code : null},
            ${isoOrNull(row.createdAt)}::timestamptz,
            ${isoOrNull(row.updatedAt)}::timestamptz,
            ${typeof row.__v === 'number' ? row.__v : null}::int
          )
        `);
        break;
      }
      case 'leases': {
        const leases = pgTable('quest_provisional_score_leases', schema);
        const hasExp = Object.prototype.hasOwnProperty.call(row, 'expires_at');
        const hasLastComp = Object.prototype.hasOwnProperty.call(
          row,
          'last_completed_at',
        );
        await db.execute(pgSql`
          INSERT INTO ${leases} (
            id,
            lease_key,
            owner_token,
            expires_at,
            expires_at_stored,
            last_completed_at,
            last_completed_at_stored,
            last_completed_id,
            backoff_attempts,
            last_error_code,
            created_at,
            updated_at,
            version
          ) VALUES (
            ${requireObjectIdHex(row._id)},
            ${typeof row.lease_key === 'string' ? row.lease_key : null},
            ${typeof row.owner_token === 'string' ? row.owner_token : null},
            ${isoOrNull(row.expires_at)}::timestamptz,
            ${hasExp},
            ${isoOrNull(row.last_completed_at)}::timestamptz,
            ${hasLastComp},
            ${row.last_completed_id ? requireObjectIdHex(row.last_completed_id) : null},
            ${typeof row.backoff_attempts === 'number' ? row.backoff_attempts : null}::int,
            ${typeof row.last_error_code === 'string' ? row.last_error_code : null},
            ${isoOrNull(row.createdAt)}::timestamptz,
            ${isoOrNull(row.updatedAt)}::timestamptz,
            ${typeof row.__v === 'number' ? row.__v : null}::int
          )
        `);
        break;
      }
    }
  }
}

async function readQueueCollection(
  db: PgQueryExecutor,
  schema: string,
  collection: QueueCollection,
): Promise<Row[]> {
  if (collection === 'jobs') {
    const jobs = pgTable('quest_provisional_score_jobs', schema);
    const rows = await db.query<Parameters<typeof decodeScoreJobRow>[0]>(pgSql`
      SELECT
        id,
        job_key,
        quest_id,
        conversion_id,
        source_payload_hash,
        ${pgUtcSelect('observed_at', 'observed_at')},
        source_authoritative,
        source_transition_version,
        status,
        attempts,
        lease_token,
        ${pgUtcSelect('lease_expires_at', 'lease_expires_at')},
        lease_expires_at_stored,
        ${pgUtcSelect('available_at', 'available_at')},
        available_at_stored,
        ${pgUtcSelect('completed_at', 'completed_at')},
        last_error_code,
        ${pgUtcSelect('created_at', 'created_at')},
        ${pgUtcSelect('updated_at', 'updated_at')},
        version
      FROM ${jobs}
      ORDER BY id COLLATE "C" ASC
    `);
    return sortBySeedOrder(
      rows.map((row) => decodeScoreJobRow(row) as unknown as Row),
      seedOrder.jobs,
    );
  }
  if (collection === 'leases') {
    const leases = pgTable('quest_provisional_score_leases', schema);
    const rows = await db.query<
      Parameters<typeof decodeScoreLeaseRow>[0]
    >(pgSql`
      SELECT
        id,
        lease_key,
        owner_token,
        ${pgUtcSelect('expires_at', 'expires_at')},
        expires_at_stored,
        ${pgUtcSelect('last_completed_at', 'last_completed_at')},
        last_completed_at_stored,
        ${pgUtcSelect('point_scan_completed_at', 'point_scan_completed_at')},
        last_completed_id,
        reconciliation_cursor_id,
        reconciliation_high_water_id,
        ${pgUtcSelect('last_reconciliation_at', 'last_reconciliation_at')},
        ${pgUtcSelect('backoff_until', 'backoff_until')},
        backoff_attempts,
        last_error_code,
        fenced_writes,
        ${pgUtcSelect('created_at', 'created_at')},
        ${pgUtcSelect('updated_at', 'updated_at')},
        version
      FROM ${leases}
      ORDER BY id COLLATE "C" ASC
    `);
    return sortBySeedOrder(
      rows.map(
        (row) => decodeScoreLeaseRow(row, { hydrate: false }) as unknown as Row,
      ),
      seedOrder.leases,
    );
  }
  if (collection === 'conversions') {
    const conversions = pgTable('conversions', schema);
    const rows = await db.query<
      Parameters<typeof decodeQueueConversionRow>[0]
    >(pgSql`
      SELECT
        id,
        conversion_id,
        conversion_id_kind,
        conversion_id_raw,
        provider_conversion_id,
        provider_account,
        offer_id,
        offer_name,
        merchant_id,
        source,
        user_id,
        user_id_kind,
        user_id_raw,
        conversion_status,
        conversion_status_raw,
        ${pgUtcSelect('datetime_conversion', 'datetime_conversion')},
        currency,
        sale_amount,
        payout,
        ${pgUtcSelect('updated_at', 'updated_at')},
        ${pgUtcSelect('created_at', 'created_at')},
        stored_null_keys,
        stored_absent_keys,
        extra
      FROM ${conversions}
      ORDER BY id COLLATE "C" ASC
    `);
    return sortBySeedOrder(
      rows.map((row) => decodeQueueConversionRow(row) as Row),
      seedOrder.conversions,
    );
  }
  return [];
}

async function createBrokenQueueViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  for (const table of [
    'quest_conversion_score_states',
    'conversions',
    'quests',
    'quest_provisional_score_jobs',
    'quest_provisional_score_leases',
  ]) {
    await pool.query(`
      DROP TABLE IF EXISTS "${brokenSchema}"."${table}" CASCADE;
      CREATE VIEW "${brokenSchema}"."${table}" AS
      SELECT *
      FROM (SELECT * FROM "${schema}"."${table}" LIMIT 0) AS _empty
      RIGHT JOIN (VALUES (1)) AS _v(n) ON TRUE
      WHERE (_v.n / (_v.n - 1)) = 1;
    `);
  }
}

describePostgres(
  'PostgresQuestProvisionalScoreQueueAdapter on PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let db: PgQueryExecutor;
    let schema: string;
    let brokenSchema: string;
    let adapter: PostgresQuestProvisionalScoreQueueAdapter;
    let brokenAdapter: PostgresQuestProvisionalScoreQueueAdapter;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(10);
      db = toPgExecutor(pool);
      schema = await server.createSchema('qpsqueue');
      brokenSchema = await server.createSchema('qpsqueuebroken');
      await applyAllMigrations(pool, schema);
      // Mongoose `ConversionSchema` declares `conversion_id` as `index: true`,
      // not `unique: true`; legacy multi-source rows in the contract share a
      // numeric `conversion_id` (e.g. Involve vs accesstrade vs null source).
      await pool.query(`DROP INDEX IF EXISTS "${schema}".conversion_id_1`);
      await createBrokenQueueViews(pool, schema, brokenSchema);

      adapter = new PostgresQuestProvisionalScoreQueueAdapter(pool, { schema });
      brokenAdapter = new PostgresQuestProvisionalScoreQueueAdapter(pool, {
        schema: brokenSchema,
      });
    });

    afterAll(async () => {
      await pool?.end();
      await server?.stop();
    });

    async function resetAll(): Promise<void> {
      seedOrder.quests = [];
      seedOrder.conversions = [];
      seedOrder.jobs = [];
      seedOrder.leases = [];
      seedOrder.states = [];
      const states = pgTable('quest_conversion_score_states', schema);
      const conversions = pgTable('conversions', schema);
      const quests = pgTable('quests', schema);
      const jobs = pgTable('quest_provisional_score_jobs', schema);
      const leases = pgTable('quest_provisional_score_leases', schema);
      await db.execute(
        pgSql`TRUNCATE ${states}, ${jobs}, ${leases}, ${conversions}, ${quests}`,
      );
    }

    describeQueuePortContract('PostgreSQL', () => ({
      port: () => adapter,
      transactions: () => new DirectPgTransactionAdapter(pool),
      reset: resetAll,
      seed: (collection, rows) =>
        seedQueueCollection(db, schema, collection, rows),
      rows: (collection) => readQueueCollection(db, schema, collection),
      brokenPort: () => brokenAdapter,
      isStoreFailure: (error) => sqlStateOf(error) !== undefined,
      capabilities: { omitFrozenAtNull: true },
    }));

    describeZones(`session TimeZone=${ZONE}`, () => {
      it('projects job and conversion UTC timestamps identically under non-UTC session TimeZone', async () => {
        await resetAll();
        const convId = new Types.ObjectId('6403c5030000000000000001');
        const questId = new Types.ObjectId('6403c5010000000000000001');
        const stamp = new Date('2026-11-15T05:00:00.123Z');
        await seedQueueCollection(db, schema, 'conversions', [
          {
            _id: convId,
            conversion_id: 7771,
            source: 'involve',
            provider_account: 'default',
            provider_conversion_id: 'tz-conv',
            conversion_status: 'pending',
            updatedAt: stamp,
          },
        ]);
        await seedQueueCollection(db, schema, 'quests', [
          {
            _id: questId,
            provisional_scoring: {
              policy: 'tracked_pending_v1',
              state: 'live',
              projection_version: 2,
              window_start_at: new Date('2026-11-01T00:00:00.000Z'),
              window_end_exclusive_at: new Date('2026-12-01T00:00:00.000Z'),
              arrival_grace_end_at: new Date('2026-12-10T00:00:00.000Z'),
            },
          },
        ]);

        await withSessionTimeZone(ZONE, async () => {
          const tzPool = server.newPool(2);
          try {
            const tzAdapter = new PostgresQuestProvisionalScoreQueueAdapter(
              tzPool,
              { schema },
            );
            const conv = await tzAdapter.findPersistedConversion(
              {
                source: 'involve',
                provider_account: 'default',
                provider_conversion_id: 'tz-conv',
              },
              null,
            );
            expect(conv).toBeDefined();
            expect((conv!.updatedAt as Date).toISOString()).toBe(
              stamp.toISOString(),
            );
            const quests = await tzAdapter.findEnqueueQuests({
              questIds: [questId.toHexString()],
              observedAt: stamp,
              conversionAt: stamp,
              scoredQuestIds: [],
            });
            expect(quests).toHaveLength(1);
          } finally {
            await tzPool.end();
          }
        });
      });
    });
  },
);
