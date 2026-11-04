import { Types } from 'mongoose';

import { buildReferralBonusHook, resolveReferee } from './referral-bonus-hook';
import { referralFriendOf } from 'src/withdraw/conversion-user-id.util';

/**
 * #4336 slice C, AC 10: the inviter lookup follows the merge pointer. A bonus
 * is paid to the account an inviter was merged into, never to the closed one,
 * and a kept account invited by its own closed account is caught by the
 * existing `self_referral` refusal. A link that cannot be followed throws, so
 * the purchase stays owed instead of paying a guess.
 */
type Row = Record<string, unknown> & { _id: Types.ObjectId };

/** `users.findById(id, projection).lean()` over an in-memory table. */
function userTable(rows: Row[]) {
  const findById = jest.fn((id: unknown) => ({
    lean: async () =>
      rows.find((row) => row._id.toHexString() === String(id)) ?? null,
  }));
  return { findById };
}

const member = (fields: Record<string, unknown> = {}): Row => ({
  _id: new Types.ObjectId(),
  ...fields,
});

// Held before the partner-paid cut-over so the mint status is fixed (#3484).
const BEFORE_CUTOVER = new Date('2026-10-27T12:00:00+07:00');

describe('resolveReferee and a merged inviter (#4336 slice C)', () => {
  const originalSwitch = process.env.MEMBER_MERGE_ENABLED;
  beforeEach(() => {
    // AC 16: forwarding reads the data, not the switch.
    delete process.env.MEMBER_MERGE_ENABLED;
  });
  afterAll(() => {
    if (originalSwitch === undefined) delete process.env.MEMBER_MERGE_ENABLED;
    else process.env.MEMBER_MERGE_ENABLED = originalSwitch;
  });

  it('given the inviter was merged into another account > then the referrer is the kept account', async () => {
    const kept = member();
    const inviter = member({ merged_into_user_id: kept._id });
    const friend = member({ referred_by: inviter._id.toHexString() });

    const result = await resolveReferee(
      userTable([friend, inviter, kept]) as never,
      friend._id.toHexString(),
    );

    expect(result.referrerId).toBe(kept._id.toHexString());
  });

  it('given the inviter chain A into B, then B into C (pointer stored as a string) > then C', async () => {
    const c = member();
    const b = member({ merged_into_user_id: c._id.toHexString() });
    const a = member({ merged_into_user_id: b._id });
    const friend = member({ referred_by: a._id.toHexString() });

    const result = await resolveReferee(
      userTable([friend, a, b, c]) as never,
      friend._id.toHexString(),
    );

    expect(result.referrerId).toBe(c._id.toHexString());
  });

  it('given an inviter that was never merged > then the stored referrer exactly as before', async () => {
    const inviter = member();
    const stored = inviter._id.toHexString().toUpperCase();
    const friend = member({ referred_by: stored });

    const result = await resolveReferee(
      userTable([friend, inviter]) as never,
      friend._id.toHexString(),
    );

    expect(result.referrerId).toBe(stored);
  });

  it('given a referred_by that is not an id > then it is passed on unread', async () => {
    const friend = member({ referred_by: 'legacy-code' });
    const table = userTable([friend]);

    const result = await resolveReferee(
      table as never,
      friend._id.toHexString(),
    );

    expect(result.referrerId).toBe('legacy-code');
    expect(table.findById).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a malformed pointer', () => 'Somchai'],
    ['a pointer to no account', () => new Types.ObjectId()],
  ])(
    'given the inviter holds %s > then it throws instead of naming a referrer',
    async (_label, pointer) => {
      const inviter = member({ merged_into_user_id: pointer() });
      const friend = member({ referred_by: inviter._id.toHexString() });

      await expect(
        resolveReferee(
          userTable([friend, inviter]) as never,
          friend._id.toHexString(),
        ),
      ).rejects.toMatchObject({ name: 'MergedAccountUnresolvedError' });
    },
  );
});

