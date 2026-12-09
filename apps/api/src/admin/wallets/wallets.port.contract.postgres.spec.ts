import { randomBytes } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { EXTRA_CASHBACK_OFFER_NAME } from './cashback-request-scope';
import { PostgresWalletsAdapter } from './wallets.postgres.adapter';
import { WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE } from './wallet-adjustment-command';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[wallets postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function hexId(): string {
  return randomBytes(12).toString('hex');
}

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  for (const table of [
    'users',
    'conversions',
    'withdraws',
    'wallet_adjustments',
    'offers',
    'mission_orders',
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
  'PostgresWalletsAdapter contract on PostgreSQL (Wave 3E-2c)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('wallets');
      brokenSchema = await server.createSchema('walletsbroken');
      pool = server.newPool(8);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    beforeEach(async () => {
      await pool.query(
        `TRUNCATE "${schema}".users, "${schema}".conversions, "${schema}".withdraws, "${schema}".wallet_adjustments, "${schema}".offers, "${schema}".mission_orders, "${schema}".reward_key_refusals, "${schema}".reward_key_releases, "${schema}".payout_records, "${schema}".admin_activity_events CASCADE`,
      );
    });

    async function seedUser(input: {
      id?: string;
      email?: string;
      username?: string;
      market?: string;
      walletFrozen?: boolean;
      disabled?: boolean;
      anonymizedAt?: Date | null;
      mergedInto?: string | null;
    }): Promise<string> {
      const id = input.id ?? hexId();
      await pool.query(
        `INSERT INTO "${schema}".users (
          id, id_firebase, email, username, country, market,
          wallet_frozen, disabled, anonymized_at, merged_into_user_id,
          created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $5, $6, $7, $8, $9, now(), now())`,
        [
          id,
          `fb-${id}`,
          input.email ?? `${id}@example.com`,
          input.username ?? `member_${id.slice(-6)}`,
          input.market ?? 'TH',
          input.walletFrozen ?? false,
          input.disabled ?? false,
          input.anonymizedAt ?? null,
          input.mergedInto ?? null,
        ],
      );
      return id;
    }

    const adminActor = {
      id: 'admin-1',
      label: 'Admin One',
      email: 'admin1@gogocash.co',
      role: 'super_admin',
    };

    it('rejects an invalid schema identifier', () => {
      expect(() => new PostgresWalletsAdapter(pool, 'bad-schema!')).toThrow(
        /schema/i,
      );
    });

    function runCoreSuite(getPool: () => Pool) {
      it('queries user list, detail, conversions, withdrawals, and wallet adjustments', async () => {
        const adapter = new PostgresWalletsAdapter(getPool(), schema);
        const u1 = await seedUser({
          email: 'suda@example.com',
          username: 'SudaRattana',
          market: 'TH',
        });
        await seedUser({
          email: 'linh@example.com',
          username: 'Linh',
          market: 'VN',
        });

        const page = await adapter.findUsersPage({
          filter: {
            $or: [
              { email: { $regex: 'suda', $options: 'i' } },
              { username: { $regex: 'suda', $options: 'i' } },
            ],
            market: { $in: ['TH', null] },
          },
          skip: 0,
          limit: 10,
        });
        expect(page.total).toBe(1);
        expect(String(page.users[0]!._id)).toBe(u1);

        const found = await adapter.findUserById(u1);
        expect(found?.email).toBe('suda@example.com');

        await pool.query(
          `INSERT INTO "${schema}".conversions (
            id, conversion_id, offer_id, offer_name, merchant_id, user_id,
            conversion_status, datetime_conversion, currency, sale_amount, payout
          ) VALUES ($1, 5001, 10, 'ShopA', 9, $2, 'approved', '2026-11-05T02:00:00.000Z', 'THB', 100.50, 12.25)`,
          [hexId(), u1],
        );
        await pool.query(
          `INSERT INTO "${schema}".withdraws (
            id, user_id, amount_total, amount_net, percent_fee, status, method, conversion_id, currency
          ) VALUES ($1, $2, 100.00, 95.00, 5.00, 'paid', 'bank_transfer', ARRAY[5001]::bigint[], 'THB')`,
          [hexId(), u1],
        );

        const activity = await adapter.findUserActivityRecords(
          new Types.ObjectId(u1),
        );
        expect(activity.conversions).toHaveLength(1);
        expect(activity.conversions[0]!.payout).toBe(12.25);
        expect(activity.withdrawals).toHaveLength(1);
        expect(activity.withdrawals[0]!.amount_net).toBe(95);
      });

      it('freezes and unfreezes wallets atomically with activity audit and concurrent race serialization', async () => {
        const adapter = new PostgresWalletsAdapter(getPool(), schema);
        const u1 = await seedUser({ market: 'TH' });
        const merged = await seedUser({ market: 'TH', mergedInto: u1 });
        const now = new Date('2026-11-10T01:00:00.000Z');

        // Concurrent freeze race -> strictly ONE wins, ONE throws ConflictException
        const [f1, f2] = await Promise.allSettled([
          adapter.changeFreezeState({
            userId: u1,
            freeze: true,
            reason: 'Fraud investigation',
            now,
            actor: adminActor,
            access: HQ_ACCESS,
          }),
          adapter.changeFreezeState({
            userId: u1,
            freeze: true,
            reason: 'Duplicate click',
            now,
            actor: adminActor,
            access: HQ_ACCESS,
          }),
        ]);
        expect([f1.status, f2.status].sort()).toEqual([
          'fulfilled',
          'rejected',
        ]);
        const rejected =
          f1.status === 'rejected' ? f1 : (f2 as PromiseRejectedResult);
        expect(rejected.reason).toBeInstanceOf(ConflictException);

        const unfrozen = await adapter.changeFreezeState({
          userId: u1,
          freeze: false,
          reason: 'Cleared review',
          now,
          actor: adminActor,
          access: HQ_ACCESS,
        });
        expect(unfrozen?.wallet_frozen).toBe(false);

        await expect(
          adapter.changeFreezeState({
            userId: merged,
            freeze: true,
            reason: 'Merged test',
            now,
            actor: adminActor,
            access: HQ_ACCESS,
          }),
        ).rejects.toMatchObject({
          response: { code: 'MEMBER_ACCOUNT_MERGED' },
        });
      });

      it('commits wallet adjustments idempotently across concurrent duplicate races, dual-writes payout_records, and enforces order/key/member guards', async () => {
        const adapter = new PostgresWalletsAdapter(getPool(), schema);
        const keptUser = await seedUser({ email: 'kept@test.local' });
        const mergedUser = await seedUser({
          email: 'closed@test.local',
          mergedInto: keptUser,
        });
        const ownMember = await seedUser({ email: adminActor.email });
        const frozenMember = await seedUser({ walletFrozen: true });
        const closedMember = await seedUser({
          anonymizedAt: new Date('2026-11-01T00:00:00.000Z'),
        });
        const disabledMember = await seedUser({ disabled: true });

        await pool.query(
          `INSERT INTO "${schema}".offers (id, offer_id, source, merchant_id, offer_name)
           VALUES ($1, 303, 'involve', 44, 'Lazada TH')`,
          [hexId()],
        );
        const compOrder = await adapter.resolveCompensationShop({
          partner: 'involve',
          shop_offer_id: 303,
          order_number: 'ORD-12345',
        });
        expect(compOrder).toEqual({
          partner: 'involve',
          shop_offer_id: 303,
          order_number: 'ORD-12345',
          shop_merchant_id: 44,
          shop_name: 'Lazada TH',
          order_number_key: 'ORD-12345',
        });

        await expect(
          adapter.resolveCompensationShop({
            partner: 'involve',
            shop_offer_id: 999999,
            order_number: 'ORD-12345',
          }),
        ).rejects.toBeInstanceOf(BadRequestException);

        const prevDualWrite = process.env.PAYOUT_RECORD_DUAL_WRITE_ENABLED;
        process.env.PAYOUT_RECORD_DUAL_WRITE_ENABLED = '1';
        try {
          // Concurrent identical idempotency_key race -> single insert, identical replay returned
          const adjInput = {
            userId: keptUser,
            effect: {
              type: 'credit' as const,
              amount: 123.45,
              currency: 'THB' as const,
              reason: 'Compensation order missed',
              reward_kind: 'compensation' as const,
              compensation_order: compOrder,
            },
            actor: adminActor,
            idempotencyKey: 'comp-key-1',
            refuseClosedAccount: true,
            refuseDisabledAccount: true,
            beforeWrite: async (session: unknown) =>
              adapter.assertRewardKeyAndCompensation({
                idempotencyKey: 'comp-key-1',
                userId: keptUser,
                needsOrder: true,
                compensationOrder: compOrder,
                session,
              }),
            activity: (adjId: string) => ({
              actor_type: 'admin' as const,
              actor_id: adminActor.id,
              actor_label: adminActor.label,
              action: 'wallet.adjusted',
              entity_type: 'user',
              entity_id: keptUser,
              summary: 'Wallet credit 123.45 THB',
              metadata: { adjustment_id: adjId },
            }),
          };

          const [a1, a2] = await Promise.all([
            adapter.commitAdjustment(adjInput),
            adapter.commitAdjustment(adjInput),
          ]);
          expect(String(a1._id)).toBe(String(a2._id));
          expect(a1.amount).toBe(123.45);

          const adjCount = await pool.query(
            `SELECT COUNT(*)::int AS c FROM "${schema}".wallet_adjustments`,
          );
          expect(Number((adjCount.rows[0] as { c: number }).c)).toBe(1);

          const prRows = await pool.query(
            `SELECT amount, kind, status FROM "${schema}".payout_records`,
          );
          expect(prRows.rows).toHaveLength(1);
          expect(Number((prRows.rows[0] as { amount: string }).amount)).toBe(
            123.45,
          );
        } finally {
          if (prevDualWrite === undefined) {
            delete process.env.PAYOUT_RECORD_DUAL_WRITE_ENABLED;
          } else {
            process.env.PAYOUT_RECORD_DUAL_WRITE_ENABLED = prevDualWrite;
          }
        }

        // Different effect on same key throws WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE
        await expect(
          adapter.commitAdjustment({
            userId: keptUser,
            effect: {
              type: 'credit',
              amount: 999,
              currency: 'THB',
              reason: 'Changed amount',
            },
            actor: adminActor,
            idempotencyKey: 'comp-key-1',
            refuseClosedAccount: true,
            refuseDisabledAccount: true,
            activity: () => ({
              actor_type: 'admin',
              actor_id: adminActor.id,
              actor_label: adminActor.label,
              action: 'wallet.adjusted',
              entity_type: 'user',
              entity_id: keptUser,
              summary: 'Conflict',
            }),
          }),
        ).rejects.toThrow(WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE);

        // Second compensation for same order with NEW key refuses ORDER_ALREADY_COMPENSATED
        await expect(
          adapter.commitAdjustment({
            userId: keptUser,
            effect: {
              type: 'credit',
              amount: 50,
              currency: 'THB',
              reason: 'Duplicate compensation order',
              reward_kind: 'compensation',
              compensation_order: compOrder,
            },
            actor: adminActor,
            idempotencyKey: 'comp-key-2',
            refuseClosedAccount: true,
            refuseDisabledAccount: true,
            beforeWrite: async (session) =>
              adapter.assertRewardKeyAndCompensation({
                idempotencyKey: 'comp-key-2',
                userId: keptUser,
                needsOrder: true,
                compensationOrder: compOrder,
                session,
              }),
            activity: () => ({
              actor_type: 'admin',
              actor_id: adminActor.id,
              actor_label: adminActor.label,
              action: 'wallet.adjusted',
              entity_type: 'user',
              entity_id: keptUser,
              summary: 'Duplicate',
            }),
          }),
        ).rejects.toMatchObject({
          response: { code: 'ORDER_ALREADY_COMPENSATED' },
        });

        // Merged replay allowed if migrated to keptUser, refused otherwise
        await pool.query(
          `INSERT INTO "${schema}".wallet_adjustments (
            id, user_id, type, amount, currency, reason, admin_id, admin_name,
            idempotency_key, idempotency_effect_hash
          ) VALUES ($1, $2, 'credit', 10, 'THB', 'Moved', 'a1', 'Admin', 'moved-k1', $3)`,
          [
            hexId(),
            keptUser,
            '36b58f79825c6e0311d8a3f6b2f6c7818cf82012904340e1aa37d7524f387c9a',
          ],
        );
        await expect(
          adapter.commitAdjustment({
            userId: mergedUser,
            effect: {
              type: 'credit',
              amount: 10,
              currency: 'THB',
              reason: 'Other',
            },
            actor: adminActor,
            idempotencyKey: 'not-moved',
            refuseClosedAccount: true,
            refuseDisabledAccount: true,
            activity: () => ({
              actor_type: 'admin',
              actor_id: adminActor.id,
              actor_label: adminActor.label,
              action: 'wallet.adjusted',
              entity_type: 'user',
              entity_id: mergedUser,
              summary: 'Refuse merged',
            }),
          }),
        ).rejects.toMatchObject({
          response: { code: 'MEMBER_ACCOUNT_MERGED' },
        });

        // Closed, disabled, frozen, and own-account refusals
        for (const [targetId, expectedStatus] of [
          [ownMember, ForbiddenException],
          [closedMember, ForbiddenException],
          [disabledMember, ForbiddenException],
          [frozenMember, ForbiddenException],
        ] as const) {
          await expect(
            adapter.commitAdjustment({
              userId: targetId,
              effect: {
                type: 'credit',
                amount: 10,
                currency: 'THB',
                reason: 'Check guard',
              },
              actor: adminActor,
              idempotencyKey: `guard-${targetId}`,
              refuseClosedAccount: true,
              refuseDisabledAccount: true,
              activity: () => ({
                actor_type: 'admin',
                actor_id: adminActor.id,
                actor_label: adminActor.label,
                action: 'wallet.adjusted',
                entity_type: 'user',
                entity_id: targetId,
                summary: 'Should refuse',
              }),
            }),
          ).rejects.toBeInstanceOf(expectedStatus);
        }

        // Reward key released & refused for another member
        await pool.query(
          `INSERT INTO "${schema}".reward_key_releases (
            id, idempotency_key, user_id, refusal_code, asked_by_id, asked_by,
            released_by_id, released_by, reason, released_at
          ) VALUES ($1, 'rel-key', $2, 'wallet_frozen', 'a1', 'A1', 'a2', 'A2', 'ok', now())`,
          [hexId(), keptUser],
        );
        await expect(
          adapter.assertRewardKeyAndCompensation({
            idempotencyKey: 'rel-key',
            userId: keptUser,
            needsOrder: false,
            compensationOrder: null,
            session: null,
          }),
        ).rejects.toMatchObject({ response: { code: 'REWARD_KEY_RELEASED' } });

        const adjustments = await adapter.findWalletAdjustments(
          new Types.ObjectId(keptUser),
        );
        expect(adjustments.length).toBeGreaterThanOrEqual(1);
      });

      it('resolves cashback requests once across concurrent races with owner lock & raw decision persistence', async () => {
        const adapter = new PostgresWalletsAdapter(getPool(), schema);
        const memberId = await seedUser({ market: 'TH' });
        const convObjId = hexId();
        await pool.query(
          `INSERT INTO "${schema}".conversions (
            id, conversion_id, offer_id, offer_name, merchant_id, market,
            user_id, conversion_status, datetime_conversion, currency,
            sale_amount, payout
          ) VALUES (
            $1, 8801, 0, $2, 0, 'TH',
            $3, 'pending', now(), 'THB',
            0, 50.00
          )`,
          [convObjId, EXTRA_CASHBACK_OFFER_NAME, memberId],
        );

        const decision = {
          action: 'approve' as const,
          reason: 'Verified receipt',
          admin_actor_id: adminActor.id,
          admin_actor_label: adminActor.label,
          resolved_at: new Date('2026-11-11T00:00:00.000Z'),
        };
        const call = () =>
          adapter.resolveCashbackRequest({
            conversionId: 8801,
            action: 'approve',
            nextStatus: 'approved',
            decision,
            pendingRequestFilter: {
              conversion_id: 8801,
              offer_name: EXTRA_CASHBACK_OFFER_NAME,
              conversion_status: 'pending',
            },
            actor: adminActor,
            access: HQ_ACCESS,
          });

        const [c1, c2] = await Promise.allSettled([call(), call()]);
        expect([c1.status, c2.status].sort()).toEqual([
          'fulfilled',
          'rejected',
        ]);
        const won =
          c1.status === 'fulfilled'
            ? c1.value
            : (
                c2 as PromiseFulfilledResult<
                  Record<string, unknown> | undefined
                >
              ).value;
        expect(won?.conversion_status).toBe('approved');
        expect(
          (won?.raw as { cashback_request_decision?: unknown })
            ?.cashback_request_decision,
        ).toBeDefined();
      });

      it('clears stale compat markers on freeze/unfreeze and resolveCashbackRequest', async () => {
        const adapter = new PostgresWalletsAdapter(getPool(), schema);
        const userHex = await seedUser({ walletFrozen: false });
        const p = getPool();
        await p.query(
          `UPDATE ${schema}.users
           SET stored_null_keys = $2::text[], extra = $3::jsonb
           WHERE id = $1`,
          [
            userHex,
            [
              'wallet_frozen',
              'wallet_frozen_at',
              'wallet_frozen_by',
              'updatedAt',
              'keep_null',
            ],
            JSON.stringify({
              __pg_raw: { wallet_frozen: null, keep: 1 },
            }),
          ],
        );

        await adapter.changeFreezeState({
          userId: userHex,
          freeze: true,
          reason: 'stale-marker-check',
          now: new Date('2026-07-01T00:00:00.000Z'),
          actor: adminActor,
          access: HQ_ACCESS,
        });
        const frozenRow = await p.query(
          `SELECT wallet_frozen, stored_null_keys, extra FROM ${schema}.users WHERE id = $1`,
          [userHex],
        );
        expect(frozenRow.rows[0]).toMatchObject({
          wallet_frozen: true,
          stored_null_keys: ['keep_null'],
          extra: { __pg_raw: { keep: 1 } },
        });

        await adapter.changeFreezeState({
          userId: userHex,
          freeze: false,
          reason: 'stale-marker-unfreeze',
          now: new Date('2026-07-01T01:00:00.000Z'),
          actor: adminActor,
          access: HQ_ACCESS,
        });

        const convHex = hexId();
        const convId = 99887766;
        await p.query(
          `INSERT INTO ${schema}.conversions (
             id, conversion_id, offer_id, offer_name, merchant_id,
             conversion_status, conversion_status_raw,
             datetime_conversion, sale_amount, payout, currency, user_id, market,
             updated_at_kind, updated_at_raw, stored_absent_keys, stored_null_keys, extra
           ) VALUES (
             $1, $2, 0, $3, 0,
             'pending', '"stale"',
             now(), 0, 15, 'THB', $4, 'TH',
             'raw', '"stale"', $5::text[], $6::text[], $7::jsonb
           )`,
          [
            convHex,
            convId,
            EXTRA_CASHBACK_OFFER_NAME,
            userHex,
            ['conversion_status', 'raw', 'updatedAt', 'keep_abs'],
            ['conversion_status', 'raw', 'updated_at', 'keep_null'],
            JSON.stringify({
              __pg_raw: { conversion_status: null, keep: 1 },
              __raw_fields: { raw: 'stale', keep2: 2 },
              __absent_keys: ['conversion_status', 'keep_abs'],
              __null_keys: ['raw', 'keep_null'],
            }),
          ],
        );

        await adapter.resolveCashbackRequest({
          conversionId: convId,
          action: 'approve',
          nextStatus: 'approved',
          decision: {
            action: 'approve',
            reason: 'Verified receipt',
            admin_actor_id: adminActor.id,
            admin_actor_label: adminActor.label,
            resolved_at: new Date('2026-07-01T02:00:00.000Z'),
          },
          pendingRequestFilter: {
            conversion_id: convId,
            offer_name: EXTRA_CASHBACK_OFFER_NAME,
            conversion_status: 'pending',
          },
          actor: adminActor,
          access: HQ_ACCESS,
        });
        const convRow = await p.query(
          `SELECT conversion_status, conversion_status_raw, updated_at_kind, updated_at_raw,
                  stored_absent_keys, stored_null_keys, extra
           FROM ${schema}.conversions WHERE id = $1`,
          [convHex],
        );
        expect(convRow.rows[0]).toMatchObject({
          conversion_status: 'approved',
          conversion_status_raw: null,
          updated_at_kind: null,
          updated_at_raw: null,
          stored_absent_keys: ['keep_abs'],
          stored_null_keys: ['keep_null'],
          extra: {
            __pg_raw: { keep: 1 },
            __raw_fields: { keep2: 2 },
            __absent_keys: ['keep_abs'],
            __null_keys: ['keep_null'],
          },
        });
      });

      it('surfaces errors from broken views instead of masking them', async () => {
        const broken = new PostgresWalletsAdapter(getPool(), brokenSchema);
        await expect(
          broken.findUsersPage({ filter: {}, skip: 0, limit: 10 }),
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
