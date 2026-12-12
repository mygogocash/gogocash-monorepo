import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX } from 'src/user/referral-visit-converted-index.migration';

import { PostgresAdminReferralsAdapter } from './admin-referrals.postgres.adapter';
import { INVITE_CODE_JOURNEY_FIELDS } from './referral-invite-code-journeys';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-referrals postgres spec] skipped: ${skipReason}`);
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
    'referralfunneldays',
    'referrallinkopens',
    'referralvisits',
    'referralclaims',
    'conversions',
    'fee_rates',
    'offers',
    'quest_outbox',
  ]) {
    await pool.query(
      `CREATE OR REPLACE VIEW "${brokenSchema}".${table} AS SELECT 1 WHERE (1 / 0) = 0`,
    );
  }
}

describePostgres(
  'PostgresAdminReferralsAdapter contract on PostgreSQL (Wave 3E-2c)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('adminreferrals');
      brokenSchema = await server.createSchema('adminreferralsbroken');
      pool = server.newPool(8);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    beforeEach(async () => {
      await pool.query(
        `DROP INDEX IF EXISTS "${schema}".${REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX}`,
      );
      await pool.query(
        `TRUNCATE "${schema}".users, "${schema}".referralpayouts, "${schema}".referralfunneldays, "${schema}".referrallinkopens, "${schema}".referralvisits, "${schema}".referralclaims, "${schema}".conversions, "${schema}".fee_rates, "${schema}".offers, "${schema}".quest_outbox CASCADE`,
      );
    });

    async function seedUser(input: {
      id?: string;
      email?: string;
      username?: string;
      market?: string | null;
      referredBy?: string | null;
      referralCode?: string | null;
      createdAt?: Date;
    }): Promise<string> {
      const id = input.id ?? hexId();
      await pool.query(
        `INSERT INTO "${schema}".users (
          id, id_firebase, email, username, market, referred_by, referral_code,
          created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
        [
          id,
          `fb-${id}`,
          input.email ?? `${id}@example.com`,
          input.username ?? `user_${id.slice(-6)}`,
          input.market === undefined ? 'TH' : input.market,
          input.referredBy ?? null,
          input.referralCode ?? null,
          input.createdAt ?? new Date('2026-11-05T03:00:00.000Z'),
        ],
      );
      return id;
    }

    it('rejects an invalid schema identifier', () => {
      expect(
        () => new PostgresAdminReferralsAdapter(pool, 'bad-schema!'),
      ).toThrow(/schema/i);
    });

    function runCoreSuite(getPool: () => Pool) {
      it('reads unpaid bonus inputs, fee_rates, offers max_cap, and offer lookup index', async () => {
        const adapter = new PostgresAdminReferralsAdapter(getPool(), schema);
        expect(adapter.hasUnpaidDeps()).toBe(true);
        expect(adapter.hasFunnelDeps()).toBe(true);
        expect(adapter.hasClaimsDep()).toBe(true);
        expect(adapter.hasVisitDep()).toBe(true);

        await pool.query(
          `INSERT INTO "${schema}".fee_rates (
            id, system, system_stored, max_cap, max_cap_stored,
            referral_bonus_percent, referral_bonus_percent_stored
          ) VALUES ($1, 10, TRUE, 500, TRUE, 18, TRUE)`,
          [hexId()],
        );
        await pool.query(
          `INSERT INTO "${schema}".offers (id, offer_id, source, offer_name, max_cap)
           VALUES ($1, 777, 'involve', 'Brand 777', 250)`,
          [hexId()],
        );

        const friendId = await seedUser({ username: 'BuyerFriend' });
        await pool.query(
          `INSERT INTO "${schema}".conversions (
            id, conversion_id, offer_id, offer_name, merchant_id, source, user_id,
            conversion_status, datetime_conversion, currency, sale_amount, payout,
            referral_bonus_dispatch_status, referral_bonus_dispatch_outcome,
            referral_bonus_dispatch_percent
          ) VALUES (
            $1, 9001, 777, 'Brand 777', 88, 'involve', $2,
            'approved', '2026-11-06T00:00:00.000Z', 'THB', 1000, 100,
            'skipped', 'cap_zero', 18
          )`,
          [hexId(), friendId],
        );

        const unpaid = await adapter.readUnpaidBonusInputs();
        expect(unpaid.livePercent).toBe(18);
        expect(unpaid.fee?.system).toBe(10);
        expect(unpaid.markedDocs).toHaveLength(1);
        expect(unpaid.markedDocs[0]!.payout).toBe(100);
        expect(unpaid.offerMaxCaps.get('involve\u0000777')?.max_cap).toBe(250);
      });

      it('aggregates referral funnel tallies, dead links, and visitor holding stats', async () => {
        const adapter = new PostgresAdminReferralsAdapter(getPool(), schema);
        await pool.query(
          `INSERT INTO "${schema}".referralfunneldays (id, day, device, step, consent_granted, count)
           VALUES ($1, '2026-11-05', 'mobile', 'landing_opened', TRUE, 4),
                  ($2, '2026-11-05', 'mobile', 'landing_opened', FALSE, 2),
                  ($3, '2026-11-01', 'desktop', 'joined', TRUE, 1)`,
          [hexId(), hexId(), hexId()],
        );
        await pool.query(
          `INSERT INTO "${schema}".referrallinkopens (id, referral_code, link_shape, resolved, expires_at, created_at)
           VALUES ($1, 'DEAD1', 'ref', FALSE, now() + interval '7 day', '2026-11-05T10:00:00.000Z'),
                  ($2, 'DEAD1', 'ref', FALSE, now() + interval '7 day', '2026-11-05T11:00:00.000Z'),
                  ($3, 'GOOD1', 'ref', TRUE, now() + interval '7 day', '2026-11-05T12:00:00.000Z')`,
          [hexId(), hexId(), hexId()],
        );
        await pool.query(
          `INSERT INTO "${schema}".referralvisits (
            id, view_id, referral_code, link_shape, device, consent_granted,
            steps_reached, trail, first_seen_at, last_seen_at, expires_at
          ) VALUES ($1, 'v1', 'DEAD1', 'ref', 'mobile', TRUE, ARRAY['open'], '[]'::jsonb, now(), now(), '2026-12-01T00:00:00.000Z')`,
          [hexId()],
        );

        const agg = await adapter.readFunnelAggregates({
          dayFilter: { day: { $gte: '2026-11-04', $lte: '2026-11-06' } },
          openedWindow: {
            createdAt: {
              $gte: new Date('2026-11-05T00:00:00.000Z'),
              $lte: new Date('2026-11-06T00:00:00.000Z'),
            },
          },
          minOpens: 2,
          deadLimit: 10,
          deadPercentExpression: {},
        });
        expect(agg.tally).toEqual([
          { device: 'mobile', step: 'landing_opened', count: 6 },
        ]);
        expect(agg.deadLinks).toEqual([
          { referralCode: 'DEAD1', opened: 2, shown: 0 },
        ]);
        expect(agg.holdingRows).toHaveLength(1);
        expect(agg.holdingRows[0]!.visitors).toBe(1);
      });

      it('queries friends, referrers in scope, payouts, insights, and bonus rows', async () => {
        const adapter = new PostgresAdminReferralsAdapter(getPool(), schema);
        const inviterTh = await seedUser({
          username: 'InviterTH',
          referralCode: 'INVTH1',
          market: 'TH',
        });
        const inviterVn = await seedUser({
          username: 'InviterVN',
          referralCode: 'INVVN1',
          market: 'VN',
        });
        const friend1 = await seedUser({
          email: 'alice@test.local',
          username: 'Alice',
          referredBy: inviterTh,
          market: 'TH',
          createdAt: new Date('2026-11-05T05:00:00.000Z'),
        });
        const friend2 = await seedUser({
          email: 'bob@test.local',
          username: 'Bob',
          referredBy: inviterVn,
          market: 'TH',
          createdAt: new Date('2026-11-04T05:00:00.000Z'),
        });

        const page = await adapter.findFriendsPage({
          filter: {
            referred_by: { $exists: true, $nin: [null, ''] },
            market: 'TH',
            $or: [{ email: { $regex: 'alice', $options: 'i' } }],
          },
          skip: 0,
          limit: 10,
        });
        expect(page.total).toBe(1);
        expect(page.users[0]!.username).toBe('Alice');

        const scopedReferrers = await adapter.findReferrersInScope(
          [inviterTh, inviterVn],
          ['TH'],
        );
        expect(scopedReferrers.map((r) => String(r._id))).toEqual([inviterTh]);

        const candidateIds = await adapter.findCandidateFriendIdsInScope(
          { referred_by: inviterTh },
          ['TH'],
        );
        expect(candidateIds.map((c) => String(c._id))).toEqual([friend1]);

        expect(
          await adapter.findUserUsernameByIdCatching('not-hex'),
        ).toBeNull();
        expect(
          await adapter.findUserUsernameInScopeCatching(inviterVn, ['TH']),
        ).toBeNull();

        // Seed payout + backing conversion
        const payoutKey = 'bonus:conv:1001';
        await pool.query(
          `INSERT INTO "${schema}".referralpayouts (
            id, referrer_id, referee_id, source_conversion_id, source_payout_key,
            source_amount, source_net_cashback, percent, bonus_amount,
            idempotency_key, paid_at, created_at
          ) VALUES (
            $1, $2, $3, 1001, 'payout:1001', 200, 180, 15, 27, $4,
            '2026-11-05T10:00:00.000Z', '2026-11-05T10:00:00.000Z'
          )`,
          [hexId(), inviterTh, friend1, payoutKey],
        );
        await pool.query(
          `INSERT INTO "${schema}".conversions (
            id, conversion_id, offer_id, offer_name, merchant_id, user_id,
            conversion_status, datetime_conversion, currency, sale_amount, payout,
            referral_bonus_payout_key
          ) VALUES (
            $1, 1001, 55, 'Shop', 12, $2,
            'approved', '2026-11-05T08:00:00.000Z', 'THB', 200, 180, $3
          )`,
          [hexId(), friend1, payoutKey],
        );

        const insights = await adapter.readInsightsData({
          listMarket: 'TH',
          withinWindow: {},
          paidWindow: {
            $or: [
              { paid_at: { $gte: new Date('2026-11-05T00:00:00.000Z') } },
              {
                paid_at: null,
                createdAt: { $gte: new Date('2026-11-05T00:00:00.000Z') },
              },
            ],
          },
          purchaseStatuses: ['approved'],
        });
        expect(insights.people[0]).toEqual({
          friends_joined: 2,
          friends_shopped: 1,
          inviters: 2,
        });
        expect(insights.payouts).toHaveLength(1);

        const ledgerPage = await adapter.findPayoutLedgerPage({
          filter: { referrer_id: new Types.ObjectId(inviterTh) },
          select: 'referrer_id referee_id bonus_amount idempotency_key',
          skip: 0,
          limit: 10,
        });
        expect(ledgerPage.total).toBe(1);
        expect(ledgerPage.rows[0]!.bonus_amount).toBe(27);

        const allLedger = await adapter.findPayoutLedgerAll({
          filter: { source_conversion_id: 1001 },
          select: 'idempotency_key bonus_amount',
          maxTimeMS: 3000,
          sortDesc: true,
        });
        expect(allLedger).toHaveLength(1);

        const bonusRows = await adapter.findConversionBonusRowsByKeys([
          payoutKey,
        ]);
        expect(bonusRows).toHaveLength(1);
        expect(bonusRows[0]!.currency).toBe('THB');

        const summaryFriends = await adapter.findFriendsForSummary({
          inviterIdHex: inviterTh,
          market: 'TH',
          countrySet: ['TH'],
        });
        expect(summaryFriends).toHaveLength(1);

        const byIds = await adapter.findPayoutsByReferees(
          [new Types.ObjectId(friend1), new Types.ObjectId(friend2)],
          'referee_id bonus_amount idempotency_key',
        );
        expect(byIds).toHaveLength(1);
      });

      it('settles referral claims atomically across concurrent approve races and queues outbox join points once', async () => {
        const adapter = new PostgresAdminReferralsAdapter(getPool(), schema);
        const inviter = await seedUser({ username: 'InviterClaim' });
        const friend = await seedUser({ username: 'ClaimFriend' });
        const claimId = hexId();
        await pool.query(
          `INSERT INTO "${schema}".referralclaims (
            id, claimant_id, inviter_id, status, evidence, created_at
          ) VALUES ($1, $2, $3, 'pending', 'friend_named', now())`,
          [claimId, friend, inviter],
        );

        const list = await adapter.findReferralClaimsPage({
          filter: { status: { $in: ['pending', 'unmatched'] } },
          skip: 0,
          limit: 10,
        });
        expect(list.total).toBe(1);

        const now = new Date('2026-11-07T00:00:00.000Z');
        const [r1, r2] = await Promise.all([
          adapter.settleClaim(
            { adminId: 'admin-1', approve: true, claimId, now },
            () => undefined,
          ),
          adapter.settleClaim(
            { adminId: 'admin-2', approve: true, claimId, now },
            () => undefined,
          ),
        ]);
        const outcomes = [r1, r2];
        expect(outcomes.filter((o) => o.settled)).toEqual([
          { settled: true, status: 'approved' },
        ]);
        expect(outcomes.filter((o) => !o.settled)).toEqual([
          { settled: false, status: 'not_pending' },
        ]);

        const friendRow = await pool.query(
          `SELECT referred_by FROM "${schema}".users WHERE id = $1`,
          [friend],
        );
        expect((friendRow.rows[0] as { referred_by: string }).referred_by).toBe(
          inviter,
        );
        const outboxCount = await pool.query(
          `SELECT COUNT(*)::int AS c FROM "${schema}".quest_outbox`,
        );
        expect(Number((outboxCount.rows[0] as { c: number }).c)).toBe(1);

        // Unmatched claim put-back on cycle
        const cyclicFriend = await seedUser({ username: 'CyclicTop' });
        const cyclicInviter = await seedUser({
          username: 'CyclicMid',
          referredBy: cyclicFriend,
        });
        const unmatchedClaim = hexId();
        await pool.query(
          `INSERT INTO "${schema}".referralclaims (
            id, claimant_id, inviter_id, status, created_at
          ) VALUES ($1, NULL, $2, 'unmatched', now())`,
          [unmatchedClaim, cyclicInviter],
        );
        const cycleRes = await adapter.settleClaim(
          {
            adminId: 'admin-1',
            approve: true,
            claimId: unmatchedClaim,
            friendId: cyclicFriend,
            now,
          },
          () => undefined,
        );
        expect(cycleRes).toEqual({ settled: false, status: 'referral_cycle' });
      });

      async function seedPendingClaim(
        friend: string,
        inviter: string,
      ): Promise<string> {
        const claimId = hexId();
        await pool.query(
          `INSERT INTO "${schema}".referralclaims (
            id, claimant_id, inviter_id, status, evidence, created_at
          ) VALUES ($1, $2, $3, 'pending', 'friend_named', now())`,
          [claimId, friend, inviter],
        );
        return claimId;
      }

      /** What an approval left behind: the claim, the friend's inviter, join points. */
      async function afterApproval(claimId: string, friend: string) {
        const claim = await pool.query<{
          status: string;
          decided_at: Date | null;
        }>(
          `SELECT status, decided_at FROM "${schema}".referralclaims WHERE id = $1`,
          [claimId],
        );
        const user = await pool.query<{ referred_by: string | null }>(
          `SELECT referred_by FROM "${schema}".users WHERE id = $1`,
          [friend],
        );
        const outbox = await pool.query<{ c: number }>(
          `SELECT COUNT(*)::int AS c FROM "${schema}".quest_outbox`,
        );
        return {
          status: claim.rows[0]?.status,
          decidedAt: claim.rows[0]?.decided_at,
          referredBy: user.rows[0]?.referred_by,
          outbox: Number(outbox.rows[0]?.c),
        };
      }

      const untouched = {
        status: 'pending',
        decidedAt: null,
        referredBy: null,
        outbox: 0,
      };

      /*
       * #4336 review round 1 money L3: the inviter's inviter is an account
       * that was merged into the friend, so recording the inviter would make
       * the friend their own inviter's inviter.
       */
      it('refuses an approval whose inviter chain reaches the friend through a merged account', async () => {
        const adapter = new PostgresAdminReferralsAdapter(getPool(), schema);
        const friend = await seedUser({ username: 'MergeLoopFriend' });
        const closed = await seedUser({ username: 'MergeLoopClosed' });
        const inviter = await seedUser({
          username: 'MergeLoopInviter',
          referredBy: closed,
        });
        await pool.query(
          `UPDATE "${schema}".users SET merged_into_user_id = $2 WHERE id = $1`,
          [closed, friend],
        );
        const claimId = await seedPendingClaim(friend, inviter);

        const result = await adapter.settleClaim(
          {
            adminId: 'admin-1',
            approve: true,
            claimId,
            now: new Date('2026-11-07T00:00:00.000Z'),
          },
          () => undefined,
        );

        expect(result).toEqual({ settled: false, status: 'referral_cycle' });
        expect(await afterApproval(claimId, friend)).toEqual(untouched);
      });

      /*
       * #9000 (CodeRabbit on #9003, round 3): the friend's own account was
       * merged into another one, and the inviter was invited by the closed
       * friend. The walk follows that link to the kept account, which is not
       * the friend, so the loop read as clear and the approval wrote onto the
       * closed row. A closed friend is now refused with the merged-account
       * 409, and nothing is stamped, written or queued.
       */
      const merged = {
        status: 409,
        response: { code: 'MEMBER_ACCOUNT_MERGED' },
      };

      it('refuses an approval whose friend was merged into another account', async () => {
        const adapter = new PostgresAdminReferralsAdapter(getPool(), schema);
        const kept = await seedUser({ username: 'MergedFriendKept' });
        const friend = await seedUser({ username: 'MergedFriendClosed' });
        const inviter = await seedUser({
          username: 'MergedFriendInviter',
          referredBy: friend,
        });
        await pool.query(
          `UPDATE "${schema}".users SET merged_into_user_id = $2 WHERE id = $1`,
          [friend, kept],
        );
        const claimId = await seedPendingClaim(friend, inviter);

        await expect(
          adapter.settleClaim(
            {
              adminId: 'admin-1',
              approve: true,
              claimId,
              now: new Date('2026-11-07T00:00:00.000Z'),
            },
            () => undefined,
          ),
        ).rejects.toMatchObject(merged);
        expect(await afterApproval(claimId, friend)).toEqual(untouched);
      });

      it('refuses an approval whose friend holds a merge pointer the import kept raw', async () => {
        const adapter = new PostgresAdminReferralsAdapter(getPool(), schema);
        const friend = await seedUser({ username: 'RawPointerFriend' });
        const inviter = await seedUser({ username: 'RawPointerInviter' });
        await pool.query(
          `UPDATE "${schema}".users
           SET merged_into_user_id_raw = '"closed by support"'::jsonb
           WHERE id = $1`,
          [friend],
        );
        const claimId = await seedPendingClaim(friend, inviter);

        await expect(
          adapter.settleClaim(
            {
              adminId: 'admin-1',
              approve: true,
              claimId,
              now: new Date('2026-11-07T00:00:00.000Z'),
            },
            () => undefined,
          ),
        ).rejects.toMatchObject(merged);
        expect(await afterApproval(claimId, friend)).toEqual(untouched);
      });

      /*
       * #9000: a chain that cannot be followed has not been shown loop-free,
       * so the approval is refused as a loop (fail closed) rather than ending
       * in a server error, and the log names members by short ref only.
       */
      const expectShortRefWarning = (
        warnings: string[],
        at: string,
        ids: string[],
      ) => {
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain(`userRef=${at.slice(-6)}`);
        for (const id of ids) expect(warnings[0]).not.toContain(id);
      };

      it('fails closed when a merge link on the inviter chain cannot be followed', async () => {
        const adapter = new PostgresAdminReferralsAdapter(getPool(), schema);
        const friend = await seedUser({ username: 'BrokenLinkFriend' });
        const closed = await seedUser({ username: 'BrokenLinkClosed' });
        const inviter = await seedUser({
          username: 'BrokenLinkInviter',
          referredBy: closed,
        });
        // A pointer MongoDB held as a name, kept raw by the import.
        await pool.query(
          `UPDATE "${schema}".users
           SET merged_into_user_id_raw = '"closed by support"'::jsonb
           WHERE id = $1`,
          [closed],
        );
        const claimId = await seedPendingClaim(friend, inviter);
        const warnings: string[] = [];

        const result = await adapter.settleClaim(
          {
            adminId: 'admin-1',
            approve: true,
            claimId,
            now: new Date('2026-11-07T00:00:00.000Z'),
          },
          (line) => warnings.push(line),
        );

        expect(result).toEqual({ settled: false, status: 'referral_cycle' });
        expect(await afterApproval(claimId, friend)).toEqual(untouched);
        expectShortRefWarning(warnings, closed, [friend, closed, inviter]);
      });

      /*
       * #9096: the claim names an inviter whose account was merged into
       * another one while it waited. The approval checks and writes the kept
       * account, and the join points name it. The claim row keeps the
       * inviter it was filed with.
       */
      describe('an inviter whose account was merged into another one (#9096)', () => {
        const now = new Date('2026-11-07T00:00:00.000Z');

        async function mergeInto(closed: string, kept: string): Promise<void> {
          await pool.query(
            `UPDATE "${schema}".users SET merged_into_user_id = $2 WHERE id = $1`,
            [closed, kept],
          );
        }

        it('records the account the inviter was merged into and queues its join points', async () => {
          const adapter = new PostgresAdminReferralsAdapter(getPool(), schema);
          const kept = await seedUser({ username: 'MergedInviterKept' });
          const closed = await seedUser({ username: 'MergedInviterClosed' });
          const friend = await seedUser({ username: 'MergedInviterFriend' });
          await mergeInto(closed, kept);
          const claimId = await seedPendingClaim(friend, closed);

          const result = await adapter.settleClaim(
            { adminId: 'admin-1', approve: true, claimId, now },
            () => undefined,
          );

          expect(result).toEqual({ settled: true, status: 'approved' });
          expect(await afterApproval(claimId, friend)).toMatchObject({
            status: 'approved',
            referredBy: kept,
            outbox: 1,
          });
          const outbox = await pool.query<{ payload: Record<string, unknown> }>(
            `SELECT payload FROM "${schema}".quest_outbox`,
          );
          expect(outbox.rows[0]?.payload.referrer_id).toBe(kept);
          const claim = await pool.query<{ inviter_id: string }>(
            `SELECT inviter_id FROM "${schema}".referralclaims WHERE id = $1`,
            [claimId],
          );
          expect(claim.rows[0]?.inviter_id).toBe(closed);
        });

        it('refuses a loop that closes only through the account the inviter was merged into', async () => {
          const adapter = new PostgresAdminReferralsAdapter(getPool(), schema);
          const friend = await seedUser({ username: 'KeptLoopFriend' });
          const kept = await seedUser({
            username: 'KeptLoopKept',
            referredBy: friend,
          });
          const closed = await seedUser({ username: 'KeptLoopClosed' });
          await mergeInto(closed, kept);
          const claimId = await seedPendingClaim(friend, closed);

          const result = await adapter.settleClaim(
            { adminId: 'admin-1', approve: true, claimId, now },
            () => undefined,
          );

          expect(result).toEqual({ settled: false, status: 'referral_cycle' });
          expect(await afterApproval(claimId, friend)).toEqual(untouched);
        });

        it('refuses an inviter merged into the friend as a self referral', async () => {
          const adapter = new PostgresAdminReferralsAdapter(getPool(), schema);
          const friend = await seedUser({ username: 'SelfMergeFriend' });
          const closed = await seedUser({ username: 'SelfMergeClosed' });
          await mergeInto(closed, friend);
          const claimId = await seedPendingClaim(friend, closed);

          const result = await adapter.settleClaim(
            { adminId: 'admin-1', approve: true, claimId, now },
            () => undefined,
          );

          expect(result).toEqual({ settled: false, status: 'self_referral' });
          expect(await afterApproval(claimId, friend)).toEqual(untouched);
        });

        it('fails closed when the inviter holds a merge pointer the import kept raw', async () => {
          const adapter = new PostgresAdminReferralsAdapter(getPool(), schema);
          const friend = await seedUser({ username: 'RawInviterFriend' });
          const closed = await seedUser({ username: 'RawInviterClosed' });
          await pool.query(
            `UPDATE "${schema}".users
             SET merged_into_user_id_raw = '"closed by support"'::jsonb
             WHERE id = $1`,
            [closed],
          );
          const claimId = await seedPendingClaim(friend, closed);
          const warnings: string[] = [];

          const result = await adapter.settleClaim(
            { adminId: 'admin-1', approve: true, claimId, now },
            (line) => warnings.push(line),
          );

          expect(result).toEqual({ settled: false, status: 'referral_cycle' });
          expect(await afterApproval(claimId, friend)).toEqual(untouched);
          expectShortRefWarning(warnings, closed, [friend, closed]);
        });
      });

      it('takes back the inviter it wrote when a merge link breaks beside the write', async () => {
        const adapter = new PostgresAdminReferralsAdapter(getPool(), schema);
        const friend = await seedUser({ username: 'BreaksLaterFriend' });
        const closed = await seedUser({ username: 'BreaksLaterClosed' });
        const inviter = await seedUser({
          username: 'BreaksLaterInviter',
          referredBy: closed,
        });
        const claimId = await seedPendingClaim(friend, inviter);
        // The pointer turns into a name the moment this approval's write
        // lands, so only the walk after the write meets it.
        await pool.query(`
          CREATE OR REPLACE FUNCTION "${schema}".break_merge_link()
          RETURNS trigger LANGUAGE plpgsql AS $fn$
          BEGIN
            UPDATE "${schema}".users
            SET merged_into_user_id_raw = '"closed by support"'::jsonb
            WHERE id = '${closed}';
            RETURN NULL;
          END
          $fn$`);
        await pool.query(`
          CREATE TRIGGER break_merge_link
          AFTER UPDATE OF referred_by ON "${schema}".users
          FOR EACH ROW
          WHEN (NEW.id = '${friend}' AND NEW.referred_by = '${inviter}')
          EXECUTE FUNCTION "${schema}".break_merge_link()`);
        try {
          const warnings: string[] = [];
          const result = await adapter.settleClaim(
            {
              adminId: 'admin-1',
              approve: true,
              claimId,
              now: new Date('2026-11-07T00:00:00.000Z'),
            },
            (line) => warnings.push(line),
          );

          expect(result).toEqual({ settled: false, status: 'referral_cycle' });
          expect(await afterApproval(claimId, friend)).toEqual(untouched);
          expectShortRefWarning(warnings, closed, [friend, closed, inviter]);
        } finally {
          await pool.query(
            `DROP TRIGGER IF EXISTS break_merge_link ON "${schema}".users`,
          );
        }
      });

      /*
       * #2608: another door records the friend as the inviter's inviter the
       * moment this approval's write lands. The re-walk sees the loop and
       * must take its own write back, so neither member earns on the other.
       */
      it('takes back the inviter it wrote when a write beside it closed a loop', async () => {
        const adapter = new PostgresAdminReferralsAdapter(getPool(), schema);
        const friend = await seedUser({ username: 'TakeBackFriend' });
        const inviter = await seedUser({ username: 'TakeBackInviter' });
        const claimId = await seedPendingClaim(friend, inviter);
        await pool.query(`
          CREATE OR REPLACE FUNCTION "${schema}".close_referral_loop()
          RETURNS trigger LANGUAGE plpgsql AS $fn$
          BEGIN
            UPDATE "${schema}".users SET referred_by = NEW.id
            WHERE id = NEW.referred_by;
            RETURN NULL;
          END
          $fn$`);
        await pool.query(`
          CREATE TRIGGER close_referral_loop
          AFTER UPDATE OF referred_by ON "${schema}".users
          FOR EACH ROW
          WHEN (NEW.id = '${friend}' AND NEW.referred_by = '${inviter}')
          EXECUTE FUNCTION "${schema}".close_referral_loop()`);
        try {
          const result = await adapter.settleClaim(
            {
              adminId: 'admin-1',
              approve: true,
              claimId,
              now: new Date('2026-11-07T00:00:00.000Z'),
            },
            () => undefined,
          );

          expect(result).toEqual({ settled: false, status: 'referral_cycle' });
          expect(await afterApproval(claimId, friend)).toEqual(untouched);
        } finally {
          await pool.query(
            `DROP TRIGGER IF EXISTS close_referral_loop ON "${schema}".users`,
          );
        }
      });

      it('checks invite-code journey index readiness accurately and reads journey visits', async () => {
        const adapter = new PostgresAdminReferralsAdapter(getPool(), schema);
        expect(await adapter.isInviteCodeJourneysIndexReady()).toBe(false);

        await pool.query(
          `CREATE INDEX ${REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX}
           ON "${schema}".referralvisits (referral_code, converted_at DESC, id DESC)
           WHERE converted_at IS NOT NULL`,
        );
        expect(await adapter.isInviteCodeJourneysIndexReady()).toBe(true);

        const inviterId = await seedUser({ referralCode: 'CODE55' });
        const friendId = await seedUser({
          referredBy: inviterId,
          market: 'TH',
        });
        await pool.query(
          `INSERT INTO "${schema}".referralvisits (
            id, view_id, referral_code, link_shape, device, consent_granted,
            steps_reached, trail, first_seen_at, last_seen_at,
            converted_user_id, converted_at
          ) VALUES (
            $1, 'v-1', 'CODE55', 'ref', 'ios', TRUE,
            ARRAY['landing_opened', 'joined'], '[]'::jsonb,
            '2026-11-05T02:00:00.000Z', '2026-11-05T02:10:00.000Z',
            $2, '2026-11-05T03:00:00.000Z'
          )`,
          [hexId(), friendId],
        );

        const journeys = await adapter.findInviteCodeJourneyVisits({
          filter: {
            referral_code: { $in: ['CODE55'] },
            converted_at: { $gte: new Date('2026-11-04T00:00:00.000Z') },
          },
          select: INVITE_CODE_JOURNEY_FIELDS,
          sort: { converted_at: -1, _id: -1 },
          hint: REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX,
          limit: 50,
        });
        expect(journeys).toHaveLength(1);
        expect(String(journeys[0]!.converted_user_id)).toBe(friendId);

        const byFriend = await adapter.findConvertedVisitsForFriend(
          new Types.ObjectId(friendId),
        );
        expect(byFriend).toHaveLength(1);
        expect(await adapter.findInviterCodeById(inviterId)).toEqual({
          referral_code: 'CODE55',
        });
        expect(String((await adapter.findInviterIdByCode('CODE55'))?._id)).toBe(
          inviterId,
        );
      });

      it('clears stale users compat markers when settleClaim sets referred_by', async () => {
        const adapter = new PostgresAdminReferralsAdapter(getPool(), schema);
        const inviterHex = await seedUser({ referralCode: 'CLAIMSTALE' });
        const friendHex = await seedUser({});
        const claimHex = hexId();
        const p = getPool();
        await p.query(
          `UPDATE ${schema}.users
           SET referred_by = NULL, referred_by_kind = 'null',
               stored_null_keys = $2::text[], extra = $3::jsonb
           WHERE id = $1`,
          [
            friendHex,
            ['referred_by', 'updatedAt', 'keep_null'],
            JSON.stringify({ __pg_raw: { referred_by: null, keep: 1 } }),
          ],
        );
        await p.query(
          `INSERT INTO "${schema}".referralclaims (
            id, claimant_id, inviter_id, status, evidence, created_at
          ) VALUES ($1, $2, $3, 'pending', 'friend_named', now())`,
          [claimHex, friendHex, inviterHex],
        );

        const res = await adapter.settleClaim(
          {
            adminId: 'admin-1',
            approve: true,
            claimId: claimHex,
            now: new Date('2026-11-07T00:00:00.000Z'),
          },
          () => undefined,
        );
        expect(res.status).toBe('approved');

        const userRow = await p.query(
          `SELECT referred_by, referred_by_kind, stored_null_keys, extra FROM ${schema}.users WHERE id = $1`,
          [friendHex],
        );
        expect(userRow.rows[0]).toMatchObject({
          referred_by: inviterHex.toLowerCase(),
          referred_by_kind: null,
          stored_null_keys: ['keep_null'],
          extra: { __pg_raw: { keep: 1 } },
        });
      });

      it('surfaces errors from broken views instead of returning empty sets', async () => {
        const broken = new PostgresAdminReferralsAdapter(
          getPool(),
          brokenSchema,
        );
        await expect(broken.readUnpaidBonusInputs()).rejects.toThrow();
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
