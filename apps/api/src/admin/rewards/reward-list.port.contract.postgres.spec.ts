import { ConflictException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { walletAdjustmentEffectHash } from '../wallets/wallet-adjustment-command';
import { PostgresRewardListAdapter } from './reward-list.postgres.adapter';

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
  for (const table of [
    'users',
    'wallet_adjustments',
    'conversions',
    'scheduled_rewards',
    'reward_key_refusals',
    'reward_key_releases',
    'payout_records',
    'admin_activity_events',
  ]) {
    await pool.query(
      `CREATE OR REPLACE VIEW "${brokenSchema}".${table} AS SELECT 1 WHERE (1 / 0) = 0`,
    );
  }
}

describePostgres(
  'PostgresRewardListAdapter contract on PostgreSQL (Wave 4D-4a)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('rewardlist');
      brokenSchema = await server.createSchema('rewardlistbroken');
      pool = server.newPool(8);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    beforeEach(async () => {
      await pool.query(
        `TRUNCATE "${schema}".users, "${schema}".wallet_adjustments, "${schema}".conversions, "${schema}".scheduled_rewards, "${schema}".reward_key_refusals, "${schema}".reward_key_releases, "${schema}".payout_records, "${schema}".admin_activity_events CASCADE`,
      );
    });

    async function seedUser(
      fields: {
        email?: string;
        walletFrozen?: boolean;
      } = {},
    ): Promise<string> {
      const id = hexId();
      await pool.query(
        `INSERT INTO "${schema}".users (
           id, id_firebase, email, username, market, wallet_frozen,
           created_at, updated_at
         ) VALUES ($1, $2, $3, $4, 'TH', $5, now(), now())`,
        [
          id,
          `fb-${id}`,
          fields.email ?? `${id}@example.com`,
          `m_${id.slice(-6)}`,
          fields.walletFrozen ?? false,
        ],
      );
      return id;
    }

    it('rejects an invalid schema identifier', () => {
      expect(() => new PostgresRewardListAdapter(pool, 'bad-schema!')).toThrow(
        /schema/i,
      );
    });

    function runCoreSuite(getPool: () => Pool) {
      it('pays rows idempotently across concurrent races, schedules rows, and records refusals/activity', async () => {
        const adapter = new PostgresRewardListAdapter(getPool(), schema);
        await adapter.ensureScheduledIndexes();
        const userId = await seedUser({ email: 'member@example.com' });
        const actor = {
          id: 'admin-7',
          label: 'Admin A',
          email: 'admin@gogocash.co',
          role: 'superadmin',
        };
        const effect = {
          type: 'credit' as const,
          amount: 120,
          currency: 'THB' as const,
          reason: 'Quest reward',
          reward_kind: 'prize' as const,
          pay_at: null,
        };
        const effectHash = walletAdjustmentEffectHash(effect);

        expect(await adapter.findMemberEmails([userId])).toEqual([
          { id: userId, email: 'member@example.com' },
        ]);
        expect(
          await adapter.readPlanState({ userId, idempotencyKey: 'list-k1' }),
        ).toEqual({ kind: 'open' });

        const [p1, p2] = await Promise.all([
          adapter.payRow({
            userId,
            idempotencyKey: 'list-k1',
            effect,
            effectHash,
            recordId: hexId(),
            actor,
            activity: (adjustmentId) => ({
              actor_type: 'admin',
              actor_id: actor.id,
              actor_label: actor.label,
              action: 'conversion.reward_granted',
              entity_type: 'wallet_adjustment',
              entity_id: adjustmentId,
              summary: 'Granted 120 THB bonus',
              metadata: { adjustment_id: adjustmentId },
            }),
          }),
          adapter.payRow({
            userId,
            idempotencyKey: 'list-k1',
            effect,
            effectHash,
            recordId: hexId(),
            actor,
            activity: (adjustmentId) => ({
              actor_type: 'admin',
              actor_id: actor.id,
              actor_label: actor.label,
              action: 'conversion.reward_granted',
              entity_type: 'wallet_adjustment',
              entity_id: adjustmentId,
              summary: 'Granted 120 THB bonus',
              metadata: { adjustment_id: adjustmentId },
            }),
          }),
        ]);
        expect([p1.created, p2.created].sort()).toEqual([false, true]);
        expect(p1.adjustmentId).toBe(p2.adjustmentId);

        expect(
          await adapter.readPlanState({ userId, idempotencyKey: 'list-k1' }),
        ).toEqual({
          kind: 'adjustment',
          recordId: p1.adjustmentId,
          effectHash,
        });

        // Schedule row + concurrent replay
        const payAt = new Date('2026-11-15T04:00:00.000Z');
        const schedEffect = { ...effect, pay_at: payAt.getTime() };
        const schedHash = walletAdjustmentEffectHash(schedEffect);
        const schedId = hexId();
        const schedRes = await adapter.scheduleRow({
          userId,
          idempotencyKey: 'list-sched-1',
          effect: schedEffect,
          effectHash: schedHash,
          amountMinor: 12000,
          payAt,
          scheduledId: schedId,
          actor,
          activity: {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'reward.scheduled',
            entity_type: 'scheduled_reward',
            entity_id: schedId,
            summary: 'Scheduled 120 THB bonus',
            metadata: { scheduled_id: schedId },
          },
        });
        expect(schedRes).toEqual({
          key: 'list-sched-1',
          user: userId,
          outcome: 'scheduled',
          scheduled_id: schedId,
          pay_at: payAt.toISOString(),
          replayed: false,
        });
        expect(
          await adapter.readPlanState({
            userId,
            idempotencyKey: 'list-sched-1',
          }),
        ).toEqual({
          kind: 'scheduled',
          scheduledId: schedId,
          effectHash: schedHash,
          payAt,
        });

        // Refusal + list activity
        await adapter.recordRefusal({
          code: 'wallet_frozen',
          key: 'refused-k1',
          user: userId,
          actor,
        });
        await adapter.recordListActivity({
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'reward.list_given',
          entity_type: 'reward_list',
          summary: 'Gave 2 rewards',
          metadata: { rows: 2 },
        });

        // Released key is refused
        await getPool().query(
          `INSERT INTO "${schema}".reward_key_releases (
             id, idempotency_key, user_id, refusal_code, asked_by_id,
             asked_by, released_by_id, released_by, reason, released_at,
             created_at, updated_at
           ) VALUES (
             $1, 'released-k1', $2, 'wallet_frozen', 'admin-7',
             'Admin A', 'acct-1', 'Acct', 'Released', now(), now(), now()
           )`,
          [hexId(), userId],
        );
        await expect(
          adapter.payRow({
            userId,
            idempotencyKey: 'released-k1',
            effect,
            effectHash,
            recordId: hexId(),
            actor,
            activity: () => ({
              actor_type: 'admin',
              actor_id: actor.id,
              actor_label: actor.label,
              action: 'conversion.reward_granted',
              entity_type: 'wallet_adjustment',
              entity_id: hexId(),
              summary: 'Should not pay',
              metadata: {},
            }),
          }),
        ).rejects.toBeInstanceOf(ConflictException);
      });

      it('surfaces database errors from broken views', async () => {
        const broken = new PostgresRewardListAdapter(getPool(), brokenSchema);
        await expect(
          broken.readPlanState({ userId: hexId(), idempotencyKey: 'k1' }),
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
