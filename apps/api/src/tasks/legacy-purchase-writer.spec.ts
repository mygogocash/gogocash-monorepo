import { Types } from 'mongoose';
import { legacyPurchasePointKey } from './legacy-reward-identity';
import {
  awardReconciledPurchaseConversion,
  type ReferralBonusHook,
} from './legacy-purchase-writer';
import { loadOfferMaxCapIndex } from 'src/withdraw/conversion-offer-identity.util';

function readyConversion(overrides: Record<string, unknown> = {}) {
  const userId = new Types.ObjectId().toHexString();
  const conversion = {
    _id: new Types.ObjectId(),
    conversion_id: 42,
    source: 'involve',
    provider_account: 'th',
    provider_conversion_id: 'provider-42',
    user_id: userId,
    aff_sub1: `user_id:${userId}`,
    currency: 'THB',
    sale_amount: 125,
    legacy_point_reconciliation_status: 'ready',
    legacy_point_reconciliation_version: 1,
    ...overrides,
  };
  return {
    ...conversion,
    legacy_point_payout_key:
      typeof overrides.legacy_point_payout_key === 'string'
        ? overrides.legacy_point_payout_key
        : legacyPurchasePointKey(conversion),
  };
}

/*
 * #5602: the writer reads the member's account state before it pays. These
 * purchases belong to an open member unless a test says otherwise.
 */
const openMember = {
  findById: () => ({ lean: async () => ({}) }),
};

