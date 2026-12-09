import { Types } from 'mongoose';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import type { EmailCountQuery } from 'src/notification/notification-delivery.port';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { PostgresNotificationDeliveryAdapter } from './notification-delivery.postgres.adapter';
import {
  describeNotificationDeliveryPortContract,
  type NotificationDeliverySeed,
} from './notification-delivery.port.contract';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;

const TABLE = 'notification_deliveries';
const MIGRATION = '0045_user_identity_and_erasure_tables.sql';
const UTC_COL = (col: string) =>
  `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${col}`;

type Pool = ReturnType<TestPostgres['newPool']>;

async function insertRaw(
  pool: Pool,
  schema: string,
  row: Record<string, unknown>,
): Promise<void> {
  const id = new Types.ObjectId().toHexString();
  const userId =
    row.user_id instanceof Types.ObjectId
      ? row.user_id.toHexString()
      : String(row.user_id ?? new Types.ObjectId().toHexString());
  const createdAt =
    row.createdAt instanceof Date ? row.createdAt.toISOString() : null;
  const updatedAt =
    row.updatedAt instanceof Date ? row.updatedAt.toISOString() : createdAt;

  await pool.query(
    `INSERT INTO "${schema}".${TABLE} (
       id,
       user_id,
       event_key,
       channel,
       idempotency_key,
       status,
       skip_reason,
       undeliverable_reason,
       provider_message_id,
       sent_at,
       provider_error_kind,
       vars,
       provider_outcome,
       created_at,
       updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15)`,
    [
      id,
      userId,
      row.event_key ?? 'raw.event',
      row.channel ?? 'push',
      'idempotency_key' in row ? (row.idempotency_key ?? '') : '',
      row.status ?? 'sent',
      row.skip_reason ?? null,
      row.undeliverable_reason ?? null,
      row.provider_message_id ?? null,
      row.sent_at instanceof Date ? row.sent_at.toISOString() : null,
      row.provider_error_kind ?? null,
      row.vars === undefined ? null : JSON.stringify(row.vars),
      row.provider_outcome === undefined
        ? null
        : JSON.stringify(row.provider_outcome),
      createdAt,
      updatedAt,
    ],
  );
}

async function seedRows(
  pool: Pool,
  schema: string,
  rows: NotificationDeliverySeed[],
): Promise<void> {
  for (const row of rows) {
    await insertRaw(pool, schema, {
      ...row,
      updatedAt: row.createdAt,
    });
  }
}

