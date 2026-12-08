import type { Pool } from 'pg';

import { utcCol } from '../admin-b2-pg.helpers';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeAdminActivityPortContract } from './admin-activity.port.contract';
import { PostgresAdminActivityAdapter } from './admin-activity.postgres.adapter';
import { AdminActivityService } from './admin-activity.service';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-activity postgres spec] skipped: ${skipReason}`);
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;

describePostgres('AdminActivityPort on PostgreSQL', () => {
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('adminactivity');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);

    brokenSchema = await server.createSchema('adminactivitybroken');
    await pool.query(`
      CREATE VIEW "${brokenSchema}".admin_activity_events AS
      SELECT * FROM "${schema}".admin_activity_events WHERE (1 / 0) = 1 OFFSET 0
    `);
  }, 60_000);

  afterAll(async () => {
    if (pool) await pool.end();
    if (server) await server.stop();
  });

  function makeHarness() {
    return {
      port: () => new PostgresAdminActivityAdapter(pool, schema),
      transactions: () => new DirectPgTransactionAdapter(pool),
      reset: async () => {
        await pool.query(`TRUNCATE "${schema}".admin_activity_events`);
      },
      store: async (rows: Row[]) => {
        for (const row of rows) {
          await pool.query(
            `INSERT INTO "${schema}".admin_activity_events (
              id, occurred_at, actor_type, actor_id, actor_label,
              action, entity_type, entity_id, summary, metadata,
              access_kind, via, expire_at
            ) VALUES (
              $1, $2::timestamptz, $3, $4, $5,
              $6, $7, $8, $9, $10::jsonb,
              $11, $12, $13::timestamptz
            )`,
            [
              String(row._id),
              (row.occurred_at as Date).toISOString(),
              String(row.actor_type),
              row.actor_id !== undefined
                ? (row.actor_id as string | null)
                : null,
              row.actor_label !== undefined
                ? (row.actor_label as string | null)
                : null,
              String(row.action),
              String(row.entity_type),
              row.entity_id !== undefined
                ? (row.entity_id as string | null)
                : null,
              String(row.summary),
              row.metadata !== undefined && row.metadata !== null
                ? JSON.stringify(row.metadata)
                : null,
              row.access_kind !== undefined
                ? (row.access_kind as string | null)
                : null,
              row.via !== undefined ? (row.via as string | null) : null,
              row.expire_at instanceof Date
                ? row.expire_at.toISOString()
                : null,
            ],
          );
        }
      },
      stored: async () => {
        const result = await pool.query<{
          occurred_at: string;
          actor_type: string;
          actor_id: string | null;
          actor_label: string | null;
          action: string;
          entity_type: string;
          entity_id: string | null;
          summary: string;
          metadata: Record<string, unknown> | null;
          access_kind: string | null;
          via: string | null;
          expire_at: string | null;
        }>(
          `SELECT ${utcCol('occurred_at').sqlText}, actor_type, actor_id, actor_label,
                  action, entity_type, entity_id, summary, metadata,
                  access_kind, via, ${utcCol('expire_at').sqlText}
           FROM "${schema}".admin_activity_events
           ORDER BY ctid`,
        );
        return result.rows.map((r) => {
          const out: Row = {
            occurred_at: new Date(r.occurred_at),
            actor_type: r.actor_type,
            action: r.action,
            entity_type: r.entity_type,
            summary: r.summary,
          };
          if (r.actor_id !== null) out.actor_id = r.actor_id;
          if (r.actor_label !== null) out.actor_label = r.actor_label;
          if (r.entity_id !== null) out.entity_id = r.entity_id;
          if (r.metadata !== null) out.metadata = r.metadata;
          if (r.access_kind !== null) out.access_kind = r.access_kind;
          if (r.via !== null) out.via = r.via;
          if (r.expire_at !== null) out.expire_at = new Date(r.expire_at);
          return out;
        });
      },
      idOf: (hex: string) => hex,
      brokenPort: () => new PostgresAdminActivityAdapter(pool, brokenSchema),
      isStoreDownError: (error: unknown) => {
        const code = sqlStateOf(error);
        return code === '22012' || code === '55000' || code === '0A000';
      },
      callerTransaction: async (fn) => {
        const txAdapter = new DirectPgTransactionAdapter(pool);
        await txAdapter.run(fn);
      },
      supportsDistinctNullMetadata: false,
    };
  }

  describeAdminActivityPortContract('postgres', makeHarness);

  describeZones('timezone parity (America/New_York)', () => {
    const prevTz = process.env.TZ;

    afterEach(() => {
      if (prevTz === undefined) delete process.env.TZ;
      else process.env.TZ = prevTz;
    });

    it('preserves exact UTC instants for occurred_at and expire_at when process TZ is America/New_York', async () => {
      await pool.query(`TRUNCATE "${schema}".admin_activity_events`);
      process.env.TZ = 'America/New_York';
      const adapter = new PostgresAdminActivityAdapter(pool, schema);
      const occurredAt = new Date('2026-11-15T23:45:12.345Z');
      const expireAt = new Date('2026-12-01T00:00:00.000Z');
      await adapter.insertRead({
        occurred_at: occurredAt,
        actor_type: 'admin',
        actor_id: 'admin-ny',
        actor_label: 'NY Admin',
        action: 'member.viewed',
        entity_type: 'user',
        entity_id: 'member-ny',
        summary: 'Read in EST',
        metadata: { market: 'TH' },
        access_kind: 'read',
        expire_at: expireAt,
      });

      const [row] = await adapter.findEvents(
        { includeReads: true },
        { skip: 0, limit: 10 },
      );
      expect(row.occurred_at.toISOString()).toBe(occurredAt.toISOString());
      expect(row.expire_at?.toISOString()).toBe(expireAt.toISOString());
    });
  });

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const connection = {} as PgConnection;
    expect(
      () => new PostgresAdminActivityAdapter(connection, 'a"; DROP'),
    ).toThrow(/schema name/);
  });

  describe('AdminActivityService.appendRequiredInTx inside DirectPgTransactionAdapter', () => {
    const baseInput = {
      actor_type: 'admin' as const,
      actor_id: 'admin-pg-1',
      actor_label: 'pg-admin@gogocash.co',
      action: 'offer.updated',
      entity_type: 'offer',
      entity_id: 'offer-pg-1',
      summary: 'Updated offer inside PG tx',
      metadata: { source: 'pg-spec' },
    };

    it('commits an activity row within an enclosing DirectPgTransactionAdapter transaction and notifies listeners', async () => {
      await pool.query(`TRUNCATE "${schema}".admin_activity_events`);
      const adapter = new PostgresAdminActivityAdapter(pool, schema);
      const service = new AdminActivityService(adapter);
      const transactions = new DirectPgTransactionAdapter(pool);
      const notified: string[] = [];
      const unsubscribe = service.onAppended((event) => {
        notified.push(`${event.action}:${event.entity_id ?? ''}`);
      });

      await transactions.run(async (tx) => {
        await service.appendRequiredInTx(baseInput, tx);
      });
      unsubscribe();

      const rows = await adapter.findEvents(
        { includeReads: false },
        { skip: 0, limit: 10 },
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actor_id: 'admin-pg-1',
        action: 'offer.updated',
        entity_type: 'offer',
        entity_id: 'offer-pg-1',
        summary: 'Updated offer inside PG tx',
      });
      expect(notified).toEqual(['offer.updated:offer-pg-1']);
    });

    it('rolls back the activity row when the enclosing DirectPgTransactionAdapter callback throws after appendRequiredInTx', async () => {
      await pool.query(`TRUNCATE "${schema}".admin_activity_events`);
      const adapter = new PostgresAdminActivityAdapter(pool, schema);
      const service = new AdminActivityService(adapter);
      const transactions = new DirectPgTransactionAdapter(pool);

      await expect(
        transactions.run(async (tx) => {
          await service.appendRequiredInTx(baseInput, tx);
          throw new Error('domain rollback');
        }),
      ).rejects.toThrow('domain rollback');

      const rows = await adapter.findEvents(
        { includeReads: false },
        { skip: 0, limit: 10 },
      );
      expect(rows).toHaveLength(0);
    });
  });
});
