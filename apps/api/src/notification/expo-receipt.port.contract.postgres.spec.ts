import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { PostgresExpoReceiptAdapter } from './expo-receipt.postgres.adapter';
import {
  describeExpoReceiptPortContract,
  type ExpoReceiptSeed,
} from './expo-receipt.port.contract';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;

const TABLE = 'expo_push_receipts';
const MIGRATION = '0047_notification_and_campaign_tables.sql';
const REFUSED_RECEIPT_ID = 'contract-refused-receipt';
const UTC_COL = (col: string) =>
  `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${col}`;

type Pool = ReturnType<TestPostgres['newPool']>;

async function seedRows(
  pool: Pool,
  schema: string,
  rows: ExpoReceiptSeed[],
): Promise<Types.ObjectId[]> {
  const ids: Types.ObjectId[] = [];
  for (const row of rows) {
    const id = new Types.ObjectId();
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
         receipt_id,
         device_id,
         status,
         attempts,
         available_at,
         lease_token,
         lease_expires_at,
         completed_at,
         error_class,
         created_at,
         updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        id.toHexString(),
        row.receipt_id ?? `seed-receipt-${randomUUID()}`,
        deviceId.toHexString(),
        row.status,
        row.attempts ?? 1,
        availableAt,
        row.lease_token ?? null,
        row.lease_expires_at instanceof Date
          ? row.lease_expires_at.toISOString()
          : null,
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
            receipt_id,
            device_id,
            status,
            attempts,
            ${UTC_COL('available_at')},
            lease_token,
            ${UTC_COL('lease_expires_at')},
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
      receipt_id: row.receipt_id,
      device_id: new Types.ObjectId(row.device_id as string),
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

describePostgres('PostgresExpoReceiptAdapter on real PostgreSQL 19', () => {
  jest.setTimeout(60_000);
  let pg: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    pg = await startTestPostgres();
    pool = pg.newPool();
    schema = await pg.createSchema('notifreceiptmain');
    brokenSchema = await pg.createSchema('notifreceiptbroken');
    await applyMigrationFile(pool, MIGRATION, schema);
    await pool.query(
      `ALTER TABLE "${schema}".${TABLE}
       ADD CONSTRAINT expo_push_receipts_refused_test
       CHECK (receipt_id <> '${REFUSED_RECEIPT_ID}')`,
    );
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

  describeExpoReceiptPortContract('PostgreSQL', () => ({
    port: () => new PostgresExpoReceiptAdapter(pool, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    },
    seed: (rows) => seedRows(pool, schema, rows),
    stored: () => readStored(pool, schema),
    refusedReceiptId: REFUSED_RECEIPT_ID,
    brokenPort: () => new PostgresExpoReceiptAdapter(pool, brokenSchema),
    capabilities: {
      supportsNullAvailableAt: false,
      supportsUnknownStatus: false,
    },
  }));

  describe('PostgreSQL non-UTC TimeZone (America/New_York)', () => {
    it('preserves ticket timestamps and lease expiration under America/New_York', async () => {
      await withSessionTimeZone('America/New_York', async () => {
        const tzPool = pg.newPool();
        try {
          const tzSchema = await pg.createSchema('notifreceiptny');
          await applyMigrationFile(tzPool, MIGRATION, tzSchema);
          const adapter = new PostgresExpoReceiptAdapter(tzPool, tzSchema);
          const due = new Date('2026-11-16T12:15:00.000Z');
          const expires = new Date('2026-11-16T12:15:30.000Z');
          const settleAt = new Date('2026-11-16T12:16:00.000Z');
          await adapter.recordTickets(
            [{ receiptId: 'ny-ticket-1', deviceId: new Types.ObjectId() }],
            due,
          );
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