async function readStored(
  pool: Pool,
  schema: string,
): Promise<Array<Record<string, unknown>>> {
  const result = await pool.query(
    `SELECT id,
            user_id,
            event_key,
            channel,
            idempotency_key,
            status,
            skip_reason,
            undeliverable_reason,
            provider_message_id,
            ${UTC_COL('sent_at')},
            provider_error_kind,
            vars,
            provider_outcome,
            ${UTC_COL('created_at')},
            ${UTC_COL('updated_at')}
     FROM "${schema}".${TABLE}
     ORDER BY id`,
  );
  return (result.rows as Array<Record<string, unknown>>).map((row) => {
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id as string),
      user_id: new Types.ObjectId(row.user_id as string),
      event_key: row.event_key,
      channel: row.channel,
      idempotency_key: row.idempotency_key,
      status: row.status,
    };
    if (row.skip_reason !== null) out.skip_reason = row.skip_reason;
    if (row.undeliverable_reason !== null) {
      out.undeliverable_reason = row.undeliverable_reason;
    }
    if (row.provider_message_id !== null) {
      out.provider_message_id = row.provider_message_id;
    }
    if (typeof row.sent_at === 'string') out.sent_at = new Date(row.sent_at);
    if (row.provider_error_kind !== null) {
      out.provider_error_kind = row.provider_error_kind;
    }
    if (row.vars !== null) out.vars = row.vars;
    if (row.provider_outcome !== null) {
      out.provider_outcome = row.provider_outcome;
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

async function readIndexes(pool: Pool, schema: string) {
  const result = await pool.query<{
    name: string;
    definition: string;
    is_unique: boolean;
  }>(
    `SELECT c.relname AS name,
            pg_get_indexdef(ix.indexrelid) AS definition,
            ix.indisunique AS is_unique
     FROM pg_index ix
     JOIN pg_class c ON c.oid = ix.indexrelid
     JOIN pg_class t ON t.oid = ix.indrelid
     JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = $1 AND t.relname = $2`,
    [schema, TABLE],
  );
  return result.rows.map((row) => {
    const isIdemPartial =
      row.name === 'uniq_notification_delivery_idempotency_key' &&
      /WHERE \(\(idempotency_key\)::text <> ''::text\)|WHERE \(idempotency_key <> ''::text\)/.test(
        row.definition,
      );
    return {
      name: row.name,
      key: isIdemPartial ? { idempotency_key: 1 } : {},
      unique: row.is_unique,
      partialFilterExpression: isIdemPartial
        ? { idempotency_key: { $type: 'string', $gt: '' } }
        : undefined,
    };
  });
}

describePostgres(
  'PostgresNotificationDeliveryAdapter on real PostgreSQL 19',
  () => {
    jest.setTimeout(60_000);
    let pg: TestPostgres;
    let pool: Pool;
    let schemas: {
      main: string;
      unindexed: string;
      narrowed: string;
      missing: string;
      broken: string;
    };
    let countSeedSeq = 0;

    beforeAll(async () => {
      pg = await startTestPostgres();
      pool = pg.newPool();
      schemas = {
        main: await pg.createSchema('notifdelivmain'),
        unindexed: await pg.createSchema('notifdelivunindexed'),
        narrowed: await pg.createSchema('notifdelivnarrowed'),
        missing: await pg.createSchema('notifdelivmissing'),
        broken: await pg.createSchema('notifdelivbroken'),
      };
      await applyMigrationFile(pool, MIGRATION, schemas.main);
      await pool.query(
        `CREATE INDEX event_key_1_channel_1_createdAt_neg1
         ON "${schemas.main}".${TABLE} (event_key, channel, created_at DESC)`,
      );
      await applyMigrationFile(pool, MIGRATION, schemas.unindexed);
      await applyMigrationFile(pool, MIGRATION, schemas.narrowed);
      await pool.query(
        `CREATE INDEX narrowed_count_idx
         ON "${schemas.narrowed}".${TABLE} (event_key, channel, created_at DESC)
         WHERE status = 'sent'`,
      );
      await pool.query(
        `CREATE VIEW "${schemas.broken}".${TABLE} AS
         SELECT * FROM "${schemas.main}".${TABLE} WHERE (1 / 0) = 0
         WITH LOCAL CHECK OPTION`,
      );
    });

    afterAll(async () => {
      await pool?.end().catch(() => undefined);
      await pg?.stop();
    });

    describeNotificationDeliveryPortContract('PostgreSQL', () => ({
      port: () => new PostgresNotificationDeliveryAdapter(pool, schemas.main),
      reset: async () => {
        await pool.query(`TRUNCATE "${schemas.main}".${TABLE}`);
        await pool.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS uniq_notification_delivery_idempotency_key
           ON "${schemas.main}".${TABLE} (idempotency_key)
           WHERE idempotency_key <> ''`,
        );
      },
      seed: (rows) => seedRows(pool, schemas.main, rows),
      brokenPort: () =>
        new PostgresNotificationDeliveryAdapter(pool, schemas.broken),
      countReads: () => ({
        rowFor: (seed) => ({
          user_id: new Types.ObjectId(),
          idempotency_key: `${seed.event_key}:${seed.channel}:${(countSeedSeq += 1)}`,
          updatedAt: seed.createdAt,
          ...seed,
        }),
        read: (query: EmailCountQuery, options: { maxTimeMS: number }) =>
          new PostgresNotificationDeliveryAdapter(
            pool,
            schemas.main,
          ).outcomeCountsByMessage(query, options),
        readBroken: (query: EmailCountQuery, options: { maxTimeMS: number }) =>
          new PostgresNotificationDeliveryAdapter(
            pool,
            schemas.broken,
          ).outcomeCountsByMessage(query, options),
        reset: async () => {
          await pool.query(`TRUNCATE "${schemas.main}".${TABLE}`);
        },
        seed: async (rows) => {
          for (const row of rows) await insertRaw(pool, schemas.main, row);
        },
      }),
      countIndex: () => ({
        indexed: () =>
          new PostgresNotificationDeliveryAdapter(
            pool,
            schemas.main,
          ).countIndexReady(),
        unindexed: () =>
          new PostgresNotificationDeliveryAdapter(
            pool,
            schemas.unindexed,
          ).countIndexReady(),
        narrowed: () =>
          new PostgresNotificationDeliveryAdapter(
            pool,
            schemas.narrowed,
          ).countIndexReady(),
        missing: () =>
          new PostgresNotificationDeliveryAdapter(
            pool,
            schemas.missing,
          ).countIndexReady(),
        broken: () =>
          new PostgresNotificationDeliveryAdapter(
            pool,
            schemas.broken,
          ).countIndexReady(),
      }),
      stored: () => readStored(pool, schemas.main),
      storeRaw: (row) => insertRaw(pool, schemas.main, row),
      indexes: () => readIndexes(pool, schemas.main),
      dropIdempotencyIndex: async () => {
        await pool.query(
          `DROP INDEX IF EXISTS "${schemas.main}".uniq_notification_delivery_idempotency_key`,
        );
      },
    }));

    it('rejects an ascending created_at index in countIndexReady', async () => {
      const ascSchema = await pg.createSchema('notifdelivasc');
      await applyMigrationFile(pool, MIGRATION, ascSchema);
      await pool.query(
        `CREATE INDEX asc_count_idx
         ON "${ascSchema}".${TABLE} (event_key, channel, created_at ASC)`,
      );
      await expect(
        new PostgresNotificationDeliveryAdapter(
          pool,
          ascSchema,
        ).countIndexReady(),
      ).resolves.toBe(false);
    });

    describe('PostgreSQL non-UTC TimeZone (America/New_York)', () => {
      it('round-trips activity pages and count windows in UTC under America/New_York', async () => {
        await withSessionTimeZone('America/New_York', async () => {
          const tzPool = pg.newPool();
          try {
            const tzSchema = await pg.createSchema('notifdelivny');
            await applyMigrationFile(tzPool, MIGRATION, tzSchema);
            await tzPool.query(
              `CREATE INDEX event_key_1_channel_1_createdAt_neg1
               ON "${tzSchema}".${TABLE} (event_key, channel, created_at DESC)`,
            );
            const adapter = new PostgresNotificationDeliveryAdapter(
              tzPool,
              tzSchema,
            );
            const userId = new Types.ObjectId();
            const windowStart = new Date(Date.now() - 60_000);
            const sentAt = new Date('2026-11-01T17:00:00.123Z');
            await expect(
              adapter.recordActivity({
                userId,
                eventKey: 'withdrawal.paid',
                channel: 'in_app',
                idempotencyKey: 'ny-inapp-1',
                sentAt,
                vars: { amount: '100.00', currency: 'THB' },
              }),
            ).resolves.toBe('written');

            const page = await adapter.findVisiblePage(userId, 'in_app', {
              skip: 0,
              limit: 10,
            });
            expect(page).toHaveLength(1);
            expect(page[0].sent_at).toEqual(sentAt);

            const counts = await adapter.outcomeCountsByMessage(
              {
                keys: ['withdrawal.paid'],
                channels: ['in_app'],
                from: windowStart,
                to: new Date(Date.now() + 60_000),
              },
              { maxTimeMS: 5_000 },
            );
            expect(counts).toEqual([
              {
                _id: {
                  event_key: 'withdrawal.paid',
                  channel: 'in_app',
                  status: 'sent',
                },
                count: 1,
                last_sent_at: sentAt,
              },
            ]);
          } finally {
            await tzPool.end().catch(() => undefined);
          }
        });
      });
    });
  },
);
