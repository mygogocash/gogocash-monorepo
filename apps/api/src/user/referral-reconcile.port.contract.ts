import { Types } from 'mongoose';

import { buildReferralAttributionRepairedOutboxDoc } from 'src/quest-task-engine/referral-phone-verified-recovery';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { ReferralReconcilePort } from './referral-reconcile.port';
import { executeReferralReconcile } from './referral-reconcile.service';

export interface ReferralReconcileContractHarness {
  port: () => ReferralReconcilePort;
  seedUser: (user: {
    _id: Types.ObjectId;
    id_firebase?: string;
    referral_code?: string;
    referred_by?: string | null;
    merged_into_user_id?: string | null;
    verified_phone_e164?: string | null;
    createdAt?: Date;
  }) => Promise<void>;
  seedVisit: (visit: {
    _id?: Types.ObjectId;
    converted_user_id?: Types.ObjectId | null;
    /** When the visit became the friend's account; left out when not given. */
    converted_at?: Date;
    referral_code?: string | null;
    first_seen_at?: Date;
    last_seen_at?: Date;
    consent_granted?: boolean;
    steps_reached?: string[];
  }) => Promise<void>;
  /**
   * #9096: gives a seeded member a merge pointer that is not an account id,
   * as each store holds one: the value itself on MongoDB, and on PostgreSQL
   * `merged_into_user_id_raw` alone, as the move's encoder writes it.
   */
  setUnfollowableMergePointer: (
    userId: Types.ObjectId,
    pointer: string,
  ) => Promise<void>;
  seedActivation: (userId: Types.ObjectId, status: string) => Promise<void>;
  seedConversion: (
    userId: Types.ObjectId,
    conversionStatus: string,
  ) => Promise<void>;
  readUserReferredBy: (userId: Types.ObjectId) => Promise<string | null>;
  /**
   * #9097: seeds a member whose inviter was stored as a value that is not a
   * string: an explicit `null`, or an ObjectId. MongoDB holds the value
   * itself. PostgreSQL holds it in the inviter markers beside `referred_by`
   * (`referred_by_kind`, `referred_by_raw`, `stored_null_keys`), written by
   * the move's own encoder.
   */
  seedStoredInviter: (
    userId: Types.ObjectId,
    referredBy: null | Types.ObjectId,
  ) => Promise<void>;
  /**
   * The member's inviter as the store's member read decodes it, markers
   * included: `{ stored: false }` when the member has none, otherwise the
   * stored value, with an ObjectId given as its hex string.
   */
  readStoredInviter: (
    userId: Types.ObjectId,
  ) => Promise<{ stored: false } | { stored: true; value: string | null }>;
  countOutboxRows: (
    sourceType: string,
    sourceEventId: string,
  ) => Promise<number>;
  /**
   * The outbox row with this key as the store holds it: the payload the
   * consumer reads, when it becomes due, and when it was written. `null`
   * when there is no such row.
   */
  readOutboxRow: (
    sourceType: string,
    sourceEventId: string,
  ) => Promise<{
    payload: unknown;
    availableAt: Date | null;
    createdAt: Date | null;
  } | null>;
  countClaimsForClaimant: (claimantId: Types.ObjectId) => Promise<number>;
  /** The claimant's claim row timestamps, or `null` when there is no row. */
  readClaimTimestamps: (claimantId: Types.ObjectId) => Promise<{
    createdAt: Date | null;
    updatedAt: Date | null;
  } | null>;
  readFunnelStepCount: (day: string, step: string) => Promise<number>;
}

