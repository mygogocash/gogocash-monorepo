import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { OPTIONAL_DEPS_METADATA } from '@nestjs/common/constants';

import { Offer } from 'src/offer/schemas/offer.schema';
import * as purchaseWriter from 'src/tasks/legacy-purchase-writer';
import { User } from 'src/user/schemas/user.schema';
import * as offerIdentity from 'src/withdraw/conversion-offer-identity.util';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  DAILY_POINTS_PORT_PROVIDER,
  MongoDailyPointsAdapter,
} from './daily-points.mongo.adapter';
import { DailyPointsPort } from './daily-points.port';
import * as referralBonusHook from './referral-bonus-hook';
import { ReferralPayout } from './schemas/referral-payout.schema';

// Each helper keeps its real body unless a test answers for it, so these
// tests watch what the adapter hands over without editing the helpers.
jest.mock('src/tasks/legacy-purchase-writer', () => {
  const actual = jest.requireActual<
    typeof import('src/tasks/legacy-purchase-writer')
  >('src/tasks/legacy-purchase-writer');
  return {
    ...actual,
    awardReconciledPurchaseConversion: jest.fn(
      actual.awardReconciledPurchaseConversion,
    ),
  };
});
jest.mock('./referral-bonus-hook', () => {
  const actual = jest.requireActual<typeof import('./referral-bonus-hook')>(
    './referral-bonus-hook',
  );
  return {
    ...actual,
    buildReferralBonusHook: jest.fn(actual.buildReferralBonusHook),
    liveReferralBonusPercent: jest.fn(actual.liveReferralBonusPercent),
  };
});
jest.mock('src/withdraw/conversion-offer-identity.util', () => {
  const actual = jest.requireActual<
    typeof import('src/withdraw/conversion-offer-identity.util')
  >('src/withdraw/conversion-offer-identity.util');
  return {
    ...actual,
    tryLoadOfferMaxCapIndex: jest.fn(actual.tryLoadOfferMaxCapIndex),
  };
});

/**
 * #6403 Part 2b-1, the Plan's first contract item: the adapter hands its own
 * models to the three helpers that live in locked or shared files (the
 * purchase writer, the referral bonus hook and the offer cap index), in the
 * slots the service filled before the move, and the caller's collaborators
 * pass through untouched. Every model is a distinct stand-in, so a model in
 * the wrong slot, or a crossed `@InjectModel` token, fails by name.
 *
 * The Plan's sixth item, for CI: each read and the stamp send main's filter
 * object, key for key and in main's key order (the recordings compare the
 * driver commands byte for byte, but they skip in CI).
 */
const models = {
  conversion: { stands_for: 'conversions' },
  user: { stands_for: 'users' },
  feeRate: { stands_for: 'feerates' },
  referralPayout: { stands_for: 'referralpayouts' },
  offer: { stands_for: 'offers' },
};

const adapterOver = (conversion: unknown = models.conversion) =>
  new MongoDailyPointsAdapter(
    conversion as never,
    models.user as never,
    models.feeRate as never,
    models.referralPayout as never,
    models.offer as never,
  );

/** A conversions stand-in that answers every read with no rows. */
function recordingConversions() {
  const lean = jest.fn().mockResolvedValue([]);
  return {
    find: jest.fn().mockReturnValue({ lean }),
    updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
  };
}

const NOW = new Date('2026-12-15T05:00:00.000Z');
const CUTOFF = new Date(NOW.getTime() - 90 * 24 * 60 * 60 * 1000);
const SPAN = { $gte: CUTOFF, $lt: NOW };
const APPROVAL_WINDOW = {
  $or: [
    { lifecycle_occurred_at: SPAN },
    { lifecycle_occurred_at: { $exists: false }, datetime_conversion: SPAN },
  ],
};
const IDENTITY = [
  { user_id: { $exists: true, $ne: null } },
  { aff_sub1: { $regex: '^user_id:' } },
];
/** The ready filter and the synthetic-payout filter, as main spread them. */
const READY = {
  legacy_point_reconciliation_status: 'ready',
  legacy_point_reconciliation_version: 1,
  legacy_point_payout_key: { $type: 'string', $gt: '' },
  quest_synthetic_reward: { $ne: true },
  offer_name: {
    $nin: ['reward_conversion_quest', 'referral_bonus_conversion'],
  },
};

