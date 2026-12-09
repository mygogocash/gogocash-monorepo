import { Types } from 'mongoose';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { PostgresPushDeviceAdapter } from './push-device.postgres.adapter';
import { describePushDevicePortContract } from './push-device.port.contract';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;

const TABLE = 'push_devices';
const MIGRATION = '0045_user_identity_and_erasure_tables.sql';
const UTC_COL = (col: string) =>
  `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${col}`;

type Pool = ReturnType<TestPostgres['newPool']>;

async function storeRaw(
  pool: Pool,
  schema: string,
  row: Record<string, unknown>,
): Promise<Types.ObjectId> {
  const id = row._id instanceof Types.ObjectId ? row._id : new Types.ObjectId();
  const userId =
    row.user_id instanceof Types.ObjectId
      ? row.user_id.toHexString()
      : String(row.user_id);
  const lastSeen =
    row.last_seen_at instanceof Date
      ? row.last_seen_at.toISOString()
      : new Date('2026-11-15T05:00:00.000Z').toISOString();
  const nowIso = new Date().toISOString();
  await pool.query(
    `INSERT INTO "${schema}".${TABLE} (
       id,
       user_id,
       transport,
       token,
       subscription,
       platform,
       locale,
       last_seen_at,
       endpoint_refused_at,
       created_at,
       updated_at
     ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11)`,
    [
      id.toHexString(),
      userId,
      row.transport,
      row.token,
      row.subscription === undefined ? null : JSON.stringify(row.subscription),
      row.platform ?? 'ios',
      row.locale ?? 'en',
      lastSeen,
      row.endpoint_refused_at instanceof Date
        ? row.endpoint_refused_at.toISOString()
        : null,
      row.createdAt instanceof Date ? row.createdAt.toISOString() : nowIso,
      row.updatedAt instanceof Date ? row.updatedAt.toISOString() : nowIso,
    ],
  );
  return id;
}

async function readStored(
  pool: Pool,
  schema: string,
): Promise<Array<Record<string, unknown>>> {
  const result = await pool.query(
    `SELECT id,
            user_id,
            transport,
            token,
            subscription,
            platform,
            locale,
            ${UTC_COL('last_seen_at')},
            ${UTC_COL('endpoint_refused_at')},
            ${UTC_COL('created_at')},
            ${UTC_COL('updated_at')}
     FROM "${schema}".${TABLE}
     ORDER BY id`,
  );
  return (result.rows as Array<Record<string, unknown>>).map((row) => {
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id as string),
      user_id: new Types.ObjectId(row.user_id as string),
      transport: row.transport,
      token: row.token,
      platform: row.platform,
      locale: row.locale,
      last_seen_at: new Date(row.last_seen_at as string),
    };
    if (row.subscription !== null) out.subscription = row.subscription;
    if (typeof row.endpoint_refused_at === 'string') {
      out.endpoint_refused_at = new Date(row.endpoint_refused_at);
    }
    if (typeof row.created_at === 'string') {
      out.createdAt = new Date(row.created_at);
    }
    if (typeof row.updated_at === 'string') {
      out.updatedAt = new Date(row.updated_at);
    }
    return out;
  });
}

describePostgres('PostgresPushDeviceAdapter on real PostgreSQL 19', () => {
  jest.setTimeout(60_000);
  let pg: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    pg = await startTestPostgres();
    pool = pg.newPool();
    schema = await pg.createSchema('notifdevicemain');
    brokenSchema = await pg.createSchema('notifdevicebroken');
    await applyMigrationFile(pool, MIGRATION, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${TABLE} AS
       SELECT * FROM "${schema}".${TABLE} WHERE (1 / 0) = 0`,
    );
  });

  afterAll(async () => {
    await pool?.end().catch(() => undefined);
    await pg?.stop();
  });

  describePushDevicePortContract('PostgreSQL', () => ({
    port: () => new PostgresPushDeviceAdapter(pool, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    },
    storeDevice: async (userId, token) => {
      await storeRaw(pool, schema, {
        user_id: userId,
        transport: 'expo',
        token,
        platform: 'ios',
        locale: 'en',
        last_seen_at: new Date('2026-11-15T05:00:00.000Z'),
      });
    },
    storeRaw: (row) => storeRaw(pool, schema, row),
    stored: () => readStored(pool, schema),
    brokenPort: () => new PostgresPushDeviceAdapter(pool, brokenSchema),
    capabilities: {
      storesMongooseVersion: false,
      supportsMissingRequiredDeviceColumns: false,
    },
  }));

  describe('PostgreSQL non-UTC TimeZone (America/New_York)', () => {
    it('round-trips last_seen_at and endpoint_refused_at in UTC under America/New_York', async () => {
      await withSessionTimeZone('America/New_York', async () => {
        const tzPool = pg.newPool();
        try {
          const tzSchema = await pg.createSchema('notifdeviceny');
          await applyMigrationFile(tzPool, MIGRATION, tzSchema);
          const adapter = new PostgresPushDeviceAdapter(tzPool, tzSchema);
          const userId = new Types.ObjectId();
          const seenAt = new Date('2026-11-15T05:00:00.123Z');
          const refusedAt = new Date('2026-11-16T07:08:09.456Z');
          const saved = await adapter.upsertByToken('https://web/ny-device', {
            set: {
              user_id: userId,
              transport: 'web',
              platform: 'web',
              locale: 'th',
              last_seen_at: seenAt,
            },
            clearSubscription: false,
          });
          expect(saved.outcome).toBe('saved');
          if (saved.outcome !== 'saved') return;
          await expect(
            adapter.markEndpointRefused([saved.row._id], refusedAt),
          ).resolves.toBe(1);
          const loaded = await adapter.findById(saved.row._id);
          expect(loaded?.last_seen_at).toEqual(seenAt);
          expect(loaded?.endpoint_refused_at).toEqual(refusedAt);
        } finally {
          await tzPool.end().catch(() => undefined);
        }
      });
    });
  });
});
