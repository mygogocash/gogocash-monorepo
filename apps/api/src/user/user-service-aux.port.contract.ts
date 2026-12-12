import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';

import type { UserServiceAuxPort } from './user-service-aux.port';

export interface UserServiceAuxContractHarness {
  port: () => UserServiceAuxPort;
  seedUser: (user: {
    _id: Types.ObjectId;
    id_firebase?: string;
    email?: string | null;
    id_google?: string | null;
    username?: string | null;
    avatar_url?: string | null;
    disabled?: boolean | null;
    referral_code?: string | null;
    referred_by?: string | null;
    merged_into_user_id?: string | null;
    email_undeliverable_at?: Date | null;
    createdAt?: Date;
  }) => Promise<void>;
  seedReferralProgramme: (paused: boolean) => Promise<void>;
}

export function describeUserServiceAuxPortContract(
  name: string,
  harness: UserServiceAuxContractHarness,
): void {
  describe(`UserServiceAuxPort contract (${name})`, () => {
    it('resolveReferrerCard returns username and avatar_url only, and null for disabled', async () => {
      const active = new Types.ObjectId();
      const disabled = new Types.ObjectId();
      await harness.seedUser({
        _id: active,
        referral_code: 'ACT123',
        username: 'alice',
        avatar_url: 'https://cdn.example/a.png',
        disabled: false,
      });
      await harness.seedUser({
        _id: disabled,
        referral_code: 'DIS123',
        username: 'bob',
        disabled: true,
      });

      expect(await harness.port().resolveReferrerCard('ACT123')).toEqual({
        username: 'alice',
        avatar_url: 'https://cdn.example/a.png',
      });
      expect(await harness.port().resolveReferrerCard('DIS123')).toBeNull();
    });

    it('readReferredBy and rawMergeLinkLoader read the member links', async () => {
      const target = new Types.ObjectId();
      const inviter = new Types.ObjectId();
      const member = new Types.ObjectId();
      await harness.seedUser({
        _id: member,
        referred_by: inviter.toHexString(),
        merged_into_user_id: target.toHexString(),
        disabled: false,
      });

      expect(await harness.port().readReferredBy(member.toHexString())).toBe(
        inviter.toHexString(),
      );
      const mergeRow = await harness
        .port()
        .rawMergeLinkLoader(member.toHexString());
      expect(mergeRow?.merged_into_user_id?.toString()).toBe(
        target.toHexString(),
      );
    });

    /*
     * #4336 review round 1 money L3: an inviter merged into another account
     * is that account, so the loop guard's walk follows the merge pointer.
     * Otherwise a loop through a merged account reads as clear.
     */
    it('readReferredBy and referredByReader follow a merged inviter to the account it became', async () => {
      const kept = new Types.ObjectId();
      const closed = new Types.ObjectId();
      const member = new Types.ObjectId();
      await harness.seedUser({ _id: kept });
      await harness.seedUser({
        _id: closed,
        merged_into_user_id: kept.toHexString(),
      });
      await harness.seedUser({
        _id: member,
        referred_by: closed.toHexString(),
      });

      expect(await harness.port().readReferredBy(member.toHexString())).toBe(
        kept.toHexString(),
      );
      expect(
        await harness.port().referredByReader()(member.toHexString()),
      ).toBe(kept.toHexString());
    });

    /*
     * #9096: a code still held by an account that was merged into another
     * one names the kept account, as on MongoDB (#4336 slice C, AC 10), so
     * "Name my inviter" never records the closed account. A merge link that
     * cannot be followed is no referral, never the closed account.
     */
    it('resolveReferralCodeToUserId names the account a merged code owner was merged into (#9096)', async () => {
      const kept = new Types.ObjectId();
      const closed = new Types.ObjectId();
      const owner = new Types.ObjectId();
      await harness.seedUser({ _id: kept });
      await harness.seedUser({
        _id: closed,
        referral_code: 'MRG234',
        merged_into_user_id: kept.toHexString(),
      });
      await harness.seedUser({ _id: owner, referral_code: 'KPT567' });

      const port = harness.port();
      expect(
        (await port.resolveReferralCodeToUserId('mrg234'))?.toHexString(),
      ).toBe(kept.toHexString());
      expect(
        (await port.resolveReferralCodeToUserId('KPT567'))?.toHexString(),
      ).toBe(owner.toHexString());
      expect(await port.resolveReferralCodeToUserId('NNE999')).toBeNull();
    });

    it('resolveReferralCodeToUserId answers no referral for a code owner merged into no account (#9096)', async () => {
      await harness.seedUser({
        _id: new Types.ObjectId(),
        referral_code: 'GNE234',
        merged_into_user_id: new Types.ObjectId().toHexString(),
      });

      expect(
        await harness.port().resolveReferralCodeToUserId('GNE234'),
      ).toBeNull();
    });

    it('findByIdAndUpdateUser and findOneAndUpdateUser throw DuplicateKeyError on unique violation', async () => {
      const u1 = new Types.ObjectId();
      const u2 = new Types.ObjectId();
      await harness.seedUser({ _id: u1, id_google: 'g-1', email: 'a@test.co' });
      await harness.seedUser({ _id: u2, id_google: null, email: 'b@test.co' });

      await expect(
        harness.port().findByIdAndUpdateUser(u2, {
          $set: { id_google: 'g-1' },
        }),
      ).rejects.toBeInstanceOf(DuplicateKeyError);

      await expect(
        harness
          .port()
          .findOneAndUpdateUser(
            { _id: u2, email: 'b@test.co' },
            { $set: { email: 'a@test.co' } },
          ),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
    });

    it('createReferralClaim throws DuplicateKeyError on duplicate pending claim', async () => {
      const friend = new Types.ObjectId();
      const inviter1 = new Types.ObjectId();
      const inviter2 = new Types.ObjectId();
      await harness.seedUser({ _id: friend });
      await harness.seedUser({ _id: inviter1 });
      await harness.seedUser({ _id: inviter2 });

      await harness.port().createReferralClaim({
        claimant_id: friend,
        inviter_id: inviter1,
        evidence: 'inviter_reported',
        masked: 'a***@test.co',
        named_by: 'email',
        status: 'pending',
      });

      await expect(
        harness.port().createReferralClaim({
          claimant_id: friend,
          inviter_id: inviter2,
          evidence: 'inviter_reported',
          masked: 'a***@test.co',
          named_by: 'email',
          status: 'pending',
        }),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
    });

    it('creditReferralClaimNow sets referred_by, rejects cycles, and queues outbox', async () => {
      const friend = new Types.ObjectId();
      const inviter = new Types.ObjectId();
      await harness.seedUser({ _id: friend });
      await harness.seedUser({ _id: inviter });

      const result = await harness.port().creditReferralClaimNow({
        evidence: 'friend_named',
        friendId: friend,
        inviterId: inviter.toHexString(),
        masked: '',
        namedBy: '',
        now: new Date('2026-10-06T00:00:00.000Z'),
      });
      expect(result).toEqual({ credited: true });
      expect(await harness.port().readReferredBy(friend.toHexString())).toBe(
        inviter.toHexString(),
      );

      // Reverse direction would close a cycle -> rejected.
      const cycle = await harness.port().creditReferralClaimNow({
        evidence: 'friend_named',
        friendId: inviter,
        inviterId: friend.toHexString(),
        masked: '',
        namedBy: '',
        now: new Date('2026-10-06T00:00:00.000Z'),
      });
      expect(cycle).toEqual({ credited: false, reason: 'referral_cycle' });
    });

    it('clearUndeliverableMark clears bounce fields and readReferralBonusPaused reads programme', async () => {
      const u = new Types.ObjectId();
      await harness.seedUser({
        _id: u,
        email: 'bounce@test.co',
        email_undeliverable_at: new Date('2026-10-01T00:00:00.000Z'),
      });
      await harness.seedReferralProgramme(true);

      expect(
        await harness
          .port()
          .clearUndeliverableMark(
            'bounce@test.co',
            new Date('2026-10-02T00:00:00.000Z'),
          ),
      ).toBe(1);
      expect(await harness.port().readReferralBonusPaused()).toBe(true);
    });
  });
}
