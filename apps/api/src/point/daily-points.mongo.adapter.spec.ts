import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { OPTIONAL_DEPS_METADATA } from '@nestjs/common/constants';

import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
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
import * as clawbackStep from './referral-bonus-clawback';
import * as referralBonusHook from './referral-bonus-hook';
import * as settleStep from './referral-bonus-settle';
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
jest.mock('./referral-bonus-settle', () => {
  const actual = jest.requireActual<typeof import('./referral-bonus-settle')>(
    './referral-bonus-settle',
  );
  return {
    ...actual,
    settleReferralBonuses: jest.fn(actual.settleReferralBonuses),
  };
});
jest.mock('./referral-bonus-clawback', () => {
  const actual = jest.requireActual<typeof import('./referral-bonus-clawback')>(
    './referral-bonus-clawback',
  );
  return {
    ...actual,
    clawBackReferralBonuses: jest.fn(actual.clawBackReferralBonuses),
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
  walletAdjustment: { stands_for: 'walletadjustments' },
};

const adapterOver = (conversion: unknown = models.conversion) =>
  new MongoDailyPointsAdapter(
    conversion as never,
    models.user as never,
    models.feeRate as never,
    models.referralPayout as never,
    models.offer as never,
    models.walletAdjustment as never,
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

  // #6403 Part 2b-2: the wallet lines model joined as the sixth argument,
  // optional as it was on the service.
  it('takes the offers and wallet lines models as optional arguments, and the four others as required', () => {
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      MongoDailyPointsAdapter,
    ) ?? []) as number[];

    expect([...optional].sort()).toEqual([4, 5]);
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

/**
 * #6403 Part 2b-2: the cash half. The sweep's read and its record of an
 * attempt send main's command (the filter key for key, the same options, the
 * plan object itself), and the settle step and the clawback get this
 * adapter's own models in the slots the service filled, beside the caller's
 * callbacks and run as they came. The contract cannot run the clawback on the
 * fake store, so these are the CI pins of its hand-off.
 */
describe('MongoDailyPointsAdapter, the cash half of the run (#6403 Part 2b-2)', () => {
  afterEach(() => jest.clearAllMocks());

  /** The sweep's read, written out as main sent it (`referral-bonus-sweep.ts`). */
  const owedFilter = (tried: string[]) => ({
    ...(tried.length ? { _id: { $nin: tried } } : {}),
    conversion_status: { $in: ['approved', 'paid'] },
    add_point: true,
    legacy_point_reconciliation_status: 'completed',
    referral_bonus_dispatch_status: { $in: ['pending', 'failed'] },
    $and: [
      {
        $or: [
          { referral_bonus_dispatch_attempts: { $lt: 8 } },
          { referral_bonus_dispatch_attempts: { $exists: false } },
        ],
      },
    ],
    $or: [
      { referral_bonus_dispatch_next_attempt_at: { $lte: NOW } },
      { referral_bonus_dispatch_next_attempt_at: { $exists: false } },
    ],
  });

  it.each<[string, string[]]>([
    ['nothing tried yet', []],
    [
      'two purchases tried in this pass, named as text',
      ['6561d0000000000000000131', '6561d0000000000000000132'],
    ],
  ])(
    "sends the bonus sweep's read as main did, with %s: the filter, key for key, no selection, a limit of 200, and a lean read",
    async (_label, tried) => {
      const conversions = recordingConversions();

      await adapterOver(conversions).owedReferralBonuses(NOW, new Set(tried));

      expect(conversions.find).toHaveBeenCalledTimes(1);
      const call = conversions.find.mock.calls[0];
      expect(call).toHaveLength(3);
      expectSameKeysInOrder(call[0], owedFilter(tried));
      expect(call[1]).toBeNull();
      expect(call[2]).toEqual({ limit: 200 });
      expect(conversions.find.mock.results[0].value.lean).toHaveBeenCalledTimes(
        1,
      );
    },
  );

  it("sends the bonus sweep's record of an attempt as main did: the id alone, the plan object itself, and no options", async () => {
    const conversions = recordingConversions();
    const id = { stands_for: 'a stored id' };
    const attempt = {
      $set: { referral_bonus_dispatch_status: 'failed' },
      $inc: { referral_bonus_dispatch_attempts: 1 },
    };

    await expect(
      adapterOver(conversions).recordReferralBonusAttempt(id, attempt),
    ).resolves.toBeUndefined();

    expect(conversions.updateOne).toHaveBeenCalledTimes(1);
    const call = conversions.updateOne.mock.calls[0];
    expect(call).toHaveLength(2);
    expectSameKeysInOrder(call[0], { _id: id });
    expect(call[0]._id).toBe(id);
    expect(call[1]).toBe(attempt);
  });

  it('gives the settle step its conversions and referral payouts, beside the caller callbacks, and the caller run as it came', async () => {
    const settle = jest.mocked(settleStep.settleReferralBonuses);
    const report = { stands_for: 'the settle report' };
    settle.mockResolvedValueOnce(report as never);
    const callbacks = {
      notify: jest.fn(),
      analytics: jest.fn(),
      logger: { log: jest.fn(), error: jest.fn() },
    };
    const run = { mode: 'apply' as const, now: NOW };

    await expect(
      adapterOver().settleReferralBonuses(callbacks, run),
    ).resolves.toBe(report);

    expect(settle).toHaveBeenCalledTimes(1);
    const [dependencies, input] = settle.mock.calls[0];
    expect(Object.keys(dependencies)).toEqual([
      'conversionModel',
      'referralPayoutModel',
      'notify',
      'analytics',
      'logger',
    ]);
    expect(dependencies.conversionModel).toBe(models.conversion);
    expect(dependencies.referralPayoutModel).toBe(models.referralPayout);
    expect(dependencies.notify).toBe(callbacks.notify);
    expect(dependencies.analytics).toBe(callbacks.analytics);
    expect(dependencies.logger).toBe(callbacks.logger);
    expect(input).toBe(run);
  });

  it('gives the clawback its conversions, referral payouts and wallet lines, beside the caller callbacks, and the caller run as it came', async () => {
    const clawback = jest.mocked(clawbackStep.clawBackReferralBonuses);
    const report = { stands_for: 'the clawback report' };
    clawback.mockResolvedValueOnce(report as never);
    const callbacks = {
      logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
      notify: jest.fn(),
    };
    const run = { mode: 'restores-only' as const, now: NOW };

    await expect(
      adapterOver().clawBackReferralBonuses(callbacks, run),
    ).resolves.toBe(report);

    expect(clawback).toHaveBeenCalledTimes(1);
    const [dependencies, input] = clawback.mock.calls[0];
    expect(Object.keys(dependencies)).toEqual([
      'conversionModel',
      'referralPayoutModel',
      'walletAdjustmentModel',
      'logger',
      'notify',
    ]);
    expect(dependencies.conversionModel).toBe(models.conversion);
    expect(dependencies.referralPayoutModel).toBe(models.referralPayout);
    expect(dependencies.walletAdjustmentModel).toBe(models.walletAdjustment);
    expect(dependencies.logger).toBe(callbacks.logger);
    expect(dependencies.notify).toBe(callbacks.notify);
    expect(input).toBe(run);
  });

  it('lets a failure out of the settle step reach the caller as it came', async () => {
    const failure = Object.assign(new Error('mongo down'), { code: 6 });
    jest
      .mocked(settleStep.settleReferralBonuses)
      .mockRejectedValueOnce(failure);

    await expect(
      adapterOver().settleReferralBonuses({}, { mode: 'apply', now: NOW }),
    ).rejects.toBe(failure);
  });

  it('lets a failure out of the clawback reach the caller as it came', async () => {
    const failure = Object.assign(new Error('mongo down'), { code: 6 });
    jest
      .mocked(clawbackStep.clawBackReferralBonuses)
      .mockRejectedValueOnce(failure);

    await expect(
      adapterOver().clawBackReferralBonuses({}, { mode: 'apply', now: NOW }),
    ).rejects.toBe(failure);
  });

  it('answers that the clawback is wired only with a wallet lines model', () => {
    const withoutLines = new MongoDailyPointsAdapter(
      models.conversion as never,
      models.user as never,
      models.feeRate as never,
      models.referralPayout as never,
      models.offer as never,
    );

    expect({
      withLines: adapterOver().clawbackWired(),
      withoutLines: withoutLines.clawbackWired(),
    }).toEqual({ withLines: true, withoutLines: false });
  });

  it('is built by Nest with each of its six models under its own token', async () => {
    const stubs: Record<string, { token: string }> = {};
    const providers = [
      Conversion.name,
      User.name,
      FeeRate.name,
      ReferralPayout.name,
      Offer.name,
      WalletAdjustment.name,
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

    expect({
      conversionModel: adapter.conversionModel,
      userModel: adapter.userModel,
      feeRateModel: adapter.feeRateModel,
      referralPayoutModel: adapter.referralPayoutModel,
      offerModel: adapter.offerModel,
      walletAdjustmentModel: adapter.walletAdjustmentModel,
    }).toEqual({
      conversionModel: stubs[Conversion.name],
      userModel: stubs[User.name],
      feeRateModel: stubs[FeeRate.name],
      referralPayoutModel: stubs[ReferralPayout.name],
      offerModel: stubs[Offer.name],
      walletAdjustmentModel: stubs[WalletAdjustment.name],
    });
    expect((adapter as unknown as DailyPointsPort).clawbackWired()).toBe(true);
  });

  it('boots without a wallet lines model, which it then leaves undefined, and answers that the clawback is not wired', async () => {
    const providers = [
      Conversion.name,
      User.name,
      FeeRate.name,
      ReferralPayout.name,
      Offer.name,
    ].map((name) => ({
      provide: getModelToken(name),
      useValue: { token: name },
    }));
    const moduleRef = await Test.createTestingModule({
      providers: [DAILY_POINTS_PORT_PROVIDER, ...providers],
    }).compile();

    const adapter = moduleRef.get(DailyPointsPort);

    expect(
      (adapter as unknown as Record<string, unknown>).walletAdjustmentModel,
    ).toBeUndefined();
    expect(adapter.clawbackWired()).toBe(false);
  });
});
