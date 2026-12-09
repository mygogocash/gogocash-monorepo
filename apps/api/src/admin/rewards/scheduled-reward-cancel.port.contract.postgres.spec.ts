import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresScheduledRewardCancelAdapter } from './scheduled-reward-cancel.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;

const ZONE = 'America/New_York';
const describeZones =
  process.env.SKIP_PG_TIMEZONE_VARIANTS === '1' ? describe.skip : describe;

function hexId(): string {
  return randomBytes(12).toString('hex');
}

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  for (const table of ['scheduled_rewards', 'users', 'admin_activity_events']) {
    await pool.query(
      `CREATE OR REPLACE VIEW "${brokenSchema}".${table} AS SELECT 1 WHERE (1 / 0) = 0`,
    );
  }
}

describePostgres(
  'PostgresScheduledRewardCancelAdapter contract on PostgreSQL (Wave 4D-4a)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('rewardcancel');
      brokenSchema = await server.createSchema('rewardcancelbroken');
      pool = server.newPool(8);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    beforeEach(async () => {
      await pool.query(
        `TRUNCATE "${schema}".scheduled_rewards, "${schema}".users, "${schema}".admin_activity_events CASCADE`,
      );
    });

    async function seedUser(username = 'somchai.k'): Promise<string> {
      const id = hexId();
      await pool.query(
        `INSERT INTO "${schema}".users (id, id_firebase, username, market, created_at, updated_at)
         VALUES ($1, $2, $3, 'TH', now(), now())`,
        [id, `fb-${id}`, username],
      );
      return id;
    }

    async function seedScheduled(input: {
      userId: string;
      status?: string;
      key?: string;
    }): Promise<string> {
      const id = hexId();
      await pool.query(
        `INSERT INTO "${schema}".scheduled_rewards (
           id, user_id, idempotency_key, idempotency_effect_hash,
           reward_kind, reason, amount_minor, currency, pay_at,
           status, admin_id, admin_name, attempts, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4,
           'prize', 'Quest prize', 50000, 'THB', '2026-11-10T03:10:00.000Z',
           $5, 'admin-1', 'Admin One', 0, now(), now()
         )`,
        [
          id,
          input.userId,
          input.key ?? `k-${id}`,
          'a'.repeat(64),
          input.status ?? 'scheduled',
        ],
      );
      return id;
    }

    it('rejects an invalid schema identifier', () => {
      expect(
        () => new PostgresScheduledRewardCancelAdapter(pool, 'bad-schema!'),
      ).toThrow(/schema/i);
    });

    function runCoreSuite(getPool: () => Pool) {
      it('cancels atomically across concurrent races, records activity, and reports not_found/already_paid/not_scheduled', async () => {
        const adapter = new PostgresScheduledRewardCancelAdapter(
          getPool(),
          schema,
        );
        const userId = await seedUser('somchai.k');
        const scheduledId = await seedScheduled({
          userId,
          status: 'scheduled',
        });
        const paidId = await seedScheduled({ userId, status: 'paid' });
        const actor = { id: 'admin-9', label: 'Admin B', role: 'superadmin' };
        const now = new Date('2026-11-10T03:00:00.000Z');

        const [c1, c2] = await Promise.all([
          adapter.cancelInTransaction({
            scheduledId,
            actor,
            reason: 'Wrong member',
            now,
          }),
          adapter.cancelInTransaction({
            scheduledId,
            actor,
            reason: 'Duplicate click',
            now,
          }),
        ]);
        const outcomes = [c1.kind, c2.kind].sort();
        expect(outcomes).toEqual(['cancelled', 'not_scheduled']);
        const won = c1.kind === 'cancelled' ? c1 : c2;
        if (won.kind !== 'cancelled') throw new Error('Expected cancelled');
        expect(won.row).toMatchObject({
          scheduled_id: scheduledId,
          status: 'cancelled',
          username: 'somchai.k',
          cancel_reason: expect.any(String),
        });

        const activityRows = await getPool().query(
          `SELECT action, entity_id FROM "${schema}".admin_activity_events WHERE entity_id = $1`,
          [scheduledId],
        );
        expect(activityRows.rows).toHaveLength(1);
        expect(activityRows.rows[0]).toMatchObject({
          action: 'reward.schedule_cancelled',
          entity_id: scheduledId,
        });

        expect(
          await adapter.cancelInTransaction({
            scheduledId: hexId(),
            actor,
            reason: 'Missing',
            now,
          }),
        ).toEqual({ kind: 'not_found' });

        expect(
          await adapter.cancelInTransaction({
            scheduledId: paidId,
            actor,
            reason: 'Too late',
            now,
          }),
        ).toEqual({ kind: 'already_paid' });
      });

      it('surfaces database errors from broken views', async () => {
        const broken = new PostgresScheduledRewardCancelAdapter(
          getPool(),
          brokenSchema,
        );
        await expect(
          broken.cancelInTransaction({
            scheduledId: hexId(),
            actor: { id: 'a1', label: 'A1', role: 'superadmin' },
            reason: 'Check',
            now: new Date(),
          }),
        ).rejects.toThrow();
      });
    }

    runCoreSuite(() => pool);

    describeZones(`with database TimeZone ${ZONE}`, () => {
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
        zonedPool = server.newPool(8);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      runCoreSuite(() => zonedPool);
    });
  },
);
