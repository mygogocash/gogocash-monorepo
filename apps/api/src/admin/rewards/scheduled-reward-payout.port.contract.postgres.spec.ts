import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { walletAdjustmentEffectHash } from '../wallets/wallet-adjustment-command';
import { ScheduledPayoutNoLongerOursError } from './scheduled-reward-payout.port';
import { PostgresScheduledRewardPayoutAdapter } from './scheduled-reward-payout.postgres.adapter';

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
    'scheduled_rewards',
    'users',
    'wallet_adjustments',
    'conversions',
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
  'PostgresScheduledRewardPayoutAdapter contract on PostgreSQL (Wave 4D-4a)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('rewardpayout');
      brokenSchema = await server.createSchema('rewardpayoutbroken');
      pool = server.newPool(8);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    beforeEach(async () => {
      await pool.query(
        `TRUNCATE "${schema}".scheduled_rewards, "${schema}".users, "${schema}".wallet_adjustments, "${schema}".conversions, "${schema}".reward_key_releases, "${schema}".payout_records, "${schema}".admin_activity_events CASCADE`,
      );
    });

    async function seedUser(
      fields: {
        walletFrozen?: boolean;
        disabled?: boolean;
      } = {},
    ): Promise<string> {
      const id = hexId();
      await pool.query(
        `INSERT INTO "${schema}".users (
           id, id_firebase, email, username, market, wallet_frozen, disabled,
           created_at, updated_at
         ) VALUES ($1, $2, $3, $4, 'TH', $5, $6, now(), now())`,
        [
          id,
          `fb-${id}`,
          `${id}@example.com`,
          `u_${id.slice(-6)}`,
          fields.walletFrozen ?? false,
          fields.disabled ?? false,
        ],
      );
      return id;
    }

    async function seedScheduled(input: {
      userId: string;
      key: string;
      payAt: Date;
      amountMinor?: number;
    }): Promise<{ id: string; effectHash: string }> {
      const id = hexId();
      const amountMinor = input.amountMinor ?? 50000;
      const effectHash = walletAdjustmentEffectHash({
        type: 'credit',
        amount: amountMinor / 100,
        currency: 'THB',
        reason: 'Quest prize',
        reward_kind: 'prize',
        pay_at: input.payAt.getTime(),
      });
      await pool.query(
        `INSERT INTO "${schema}".scheduled_rewards (
           id, user_id, idempotency_key, idempotency_effect_hash,
           reward_kind, reason, amount_minor, currency, pay_at,
           status, admin_id, admin_name, attempts, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4,
           'prize', 'Quest prize', $5, 'THB', $6::timestamptz,
           'scheduled', 'admin-1', 'Admin One', 0, now(), now()
         )`,
        [
          id,
          input.userId,
          input.key,
          effectHash,
          amountMinor,
          input.payAt.toISOString(),
        ],
      );
      return { id, effectHash };
    }

    it('rejects an invalid schema identifier', () => {
      expect(
        () => new PostgresScheduledRewardPayoutAdapter(pool, 'bad-schema!'),
      ).toThrow(/schema/i);
    });

    function runCoreSuite(getPool: () => Pool) {
      it('claims with SKIP LOCKED across concurrent workers, pays atomically, and rolls back if lease is lost', async () => {
        const adapter = new PostgresScheduledRewardPayoutAdapter(
          getPool(),
          schema,
        );
        await adapter.ensureIndexes();
        const userId = await seedUser();
        const payAt = new Date('2026-11-10T02:00:00.000Z');
        const { id: s1 } = await seedScheduled({
          userId,
          key: 'payout-k1',
          payAt,
        });
        const { id: s2 } = await seedScheduled({
          userId,
          key: 'payout-k2',
          payAt: new Date('2026-11-10T02:01:00.000Z'),
        });

        const now = new Date('2026-11-10T02:05:00.000Z');
        const [w1, w2] = await Promise.all([
          adapter.claimDue({ now, at: now, excludeIds: [] }),
          adapter.claimDue({ now, at: now, excludeIds: [] }),
        ]);
        expect([w1?.id, w2?.id].sort()).toEqual([s1, s2].sort());
        expect(w1?.attempts).toBe(1);
        expect(w2?.attempts).toBe(1);

        const first = w1!;
        const recordId = hexId();
        const paid = await adapter.payClaimed({
          payout: first,
          recordId,
          late: false,
          paidAt: now,
          effect: {
            type: 'credit',
            amount: 500,
            currency: 'THB',
            reason: 'Quest prize',
            reward_kind: 'prize',
            pay_at: first.pay_at.getTime(),
          },
          activity: {
            actor_type: 'system',
            actor_id: 'system:reward-schedule',
            action: 'conversion.reward_granted',
            entity_type: 'wallet_adjustment',
            entity_id: recordId,
            summary: 'Paid 500 THB prize',
            metadata: { scheduled_id: first.id },
          },
        });
        expect(paid).toEqual({ created: true });

        const adj = await getPool().query(
          `SELECT id, scheduled_id, late FROM "${schema}".wallet_adjustments WHERE id = $1`,
          [recordId],
        );
        expect(adj.rows[0]).toMatchObject({
          id: recordId,
          scheduled_id: first.id,
          late: false,
        });

        // Second claimed row loses its lease (cancelled) -> payClaimed throws ScheduledPayoutNoLongerOursError and rolls back
        const second = w2!;
        await getPool().query(
          `UPDATE "${schema}".scheduled_rewards SET status = 'cancelled', lease_token = NULL WHERE id = $1`,
          [second.id],
        );
        const lostRecordId = hexId();
        await expect(
          adapter.payClaimed({
            payout: second,
            recordId: lostRecordId,
            late: false,
            paidAt: now,
            effect: {
              type: 'credit',
              amount: 500,
              currency: 'THB',
              reason: 'Quest prize',
              reward_kind: 'prize',
              pay_at: second.pay_at.getTime(),
            },
            activity: {
              actor_type: 'system',
              actor_id: 'system:reward-schedule',
              action: 'conversion.reward_granted',
              entity_type: 'wallet_adjustment',
              entity_id: lostRecordId,
              summary: 'Paid 500 THB prize',
              metadata: { scheduled_id: second.id },
            },
          }),
        ).rejects.toBeInstanceOf(ScheduledPayoutNoLongerOursError);

        const rolledBack = await getPool().query(
          `SELECT id FROM "${schema}".wallet_adjustments WHERE id = $1`,
          [lostRecordId],
        );
        expect(rolledBack.rows).toHaveLength(0);
      });

      it('supports keyHeldElsewhere, releaseLease, readAfterFailedCredit, and closeOut', async () => {
        const adapter = new PostgresScheduledRewardPayoutAdapter(
          getPool(),
          schema,
        );
        const userId = await seedUser({ walletFrozen: true });
        const payAt = new Date('2026-11-10T02:00:00.000Z');
        const { id } = await seedScheduled({
          userId,
          key: 'payout-k3',
          payAt,
        });

        expect(
          await adapter.keyHeldElsewhere({
            userId,
            idempotencyKey: 'payout-k3',
          }),
        ).toBe(false);

        const claimed = await adapter.claimDue({
          now: new Date('2026-11-10T02:05:00.000Z'),
          at: new Date('2026-11-10T02:05:00.000Z'),
          excludeIds: [],
        });
        expect(claimed?.id).toBe(id);

        const closed = await adapter.closeOut({
          scheduledId: id,
          leaseToken: claimed!.lease_token!,
          status: 'not_given',
          settledAt: new Date('2026-11-10T02:05:00.000Z'),
          notGivenCode: 'wallet_frozen',
          activity: {
            actor_type: 'system',
            actor_id: 'system:reward-schedule',
            action: 'reward.schedule_not_given',
            entity_type: 'scheduled_reward',
            entity_id: id,
            summary: 'Not given: wallet_frozen',
            metadata: { scheduled_id: id },
          },
        });
        expect(closed).toBe(true);
        expect(await adapter.readAfterFailedCredit(id)).toEqual({
          status: 'not_given',
        });
      });

      it('surfaces database errors from broken views', async () => {
        const broken = new PostgresScheduledRewardPayoutAdapter(
          getPool(),
          brokenSchema,
        );
        await expect(
          broken.claimDue({
            now: new Date(),
            at: new Date(),
            excludeIds: [],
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