describe('the referral bonus and a merged inviter (#4336 slice C)', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(BEFORE_CUTOVER);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  function hookOver(rows: Row[]) {
    const conversionModel = { updateOne: jest.fn(async () => ({})) };
    const referralPayoutModel = {
      updateOne: jest.fn(async () => ({ upsertedCount: 1 })),
      countDocuments: jest.fn(async () => 0),
    };
    const hook = buildReferralBonusHook({
      userModel: userTable(rows) as never,
      feeRateModel: {
        findOne: jest.fn(() => ({
          lean: async () => ({ referral_bonus_percent: 10 }),
        })),
      } as never,
      referralPayoutModel: referralPayoutModel as never,
      conversionModel: conversionModel as never,
    });
    return { hook, conversionModel, referralPayoutModel };
  }

  const purchaseBy = (refereeId: Types.ObjectId) => ({
    refereeUserId: refereeId.toHexString(),
    sourceRawPayout: 200,
    sourceCurrency: 'THB',
    sourceConversionId: 4336,
    sourcePayoutKey: 'legacy:purchase:conversion:4336',
  });

  it('given the kept account was invited by its own closed account > then self_referral, and nothing is credited', async () => {
    const kept = member({ referral_bonus_eligible: true });
    const closed = member({ merged_into_user_id: kept._id });
    kept.referred_by = closed._id.toHexString();
    const { hook, conversionModel, referralPayoutModel } = hookOver([
      kept,
      closed,
    ]);

    const result = await hook(purchaseBy(kept._id));

    expect(result).toEqual({ status: 'self_referral' });
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
    expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
  });

  it('given a friend whose inviter was merged into another account > then the kept account is paid', async () => {
    const kept = member();
    const inviter = member({ merged_into_user_id: kept._id });
    const friend = member({
      referred_by: inviter._id.toHexString(),
      referral_bonus_eligible: true,
    });
    const { hook, referralPayoutModel } = hookOver([friend, inviter, kept]);

    const result = await hook(purchaseBy(friend._id));

    expect(result).toMatchObject({
      status: 'paid',
      referrerId: kept._id.toHexString(),
    });
    const [, update] = referralPayoutModel.updateOne.mock
      .calls[0] as unknown as [
      unknown,
      { $setOnInsert: { referrer_id: Types.ObjectId } },
    ];
    expect(update.$setOnInsert.referrer_id.toHexString()).toBe(
      kept._id.toHexString(),
    );
  });

  it('given the inviter merge link is broken > then the hook throws and nothing is credited (the purchase stays owed)', async () => {
    const inviter = member({ merged_into_user_id: 42 });
    const friend = member({
      referred_by: inviter._id.toHexString(),
      referral_bonus_eligible: true,
    });
    const { hook, conversionModel, referralPayoutModel } = hookOver([
      friend,
      inviter,
    ]);

    await expect(hook(purchaseBy(friend._id))).rejects.toMatchObject({
      name: 'MergedAccountUnresolvedError',
    });
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
    expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
  });

  /**
   * Review round 1 money M3 (founder rule: a merge pays or takes back no
   * referral bonus). C was invited by X, K by Y, and C was merged into K. A
   * purchase made on C before the merge, approved after it, is stored on K
   * (moved by the merge, or forwarded by ingest) and pinned to C. The callers
   * hand the hook `referralFriendOf(row, owner)` and the owner.
   */
  describe('a purchase made on the closed account before the merge (review round 1 money M3)', () => {
    function accounts() {
      const x = member();
      const y = member();
      const kept = member({
        referred_by: y._id.toHexString(),
        referral_bonus_eligible: true,
      });
      const closed = member({
        referred_by: x._id.toHexString(),
        referral_bonus_eligible: true,
        merged_into_user_id: kept._id,
      });
      return { x, y, kept, closed };
    }

    /** The purchase as the callers hand it over. */
    const movedPurchase = (owner: Row, pinned: Row | null) => ({
      ...purchaseBy(owner._id),
      refereeUserId: referralFriendOf(
        pinned ? { merged_from_user_id: pinned._id } : {},
        owner._id.toHexString(),
      ),
      refereeSameAs: [owner._id.toHexString()],
    });

    it('control, no merge: the purchase on C pays X', async () => {
      const { x, closed } = accounts();
      delete closed.merged_into_user_id;
      const { hook } = hookOver([x, closed]);

      const result = await hook(movedPurchase(closed, null));

      expect(result).toMatchObject({
        status: 'paid',
        referrerId: x._id.toHexString(),
      });
    });

    it('merged: the moved purchase pays X exactly as with no merge, and Y gets nothing', async () => {
      const { x, y, kept, closed } = accounts();
      const { hook, referralPayoutModel } = hookOver([x, y, kept, closed]);

      const result = await hook(movedPurchase(kept, closed));

      expect(result).toMatchObject({
        status: 'paid',
        referrerId: x._id.toHexString(),
      });
      expect(referralPayoutModel.updateOne).toHaveBeenCalledTimes(1);
      const [, update] = referralPayoutModel.updateOne.mock
        .calls[0] as unknown as [
        unknown,
        {
          $setOnInsert: {
            referrer_id: Types.ObjectId;
            referee_id: Types.ObjectId;
          };
        },
      ];
      expect(update.$setOnInsert.referrer_id.toHexString()).toBe(
        x._id.toHexString(),
      );
      expect(update.$setOnInsert.referee_id.toHexString()).toBe(
        closed._id.toHexString(),
      );
      const credited = (
        referralPayoutModel.updateOne.mock.calls as unknown as [
          unknown,
          { $setOnInsert: { referrer_id: unknown } },
        ][]
      ).map(([, write]) => String(write.$setOnInsert.referrer_id));
      expect(credited).not.toContain(y._id.toHexString());
    });

    it('merged: C had no inviter > then nothing is paid (no new bonus appears for Y)', async () => {
      const { y, kept, closed } = accounts();
      delete closed.referred_by;
      const { hook, referralPayoutModel } = hookOver([y, kept, closed]);

      const result = await hook(movedPurchase(kept, closed));

      expect(result).toEqual({ status: 'no_referrer' });
      expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
    });

    it('merged: C was invited by K (the member own account) > then self_referral', async () => {
      const { kept, closed } = accounts();
      closed.referred_by = kept._id.toHexString();
      const { hook, referralPayoutModel } = hookOver([kept, closed]);

      const result = await hook(movedPurchase(kept, closed));

      expect(result).toEqual({ status: 'self_referral' });
      expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
    });

    // Review round 2 L-d (mutant HK1): the friend's own kept account counts
    // as the friend even when the caller names no other id.
    it('merged: C was invited by K, and the caller passes no other id > then self_referral through the friend kept account', async () => {
      const { kept, closed } = accounts();
      closed.referred_by = kept._id.toHexString();
      const { hook, referralPayoutModel } = hookOver([kept, closed]);

      const result = await hook(purchaseBy(closed._id));

      expect(result).toEqual({ status: 'self_referral' });
      expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
    });

    it("merged: a purchase on K's own account still pays Y (unchanged)", async () => {
      const { x, y, kept, closed } = accounts();
      const { hook } = hookOver([x, y, kept, closed]);

      const result = await hook(movedPurchase(kept, null));

      expect(result).toMatchObject({
        status: 'paid',
        referrerId: y._id.toHexString(),
      });
    });
  });
});