export function describeReferralReconcilePortContract(
  name: string,
  harness: ReferralReconcileContractHarness,
): void {
  describe(`ReferralReconcilePort contract (${name})`, () => {
    it('isReady returns true', () => {
      expect(harness.port().isReady()).toBe(true);
    });

    it('findConvertedVisitsWithReferralCode returns only converted visits with non-empty referral_code up to limit', async () => {
      const u1 = new Types.ObjectId();
      const u2 = new Types.ObjectId();
      await harness.seedVisit({
        converted_user_id: u1,
        referral_code: 'ABC123',
        first_seen_at: new Date('2026-10-01T00:00:00.000Z'),
      });
      await harness.seedVisit({
        converted_user_id: u2,
        referral_code: '',
        first_seen_at: new Date('2026-10-01T00:00:00.000Z'),
      });
      await harness.seedVisit({
        converted_user_id: null,
        referral_code: 'XYZ999',
        first_seen_at: new Date('2026-10-01T00:00:00.000Z'),
      });

      const found = await harness
        .port()
        .findConvertedVisitsWithReferralCode(10);
      expect(found.map((row) => row.converted_user_id.toHexString())).toEqual([
        u1.toHexString(),
      ]);
    });

    it('findUsersWithoutInviter filters out users who already have referred_by', async () => {
      const noInviter = new Types.ObjectId();
      const hasInviter = new Types.ObjectId();
      const inviter = new Types.ObjectId();
      const joinedAt = new Date('2026-10-02T12:34:56.000Z');

      await harness.seedUser({
        _id: noInviter,
        referred_by: null,
        createdAt: joinedAt,
      });
      await harness.seedUser({
        _id: hasInviter,
        referred_by: inviter.toHexString(),
        createdAt: joinedAt,
      });

      const found = await harness
        .port()
        .findUsersWithoutInviter([noInviter, hasInviter], 10);
      expectPlainRow(found);
      expect(found).toHaveLength(1);
      expect(found[0]._id.toHexString()).toBe(noInviter.toHexString());
      expect(found[0].createdAt?.toISOString()).toBe(joinedAt.toISOString());
    });

    /*
     * The repair never writes to a closed (merged) account (#9000, CodeRabbit
     * on #9003 rounds 3 and 4), so the read leaves every member holding a
     * merge pointer out before the limit. Otherwise they would hold the same
     * places every night and hide the open friends behind them. A stored
     * null is no pointer.
     */
    it('findUsersWithoutInviter leaves merged members out before the limit', async () => {
      const kept = new Types.ObjectId();
      const closed = [1, 2, 3].map(() => new Types.ObjectId());
      const open = new Types.ObjectId();
      const storedNull = new Types.ObjectId();
      for (const id of closed) {
        await harness.seedUser({
          _id: id,
          referred_by: null,
          merged_into_user_id: kept.toHexString(),
        });
      }
      await harness.seedUser({ _id: open, referred_by: null });
      await harness.seedUser({
        _id: storedNull,
        referred_by: null,
        merged_into_user_id: null,
      });

      const first = await harness
        .port()
        .findUsersWithoutInviter([...closed, open], 1);
      expectPlainRow(first);
      expect(first.map((row) => row._id.toHexString())).toEqual([
        open.toHexString(),
      ]);

      const all = await harness
        .port()
        .findUsersWithoutInviter([...closed, open, storedNull], 10);
      expectPlainRow(all);
      expect(all.map((row) => row._id.toHexString()).sort()).toEqual(
        [open.toHexString(), storedNull.toHexString()].sort(),
      );
      for (const row of all) {
        expect(row.merged_into_user_id ?? null).toBeNull();
      }
    });

    it('resolveCode resolves both 24-hex ObjectId and 6-char referral_code', async () => {
      const inviter = new Types.ObjectId();
      await harness.seedUser({ _id: inviter, referral_code: 'K7M2QX' });

      expect(await harness.port().resolveCode(inviter.toHexString())).toBe(
        inviter.toHexString(),
      );
      expect(await harness.port().resolveCode('k7m2qx')).toBe(
        inviter.toHexString(),
      );
      expect(await harness.port().resolveCode('MISSING')).toBeNull();
    });

    it('setInviterIfUnset writes referred_by once and refuses to overwrite', async () => {
      const friend = new Types.ObjectId();
      const inviter1 = new Types.ObjectId();
      const inviter2 = new Types.ObjectId();
      await harness.seedUser({ _id: friend, referred_by: null });

      expect(
        await harness.port().setInviterIfUnset(friend, inviter1.toHexString()),
      ).toBe(true);
      expect(await harness.readUserReferredBy(friend)).toBe(
        inviter1.toHexString(),
      );
      expect(
        (await harness.port().readInviterLink(friend.toHexString()))
          ?.referred_by,
      ).toBe(inviter1.toHexString());

      expect(
        await harness.port().setInviterIfUnset(friend, inviter2.toHexString()),
      ).toBe(false);
      expect(await harness.readUserReferredBy(friend)).toBe(
        inviter1.toHexString(),
      );
    });

    /*
     * One hop of the loop guard's walk (#2608, #4336 L3): the inviter and
     * the merge pointer, and a row for a member with no inviter, so a merge
     * into that member can still be followed.
     */
    it('readInviterLink returns the inviter and merge pointer, and null only for no member', async () => {
      const kept = new Types.ObjectId();
      const closed = new Types.ObjectId();
      const inviter = new Types.ObjectId();
      await harness.seedUser({ _id: kept });
      await harness.seedUser({
        _id: closed,
        referred_by: inviter.toHexString(),
        merged_into_user_id: kept.toHexString(),
      });

      const closedLink = await harness
        .port()
        .readInviterLink(closed.toHexString());
      expectPlainRow(closedLink);
      expect(String(closedLink?._id)).toBe(closed.toHexString());
      expect(closedLink?.referred_by).toBe(inviter.toHexString());
      expect(String(closedLink?.merged_into_user_id)).toBe(kept.toHexString());

      const keptLink = await harness.port().readInviterLink(kept.toHexString());
      expectPlainRow(keptLink);
      expect(String(keptLink?._id)).toBe(kept.toHexString());
      expect(keptLink?.referred_by ?? null).toBeNull();
      expect(keptLink?.merged_into_user_id ?? null).toBeNull();

      expect(
        await harness
          .port()
          .readInviterLink(new Types.ObjectId().toHexString()),
      ).toBeNull();
      expect(await harness.port().readInviterLink('not-an-id')).toBeNull();
    });

    /* The take-back after a loop: only its own value, never another inviter. */
    it('clearInviterIfStill clears referred_by only while it still names that inviter', async () => {
      const friend = new Types.ObjectId();
      const inviter = new Types.ObjectId();
      const other = new Types.ObjectId();
      await harness.seedUser({
        _id: friend,
        referred_by: inviter.toHexString(),
      });

      expect(
        await harness.port().clearInviterIfStill(friend, other.toHexString()),
      ).toBe(false);
      expect(await harness.readUserReferredBy(friend)).toBe(
        inviter.toHexString(),
      );

      expect(
        await harness.port().clearInviterIfStill(friend, inviter.toHexString()),
      ).toBe(true);
      expect(await harness.readUserReferredBy(friend)).toBeNull();
    });

    /*
     * #9097: a member the move kept with a stored null inviter. The write
     * leaves every member read decoding the inviter it wrote, and the
     * take-back leaves no inviter at all, as MongoDB's `$set` and `$unset`
     * do. A marker left behind would still read as a stored null.
     */
    it('setInviterIfUnset over a stored null inviter reads back as that inviter, and its take-back as none (#9097)', async () => {
      const friend = new Types.ObjectId();
      const inviter = new Types.ObjectId();
      await harness.seedStoredInviter(friend, null);
      expect(await harness.readStoredInviter(friend)).toEqual({
        stored: true,
        value: null,
      });

      expect(
        await harness.port().setInviterIfUnset(friend, inviter.toHexString()),
      ).toBe(true);
      expect(await harness.readStoredInviter(friend)).toEqual({
        stored: true,
        value: inviter.toHexString(),
      });

      expect(
        await harness.port().clearInviterIfStill(friend, inviter.toHexString()),
      ).toBe(true);
      expect(await harness.readStoredInviter(friend)).toEqual({
        stored: false,
      });
    });

    /*
     * #9097: an inviter stored as an ObjectId is an inviter. MongoDB's "no
     * inviter yet" filter does not match it, so the member is already
     * referred: the nightly repair neither picks the member up nor writes
     * over that inviter, and its take-back leaves it alone.
     */
    it('counts an inviter stored as an ObjectId as already referred (#9097)', async () => {
      const friend = new Types.ObjectId();
      const inviter = new Types.ObjectId();
      const other = new Types.ObjectId();
      await harness.seedStoredInviter(friend, inviter);

      expect(await harness.port().findUsersWithoutInviter([friend], 5)).toEqual(
        [],
      );
      expect(
        await harness.port().setInviterIfUnset(friend, other.toHexString()),
      ).toBe(false);
      expect(
        await harness.port().clearInviterIfStill(friend, inviter.toHexString()),
      ).toBe(false);
      expect(await harness.readStoredInviter(friend)).toEqual({
        stored: true,
        value: inviter.toHexString(),
      });
    });

    /*
     * #9114: the join-points row the nightly repair queues, built by the
     * repair's own builder. The consumer (`effectForEvent`) reads `user_id`
     * and `referrer_id` from the row's payload and never re-reads the member,
     * so the store must keep the document's `payload` as the payload. A row
     * whose payload is the whole document pays nothing, and its event id is
     * spent, so the repair never queues it again.
     */
    it('upsertQuestOutboxRepaired stores the repair row once, with its payload as the payload', async () => {
      const friend = new Types.ObjectId();
      const inviter = new Types.ObjectId();
      const repairedAt = new Date('2026-10-03T00:00:00.000Z');
      const doc = buildReferralAttributionRepairedOutboxDoc({
        userId: friend,
        referrerId: inviter,
        occurredAt: repairedAt,
      });

      expect(await harness.port().upsertQuestOutboxRepaired({ ...doc })).toBe(
        true,
      );
      expect(await harness.port().upsertQuestOutboxRepaired({ ...doc })).toBe(
        true,
      );
      expect(
        await harness.countOutboxRows(doc.source_type, doc.source_event_id),
      ).toBe(1);

      const stored = await harness.readOutboxRow(
        doc.source_type,
        doc.source_event_id,
      );
      expect(stored?.payload).toEqual({
        user_id: friend.toHexString(),
        referrer_id: inviter.toHexString(),
        base_referral_reconciliation_required: true,
      });
      expect(stored?.availableAt?.toISOString()).toBe(repairedAt.toISOString());
      expect(stored?.createdAt).toBeInstanceOf(Date);
    });

    /*
     * #9118: the audit row carries the time it was written, as MongoDB's
     * schema timestamps give it. The admin claim list orders by creation
     * time, so a row without one sorts last and shows no date.
     */
    it('createApprovedClaim inserts an approved claim row, stamped when it is written', async () => {
      const claimantId = new Types.ObjectId();
      const inviterId = new Types.ObjectId();
      const before = Date.now();
      await harness.port().createApprovedClaim({
        claimant_id: claimantId,
        decided_at: new Date('2026-10-04T00:00:00.000Z'),
        decided_by: 'auto',
        evidence: 'route',
        inviter_id: inviterId,
        referral_code: 'K7M2QX',
        status: 'approved',
      });
      const after = Date.now();
      expect(await harness.countClaimsForClaimant(claimantId)).toBe(1);

      const stamps = await harness.readClaimTimestamps(claimantId);
      const createdAt = stamps?.createdAt?.getTime() ?? Number.NaN;
      expect(createdAt).toBeGreaterThanOrEqual(before);
      expect(createdAt).toBeLessThanOrEqual(after);
      expect(stamps?.updatedAt?.getTime()).toBe(createdAt);
    });

    it('friendState reports phoneVerified, activated, and conversionApproved', async () => {
      const friend = new Types.ObjectId();
      await harness.seedUser({
        _id: friend,
        verified_phone_e164: '+66812345678',
      });
      await harness.seedActivation(friend, 'committed');
      await harness.seedConversion(friend, 'approved');

      expect(await harness.port().friendState(friend)).toEqual({
        phoneVerified: true,
        activated: true,
        conversionApproved: true,
      });
    });

    it('distinctConvertedUserIds and recordReferralMemberStep update visits and funnel once', async () => {
      const friend = new Types.ObjectId();
      const now = new Date('2026-10-05T10:00:00.000Z');
      await harness.seedVisit({
        converted_user_id: friend,
        referral_code: 'K7M2QX',
        consent_granted: true,
        steps_reached: ['signup_completed'],
      });

      const distinct = await harness.port().distinctConvertedUserIds();
      expect(distinct.map((id) => id.toHexString())).toContain(
        friend.toHexString(),
      );

      await harness.port().recordReferralMemberStep({
        userId: friend,
        step: 'phone_verified',
        now,
      });
      await harness.port().recordReferralMemberStep({
        userId: friend,
        step: 'phone_verified',
        now,
      });

      const visits = await harness.port().findVisitsByConvertedUserId(friend);
      expect(visits).toHaveLength(1);
      expect(visits[0].steps_reached).toContain('phone_verified');
      expect(
        await harness.readFunnelStepCount('2026-10-05', 'phone_verified'),
      ).toBe(1);
    });

    /*
     * #9096 end to end on each store: a referral code whose owner was merged
     * into another account credits the account it was merged into. The loop
     * guard walks from that account, the self check compares it, and a merge
     * pointer the store cannot follow writes nothing.
     */
    describe('the nightly repair for a code whose owner was merged into another account (#9096)', () => {
      const JOINED = new Date('2026-11-05T03:00:00.000Z');
      const OPENED = new Date('2026-11-05T02:00:00.000Z');
      const CODE = 'K7M2QX';

      /** A friend who opened the code's link before joining, still uncredited. */
      async function seedFriendWhoOpenedTheCode(): Promise<Types.ObjectId> {
        const friend = new Types.ObjectId();
        await harness.seedUser({ _id: friend, createdAt: JOINED });
        await harness.seedVisit({
          converted_user_id: friend,
          converted_at: JOINED,
          referral_code: CODE,
          first_seen_at: OPENED,
          last_seen_at: OPENED,
        });
        return friend;
      }

      async function seedClosedCodeOwner(
        mergedInto: Types.ObjectId,
      ): Promise<Types.ObjectId> {
        const closed = new Types.ObjectId();
        await harness.seedUser({
          _id: closed,
          referral_code: CODE,
          merged_into_user_id: mergedInto.toHexString(),
        });
        return closed;
      }

      it('credits the account the owner was merged into and queues its join points for that account', async () => {
        const kept = new Types.ObjectId();
        await harness.seedUser({ _id: kept });
        await seedClosedCodeOwner(kept);
        const friend = await seedFriendWhoOpenedTheCode();

        const { credited } = await executeReferralReconcile(harness.port(), {
          apply: true,
        });

        expect(credited).toMatchObject({ credited: 1, mergeUnresolved: 0 });
        expect(await harness.readUserReferredBy(friend)).toBe(
          kept.toHexString(),
        );
        const doc = buildReferralAttributionRepairedOutboxDoc({
          userId: friend,
          referrerId: kept,
          occurredAt: JOINED,
        });
        const stored = await harness.readOutboxRow(
          doc.source_type,
          doc.source_event_id,
        );
        expect(stored?.payload).toEqual({
          user_id: friend.toHexString(),
          referrer_id: kept.toHexString(),
          base_referral_reconciliation_required: true,
        });
        expect(await harness.countClaimsForClaimant(friend)).toBe(1);
      });

      it('refuses a loop that closes only through the account the owner was merged into', async () => {
        const friend = await seedFriendWhoOpenedTheCode();
        const kept = new Types.ObjectId();
        await harness.seedUser({
          _id: kept,
          referred_by: friend.toHexString(),
        });
        await seedClosedCodeOwner(kept);

        const { credited } = await executeReferralReconcile(harness.port(), {
          apply: true,
        });

        expect(credited).toMatchObject({ credited: 0, referralCycle: 1 });
        expect(await harness.readUserReferredBy(friend)).toBeNull();
        expect(await harness.countClaimsForClaimant(friend)).toBe(0);
      });

      it('refuses an owner merged into the friend as a self referral', async () => {
        const friend = await seedFriendWhoOpenedTheCode();
        await seedClosedCodeOwner(friend);

        const { credited } = await executeReferralReconcile(harness.port(), {
          apply: true,
        });

        expect(credited).toMatchObject({ credited: 0, selfReferral: 1 });
        expect(await harness.readUserReferredBy(friend)).toBeNull();
        expect(await harness.countClaimsForClaimant(friend)).toBe(0);
      });

      it('writes nothing for an owner whose merge pointer names no account', async () => {
        const friend = await seedFriendWhoOpenedTheCode();
        const closed = new Types.ObjectId();
        await harness.seedUser({ _id: closed, referral_code: CODE });
        await harness.setUnfollowableMergePointer(closed, 'closed by support');

        const { credited } = await executeReferralReconcile(harness.port(), {
          apply: true,
        });

        expect(credited).toMatchObject({ credited: 0, mergeUnresolved: 1 });
        expect(await harness.readUserReferredBy(friend)).toBeNull();
        expect(await harness.countClaimsForClaimant(friend)).toBe(0);
      });
    });
  });
}
