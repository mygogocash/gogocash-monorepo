import { Types } from 'mongoose';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { PostgresPushOutboxAdapter } from './push-outbox.postgres.adapter';
import {
  describePushOutboxPortContract,
  type PushOutboxSeed,
} from './push-outbox.port.contract';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;

const TABLE = 'push_outbox';
const MIGRATION = '0045_user_identity_and_erasure_tables.sql';
const UTC_COL = (col: string) =>
  `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${col}`;

type Pool = ReturnType<TestPostgres['newPool']>;

let seedSeq = 0;

async function seedRows(
  pool: Pool,
  schema: string,
  rows: PushOutboxSeed[],
): Promise<Types.ObjectId[]> {
  const ids: Types.ObjectId[] = [];
  for (const row of rows) {
    seedSeq += 1;
    const id = new Types.ObjectId();
    const userId = row.user_id ?? new Types.ObjectId();
    const deviceId = row.device_id ?? new Types.ObjectId();
    const availableAt =
      row.available_at instanceof Date
        ? row.available_at.toISOString()
        : new Date('2026-11-16T11:59:00.000Z').toISOString();
    const createdAt =
      row.createdAt instanceof Date ? row.createdAt.toISOString() : null;
    await pool.query(
      `INSERT INTO "${schema}".${TABLE} (
         id,
         user_id,
         device_id,
         transport,
         idempotency_key,
         payload,
         locale,
         status,
         attempts,
         lease_token,
         lease_expires_at,
         available_at,
         completed_at,
         error_class,
         created_at,
         updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [
        id.toHexString(),
        userId.toHexString(),
        deviceId.toHexString(),
        row.transport ?? 'expo',
        row.idempotency_key ?? `seed-outbox-${seedSeq}-${id.toHexString()}`,
        JSON.stringify(row.payload ?? {}),
        row.locale ?? 'en',
        row.status,
        row.attempts ?? 1,
        row.lease_token ?? null,
        row.lease_expires_at instanceof Date
          ? row.lease_expires_at.toISOString()
          : null,
        availableAt,
        row.completed_at instanceof Date
          ? row.completed_at.toISOString()
          : null,
        row.error_class ?? null,
        createdAt,
        createdAt,
      ],
    );
    ids.push(id);
  }
  return ids;
}

async function readStored(
  pool: Pool,
  schema: string,
): Promise<Array<Record<string, unknown>>> {
  const result = await pool.query(
    `SELECT id,
            user_id,
            device_id,
            transport,
            idempotency_key,
            payload,
            locale,
            status,
            attempts,
            lease_token,
            ${UTC_COL('lease_expires_at')},
            ${UTC_COL('available_at')},
            ${UTC_COL('completed_at')},
            error_class,
            ${UTC_COL('created_at')},
            ${UTC_COL('updated_at')}
     FROM "${schema}".${TABLE}
     ORDER BY id`,
  );
  return (result.rows as Array<Record<string, unknown>>).map((row) => {
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id as string),
      user_id: new Types.ObjectId(row.user_id as string),
      device_id: new Types.ObjectId(row.device_id as string),
      transport: row.transport,
      idempotency_key: row.idempotency_key,
      payload: row.payload,
      locale: row.locale,
      status: row.status,
      attempts: Number(row.attempts),
      available_at: new Date(row.available_at as string),
    };
    if (row.lease_token !== null) out.lease_token = row.lease_token;
    if (typeof row.lease_expires_at === 'string') {
      out.lease_expires_at = new Date(row.lease_expires_at);
    }
    if (typeof row.completed_at === 'string') {
      out.completed_at = new Date(row.completed_at);
    }
    if (row.error_class !== null) out.error_class = row.error_class;
    if (typeof row.created_at === 'string') {
      out.createdAt = new Date(row.created_at);
    }
    if (typeof row.updated_at === 'string') {
      out.updatedAt = new Date(row.updated_at);
    }
    return out;
  });
}

describePostgres('PostgresPushOutboxAdapter on real PostgreSQL 19', () => {
  jest.setTimeout(60_000);
  let pg: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    pg = await startTestPostgres();
    pool = pg.newPool();
    schema = await pg.createSchema('notifoutboxmain');
    brokenSchema = await pg.createSchema('notifoutboxbroken');
    await applyMigrationFile(pool, MIGRATION, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${TABLE} AS
       SELECT * FROM "${schema}".${TABLE} WHERE (1 / 0) = 0
       WITH LOCAL CHECK OPTION`,
    );
  });

  afterAll(async () => {
    await pool?.end().catch(() => undefined);
    await pg?.stop();
  });

  describePushOutboxPortContract('PostgreSQL', () => ({
    port: () => new PostgresPushOutboxAdapter(pool, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    },
    seed: (rows) => seedRows(pool, schema, rows),
    stored: () => readStored(pool, schema),
    brokenPort: () => new PostgresPushOutboxAdapter(pool, brokenSchema),
    capabilities: {
      storesMongooseVersion: false,
      supportsNullAvailableAt: false,
    },
  }));

  describe('PostgreSQL non-UTC TimeZone (America/New_York)', () => {
    it('preserves due/lease boundaries and retention instants under America/New_York', async () => {
      await withSessionTimeZone('America/New_York', async () => {
        const tzPool = pg.newPool();
        try {
          const tzSchema = await pg.createSchema('notifoutboxny');
          await applyMigrationFile(tzPool, MIGRATION, tzSchema);
          const adapter = new PostgresPushOutboxAdapter(tzPool, tzSchema);
          const due = new Date('2026-11-16T12:00:00.000Z');
          const expires = new Date('2026-11-16T12:00:30.000Z');
          const settleAt = new Date('2026-11-16T12:01:00.000Z');
          await expect(
            adapter.enqueueRetry({
              userId: new Types.ObjectId(),
              deviceId: new Types.ObjectId(),
              transport: 'expo',
              idempotencyKey: 'ny-retry-1',
              payload: { title: 'NY', body: 'TZ check' },
              locale: 'en',
              availableAt: due,
            }),
          ).resolves.toBe('queued');
          const claimed = await adapter.claimNext({
            leaseToken: 'ny-lease',
            now: due,
            leaseExpiresAt: expires,
          });
          expect(claimed?.available_at).toEqual(due);
          expect(claimed?.lease_expires_at).toEqual(expires);
          await expect(
            adapter.markCompleted(claimed!._id, 'ny-lease', { at: settleAt }),
          ).resolves.toBe('applied');
          await expect(adapter.deleteCompletedUpTo(settleAt)).resolves.toBe(1);
        } finally {
          await tzPool.end().catch(() => undefined);
        }
      });
    });
  });
});
