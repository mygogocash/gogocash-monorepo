import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { ReferralReconcilePort } from './referral-reconcile.port';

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
    referral_code?: string | null;
    first_seen_at?: Date;
    last_seen_at?: Date;
    consent_granted?: boolean;
    steps_reached?: string[];
  }) => Promise<void>;
  seedActivation: (userId: Types.ObjectId, status: string) => Promise<void>;
  seedConversion: (
    userId: Types.ObjectId,
    conversionStatus: string,
  ) => Promise<void>;
  readUserReferredBy: (userId: Types.ObjectId) => Promise<string | null>;
  countOutboxRows: (
    sourceType: string,
    sourceEventId: string,
  ) => Promise<number>;
  countClaimsForClaimant: (claimantId: Types.ObjectId) => Promise<number>;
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

    it('upsertQuestOutboxRepaired is idempotent on (source_type, source_event_id)', async () => {
      const userId = new Types.ObjectId();
      const referrerId = new Types.ObjectId();
      const doc = {
        _id: new Types.ObjectId(),
        source_type: 'referral_attribution_repaired',
        source_event_id: `repaired:${userId.toHexString()}`,
        user_id: userId,
        referrer_id: referrerId,
        occurred_at: new Date('2026-10-03T00:00:00.000Z'),
      };

      expect(await harness.port().upsertQuestOutboxRepaired(doc)).toBe(true);
      expect(await harness.port().upsertQuestOutboxRepaired(doc)).toBe(true);
      expect(
        await harness.countOutboxRows(
          'referral_attribution_repaired',
          `repaired:${userId.toHexString()}`,
        ),
      ).toBe(1);
    });

    it('createApprovedClaim inserts an approved claim row', async () => {
      const claimantId = new Types.ObjectId();
      const inviterId = new Types.ObjectId();
      await harness.port().createApprovedClaim({
        claimant_id: claimantId,
        decided_at: new Date('2026-10-04T00:00:00.000Z'),
        decided_by: 'auto',
        evidence: 'route',
        inviter_id: inviterId,
        referral_code: 'K7M2QX',
        status: 'approved',
      });
      expect(await harness.countClaimsForClaimant(claimantId)).toBe(1);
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
  });
}
