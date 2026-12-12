import { randomBytes } from 'node:crypto';

import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { referralScopeKey } from 'src/quest-task-engine/quest-task-progress.service';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  applyAttributionRepair,
  previewAttributionRepair,
  undoAttributionRepair,
  verifyRepairChain,
} from './referral-attribution-repair';
import { PostgresReferralAttributionRepairAdapter } from './referral-attribution-repair.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[referral-attribution-repair pg spec] skipped: ${skipReason}`);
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
    'referralpayouts',
    'referral_attribution_repairs',
    'admin_activity_events',
    'quest_outbox',
    'quest_task_progress',
  ]) {
    await pool.query(
      `CREATE OR REPLACE VIEW "${brokenSchema}".${table} AS SELECT 1 WHERE (1 / 0) = 0`,
    );
  }
}

describePostgres(
  'PostgresReferralAttributionRepairAdapter contract on PostgreSQL (Wave 3E-2c)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('attrrepair');
      brokenSchema = await server.createSchema('attrrepairbroken');
      pool = server.newPool(8);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    beforeEach(async () => {
      await pool.query(
        `TRUNCATE "${schema}".users, "${schema}".referralpayouts, "${schema}".referral_attribution_repairs, "${schema}".admin_activity_events, "${schema}".quest_outbox, "${schema}".quest_task_progress CASCADE`,
      );
    });

    async function seedUser(input: {
      id?: string;
      market?: string;
      username?: string;
      referralCode?: string | null;
      referredBy?: string | null;
      mergedInto?: string | null;
    }): Promise<string> {
      const id = input.id ?? hexId();
      await pool.query(
        `INSERT INTO "${schema}".users (
          id, id_firebase, market, username, referral_code, referred_by,
          merged_into_user_id, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now())`,
        [
          id,
          `fb-${id}`,
          input.market ?? 'TH',
          input.username ?? `user_${id.slice(-6)}`,
          input.referralCode ?? null,
          input.referredBy ?? null,
          input.mergedInto ?? null,
        ],
      );
      return id;
    }

    it('rejects an invalid schema identifier', () => {
      expect(
        () => new PostgresReferralAttributionRepairAdapter(pool, 'bad-schema!'),
      ).toThrow(/schema/i);
    });

    function runCoreSuite(getPool: () => Pool) {
      it('resolves friend scope, normalized invite codes across merge chains, and country-scoped inviter usernames', async () => {
        const adapter = new PostgresReferralAttributionRepairAdapter(
          getPool(),
          schema,
        );
        const kept = await seedUser({ market: 'TH', username: 'KeptInviter' });
        await seedUser({
          market: 'TH',
          username: 'ClosedInviter',
          referralCode: 'G0G01234',
          mergedInto: kept,
        });
        const foreign = await seedUser({ market: 'VN', username: 'VnInviter' });
        const friend = await seedUser({ market: 'TH', username: 'FriendUser' });

        const foundFriend = await adapter.findFriendById(
          new Types.ObjectId(friend),
        );
        expect(foundFriend?.username).toBe('FriendUser');

        // Typo folding (o->0, i->1, lowercase/dash) forwards through merge chain
        const resolvedOwner =
          await adapter.resolveReferralCodeOwner('gogo-i234');
        expect(resolvedOwner?.toHexString()).toBe(kept);
        expect(await adapter.resolveReferralCodeOwner('UNKNOWN99')).toBeNull();

        const namesTh = await adapter.readInviterUsernames(
          [kept, foreign],
          ['TH'],
        );
        expect(namesTh.get(kept)).toBe('KeptInviter');
        expect(namesTh.has(foreign)).toBe(false);
      });

      it('applies, chains, undoes, and serializes concurrent attribution repairs with outbox + audit atomicity', async () => {
        const adapter = new PostgresReferralAttributionRepairAdapter(
          getPool(),
          schema,
        );
        const inviterA = await seedUser({ username: 'InviterA' });
        const inviterB = await seedUser({ username: 'InviterB' });
        const friend = await seedUser({ username: 'FriendOne' });
        const actor = {
          id: 'admin-1',
          label: 'Operator One',
          role: 'super_admin',
        };
        const now = new Date('2026-11-10T04:00:00.000Z');

        const ctx = {
          store: adapter.store(),
          now: () => now,
          maxConversions: 3,
          queueJoinPoints: true,
        };

        // Race two repairs targeting the same friend -> strictly one wins, other refuses with inviter_already_recorded (or duplicate retry then refuses)
        const results = await Promise.allSettled([
          applyAttributionRepair(ctx, {
            friendId: friend,
            inviterId: inviterA,
            reason: 'Matched onboarding link in ticket #101',
            actor,
          }),
          applyAttributionRepair(ctx, {
            friendId: friend,
            inviterId: inviterB,
            reason: 'Second operator clicked at same moment',
            actor,
          }),
        ]);
        const fulfilled = results.filter(
          (
            r,
          ): r is PromiseFulfilledResult<
            Awaited<ReturnType<typeof applyAttributionRepair>>
          > => r.status === 'fulfilled',
        );
        const rejected = results.filter(
          (r): r is PromiseRejectedResult => r.status === 'rejected',
        );
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect(rejected[0]!.reason).toBeInstanceOf(ConflictException);

        const setResult = fulfilled[0]!.value;
        expect(setResult.join_points).toBe('queued');
        const winningInviter = setResult.repair.to_inviter!;

        const history1 = await ctx.store.listForFriend(friend);
        expect(history1).toHaveLength(1);
        expect(verifyRepairChain(history1).valid).toBe(true);

        // Undo is blocked while the queued outbox row is still pending
        await expect(
          undoAttributionRepair(ctx, {
            repairId: setResult.repair.id,
            reason: 'Blocked while outbox still unsettled',
            actor,
          }),
        ).rejects.toBeInstanceOf(ConflictException);

        // Mark outbox row completed without earning points -> undo now succeeds
        await pool.query(
          `UPDATE "${schema}".quest_outbox SET status = 'completed' WHERE aggregate_id = $1`,
          [friend],
        );

        // Undo while nothing earned/unsettled succeeds and chains seq = 2
        const undoRes = await undoAttributionRepair(ctx, {
          repairId: setResult.repair.id,
          reason: 'Entered wrong account during review',
          actor,
        });
        expect(undoRes.repair.action).toBe('undo');
        expect(undoRes.repair.reverts).toBe(setResult.repair.id);

        const history2 = await ctx.store.listForFriend(friend);
        expect(history2).toHaveLength(2);
        expect(history2.map((h) => h.seq)).toEqual([1, 2]);
        expect(verifyRepairChain(history2).valid).toBe(true);

        const friendRow = await ctx.store.readUser(friend);
        expect(friendRow?.referred_by).toBeNull();

        // Can re-apply after undo: second queueJoinPoints finds existing outbox -> 'already_queued'
        const reapply = await applyAttributionRepair(ctx, {
          friendId: friend,
          inviterId: winningInviter === inviterA ? inviterB : inviterA,
          reason: 'Re-applying correct inviter after undo',
          actor,
        });
        expect(reapply.join_points).toBe('already_queued');

        // Refuses repair when payout exists or undo when quest progress earned / outbox unsettled
        const friendPaid = await seedUser({ username: 'FriendPaid' });
        await pool.query(
          `INSERT INTO "${schema}".referralpayouts (
            id, referrer_id, referee_id, source_conversion_id, source_payout_key,
            source_amount, percent, bonus_amount, idempotency_key
          ) VALUES ($1, $2, $3, 991, 'conv:991', 100, 15, 15, 'payout:991')`,
          [hexId(), inviterA, friendPaid],
        );
        const credited = await ctx.store.creditedForFriend(friendPaid);
        expect(credited).toEqual({ count: 1, total: 15 });

        expect(
          await ctx.store.questPointsEarned(friend, reapply.repair.to_inviter!),
        ).toBe(false);
        await pool.query(
          `INSERT INTO "${schema}".quest_task_progress (
            id, quest_id, task_key, progress_scope_key, beneficiary_user_id,
            task_type, current_value, target_value, completed, active_award,
            award_epoch, active_awarded_points, active_gogopass_bonus_points,
            cap_reached, config_revision
          ) VALUES ($1, $2, 't1', $3, $4, 'invite', 1, 1, TRUE, TRUE, 1, 50, 0, FALSE, 1)`,
          [
            hexId(),
            hexId(),
            referralScopeKey(
              new Types.ObjectId(reapply.repair.to_inviter!),
              new Types.ObjectId(friend),
              'joined',
            ),
            reapply.repair.to_inviter!,
          ],
        );
        expect(
          await ctx.store.questPointsEarned(friend, reapply.repair.to_inviter!),
        ).toBe(true);

        await pool.query(
          `INSERT INTO "${schema}".quest_outbox (
            id, source_type, source_event_id, aggregate_id, event_type,
            transition_version, occurred_at, payload, status, attempts
          ) VALUES ($1, 'account_registration', $2, $3, 'registered', 1, now(), '{}'::jsonb, 'pending', 0)`,
          [hexId(), `reg:${friend}`, friend],
        );
        expect(await ctx.store.joinPointsUnsettled(friend)).toBe(true);
      });

      /*
       * #9096: the repair reads each member's merge pointer, the raw column
       * included. A closed inviter or friend is refused, and the loop guard
       * follows merges up the proposed inviter's chain. Nothing is written.
       */
      it('refuses closed accounts and walks the inviter chain through merges (#9096)', async () => {
        const adapter = new PostgresReferralAttributionRepairAdapter(
          getPool(),
          schema,
        );
        const ctx = {
          store: adapter.store(),
          now: () => new Date('2026-11-10T04:00:00.000Z'),
          maxConversions: 3,
          queueJoinPoints: true,
        };
        const blockedAs = async (friendId: string, inviterId: string) =>
          (await previewAttributionRepair(ctx, { friendId, inviterId })).blocked
            ?.code;
        const keepRaw = (id: string) =>
          getPool().query(
            `UPDATE "${schema}".users
             SET merged_into_user_id_raw = '"closed by support"'::jsonb
             WHERE id = $1`,
            [id],
          );

        const kept = await seedUser({ username: 'MergeKept' });
        const friend = await seedUser({ username: 'MergeFriend' });
        const open = await seedUser({ username: 'MergeOpenInviter' });

        const closedInviter = await seedUser({
          username: 'MergeClosedInviter',
          mergedInto: kept,
        });
        expect(await blockedAs(friend, closedInviter)).toBe('inviter_merged');
        const rawInviter = await seedUser({ username: 'MergeRawInviter' });
        await keepRaw(rawInviter);
        expect(await blockedAs(friend, rawInviter)).toBe('inviter_merged');

        const closedFriend = await seedUser({
          username: 'MergeClosedFriend',
          mergedInto: kept,
        });
        expect(await blockedAs(closedFriend, open)).toBe('friend_merged');

        const closedAbove = await seedUser({
          username: 'MergeClosedAbove',
          mergedInto: friend,
        });
        const loopInviter = await seedUser({
          username: 'MergeLoopInviter',
          referredBy: closedAbove,
        });
        expect(await blockedAs(friend, loopInviter)).toBe('cycle');

        const brokenAbove = await seedUser({ username: 'MergeBrokenAbove' });
        await keepRaw(brokenAbove);
        const brokenInviter = await seedUser({
          username: 'MergeBrokenInviter',
          referredBy: brokenAbove,
        });
        expect(await blockedAs(friend, brokenInviter)).toBe(
          'merge_link_unresolved',
        );

        await expect(
          applyAttributionRepair(ctx, {
            friendId: friend,
            inviterId: closedInviter,
            reason: 'Matched onboarding link in ticket #102',
            actor: { id: 'admin-1', label: 'Operator One' },
          }),
        ).rejects.toBeInstanceOf(ConflictException);
        const after = await getPool().query<{ referred_by: string | null }>(
          `SELECT referred_by FROM "${schema}".users WHERE id = ANY($1)`,
          [[friend, closedFriend]],
        );
        expect(after.rows.map((row) => row.referred_by)).toEqual([null, null]);
      });

      it('clears stale users compat markers on setInviterIfUnset and normalizes hex ids', async () => {
        const friendHex = await seedUser({});
        const inviterHex = await seedUser({ referralCode: 'STALEINV' });
        const p = getPool();
        await p.query(
          `UPDATE ${schema}.users
           SET referred_by = NULL, referred_by_kind = 'null',
               stored_null_keys = $2::text[], extra = $3::jsonb
           WHERE id = $1`,
          [
            friendHex,
            ['referred_by', 'updatedAt', 'keep_null'],
            JSON.stringify({
              __pg_raw: { referred_by: null, other: 'keep' },
              __pg_extra_fields: { updated_at: 1, keep_field: 2 },
            }),
          ],
        );

        const store = new PostgresReferralAttributionRepairAdapter(
          getPool(),
          schema,
        ).store();
        const setOk = await store.setInviterIfUnset(
          friendHex,
          inviterHex.toUpperCase(),
        );
        expect(setOk).toBe(true);

        const afterSet = await p.query(
          `SELECT referred_by, referred_by_kind, stored_null_keys, extra FROM ${schema}.users WHERE id = $1`,
          [friendHex],
        );
        expect(afterSet.rows[0]).toMatchObject({
          referred_by: inviterHex.toLowerCase(),
          referred_by_kind: null,
          stored_null_keys: ['keep_null'],
          extra: {
            __pg_raw: { other: 'keep' },
            __pg_extra_fields: { keep_field: 2 },
          },
        });

        const restored = await store.restoreInviterIfStill(
          friendHex,
          inviterHex.toUpperCase(),
          null,
        );
        expect(restored).toBe(true);
        const afterRestore = await p.query(
          `SELECT referred_by, referred_by_kind FROM ${schema}.users WHERE id = $1`,
          [friendHex],
        );
        expect(afterRestore.rows[0]).toMatchObject({
          referred_by: null,
          referred_by_kind: null,
        });
      });

      it('surfaces database errors from broken views', async () => {
        const broken = new PostgresReferralAttributionRepairAdapter(
          getPool(),
          brokenSchema,
        );
        await expect(
          broken.findFriendById(new Types.ObjectId(hexId())),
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