describe('awardReconciledPurchaseConversion', () => {
  it('rejects an attacker-controlled payout key before writing a Point', async () => {
    const conversion = readyConversion({
      legacy_point_payout_key: 'legacy:purchase:conversion:attacker',
    });
    const conversionModel = {
      updateOne: jest.fn(),
      findOne: jest.fn(),
    };
    const pointService = {
      addPointsToUser: jest.fn(),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };

    await expect(
      awardReconciledPurchaseConversion(conversion, {
        userModel: openMember,
        conversionModel: conversionModel as never,
        pointService,
        thbPerUsd: 35,
      }),
    ).rejects.toThrow(/not reconciled/i);
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
    expect(pointService.addPointsToUser).not.toHaveBeenCalled();
  });

  it('freezes the USD amount before the Point and reuses it after a crash and rate change', async () => {
    const conversion = readyConversion({ currency: 'USD', sale_amount: 10 });
    const state = { ...conversion } as Record<string, unknown>;
    let failFirstCompletion = true;
    const conversionModel = {
      updateOne: jest.fn(
        async (
          filter: Record<string, unknown>,
          update: { $set: Record<string, unknown> },
        ) => {
          if (
            typeof filter.legacy_point_amount === 'object' &&
            filter.legacy_point_amount !== null
          ) {
            if (state.legacy_point_amount !== undefined) {
              return { modifiedCount: 0, matchedCount: 0 };
            }
            Object.assign(state, update.$set);
            return { modifiedCount: 1, matchedCount: 1 };
          }
          if (failFirstCompletion) {
            failFirstCompletion = false;
            return { modifiedCount: 0, matchedCount: 0 };
          }
          Object.assign(state, update.$set);
          return { modifiedCount: 1, matchedCount: 1 };
        },
      ),
      findOne: jest.fn(() => ({
        lean: jest.fn(async () => ({ ...state })),
      })),
    };
    const effects = new Map<string, number>();
    const pointService = {
      addPointsToUser: jest.fn(
        async (
          _userId: string,
          amount: number,
          _conversionId: number,
          _action: string | undefined,
          payoutKey: string,
        ) => effects.set(payoutKey, amount),
      ),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };

    await expect(
      awardReconciledPurchaseConversion(conversion, {
        userModel: openMember,
        conversionModel: conversionModel as never,
        pointService,
        thbPerUsd: 35,
      }),
    ).rejects.toThrow(/completion fence/i);
    await expect(
      awardReconciledPurchaseConversion(conversion, {
        userModel: openMember,
        conversionModel: conversionModel as never,
        pointService,
        thbPerUsd: 40,
      }),
    ).resolves.toEqual({
      payout_key: conversion.legacy_point_payout_key,
      amount: 350,
    });

    expect(effects).toEqual(
      new Map([[conversion.legacy_point_payout_key, 350]]),
    );
    expect(state).toMatchObject({
      legacy_point_amount: 350,
      legacy_point_reconciliation_status: 'completed',
      add_point: true,
    });
  });

  it('rejects conflicting direct and affiliate user identities', async () => {
    const conversion = readyConversion({
      aff_sub1: `user_id:${new Types.ObjectId().toHexString()}`,
    });
    const pointService = {
      addPointsToUser: jest.fn(),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };

    await expect(
      awardReconciledPurchaseConversion(conversion, {
        userModel: openMember,
        conversionModel: {
          updateOne: jest.fn(),
          findOne: jest.fn(),
        } as never,
        pointService,
        thbPerUsd: 35,
      }),
    ).rejects.toThrow(/identity conflicts/i);
    expect(pointService.addPointsToUser).not.toHaveBeenCalled();
  });

  it('rejects a ready conversion whose currency has no immutable quote', async () => {
    const conversion = readyConversion({
      currency: 'EUR',
      sale_amount: 100,
      legacy_point_amount: 100,
    });
    const pointService = {
      addPointsToUser: jest.fn(),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };

    await expect(
      awardReconciledPurchaseConversion(conversion, {
        userModel: openMember,
        conversionModel: {
          updateOne: jest.fn(),
          findOne: jest.fn(),
        } as never,
        pointService,
        thbPerUsd: 35,
      }),
    ).rejects.toThrow(/currency/i);
    expect(pointService.addPointsToUser).not.toHaveBeenCalled();
  });

  it('#3106 > hands the referral hook the purchase saved terms, and only those', async () => {
    const conversion = readyConversion({
      currency: 'THB',
      sale_amount: 200,
      payout: 100,
      terms_fee_percent: 30,
      terms_max_cap: 50,
    });
    const state = { ...conversion } as Record<string, unknown>;
    const conversionModel = {
      updateOne: jest.fn(async (_filter: any, update: { $set: any }) => {
        Object.assign(state, update.$set);
        return { modifiedCount: 1, matchedCount: 1 };
      }),
      findOne: jest.fn(),
    };
    const referralBonus = jest.fn(
      async (_input: Parameters<ReferralBonusHook>[0]) => ({
        status: 'paid' as const,
      }),
    );

    await awardReconciledPurchaseConversion(conversion, {
      userModel: openMember,
      conversionModel: conversionModel as never,
      pointService: {
        addPointsToUser: jest.fn(async () => ({})),
        hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
      },
      thbPerUsd: 35,
      referralBonus,
      offerMaxCaps: new Map(),
    });

    expect(referralBonus.mock.calls[0][0].sourcePurchaseTerms).toEqual({
      terms_fee_percent: 30,
      terms_max_cap: 50,
    });
  });

  it('hands the referral hook the BRAND raw payout, not the friend’s credited amount', async () => {
    // Deliberately different numbers. The inviter's share comes out of
    // GoGoCash's fee, so it is a percentage of the brand's whole cashback —
    // passing the friend's credited amount here is what paid 7 instead of 10.
    const conversion = readyConversion({
      currency: 'THB',
      sale_amount: 200,
      payout: 100,
    });
    const state = { ...conversion } as Record<string, unknown>;
    const conversionModel = {
      updateOne: jest.fn(async (filter: any, update: { $set: any }) => {
        Object.assign(state, update.$set);
        return { modifiedCount: 1, matchedCount: 1 };
      }),
      findOne: jest.fn(),
    };
    const pointService = {
      addPointsToUser: jest.fn(async () => ({})),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };
    const referralBonus = jest.fn(
      async (_input: Parameters<ReferralBonusHook>[0]) => ({
        status: 'paid' as const,
      }),
    );

    const result = await awardReconciledPurchaseConversion(conversion, {
      userModel: openMember,
      conversionModel: conversionModel as never,
      pointService,
      thbPerUsd: 35,
      referralBonus,
      // A partner purchase at a shop with no Max cap of its own.
      offerMaxCaps: new Map(),
    });

    expect(result).toEqual({
      payout_key: conversion.legacy_point_payout_key,
      amount: 200,
    });
    expect(referralBonus).toHaveBeenCalledTimes(1);
    expect(referralBonus).toHaveBeenCalledWith({
      refereeUserId: conversion.user_id,
      // #4336: the order's owner is the friend too (self_referral).
      refereeSameAs: [conversion.user_id],
      sourceRawPayout: 100,
      // Handed over unresolved: the hook asks only once payouts are on.
      sourceMaxCap: expect.any(Function),
      sourceCurrency: 'THB',
      sourceConversionId: conversion.conversion_id,
      sourcePayoutKey: conversion.legacy_point_payout_key,
      // This fixture carries no dates at all, so there is nothing to date the
      // launch line against. A real conversion always carries at least the day
      // the friend shopped — see `conversionApprovedAt`.
      sourceApprovedAt: null,
    });
    // A partner row whose shop is not in the index has no cap of its own, so
    // the hook falls back to the global safety limit.
    expect(referralBonus.mock.calls[0][0].sourceMaxCap?.()).toBeNull();
    // referee credited before the referrer bonus hook fires
    expect(pointService.addPointsToUser).toHaveBeenCalledTimes(1);
  });

  // #4336 review round 1 money M3: a merge pays or takes back no referral
  // bonus. A purchase a merge moved to the kept account is the closed
  // account's purchase for the inviter bonus.
  it('given a purchase a merge moved to the kept account > then the hook is asked about the account whose tag or click made it', async () => {
    const closed = new Types.ObjectId().toHexString();
    const conversion = readyConversion({ merged_from_user_id: closed });
    const state = { ...conversion } as Record<string, unknown>;
    const conversionModel = {
      updateOne: jest.fn(async (_filter: unknown, update: { $set: any }) => {
        Object.assign(state, update.$set);
        return { modifiedCount: 1, matchedCount: 1 };
      }),
      findOne: jest.fn(),
    };
    const referralBonus = jest.fn(
      async (_input: Parameters<ReferralBonusHook>[0]) => ({
        status: 'paid' as const,
      }),
    );

    await awardReconciledPurchaseConversion(conversion, {
      userModel: openMember,
      conversionModel: conversionModel as never,
      pointService: {
        addPointsToUser: jest.fn(async () => ({})),
        hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
      },
      thbPerUsd: 35,
      referralBonus,
      offerMaxCaps: new Map(),
    });

    expect(referralBonus).toHaveBeenCalledTimes(1);
    expect(referralBonus.mock.calls[0][0]).toMatchObject({
      refereeUserId: closed,
      refereeSameAs: [conversion.user_id],
    });
  });

  /*
   * #2847: the hook receives the cap the wallet applies to the friend. For a
   * partner purchase that is the shop's LIVE Max cap, read once per batch.
   */
  it("given a partner purchase > then the hook receives the shop's live Max cap", async () => {
    const conversion = readyConversion({
      offer_id: 9001,
      payout: 2000,
      sale_amount: 200,
    });
    const referralBonus = jest.fn(
      async (_input: Parameters<ReferralBonusHook>[0]) => ({
        status: 'paid' as const,
      }),
    );
    const offerMaxCaps = await loadOfferMaxCapIndex(
      {
        find: () => ({
          lean: async () => [
            { offer_id: 9001, source: 'involve', max_cap: 50 },
          ],
        }),
      },
      [conversion],
    );

    await awardReconciledPurchaseConversion(conversion, {
      userModel: openMember,
      conversionModel: {
        updateOne: jest.fn(async () => ({ modifiedCount: 1, matchedCount: 1 })),
        findOne: jest.fn(),
      } as never,
      pointService: {
        addPointsToUser: jest.fn(async () => ({})),
        hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
      },
      thbPerUsd: 35,
      referralBonus,
      offerMaxCaps,
    });

    expect(referralBonus).toHaveBeenCalledWith(
      expect.objectContaining({ sourceRawPayout: 2000 }),
    );
    expect(referralBonus.mock.calls[0][0].sourceMaxCap?.()).toBe(50);
  });

  it('given a partner purchase and no offer index > then the bonus fails closed and stays owed, while the friend is still credited', async () => {
    const conversion = readyConversion({ offer_id: 9001, sale_amount: 200 });
    const writes: Record<string, unknown>[] = [];
    // Stands in for the real hook with payouts on: it asks for the cap before
    // it prices anything.
    const referralBonus = jest.fn(
      async (input: Parameters<ReferralBonusHook>[0]) => {
        input.sourceMaxCap?.();
        return { status: 'paid' as const };
      },
    );
    const pointService = {
      addPointsToUser: jest.fn(async () => ({})),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };

    await awardReconciledPurchaseConversion(conversion, {
      userModel: openMember,
      conversionModel: {
        updateOne: jest.fn(async (_filter: unknown, update: any) => {
          writes.push(update.$set);
          return { modifiedCount: 1, matchedCount: 1 };
        }),
        findOne: jest.fn(),
      } as never,
      pointService,
      thbPerUsd: 35,
      referralBonus,
    });

    // Guessing the global safety limit is the overpayment #2847 fixed.
    expect(writes).not.toContainEqual(
      expect.objectContaining({ referral_bonus_dispatch_status: 'settled' }),
    );
    expect(pointService.addPointsToUser).toHaveBeenCalledTimes(1);
    expect(writes).toContainEqual(
      expect.objectContaining({
        referral_bonus_dispatch_status: 'failed',
        referral_bonus_dispatch_last_error: 'OfferMaxCapIndexMissingError',
      }),
    );
  });

  /*
   * The cap only prices a payout, so it reaches the hook unresolved and the
   * hook asks for it only once payouts are on. Resolved up front, a missing
   * offer index threw before the hook could say payouts are off, and "not
   * now" was recorded as a failure that spent one of the retry attempts.
   */
  it('given payouts are off and no offer index > then the hook still answers, and the purchase waits without spending an attempt', async () => {
    const conversion = readyConversion({ offer_id: 9001, sale_amount: 200 });
    const writes: Record<string, any>[] = [];
    const referralBonus = jest.fn(async () => ({
      status: 'disabled' as const,
    }));

    await awardReconciledPurchaseConversion(conversion, {
      userModel: openMember,
      conversionModel: {
        updateOne: jest.fn(async (_filter: unknown, update: any) => {
          writes.push(update);
          return { modifiedCount: 1, matchedCount: 1 };
        }),
        findOne: jest.fn(),
      } as never,
      pointService: {
        addPointsToUser: jest.fn(async () => ({})),
        hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
      },
      thbPerUsd: 35,
      referralBonus,
    });

    expect(referralBonus).toHaveBeenCalledTimes(1);
    const outcome = writes[writes.length - 1];
    expect(outcome.$set.referral_bonus_dispatch_status).toBe('pending');
    expect(outcome.$set.referral_bonus_dispatch_last_error).toBeUndefined();
    expect(outcome.$inc).toBeUndefined();
  });

  it('stays backward compatible: no referralBonus dep -> no referral side effects', async () => {
    const conversion = readyConversion({ currency: 'THB', sale_amount: 200 });
    const state = { ...conversion } as Record<string, unknown>;
    const conversionModel = {
      updateOne: jest.fn(async (filter: any, update: { $set: any }) => {
        Object.assign(state, update.$set);
        return { modifiedCount: 1, matchedCount: 1 };
      }),
      findOne: jest.fn(),
    };
    const pointService = {
      addPointsToUser: jest.fn(async () => ({})),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };

    await expect(
      awardReconciledPurchaseConversion(conversion, {
        userModel: openMember,
        conversionModel: conversionModel as never,
        pointService,
        thbPerUsd: 35,
      }),
    ).resolves.toEqual({
      payout_key: conversion.legacy_point_payout_key,
      amount: 200,
    });
  });

  // Member notification for confirmed cashback. Same injected-callback shape as
  // referralBonus so this writer stays dependency-free.
  it('invokes the optional notify hook AFTER completion, keyed on the payout key', async () => {
    const conversion = readyConversion({ currency: 'THB', sale_amount: 200 });
    const state = { ...conversion } as Record<string, unknown>;
    const conversionModel = {
      updateOne: jest.fn(async (filter: any, update: { $set: any }) => {
        Object.assign(state, update.$set);
        return { modifiedCount: 1, matchedCount: 1 };
      }),
      findOne: jest.fn(),
    };
    const pointService = {
      addPointsToUser: jest.fn(async () => ({})),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };
    const notify = jest.fn(async () => undefined);

    await awardReconciledPurchaseConversion(conversion, {
      userModel: openMember,
      conversionModel: conversionModel as never,
      pointService,
      thbPerUsd: 35,
      notify,
    });

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({
      userId: conversion.user_id,
      amount: 200,
      conversionId: conversion.conversion_id,
      payoutKey: conversion.legacy_point_payout_key,
    });
    // The Point credit is the money effect; the email is downstream of it.
    expect(pointService.addPointsToUser).toHaveBeenCalledTimes(1);
  });

  it('given the notify hook throws > then the payout still completes', async () => {
    // A mail outage must not leave a credited conversion looking un-reconciled.
    const conversion = readyConversion({ currency: 'THB', sale_amount: 200 });
    const state = { ...conversion } as Record<string, unknown>;
    const conversionModel = {
      updateOne: jest.fn(async (filter: any, update: { $set: any }) => {
        Object.assign(state, update.$set);
        return { modifiedCount: 1, matchedCount: 1 };
      }),
      findOne: jest.fn(),
    };
    const pointService = {
      addPointsToUser: jest.fn(async () => ({})),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };

    await expect(
      awardReconciledPurchaseConversion(conversion, {
        userModel: openMember,
        conversionModel: conversionModel as never,
        pointService,
        thbPerUsd: 35,
        notify: async () => {
          throw new Error('mail exploded');
        },
      }),
    ).resolves.toEqual({
      payout_key: conversion.legacy_point_payout_key,
      amount: 200,
    });
  });

  it('given the referralBonus hook throws > then the payout still completes (#2346)', async () => {
    // Bonus runs AFTER the conversion is stamped completed. An uncaught throw
    // would abandon the rest of the night's batch and leave this bonus
    // permanently unscannable (add_point is already true).
    const conversion = readyConversion({ currency: 'THB', sale_amount: 200 });
    const state = { ...conversion } as Record<string, unknown>;
    const conversionModel = {
      updateOne: jest.fn(async (_filter: any, update: { $set: any }) => {
        Object.assign(state, update.$set);
        return { modifiedCount: 1, matchedCount: 1 };
      }),
      findOne: jest.fn(),
    };
    const pointService = {
      addPointsToUser: jest.fn(async () => ({})),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };
    const referralBonus = jest.fn(async () => {
      throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    });

    await expect(
      awardReconciledPurchaseConversion(conversion, {
        userModel: openMember,
        conversionModel: conversionModel as never,
        pointService,
        thbPerUsd: 35,
        referralBonus,
        // A partner purchase at a shop with no Max cap of its own.
        offerMaxCaps: new Map(),
      }),
    ).resolves.toEqual({
      payout_key: conversion.legacy_point_payout_key,
      amount: 200,
    });
    expect(referralBonus).toHaveBeenCalledTimes(1);
    expect(state.add_point).toBe(true);
    expect(state.legacy_point_reconciliation_status).toBe('completed');
  });

  it('given the purchase completes > then the inviter bonus is marked owed in that same write', async () => {
    /*
     * The guarantee this whole change rests on. Today a bonus that fails to pay
     * leaves no trace: the conversion is already stamped `add_point: true`, so
     * the payout scan never returns to it and the inviter is never paid.
     *
     * Writing "owed" from the failure handler would not be enough — the failures
     * that matter most are the ones where the handler never runs (the process is
     * killed, the pod is evicted, the handler itself throws). So the mark has to
     * ride in the completion write that ALREADY happens, before the bonus is
     * attempted at all. Asserting on that same `$set` is what pins it there.
     */
    const conversion = readyConversion({ currency: 'THB', sale_amount: 200 });
    const writes: Array<Record<string, unknown>> = [];
    const conversionModel = {
      updateOne: jest.fn(async (_filter: any, update: { $set: any }) => {
        writes.push(update.$set);
        return { modifiedCount: 1, matchedCount: 1 };
      }),
      findOne: jest.fn(),
    };
    const pointService = {
      addPointsToUser: jest.fn(async () => ({})),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };
    // Stands in for the process dying the instant the purchase completes: the
    // bonus never gets to run, so the record must already exist without it.
    const referralBonus = jest.fn(async () => {
      throw new Error('process died before the bonus could be paid');
    });

    await awardReconciledPurchaseConversion(conversion, {
      userModel: openMember,
      conversionModel: conversionModel as never,
      pointService,
      thbPerUsd: 35,
      referralBonus,
      // A partner purchase at a shop with no Max cap of its own.
      offerMaxCaps: new Map(),
    });

    const completion = writes.find((set) => set.add_point === true);
    expect(completion).toBeDefined();
    expect(completion).toMatchObject({
      referral_bonus_dispatch_status: 'pending',
    });
  });

  it('given the purchase completes > then the rate it earned at is pinned to it', async () => {
    /*
     * The inviter earns 15% of what their friend earned. The friend's side is a
     * live calculation shared with the wallet, so it moves with the wallet and
     * stays honest. The 15% is different: it is a referral RATE an operator can
     * change from the admin screen on any day.
     *
     * Pinning it here means editing that rate never reaches backwards into a
     * bonus somebody has already earned. Pinned at completion rather than at
     * payment because completion is when it was earned — a retry eight nights
     * later must pay that day's rate, not tonight's.
     */
    const conversion = readyConversion({ currency: 'THB', sale_amount: 200 });
    const writes: Array<Record<string, unknown>> = [];
    const conversionModel = {
      updateOne: jest.fn(async (_filter: any, update: { $set: any }) => {
        writes.push(update.$set);
        return { modifiedCount: 1, matchedCount: 1 };
      }),
      findOne: jest.fn(),
    };
    const pointService = {
      addPointsToUser: jest.fn(async () => ({})),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };
    const referralBonus = jest.fn(async () => ({ status: 'paid' as const }));
    const referralBonusPercent = jest.fn(async () => 15);

    await awardReconciledPurchaseConversion(conversion, {
      userModel: openMember,
      conversionModel: conversionModel as never,
      pointService,
      thbPerUsd: 35,
      referralBonus,
      // A partner purchase at a shop with no Max cap of its own.
      offerMaxCaps: new Map(),
      referralBonusPercent,
    });

    const completion = writes.find((set) => set.add_point === true);
    expect(completion).toMatchObject({
      referral_bonus_dispatch_status: 'pending',
      referral_bonus_dispatch_percent: 15,
    });
    // And the very first attempt pays at the pinned rate, so there is exactly
    // one rate per purchase rather than one per attempt.
    expect(referralBonus).toHaveBeenCalledWith(
      expect.objectContaining({ percentOverride: 15 }),
    );
  });

  it('given the bonus resolves > then the mark settles with the outcome recorded', async () => {
    /*
     * 'settled' is not the same as 'paid'. A friend with no inviter, a
     * self-invite, or a friend whose tenth paying purchase has already passed
     * all resolve to correctly-nothing-owed — and each is a real answer that
     * has to be told apart from a bonus that failed. Step 2 counts by this
     * outcome, never by the number of rows, so the reason is recorded here
     * rather than inferred later.
     */
    const conversion = readyConversion({ currency: 'THB', sale_amount: 200 });
    const state = { ...conversion } as Record<string, unknown>;
    const conversionModel = {
      updateOne: jest.fn(async (_filter: any, update: { $set: any }) => {
        Object.assign(state, update.$set);
        return { modifiedCount: 1, matchedCount: 1 };
      }),
      findOne: jest.fn(),
    };
    const pointService = {
      addPointsToUser: jest.fn(async () => ({})),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };
    const referralBonus = jest.fn(async () => ({
      status: 'friend_limit_reached' as const,
    }));

    await awardReconciledPurchaseConversion(conversion, {
      userModel: openMember,
      conversionModel: conversionModel as never,
      pointService,
      thbPerUsd: 35,
      referralBonus,
      // A partner purchase at a shop with no Max cap of its own.
      offerMaxCaps: new Map(),
    });

    expect(state.referral_bonus_dispatch_status).toBe('settled');
    expect(state.referral_bonus_dispatch_outcome).toBe('friend_limit_reached');
    expect(state.referral_bonus_dispatch_settled_at).toBeInstanceOf(Date);
  });

  it('given payouts are switched off > then it stays owed instead of settling', async () => {
    /*
     * The trap this nearly fell into, found before merge. 'disabled' is the
     * kill switch or the admin pause answering "not now" — it is not a result.
     * Writing it down as settled would mark every purchase made while payouts
     * were off as finished, and the nightly sweep only ever revisits owed
     * rows. Switching payouts back on would then pay none of them: the exact
     * bug this whole piece of work exists to stop, rebuilt inside the machinery
     * built to stop it.
     */
    const conversion = readyConversion({ currency: 'THB', sale_amount: 200 });
    const state = { ...conversion } as Record<string, unknown>;
    const conversionModel = {
      updateOne: jest.fn(async (_filter: any, update: { $set?: any }) => {
        Object.assign(state, update.$set ?? {});
        return { modifiedCount: 1, matchedCount: 1 };
      }),
      findOne: jest.fn(),
    };
    const pointService = {
      addPointsToUser: jest.fn(async () => ({})),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };
    const referralBonus = jest.fn(async () => ({
      status: 'disabled' as const,
    }));

    await awardReconciledPurchaseConversion(conversion, {
      userModel: openMember,
      conversionModel: conversionModel as never,
      pointService,
      thbPerUsd: 35,
      referralBonus,
      // A partner purchase at a shop with no Max cap of its own.
      offerMaxCaps: new Map(),
    });

    expect(state.referral_bonus_dispatch_status).toBe('pending');
    expect(state.referral_bonus_dispatch_settled_at).toBeUndefined();
    expect(state.referral_bonus_dispatch_next_attempt_at).toBeInstanceOf(Date);
  });

  it('given the purchase completes > then the attempt counter starts at zero so the sweep can see it', async () => {
    /*
     * A range test never matches a field that is not there. Without starting
     * the counter at zero, a purchase whose bonus died before the failure
     * handler ran — the precise crash this record exists for — sits marked owed
     * and is invisible to the nightly sweep forever.
     */
    const conversion = readyConversion({ currency: 'THB', sale_amount: 200 });
    const writes: Array<Record<string, unknown>> = [];
    const conversionModel = {
      updateOne: jest.fn(async (_filter: any, update: { $set: any }) => {
        writes.push(update.$set);
        return { modifiedCount: 1, matchedCount: 1 };
      }),
      findOne: jest.fn(),
    };
    const pointService = {
      addPointsToUser: jest.fn(async () => ({})),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };
    const referralBonus = jest.fn(async () => ({ status: 'paid' as const }));

    await awardReconciledPurchaseConversion(conversion, {
      userModel: openMember,
      conversionModel: conversionModel as never,
      pointService,
      thbPerUsd: 35,
      referralBonus,
      // A partner purchase at a shop with no Max cap of its own.
      offerMaxCaps: new Map(),
    });

    const completion = writes.find((set) => set.add_point === true);
    expect(completion).toMatchObject({
      referral_bonus_dispatch_attempts: 0,
    });
  });

  it('given the bonus throws > then it records the kind of error, never its text', async () => {
    /*
     * This record is destined for an operator screen in step 2, and a driver's
     * error message on a money path routinely carries a member id, a phone
     * number or a document fragment. The KIND of failure is what anyone acting
     * on it needs; the text is a liability in a durable collection.
     */
    const conversion = readyConversion({ currency: 'THB', sale_amount: 200 });
    const state = { ...conversion } as Record<string, unknown>;
    const conversionModel = {
      // Applies $inc as well as $set: the attempt counter has to be an atomic
      // increment in production, and a fake that quietly ignored $inc would
      // let a broken counter pass.
      updateOne: jest.fn(
        async (_filter: any, update: { $set?: any; $inc?: any }) => {
          Object.assign(state, update.$set ?? {});
          for (const [key, by] of Object.entries(update.$inc ?? {})) {
            state[key] = Number(state[key] ?? 0) + Number(by);
          }
          return { modifiedCount: 1, matchedCount: 1 };
        },
      ),
      findOne: jest.fn(),
    };
    const pointService = {
      addPointsToUser: jest.fn(async () => ({})),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };
    const referralBonus = jest.fn(async () => {
      throw Object.assign(
        new Error('E11000 dup key user_id 6512abcd phone 0812345678'),
        { name: 'MongoServerError' },
      );
    });

    await awardReconciledPurchaseConversion(conversion, {
      userModel: openMember,
      conversionModel: conversionModel as never,
      pointService,
      thbPerUsd: 35,
      referralBonus,
      // A partner purchase at a shop with no Max cap of its own.
      offerMaxCaps: new Map(),
    });

    expect(state.referral_bonus_dispatch_status).toBe('failed');
    expect(state.referral_bonus_dispatch_attempts).toBe(1);
    expect(state.referral_bonus_dispatch_last_error).toBe('MongoServerError');
    expect(
      JSON.stringify(state.referral_bonus_dispatch_last_error),
    ).not.toContain('0812345678');
    expect(state.referral_bonus_dispatch_next_attempt_at).toBeInstanceOf(Date);
  });

  it('stays backward compatible: no notify dep -> no notification side effects', async () => {
    const conversion = readyConversion({ currency: 'THB', sale_amount: 200 });
    const state = { ...conversion } as Record<string, unknown>;
    const conversionModel = {
      updateOne: jest.fn(async (filter: any, update: { $set: any }) => {
        Object.assign(state, update.$set);
        return { modifiedCount: 1, matchedCount: 1 };
      }),
      findOne: jest.fn(),
    };
    const pointService = {
      addPointsToUser: jest.fn(async () => ({})),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };

    await expect(
      awardReconciledPurchaseConversion(conversion, {
        userModel: openMember,
        conversionModel: conversionModel as never,
        pointService,
        thbPerUsd: 35,
      }),
    ).resolves.toMatchObject({ amount: 200 });
  });

  describe('#3100: what the writer must not pay', () => {
    it('given the retired job already credited this purchase > then it skips it as legacy_point_exists and writes, pays, notifies and bonuses nothing', async () => {
      const conversion = readyConversion({ currency: 'THB', sale_amount: 200 });
      const conversionModel = {
        updateOne: jest
          .fn()
          .mockResolvedValue({ modifiedCount: 1, matchedCount: 1 }),
        findOne: jest.fn(),
      };
      const pointService = {
        addPointsToUser: jest.fn(async () => ({})),
        hasOtherPurchaseCredit: jest.fn().mockResolvedValue(true),
      };
      const referralBonus = jest.fn(async () => ({ status: 'paid' }));
      const notify = jest.fn(async () => ({}));

      await expect(
        awardReconciledPurchaseConversion(conversion, {
          userModel: openMember,
          conversionModel: conversionModel as never,
          pointService,
          thbPerUsd: 35,
          referralBonus,
          notify,
        }),
      ).resolves.toEqual({
        payout_key: conversion.legacy_point_payout_key,
        amount: null,
        skipped: 'legacy_point_exists',
      });
      expect(pointService.hasOtherPurchaseCredit).toHaveBeenCalledWith(
        conversion.user_id,
        conversion.conversion_id,
        conversion.legacy_point_payout_key,
      );
      expect(pointService.addPointsToUser).not.toHaveBeenCalled();
      expect(conversionModel.updateOne).not.toHaveBeenCalled();
      expect(referralBonus).not.toHaveBeenCalled();
      expect(notify).not.toHaveBeenCalled();
    });

    it('given a USD purchase with no frozen amount and no exchange rate > then it skips as no_usd_rate and writes nothing', async () => {
      const conversion = readyConversion({ currency: 'USD', sale_amount: 10 });
      const conversionModel = {
        updateOne: jest
          .fn()
          .mockResolvedValue({ modifiedCount: 1, matchedCount: 1 }),
        findOne: jest.fn(),
      };
      const pointService = {
        addPointsToUser: jest.fn(async () => ({})),
        hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
      };

      await expect(
        awardReconciledPurchaseConversion(conversion, {
          userModel: openMember,
          conversionModel: conversionModel as never,
          pointService,
          // rateCurrencyUSD() returns [] when its read fails, so this is undefined.
          thbPerUsd: undefined as unknown as number,
        }),
      ).resolves.toEqual({
        payout_key: conversion.legacy_point_payout_key,
        amount: null,
        skipped: 'no_usd_rate',
      });
      expect(pointService.addPointsToUser).not.toHaveBeenCalled();
      expect(conversionModel.updateOne).not.toHaveBeenCalled();
    });

    it('given a USD purchase with no frozen amount and a rate of 0 > then it skips as no_usd_rate and freezes no 0-point amount', async () => {
      const conversion = readyConversion({ currency: 'USD', sale_amount: 10 });
      const conversionModel = {
        updateOne: jest
          .fn()
          .mockResolvedValue({ modifiedCount: 1, matchedCount: 1 }),
        findOne: jest.fn(),
      };
      const pointService = {
        addPointsToUser: jest.fn(async () => ({})),
        hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
      };

      await expect(
        awardReconciledPurchaseConversion(conversion, {
          userModel: openMember,
          conversionModel: conversionModel as never,
          pointService,
          thbPerUsd: 0,
        }),
      ).resolves.toEqual({
        payout_key: conversion.legacy_point_payout_key,
        amount: null,
        skipped: 'no_usd_rate',
      });
      expect(conversionModel.updateOne).not.toHaveBeenCalled();
      expect(pointService.addPointsToUser).not.toHaveBeenCalled();
    });

    it('given a USD purchase whose amount is already frozen > then it pays the frozen amount with no exchange rate at all', async () => {
      const conversion = readyConversion({
        currency: 'USD',
        sale_amount: 10,
        legacy_point_amount: 350,
      });
      const state = { ...conversion } as Record<string, unknown>;
      const conversionModel = {
        updateOne: jest.fn(
          async (
            _filter: unknown,
            update: { $set: Record<string, unknown> },
          ) => {
            Object.assign(state, update.$set);
            return { modifiedCount: 1, matchedCount: 1 };
          },
        ),
        findOne: jest.fn(),
      };
      const pointService = {
        addPointsToUser: jest.fn(async () => ({})),
        hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
      };

      await expect(
        awardReconciledPurchaseConversion(conversion, {
          userModel: openMember,
          conversionModel: conversionModel as never,
          pointService,
          thbPerUsd: undefined as unknown as number,
        }),
      ).resolves.toEqual({
        payout_key: conversion.legacy_point_payout_key,
        amount: 350,
      });
      expect(pointService.addPointsToUser).toHaveBeenCalledWith(
        conversion.user_id,
        350,
        conversion.conversion_id,
        undefined,
        conversion.legacy_point_payout_key,
      );
      expect(state).toMatchObject({
        add_point: true,
        legacy_point_reconciliation_status: 'completed',
      });
    });
  });
  describe('#3100 slice 3: a purchase the repair stamped credits the balance only', () => {
    it('given the repair stamped it balance-only > then the points are credited under purchase_balance_only with the same payout key, the purchase completes, and the referral bonus still runs', async () => {
      const conversion = readyConversion({
        currency: 'THB',
        sale_amount: 200,
        legacy_point_balance_only: true,
      });
      const state = { ...conversion } as Record<string, unknown>;
      const conversionModel = {
        updateOne: jest.fn(
          async (
            _filter: unknown,
            update: { $set?: Record<string, unknown> },
          ) => {
            Object.assign(state, update.$set ?? {});
            return { modifiedCount: 1, matchedCount: 1 };
          },
        ),
        findOne: jest.fn(),
      };
      const pointService = {
        addPointsToUser: jest.fn(async () => ({})),
        hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
      };
      const referralBonus = jest.fn(async () => ({ status: 'no_referrer' }));

      await expect(
        awardReconciledPurchaseConversion(conversion, {
          userModel: openMember,
          conversionModel: conversionModel as never,
          pointService,
          thbPerUsd: 35,
          referralBonus,
        }),
      ).resolves.toEqual({
        payout_key: conversion.legacy_point_payout_key,
        amount: 200,
      });
      expect(pointService.addPointsToUser).toHaveBeenCalledWith(
        conversion.user_id,
        200,
        conversion.conversion_id,
        'purchase_balance_only',
        conversion.legacy_point_payout_key,
      );
      expect(state).toMatchObject({
        add_point: true,
        legacy_point_reconciliation_status: 'completed',
        legacy_point_amount: 200,
      });
      expect(referralBonus).toHaveBeenCalledTimes(1);
    });
  });

  /*
   * #5602 item 2 (founder answer A, "hold", 6 Nov 2026). The account state is
   * read as every admin credit reads it (#5376, #5559): closed, then disabled,
   * then frozen. A held purchase writes nothing but its hold stamp.
   */
  describe('#5602: the hold for a closed, disabled or frozen member', () => {
    function heldWorld(memberState: Record<string, unknown> | null) {
      const conversionModel = {
        updateOne: jest
          .fn()
          .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
        findOne: jest.fn(),
      };
      const pointService = {
        addPointsToUser: jest.fn(async () => ({})),
        hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
      };
      const userModel = {
        findById: jest.fn(() => ({ lean: async () => memberState })),
      };
      return { conversionModel, pointService, userModel };
    }

    it.each([
      [
        'closed, disabled and frozen',
        'closed',
        {
          deletion_scheduled_for: new Date('2026-12-01T00:00:00.000Z'),
          disabled: true,
          wallet_frozen: true,
        },
      ],
      [
        'disabled and frozen',
        'disabled',
        { disabled: true, wallet_frozen: true },
      ],
      ['frozen only', 'frozen', { wallet_frozen: true }],
    ])(
      'given a member %s > then the purchase is held as %s and nothing but the hold stamp is written',
      async (_label, reason, state) => {
        const conversion = readyConversion({ legacy_point_amount: 125 });
        const { conversionModel, pointService, userModel } = heldWorld(state);
        const referralBonus = jest.fn();
        const notify = jest.fn();

        const result = await awardReconciledPurchaseConversion(conversion, {
          conversionModel: conversionModel as never,
          pointService,
          userModel,
          thbPerUsd: 35,
          referralBonus,
          notify,
        });

        expect(pointService.addPointsToUser).not.toHaveBeenCalled();
        expect(referralBonus).not.toHaveBeenCalled();
        expect(notify).not.toHaveBeenCalled();
        expect(conversionModel.updateOne).toHaveBeenCalledTimes(1);
        expect(conversionModel.updateOne.mock.calls[0][1]).toEqual({
          $min: { purchase_points_held_at: expect.any(Date) },
          $set: { purchase_points_hold_reason: reason },
        });
        expect(result).toEqual({
          payout_key: conversion.legacy_point_payout_key,
          amount: null,
          skipped: 'member_on_hold',
          hold_reason: reason,
          hold_recorded: true,
          member_id: conversion.user_id,
        });
      },
    );

    it('given a USD purchase with no frozen amount > then the hold freezes no amount, so it is priced on the night it is paid', async () => {
      const conversion = readyConversion({ currency: 'USD', sale_amount: 10 });
      const { conversionModel, pointService, userModel } = heldWorld({
        wallet_frozen: true,
      });

      await awardReconciledPurchaseConversion(conversion, {
        conversionModel: conversionModel as never,
        pointService,
        userModel,
        thbPerUsd: 35,
      });

      const writes = conversionModel.updateOne.mock.calls.map(
        ([, update]) => update as Record<string, Record<string, unknown>>,
      );
      expect(writes).toHaveLength(1);
      expect(writes[0].$set).not.toHaveProperty('legacy_point_amount');
    });

    it('given a row already held for the same reason > then the hold is not written again; a new reason is', async () => {
      const heldAt = new Date('2026-10-01T00:00:00.000Z');
      const conversion = readyConversion({
        legacy_point_amount: 125,
        purchase_points_held_at: heldAt,
        purchase_points_hold_reason: 'frozen',
      });
      const frozen = heldWorld({ wallet_frozen: true });

      await expect(
        awardReconciledPurchaseConversion(conversion, {
          conversionModel: frozen.conversionModel as never,
          pointService: frozen.pointService,
          userModel: frozen.userModel,
          thbPerUsd: 35,
        }),
      ).resolves.toMatchObject({
        skipped: 'member_on_hold',
        hold_recorded: false,
      });
      expect(frozen.conversionModel.updateOne).not.toHaveBeenCalled();

      const closed = heldWorld({ anonymized_at: new Date() });
      await expect(
        awardReconciledPurchaseConversion(conversion, {
          conversionModel: closed.conversionModel as never,
          pointService: closed.pointService,
          userModel: closed.userModel,
          thbPerUsd: 35,
        }),
      ).resolves.toMatchObject({
        skipped: 'member_on_hold',
        hold_reason: 'closed',
        hold_recorded: true,
      });
      expect(closed.conversionModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: conversion._id }),
        {
          $min: { purchase_points_held_at: expect.any(Date) },
          $set: { purchase_points_hold_reason: 'closed' },
        },
      );
    });

    it('given a purchase the retired job already credited and a frozen member > then it is skipped as legacy_point_exists and never stamped held', async () => {
      const conversion = readyConversion({ legacy_point_amount: 125 });
      const { conversionModel, pointService, userModel } = heldWorld({
        wallet_frozen: true,
      });
      pointService.hasOtherPurchaseCredit.mockResolvedValue(true);

      await expect(
        awardReconciledPurchaseConversion(conversion, {
          conversionModel: conversionModel as never,
          pointService,
          userModel,
          thbPerUsd: 35,
        }),
      ).resolves.toMatchObject({ skipped: 'legacy_point_exists' });
      expect(conversionModel.updateOne).not.toHaveBeenCalled();
    });

    it('given no member row > then the purchase is paid as before: the hold covers closed, disabled and frozen only', async () => {
      const conversion = readyConversion({ legacy_point_amount: 125 });
      const { conversionModel, pointService, userModel } = heldWorld(null);

      await expect(
        awardReconciledPurchaseConversion(conversion, {
          conversionModel: conversionModel as never,
          pointService,
          userModel,
          thbPerUsd: 35,
        }),
      ).resolves.toEqual({
        payout_key: conversion.legacy_point_payout_key,
        amount: 125,
      });
      expect(pointService.addPointsToUser).toHaveBeenCalledTimes(1);
    });

    it('given the account state cannot be read > then nothing is paid or written and the error reaches the caller', async () => {
      const conversion = readyConversion({ legacy_point_amount: 125 });
      const { conversionModel, pointService } = heldWorld(null);
      const userModel = {
        findById: jest.fn(() => ({
          lean: async () => {
            throw new Error('users unavailable');
          },
        })),
      };

      await expect(
        awardReconciledPurchaseConversion(conversion, {
          conversionModel: conversionModel as never,
          pointService,
          userModel,
          thbPerUsd: 35,
        }),
      ).rejects.toThrow('users unavailable');
      expect(pointService.addPointsToUser).not.toHaveBeenCalled();
      expect(conversionModel.updateOne).not.toHaveBeenCalled();
    });

    /*
     * Point 2: no admin credit reads an inviter's account, so the writer
     * holds on the member alone. An open member's purchase calls the bonus
     * hook as before, whatever every other account's state.
     */
    it('given an open member and every other account frozen > then the purchase is paid and the inviter bonus hook runs for the friend', async () => {
      const conversion = readyConversion({ legacy_point_amount: 125 });
      const { conversionModel, pointService } = heldWorld(null);
      const userModel = {
        findById: jest.fn((id: string) => ({
          lean: async () =>
            id === conversion.user_id ? {} : { wallet_frozen: true },
        })),
      };
      const referralBonus = jest.fn(async () => ({ status: 'paid' }));

      await expect(
        awardReconciledPurchaseConversion(conversion, {
          conversionModel: conversionModel as never,
          pointService,
          userModel,
          thbPerUsd: 35,
          referralBonus,
        }),
      ).resolves.toEqual({
        payout_key: conversion.legacy_point_payout_key,
        amount: 125,
      });
      expect(userModel.findById).toHaveBeenCalledTimes(1);
      expect(referralBonus).toHaveBeenCalledWith(
        expect.objectContaining({ refereeUserId: conversion.user_id }),
      );
    });
  });
});
