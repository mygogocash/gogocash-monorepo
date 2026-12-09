import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeUserErasurePortContract,
  ERASURE_METHODS,
  type ErasureMethod,
  type UserErasureContractHarness,
} from './user-erasure.port.contract';
import { PostgresUserErasureAdapter } from './user-erasure.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[user-erasure postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const TABLE_BY_METHOD: Record<ErasureMethod, string> = {
  deleteQuestActivity: 'quest_task_activities',
  deleteWithdrawMethods: 'withdraw_methods',
  deleteDataExportClaim: 'data_export_claims',
  deleteNotificationLedger: 'notification_deliveries',
  deletePushDevices: 'push_devices',
  deleteNotificationPreferences: 'notification_preferences',
  deletePushRetries: 'push_outbox',
};

const SEEDED_TIME = '2026-11-01T00:00:00.000Z';

function oidHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
    return value.toLowerCase();
  }
  throw new Error(`Expected ObjectId or 24-hex string, got ${String(value)}`);
}

async function seedRow(
  pool: Pool,
  schema: string,
  method: ErasureMethod,
  row: Record<string, unknown>,
  seqIndex: number,
): Promise<void> {
  const exec = toPgExecutor(pool);
  const id = oidHex(row._id);

  switch (method) {
    case 'deleteQuestActivity': {
      const table = pgTable('quest_task_activities', schema);
      const questId = new Types.ObjectId(
        '639908a10000000000000001',
      ).toHexString();
      await exec.query(pgSql`
        INSERT INTO ${table} (
          id, quest_id, task_key, event_type, actor_key, actor_kind,
          day_bucket, dedupe_key, occurrences, last_occurred_at, occurred_at
        ) VALUES (
          ${id}, ${questId}, 't1', 'view', ${String(row.actor_key)}, 'user',
          '2026-11-01', ${`dedupe-${id}-${seqIndex}`}, 1,
          ${SEEDED_TIME}::timestamptz, ${SEEDED_TIME}::timestamptz
        )
      `);
      return;
    }
    case 'deleteWithdrawMethods': {
      const table = pgTable('withdraw_methods', schema);
      await exec.query(pgSql`
        INSERT INTO ${table} (
          id, account_no, account_name, bank_name, bank_code, user_id
        ) VALUES (
          ${id}, ${typeof row.account_no === 'string' ? row.account_no : `acc-${seqIndex}`},
          'Holder', 'Bank', '004', ${oidHex(row.user_id)}
        )
      `);
      return;
    }
    case 'deleteDataExportClaim': {
      const table = pgTable('data_export_claims', schema);
      await exec.query(pgSql`
        INSERT INTO ${table} (id, claimed_at, token)
        VALUES (${id}, ${SEEDED_TIME}::timestamptz, ${`tok-${id}`})
      `);
      return;
    }
    case 'deleteNotificationLedger': {
      const table = pgTable('notification_deliveries', schema);
      await exec.query(pgSql`
        INSERT INTO ${table} (
          id, user_id, event_key, channel, idempotency_key, status
        ) VALUES (
          ${id}, ${oidHex(row.user_id)}, 'ev', 'email', ${`nd-${id}`}, 'sent'
        )
      `);
      return;
    }
    case 'deletePushDevices': {
      const table = pgTable('push_devices', schema);
      await exec.query(pgSql`
        INSERT INTO ${table} (
          id, user_id, transport, token, platform, locale, last_seen_at
        ) VALUES (
          ${id}, ${oidHex(row.user_id)}, 'expo', ${`pd-${id}`}, 'ios', 'en',
          ${SEEDED_TIME}::timestamptz
        )
      `);
      return;
    }
    case 'deleteNotificationPreferences': {
      const table = pgTable('notification_preferences', schema);
      await exec.query(pgSql`
        INSERT INTO ${table} (
          id, user_id, email_enabled, line_enabled, push_enabled
        ) VALUES (
          ${id}, ${oidHex(row.user_id)}, true, true, true
        )
      `);
      return;
    }
    case 'deletePushRetries': {
      const table = pgTable('push_outbox', schema);
      const deviceId = new Types.ObjectId(
        '639908a20000000000000001',
      ).toHexString();
      await exec.query(pgSql`
        INSERT INTO ${table} (
          id, user_id, device_id, transport, idempotency_key, payload,
          locale, status, attempts, available_at
        ) VALUES (
          ${id}, ${oidHex(row.user_id)}, ${deviceId}, 'expo', ${`po-${id}`},
          ${'{}'}::jsonb, 'en', 'pending', 0, ${SEEDED_TIME}::timestamptz
        )
      `);
      return;
    }
  }
}