/** `actual` equals `expected` in every value and in the order of every key. */
function expectSameKeysInOrder(actual: unknown, expected: unknown): void {
  expect(actual).toStrictEqual(expected);
  const keyPaths = (value: unknown, path = '$'): string[] => {
    if (Array.isArray(value)) {
      return value.flatMap((inner, i) => keyPaths(inner, `${path}[${i}]`));
    }
    if (
      value === null ||
      typeof value !== 'object' ||
      value instanceof Date ||
      value instanceof RegExp
    ) {
      return [];
    }
    return Object.entries(value).flatMap(([key, inner]) => [
      `${path}.${key}`,
      ...keyPaths(inner, `${path}.${key}`),
    ]);
  };
  expect(keyPaths(actual)).toEqual(keyPaths(expected));
}

describe('MongoDailyPointsAdapter and the helpers it does not own (#6403 Part 2b-1)', () => {
  afterEach(() => jest.clearAllMocks());

  it('gives the purchase writer its conversions and members, and passes the caller collaborators through', async () => {
    const answer = { payout_key: 'k', amount: 1 };
    const award = jest.mocked(purchaseWriter.awardReconciledPurchaseConversion);
    award.mockResolvedValueOnce(answer as never);
    const collaborators = {
      pointService: { stands_for: 'the ledger' },
      thbPerUsd: 35,
      referralBonus: jest.fn(),
      referralBonusPercent: jest.fn(),
      offerMaxCaps: new Map(),
    };
    const conversion = { _id: 'conversion-1', conversion_id: 1 };

    await expect(
      adapterOver().awardPurchasePoints(conversion, collaborators as never),
    ).resolves.toBe(answer);

    expect(award).toHaveBeenCalledTimes(1);
    const [handed, dependencies] = award.mock.calls[0];
    expect(handed).toBe(conversion);
    expect(Object.keys(dependencies)).toEqual([
      'conversionModel',
      'pointService',
      'userModel',
      'thbPerUsd',
      'referralBonus',
      'referralBonusPercent',
      'offerMaxCaps',
    ]);
    expect(dependencies.conversionModel).toBe(models.conversion);
    expect(dependencies.userModel).toBe(models.user);
    expect(dependencies.pointService).toBe(collaborators.pointService);
    expect(dependencies.thbPerUsd).toBe(35);
    expect(dependencies.referralBonus).toBe(collaborators.referralBonus);
    expect(dependencies.referralBonusPercent).toBe(
      collaborators.referralBonusPercent,
    );
    expect(dependencies.offerMaxCaps).toBe(collaborators.offerMaxCaps);
  });

  it('gives the referral bonus hook its members, fee rates, referral payouts and conversions, beside the caller callbacks', () => {
    const build = jest.mocked(referralBonusHook.buildReferralBonusHook);
    const hook = jest.fn();
    build.mockReturnValueOnce(hook as never);
    const callbacks = {
      rewardSettings: jest.fn(),
      notify: jest.fn(),
      onAttributed: jest.fn(),
    };

    expect(adapterOver().referralBonusHook(callbacks as never)).toBe(hook);

    expect(build).toHaveBeenCalledTimes(1);
    const [dependencies] = build.mock.calls[0];
    expect(Object.keys(dependencies)).toEqual([
      'userModel',
      'feeRateModel',
      'referralPayoutModel',
      'conversionModel',
      'rewardSettings',
      'notify',
      'onAttributed',
    ]);
    expect(dependencies.userModel).toBe(models.user);
    expect(dependencies.feeRateModel).toBe(models.feeRate);
    expect(dependencies.referralPayoutModel).toBe(models.referralPayout);
    expect(dependencies.conversionModel).toBe(models.conversion);
    expect(dependencies.rewardSettings).toBe(callbacks.rewardSettings);
    expect(dependencies.notify).toBe(callbacks.notify);
    expect(dependencies.onAttributed).toBe(callbacks.onAttributed);
  });

  it.each([
    ['a settings reader', jest.fn()],
    ['no settings reader', undefined],
  ])(
    'gives the referral rate its fee rates, with %s',
    (_label, rewardSettings) => {
      const live = jest.mocked(referralBonusHook.liveReferralBonusPercent);
      const percent = jest.fn();
      live.mockReturnValueOnce(percent as never);

      expect(adapterOver().referralBonusPercent(rewardSettings as never)).toBe(
        percent,
      );

      expect(live).toHaveBeenCalledTimes(1);
      const [dependencies] = live.mock.calls[0];
      expect(Object.keys(dependencies)).toEqual([
        'feeRateModel',
        'rewardSettings',
      ]);
      expect(dependencies.feeRateModel).toBe(models.feeRate);
      expect(dependencies.rewardSettings).toBe(rewardSettings);
    },
  );

  it('gives the offer cap index its offers, the batch and the warning, as they came', async () => {
    const load = jest.mocked(offerIdentity.tryLoadOfferMaxCapIndex);
    const index = new Map();
    load.mockResolvedValueOnce(index);
    const batch = [{ source: 'involve', offer_id: 101 }];
    const warn = jest.fn();

    await expect(adapterOver().offerMaxCaps(batch, warn)).resolves.toBe(index);

    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0][0]).toBe(models.offer);
    expect(load.mock.calls[0][1]).toBe(batch);
    expect(load.mock.calls[0][2]).toBe(warn);
  });

  it('answers no offer caps, reading nothing and warning nothing, with no offers model', async () => {
    const warn = jest.fn();

    const withoutOffers = new MongoDailyPointsAdapter(
      models.conversion as never,
      models.user as never,
      models.feeRate as never,
      models.referralPayout as never,
    );

    await expect(
      withoutOffers.offerMaxCaps([{ source: 'involve', offer_id: 101 }], warn),
    ).resolves.toBeUndefined();

    const load = jest.mocked(offerIdentity.tryLoadOfferMaxCapIndex);
    expect(load.mock.calls[0][0]).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it("sends the payout repair's read as main did: the filter, key for key, and a lean read", async () => {
    const conversions = recordingConversions();

    await adapterOver(conversions).purchasesToMakePayable({
      now: NOW,
      windowDays: 90,
    });

    expect(conversions.find).toHaveBeenCalledTimes(1);
    expect(conversions.find.mock.calls[0]).toHaveLength(1);
    expectSameKeysInOrder(conversions.find.mock.calls[0][0], {
      conversion_status: { $in: ['approved', 'paid'] },
      add_point: { $ne: true },
      payout: { $gt: 0 },
      legacy_point_reconciliation_status: { $ne: 'ready' },
      ...APPROVAL_WINDOW,
    });
    expect(conversions.find.mock.results[0].value.lean).toHaveBeenCalledTimes(
      1,
    );
  });

  it("sends the payout repair's stamp as main did: the filter, key for key, the stamp object itself, and no options", async () => {
    const conversions = recordingConversions();
    const id = { stands_for: 'a stored id' };
    const stamp = { legacy_point_reconciliation_status: 'ready' };

    await expect(
      adapterOver(conversions).makePurchasePayable(id, stamp),
    ).resolves.toBeUndefined();

    expect(conversions.updateOne).toHaveBeenCalledTimes(1);
    const call = conversions.updateOne.mock.calls[0];
    expect(call).toHaveLength(2);
    expectSameKeysInOrder(call[0], {
      _id: id,
      add_point: { $ne: true },
      legacy_point_reconciliation_status: { $ne: 'quarantined' },
    });
    expect(call[0]._id).toBe(id);
    expect(Object.keys(call[1])).toEqual(['$set']);
    expect(call[1].$set).toBe(stamp);
  });

  it.each([
    [
      'the purchase date (the repair off)',
      {
        window: 'purchase_date' as const,
        from: CUTOFF,
        until: NOW,
      },
      {
        conversion_status: { $in: ['approved', 'paid'] },
        add_point: { $ne: true },
        payout: { $gt: 0 },
        ...READY,
        $or: IDENTITY,
        $and: [
          {
            $or: [
              { datetime_conversion: SPAN },
              { purchase_points_held_at: { $exists: true } },
            ],
          },
        ],
      },
    ],
    [
      'the approval (the repair on)',
      { window: 'approval' as const, now: NOW, windowDays: 90 },
      {
        conversion_status: { $in: ['approved', 'paid'] },
        add_point: { $ne: true },
        payout: { $gt: 0 },
        ...READY,
        $and: [
          { $or: IDENTITY },
          {
            $or: [
              APPROVAL_WINDOW,
              { purchase_points_held_at: { $exists: true } },
            ],
          },
        ],
      },
    ],
  ])(
    "sends the award's scan by %s as main did: the filter, key for key, and a lean read",
    async (_label, scan, filter) => {
      const conversions = recordingConversions();

      await adapterOver(conversions).purchasesDueForPoints(scan);

      expect(conversions.find).toHaveBeenCalledTimes(1);
      expect(conversions.find.mock.calls[0]).toHaveLength(1);
      expectSameKeysInOrder(conversions.find.mock.calls[0][0], filter);
      expect(conversions.find.mock.results[0].value.lean).toHaveBeenCalledTimes(
        1,
      );
    },
  );

  it('takes the offers model as an optional argument, and the four others as required', () => {
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      MongoDailyPointsAdapter,
    ) ?? []) as number[];

    expect(optional).toEqual([4]);
  });

  it('is built by Nest with each model under its own token', async () => {
    const stubs: Record<string, { token: string }> = {};
    const providers = [
      Conversion.name,
      User.name,
      FeeRate.name,
      ReferralPayout.name,
      Offer.name,
    ].map((name) => {
      stubs[name] = { token: name };
      return { provide: getModelToken(name), useValue: stubs[name] };
    });
    const moduleRef = await Test.createTestingModule({
      providers: [DAILY_POINTS_PORT_PROVIDER, ...providers],
    }).compile();

    const adapter = moduleRef.get(DailyPointsPort) as unknown as Record<
      string,
      unknown
    >;

    expect(adapter).toBeInstanceOf(MongoDailyPointsAdapter);
    expect({
      conversionModel: adapter.conversionModel,
      userModel: adapter.userModel,
      feeRateModel: adapter.feeRateModel,
      referralPayoutModel: adapter.referralPayoutModel,
      offerModel: adapter.offerModel,
    }).toEqual({
      conversionModel: stubs[Conversion.name],
      userModel: stubs[User.name],
      feeRateModel: stubs[FeeRate.name],
      referralPayoutModel: stubs[ReferralPayout.name],
      offerModel: stubs[Offer.name],
    });
  });

  it('boots without an offers model, which it then leaves undefined', async () => {
    const providers = [
      Conversion.name,
      User.name,
      FeeRate.name,
      ReferralPayout.name,
    ].map((name) => ({
      provide: getModelToken(name),
      useValue: { token: name },
    }));
    const moduleRef = await Test.createTestingModule({
      providers: [DAILY_POINTS_PORT_PROVIDER, ...providers],
    }).compile();

    const adapter = moduleRef.get(DailyPointsPort) as unknown as Record<
      string,
      unknown
    >;

    expect(adapter.offerModel).toBeUndefined();
  });
});
