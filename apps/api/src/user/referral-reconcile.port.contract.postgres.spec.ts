import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { buildReferralAttributionRepairedOutboxDoc } from 'src/quest-task-engine/referral-phone-verified-recovery';
import {
  postgresTransactionClient,
  type PostgresTransactionClient,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { PostgresReferralReconcileAdapter } from './referral-reconcile.postgres.adapter';
import { describeReferralReconcilePortContract } from './referral-reconcile.port.contract';
import {
  executeReferralReconcile,
  ReferralReconcileService,
} from './referral-reconcile.service';
import {
  adminRepairInviterWrites,
  expectSameInviterMarkers,
  seedImportedMember,
} from './testing/inviter-markers.postgres.kit';
import { decodeUserRow } from './user-account.postgres.adapter';

const skipReason = postgresTestSkipReason();
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[referral-reconcile postgres spec] skipped: ${skipReason}`);
}

describePostgres('PostgresReferralReconcileAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let prisma: PostgresTransactionClient;
  let adapter: PostgresReferralReconcileAdapter;
  let brokenAdapter: PostgresReferralReconcileAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('reconcilemain');
    brokenSchema = await server.createSchema('reconcilebroken');
    pool = server.newPool(4);
    prisma = await postgresTransactionClient.open(pool);

    await applyAllMigrations(pool, schema);

    await pool.query(
      `CREATE VIEW "${brokenSchema}".users AS SELECT 1 / 0 AS id, ''::text AS referred_by, ''::text AS referral_code`,
    );

    adapter = new PostgresReferralReconcileAdapter(prisma, schema);
    brokenAdapter = new PostgresReferralReconcileAdapter(prisma, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    await pool.query(`TRUNCATE TABLE "${schema}".conversions`);
    await pool.query(`TRUNCATE TABLE "${schema}".affiliate_mint_reservations`);
    await pool.query(`TRUNCATE TABLE "${schema}".quest_outbox`);
    await pool.query(`TRUNCATE TABLE "${schema}".referralfunneldays`);
    await pool.query(`TRUNCATE TABLE "${schema}".referralclaims`);
    await pool.query(`TRUNCATE TABLE "${schema}".referralvisits`);
    await pool.query(`TRUNCATE TABLE "${schema}".users CASCADE`);
  });

  describeReferralReconcilePortContract('postgres (America/New_York)', {
    port: () => adapter,
    seedUser: async (user) => {
      await pool.query(
        `INSERT INTO "${schema}".users (id, id_firebase, referral_code, referred_by, merged_into_user_id, verified_phone_e164, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          user._id.toHexString(),
          user.id_firebase ?? `fb-${user._id.toHexString()}`,
          user.referral_code ?? null,
          user.referred_by ?? null,
          user.merged_into_user_id ?? null,
          user.verified_phone_e164 ?? null,
          user.createdAt ?? null,
        ],
      );
    },
    seedVisit: async (visit) => {
      const id = (visit._id ?? new Types.ObjectId()).toHexString();
      await pool.query(
        `INSERT INTO "${schema}".referralvisits
           (id, view_id, converted_user_id, referral_code, device, first_seen_at, last_seen_at, consent_granted, steps_reached, trail, converted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          id,
          `view-${id}`,
          visit.converted_user_id
            ? visit.converted_user_id.toHexString()
            : null,
          visit.referral_code ?? 'REF000',
          'web',
          visit.first_seen_at ?? new Date(),
          visit.last_seen_at ?? new Date(),
          visit.consent_granted ?? false,
          visit.steps_reached ?? [],
          JSON.stringify([]),
          visit.converted_at ?? null,
        ],
      );
    },
    setUnfollowableMergePointer: async (userId, pointer) => {
      await pool.query(
        `UPDATE "${schema}".users
         SET merged_into_user_id = NULL, merged_into_user_id_raw = $2::jsonb
         WHERE id = $1`,
        [userId.toHexString(), JSON.stringify(pointer)],
      );
    },
    seedActivation: async (userId, status) => {
      await pool.query(
        `INSERT INTO "${schema}".affiliate_mint_reservations (id, user_id, user_id_kind, status)
         VALUES ($1, $2, 'value', $3)`,
        [new Types.ObjectId().toHexString(), userId.toHexString(), status],
      );
    },
    seedConversion: async (userId, conversionStatus) => {
      const id = new Types.ObjectId().toHexString();
      await pool.query(
        `INSERT INTO "${schema}".conversions
           (id, conversion_id, offer_id, offer_name, merchant_id, user_id, conversion_status, datetime_conversion, currency, sale_amount, payout)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          id,
          Math.floor(Math.random() * 1_000_000_000) + 1,
          1,
          'Test Offer',
          1,
          userId.toHexString(),
          conversionStatus,
          new Date(),
          'THB',
          '100',
          '10',
        ],
      );
    },
    readUserReferredBy: async (userId) => {
      const res = await pool.query<{ referred_by: string | null }>(
        `SELECT referred_by FROM "${schema}".users WHERE id = $1`,
        [userId.toHexString()],
      );
      return res.rows[0]?.referred_by ?? null;
    },
    seedStoredInviter: async (userId, referredBy) => {
      await seedImportedMember(pool, schema, userId, referredBy);
    },
    readStoredInviter: async (userId) => {
      const res = await pool.query<Parameters<typeof decodeUserRow>[0]>(
        `SELECT * FROM "${schema}".users WHERE id = $1`,
        [userId.toHexString()],
      );
      const row = res.rows[0];
      if (!row) throw new Error('no such member');
      const decoded = decodeUserRow(row);
      if (!('referred_by' in decoded)) return { stored: false };
      const value: unknown = decoded.referred_by;
      if (value === null) return { stored: true, value: null };
      if (typeof value === 'string') return { stored: true, value };
      throw new Error(`unexpected stored inviter: ${String(value)}`);
    },
    countOutboxRows: async (sourceType, sourceEventId) => {
      const res = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM "${schema}".quest_outbox
         WHERE source_type = $1 AND source_event_id = $2`,
        [sourceType, sourceEventId],
      );
      return Number(res.rows[0]?.count ?? '0');
    },
    readOutboxRow: async (sourceType, sourceEventId) => {
      const res = await pool.query<{
        payload: unknown;
        available_at: Date | null;
        created_at: Date | null;
      }>(
        `SELECT payload, available_at, created_at FROM "${schema}".quest_outbox
         WHERE source_type = $1 AND source_event_id = $2`,
        [sourceType, sourceEventId],
      );
      const row = res.rows[0];
      return row
        ? {
            payload: row.payload,
            availableAt: row.available_at,
            createdAt: row.created_at,
          }
        : null;
    },
    countClaimsForClaimant: async (claimantId) => {
      const res = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM "${schema}".referralclaims
         WHERE claimant_id = $1`,
        [claimantId.toHexString()],
      );
      return Number(res.rows[0]?.count ?? '0');
    },
    readClaimTimestamps: async (claimantId) => {
      const res = await pool.query<{
        created_at: Date | null;
        updated_at: Date | null;
      }>(
        `SELECT created_at, updated_at FROM "${schema}".referralclaims
         WHERE claimant_id = $1`,
        [claimantId.toHexString()],
      );
      const row = res.rows[0];
      return row
        ? { createdAt: row.created_at, updatedAt: row.updated_at }
        : null;
    },
    readFunnelStepCount: async (day, step) => {
      const res = await pool.query<{ count: string | null }>(
        `SELECT COALESCE(SUM(count), 0)::text AS count FROM "${schema}".referralfunneldays
         WHERE day = $1 AND step = $2`,
        [day, step],
      );
      return Number(res.rows[0]?.count ?? '0');
    },
  });

  it('preserves UTC timestamps across America/New_York session timezone', async () => {
    const id = new Types.ObjectId();
    const instant = new Date('2026-11-01T05:30:00.000Z');
    await pool.query(
      `INSERT INTO "${schema}".users (id, id_firebase, created_at)
       VALUES ($1, $2, $3)`,
      [id.toHexString(), `fb-${id.toHexString()}`, instant],
    );

    await withSessionTimeZone('America/New_York', async () => {
      const found = await adapter.findUsersWithoutInviter([id], 5);
      expect(found).toHaveLength(1);
      expect(found[0].createdAt?.toISOString()).toBe(instant.toISOString());
    });
  });

  it('surfaces errors from broken views instead of swallowing them', async () => {
    await expect(
      brokenAdapter.readInviterLink(new Types.ObjectId().toHexString()),
    ).rejects.toThrow();
  });

  /*
   * #9114: a repair row with no payload object would pay nothing and spend
   * its event id, so the repair could never queue it again. It is refused,
   * and nothing is written; the nightly run counts it as not queued.
   */
  it('refuses a repair row with no payload object and writes nothing', async () => {
    const withoutPayload: Record<string, unknown> = {
      ...buildReferralAttributionRepairedOutboxDoc({
        userId: new Types.ObjectId(),
        referrerId: new Types.ObjectId(),
        occurredAt: new Date('2026-10-03T00:00:00.000Z'),
      }),
    };
    delete withoutPayload.payload;

    await expect(
      adapter.upsertQuestOutboxRepaired(withoutPayload),
    ).rejects.toThrow('payload');
    await expect(
      adapter.upsertQuestOutboxRepaired({ ...withoutPayload, payload: [] }),
    ).rejects.toThrow('payload');

    const res = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "${schema}".quest_outbox`,
    );
    expect(res.rows[0]?.count).toBe('0');
  });

  /*
   * #9097: the nightly repair's writes keep the inviter markers of migration
   * 0055 in step with `referred_by`, as the admin repair's writes do. Each
   * case seeds two members alike with the move's encoder, writes one through
   * this port and the other through the admin repair, and reads both
   * markers back.
   */
  describe('inviter markers beside referred_by (#9097)', () => {
    const seedImported = (
      id: Types.ObjectId,
      referredBy?: string | null | Types.ObjectId,
    ) => seedImportedMember(pool, schema, id, referredBy);
    const adminRepair = () => adminRepairInviterWrites(pool, schema);
    const expectSameMarkers = (friend: Types.ObjectId, twin: Types.ObjectId) =>
      expectSameInviterMarkers(pool, schema, friend, twin);

    it.each<[string, string | null | undefined]>([
      ['no inviter', undefined],
      ['a stored null inviter', null],
      ['an empty inviter', ''],
    ])(
      'a write over %s leaves the markers the admin repair leaves',
      async (_case, stored) => {
        const friend = new Types.ObjectId();
        const twin = new Types.ObjectId();
        const inviter = new Types.ObjectId().toHexString();
        await seedImported(friend, stored);
        await seedImported(twin, stored);

        expect(await adapter.setInviterIfUnset(friend, inviter)).toBe(true);
        expect(
          await adminRepair().setInviterIfUnset(twin.toHexString(), inviter),
        ).toBe(true);

        expect(await expectSameMarkers(friend, twin)).toMatchObject({
          referred_by: inviter,
          referred_by_kind: null,
          referred_by_raw: null,
          stored_null_keys: null,
        });
      },
    );

    it.each<[string, 'imported' | 'written']>([
      ['an inviter the move kept as a string', 'imported'],
      ['an inviter written over a stored null', 'written'],
    ])(
      'a take-back of %s leaves the markers the admin repair leaves',
      async (_case, how) => {
        const friend = new Types.ObjectId();
        const twin = new Types.ObjectId();
        const inviter = new Types.ObjectId().toHexString();
        if (how === 'imported') {
          await seedImported(friend, inviter);
          await seedImported(twin, inviter);
        } else {
          await seedImported(friend, null);
          await seedImported(twin, null);
          expect(await adapter.setInviterIfUnset(friend, inviter)).toBe(true);
          expect(
            await adminRepair().setInviterIfUnset(twin.toHexString(), inviter),
          ).toBe(true);
        }

        expect(await adapter.clearInviterIfStill(friend, inviter)).toBe(true);
        expect(
          await adminRepair().restoreInviterIfStill(
            twin.toHexString(),
            inviter,
            null,
          ),
        ).toBe(true);

        expect(await expectSameMarkers(friend, twin)).toMatchObject({
          referred_by: null,
          referred_by_kind: null,
          referred_by_raw: null,
          stored_null_keys: null,
        });
      },
    );
  });

  /*
   * The nightly repair end to end on this adapter (#2608, #4336 L3). The
   * loop guard's walk and take-back run through the port-backed member
   * model in `executeReferralReconcile`, so they are proven here, not with
   * a Mongoose model.
   */
  describe('executeReferralReconcile', () => {
    const JOINED = new Date('2026-11-05T03:00:00.000Z');

    /** A friend who opened the inviter's link before joining, still uncredited. */
    async function seedUncreditedFriend(code = 'K7M2QX'): Promise<{
      friend: string;
      inviter: string;
    }> {
      const friend = new Types.ObjectId().toHexString();
      const inviter = new Types.ObjectId().toHexString();
      const visit = new Types.ObjectId().toHexString();
      await pool.query(
        `INSERT INTO "${schema}".users (id, id_firebase, referral_code, created_at)
         VALUES ($1, $2, $6, $5), ($3, $4, NULL, $5)`,
        [inviter, `fb-${inviter}`, friend, `fb-${friend}`, JOINED, code],
      );
      await pool.query(
        `INSERT INTO "${schema}".referralvisits
           (id, view_id, converted_user_id, converted_at, referral_code, device,
            first_seen_at, last_seen_at, consent_granted, steps_reached, trail)
         VALUES ($1, $2, $3, $4, $6, 'web', $5, $5, TRUE, '{}', '[]'::jsonb)`,
        [
          visit,
          `view-${visit}`,
          friend,
          JOINED,
          new Date('2026-11-05T02:00:00.000Z'),
          code,
        ],
      );
      return { friend, inviter };
    }

    async function referredBy(id: string): Promise<string | null> {
      const res = await pool.query<{ referred_by: string | null }>(
        `SELECT referred_by FROM "${schema}".users WHERE id = $1`,
        [id],
      );
      return res.rows[0]?.referred_by ?? null;
    }

    /*
     * #9114 and #9118 end to end: the night credits the friend, queues the
     * join-points row and files the approved claim. The row's own payload
     * names the friend and the inviter, which is all the consumer reads, and
     * the claim row carries the time it was written.
     */
    it('queues join points the consumer can read and stamps the approved claim', async () => {
      const { friend, inviter } = await seedUncreditedFriend();

      const { credited } = await executeReferralReconcile(adapter, {
        apply: true,
      });

      expect(credited).toMatchObject({ credited: 1, pointsQueued: 1 });
      const outbox = await pool.query<{
        payload: unknown;
        available_at: Date | null;
      }>(
        `SELECT payload, available_at FROM "${schema}".quest_outbox
         WHERE source_type = 'account_registration' AND source_event_id = $1`,
        [`account:${friend}:attribution_repaired:v1`],
      );
      expect(outbox.rows).toHaveLength(1);
      expect(outbox.rows[0]?.payload).toEqual({
        user_id: friend,
        referrer_id: inviter,
        base_referral_reconciliation_required: true,
      });
      expect(outbox.rows[0]?.available_at).toBeInstanceOf(Date);

      const claims = await pool.query<{
        created_at: Date | null;
        updated_at: Date | null;
      }>(
        `SELECT created_at, updated_at FROM "${schema}".referralclaims
         WHERE claimant_id = $1`,
        [friend],
      );
      expect(claims.rows).toHaveLength(1);
      expect(claims.rows[0]?.created_at).toBeInstanceOf(Date);
      expect(claims.rows[0]?.updated_at).toBeInstanceOf(Date);
    });

    it('refuses a route whose inviter chain reaches the friend through a merged account', async () => {
      const { friend, inviter } = await seedUncreditedFriend();
      const closed = new Types.ObjectId().toHexString();
      await pool.query(
        `INSERT INTO "${schema}".users (id, id_firebase, merged_into_user_id)
         VALUES ($1, $2, $3)`,
        [closed, `fb-${closed}`, friend],
      );
      await pool.query(
        `UPDATE "${schema}".users SET referred_by = $2 WHERE id = $1`,
        [inviter, closed],
      );

      const { credited } = await executeReferralReconcile(adapter, {
        apply: true,
      });

      expect(credited).toMatchObject({ credited: 0, referralCycle: 1 });
      expect(await referredBy(friend)).toBeNull();
    });

    it('takes back the inviter it wrote when a write beside it closed a loop', async () => {
      const { friend, inviter } = await seedUncreditedFriend();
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
        const { credited } = await executeReferralReconcile(adapter, {
          apply: true,
        });

        expect(credited).toMatchObject({ credited: 0, referralCycle: 1 });
        expect(await referredBy(friend)).toBeNull();
        expect(await referredBy(inviter)).toBe(friend);
      } finally {
        await pool.query(
          `DROP TRIGGER IF EXISTS close_referral_loop ON "${schema}".users`,
        );
      }
    });

    /**
     * An uncredited friend whose inviter was invited by an account with a
     * merge pointer that is not an account id.
     */
    async function seedFriendBehindBrokenLink(): Promise<{
      friend: string;
      inviter: string;
    }> {
      const stuck = await seedUncreditedFriend('B7M2QX');
      const broken = new Types.ObjectId().toHexString();
      await pool.query(
        `INSERT INTO "${schema}".users (id, id_firebase, merged_into_user_id_raw)
         VALUES ($1, $2, $3::jsonb)`,
        [broken, `fb-${broken}`, JSON.stringify('corrupt-pointer')],
      );
      await pool.query(
        `UPDATE "${schema}".users SET referred_by = $2 WHERE id = $1`,
        [stuck.inviter, broken],
      );
      return stuck;
    }

    /*
     * #9000 (CodeRabbit on #9003): a merge link the walk cannot follow refuses
     * the friend behind it and is counted. It does not end the pass: the next
     * friend is still credited and the forward funnel still runs. Before this,
     * one broken link stopped every night's pass at the same place.
     */
    it('refuses only the friend behind a broken merge link and carries on', async () => {
      const stuck = await seedFriendBehindBrokenLink();
      const clean = await seedUncreditedFriend();

      const { credited, steps } = await executeReferralReconcile(adapter, {
        apply: true,
      });

      expect(credited).toMatchObject({
        examined: 2,
        creditable: 1,
        credited: 1,
        mergeUnresolved: 1,
        referralCycle: 0,
      });
      expect(await referredBy(stuck.friend)).toBeNull();
      expect(await referredBy(clean.friend)).toBe(clean.inviter);
      expect(steps.examined).toBe(2);
    });

    /* The nightly job says so in a line of its own, and does not fail. */
    it('warns how many friends a broken merge link held back', async () => {
      await seedFriendBehindBrokenLink();
      const service = new ReferralReconcileService(adapter);
      jest.spyOn(service, 'mode').mockReturnValue('apply');
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const log = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      try {
        await service.run();

        expect(error).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith(
          expect.stringContaining('Referral reconcile (apply): examined=1 '),
        );
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('Referral reconcile refused 1 friend(s) '),
        );
      } finally {
        warn.mockRestore();
        log.mockRestore();
        error.mockRestore();
      }
    });

    /*
     * #9000 (CodeRabbit on #9003, round 3): a friend whose own account was
     * merged into another one. The walk follows the inviter's inviter through
     * merges, so it never met the closed friend: here the inviter was invited
     * by that friend, the walk read clear, and the pass wrote onto the closed
     * row. Now the read leaves the closed friend out (round 4), so it is not
     * even examined.
     */
    it('leaves a friend whose account was merged into another one', async () => {
      const { friend, inviter } = await seedUncreditedFriend();
      const kept = new Types.ObjectId().toHexString();
      await pool.query(
        `INSERT INTO "${schema}".users (id, id_firebase) VALUES ($1, $2)`,
        [kept, `fb-${kept}`],
      );
      await pool.query(
        `UPDATE "${schema}".users SET merged_into_user_id = $2 WHERE id = $1`,
        [friend, kept],
      );
      await pool.query(
        `UPDATE "${schema}".users SET referred_by = $2 WHERE id = $1`,
        [inviter, friend],
      );

      const { credited } = await executeReferralReconcile(adapter, {
        apply: true,
      });

      expect(credited).toMatchObject({
        examined: 0,
        creditable: 0,
        credited: 0,
      });
      expect(await referredBy(friend)).toBeNull();
      expect(await referredBy(inviter)).toBe(friend);
    });

    it('leaves a friend whose merge pointer the import kept raw', async () => {
      const { friend } = await seedUncreditedFriend();
      await pool.query(
        `UPDATE "${schema}".users SET merged_into_user_id_raw = $2::jsonb
         WHERE id = $1`,
        [friend, JSON.stringify('closed by support')],
      );

      const { credited } = await executeReferralReconcile(adapter, {
        apply: true,
      });

      expect(credited).toMatchObject({
        examined: 0,
        creditable: 0,
        credited: 0,
      });
      expect(await referredBy(friend)).toBeNull();
    });

    /*
     * #9000 (CodeRabbit on #9003, round 4): closed friends never fill the
     * pass. The repair never writes to one, so before this they held the
     * same places every night, and with a limit of 1 the open friend behind
     * them was never examined.
     */
    it('credits the open friend behind a full pass of closed ones', async () => {
      const kept = new Types.ObjectId().toHexString();
      await pool.query(
        `INSERT INTO "${schema}".users (id, id_firebase) VALUES ($1, $2)`,
        [kept, `fb-${kept}`],
      );
      const closed = await seedUncreditedFriend('C7M2QX');
      await pool.query(
        `UPDATE "${schema}".users SET merged_into_user_id = $2 WHERE id = $1`,
        [closed.friend, kept],
      );
      const rawKept = await seedUncreditedFriend('D7M2QX');
      await pool.query(
        `UPDATE "${schema}".users SET merged_into_user_id_raw = $2::jsonb
         WHERE id = $1`,
        [rawKept.friend, JSON.stringify('closed by support')],
      );
      const open = await seedUncreditedFriend();

      const { credited } = await executeReferralReconcile(adapter, {
        apply: true,
        limit: 1,
      });

      expect(credited).toMatchObject({ examined: 1, credited: 1 });
      expect(await referredBy(closed.friend)).toBeNull();
      expect(await referredBy(rawKept.friend)).toBeNull();
      expect(await referredBy(open.friend)).toBe(open.inviter);
    });
  });
});