async function readStoredRows(
  pool: Pool,
  schema: string,
  method: ErasureMethod,
  seededRows: Array<Record<string, unknown> & { _id: Types.ObjectId }>,
): Promise<Array<Record<string, unknown> & { _id: Types.ObjectId }>> {
  const tableName = TABLE_BY_METHOD[method];
  let sql: string;
  if (method === 'deleteQuestActivity') {
    sql = `SELECT id, actor_key FROM "${schema}"."${tableName}"`;
  } else if (method === 'deleteDataExportClaim') {
    sql = `SELECT id FROM "${schema}"."${tableName}"`;
  } else {
    sql = `SELECT id, user_id FROM "${schema}"."${tableName}"`;
  }
  const rows = await pool.query<{
    id: string;
    user_id?: string;
    actor_key?: string;
  }>(sql);

  const byId = new Map<string, (typeof rows.rows)[number]>();
  for (const r of rows.rows) byId.set(r.id, r);

  const out: Array<Record<string, unknown> & { _id: Types.ObjectId }> = [];
  for (const seeded of seededRows) {
    const hex = oidHex(seeded._id);
    const r = byId.get(hex);
    if (!r) continue;
    const item: Record<string, unknown> & { _id: Types.ObjectId } = {
      ...seeded,
      _id: new Types.ObjectId(r.id),
    };
    if (r.user_id !== undefined) {
      item.user_id = new Types.ObjectId(r.user_id);
    }
    if (r.actor_key !== undefined) {
      item.actor_key = r.actor_key;
    }
    out.push(item);
  }
  return out;
}

function createHarness(
  pool: Pool,
  schema: string,
  emptySchema: string,
): UserErasureContractHarness {
  const exec = toPgExecutor(pool);
  const seededRows = new Map<
    ErasureMethod,
    Array<Record<string, unknown> & { _id: Types.ObjectId }>
  >();

  return {
    port: () => new PostgresUserErasureAdapter(pool, schema),
    brokenPort: () => new PostgresUserErasureAdapter(pool, emptySchema),
    supportsStringOwnerDecoy: false,
    supportsNullOrMissingOwner: false,
    brokenPortErrorMatch: { code: '42P01' },
    reset: async (method) => {
      seededRows.set(method, []);
      const table = pgTable(TABLE_BY_METHOD[method], schema);
      await exec.query(pgSql`TRUNCATE TABLE ${table} CASCADE`);
    },
    seed: async (method, rows) => {
      const list = seededRows.get(method) ?? [];
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        await seedRow(pool, schema, method, row, i);
        list.push(row);
      }
      seededRows.set(method, list);
    },
    stored: async (method) =>
      readStoredRows(pool, schema, method, seededRows.get(method) ?? []),
  };
}

describePostgres('PostgresUserErasureAdapter on PostgreSQL (#6399)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let emptySchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('uermain');
    emptySchema = await server.createSchema('uerempty');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  it('refuses an invalid schema identifier', () => {
    expect(
      () => new PostgresUserErasureAdapter({} as PgConnection, 'bad-schema!'),
    ).toThrow(/schema/i);
  });

  describe('contract assertions', () => {
    let harness: UserErasureContractHarness;
    // Construct synchronously for describe.each inside describeUserErasurePortContract.
    const proxy: UserErasureContractHarness = {
      port: () => harness.port(),
      brokenPort: () => harness.brokenPort(),
      supportsStringOwnerDecoy: false,
      supportsNullOrMissingOwner: false,
      brokenPortErrorMatch: { code: '42P01' },
      reset: (m) => harness.reset(m),
      seed: (m, r) => harness.seed(m, r),
      stored: (m) => harness.stored(m),
    };
    beforeAll(() => {
      harness = createHarness(pool, schema, emptySchema);
    });
    describeUserErasurePortContract('PostgreSQL', proxy);
  });

  it('verifies all 7 erasure methods exist in ERASURE_METHODS', () => {
    expect(ERASURE_METHODS).toHaveLength(7);
  });

  describeZones(`with the database TimeZone ${ZONE}`, () => {
    let zonedPool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = (current.rows[0] as { name: string }).name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonedPool = server.newPool(4);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    let zonedHarness: UserErasureContractHarness;
    const zonedProxy: UserErasureContractHarness = {
      port: () => zonedHarness.port(),
      brokenPort: () => zonedHarness.brokenPort(),
      supportsStringOwnerDecoy: false,
      supportsNullOrMissingOwner: false,
      brokenPortErrorMatch: { code: '42P01' },
      reset: (m) => zonedHarness.reset(m),
      seed: (m, r) => zonedHarness.seed(m, r),
      stored: (m) => zonedHarness.stored(m),
    };
    beforeAll(() => {
      zonedHarness = createHarness(zonedPool, schema, emptySchema);
    });
    describeUserErasurePortContract(`PostgreSQL, ${ZONE}`, zonedProxy);
  });
});
