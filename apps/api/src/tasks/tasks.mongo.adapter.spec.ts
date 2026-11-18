import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';
import * as referralBonusHook from 'src/point/referral-bonus-hook';
import { Quest } from 'src/point/schemas/quest.schema';
import { ReferralPayout } from 'src/point/schemas/referral-payout.schema';
import { QuestConversionTransition } from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import { User } from 'src/user/schemas/user.schema';
import * as offerIdentity from 'src/withdraw/conversion-offer-identity.util';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import * as purchaseWriter from './legacy-purchase-writer';
import { MongoTasksAdapter, TASKS_PORT_PROVIDER } from './tasks.mongo.adapter';
import { TasksPort } from './tasks.port';

// Each helper keeps its real body unless a test answers for it, so these
// tests watch what the adapter hands over without editing the helpers.
jest.mock('./legacy-purchase-writer', () => {
  const actual = jest.requireActual<typeof import('./legacy-purchase-writer')>(
    './legacy-purchase-writer',
  );
  return {
    ...actual,
    awardReconciledPurchaseConversion: jest.fn(
      actual.awardReconciledPurchaseConversion,
    ),
  };
});
jest.mock('src/point/referral-bonus-hook', () => {
  const actual = jest.requireActual<
    typeof import('src/point/referral-bonus-hook')
  >('src/point/referral-bonus-hook');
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
 * #6401 Part 10b, the Plan's first contract item: the adapter hands its own
 * models to the three helpers that live in locked or shared files (the
 * purchase writer, the referral bonus hook and the offer cap index), in the
 * slots the service filled before the move, and the caller's collaborators
 * pass through untouched. Every model is a distinct stand-in, so a model in
 * the wrong slot, or a crossed `@InjectModel` token, fails by name.
 */
const models = {
  conversion: { stands_for: 'conversions' },
  transition: { stands_for: 'quest_conversion_transitions' },
  offer: { stands_for: 'offers' },
  quest: { stands_for: 'quests' },
  user: { stands_for: 'users' },
  feeRate: { stands_for: 'feerates' },
  referralPayout: { stands_for: 'referralpayouts' },
};

const adapterOver = (quest: unknown = models.quest) =>
  new MongoTasksAdapter(
    models.conversion as never,
    models.transition as never,
    models.offer as never,
    quest as never,
    models.user as never,
    models.feeRate as never,
    models.referralPayout as never,
  );

describe('MongoTasksAdapter and the helpers it does not own (#6401 Part 10b)', () => {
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

  // The Plan's fence item: the completion holds only when exactly one
  // manifest matched. MongoDB's updateOne never answers two, so a stand-in
  // collection does.
  it.each([
    [1, 'completed'],
    [0, 'fence_lost'],
    [2, 'fence_lost'],
  ])(
    'answers the manifest fence from the rows it matched: %p matched is %p',
    async (matchedCount, outcome) => {
      const updateOne = jest.fn().mockResolvedValue({ matchedCount });
      const collection = jest.fn().mockReturnValue({ updateOne });
      const fence = {
        manifest_key: 'k',
        manifest_hash: 'h',
        quest_config_checksum: 'c',
      };
      const at = new Date('2026-12-15T05:00:00.000Z');

      await expect(
        adapterOver({ db: { collection } }).completeSpecialPointManifest(
          fence,
          at,
        ),
      ).resolves.toBe(outcome);

      expect(collection).toHaveBeenCalledWith('legacyrewardmanifests');
      expect(updateOne).toHaveBeenCalledWith(
        {
          manifest_key: 'k',
          manifest_hash: 'h',
          quest_config_checksum: 'c',
          status: { $in: ['ready', 'completed'] },
        },
        { $set: { status: 'completed', completed_at: at } },
      );
    },
  );

  it('is built by Nest with each model under its own token', async () => {
    const stubs: Record<string, { token: string }> = {};
    const providers = [
      Conversion.name,
      QuestConversionTransition.name,
      Offer.name,
      Quest.name,
      User.name,
      FeeRate.name,
      ReferralPayout.name,
    ].map((name) => {
      stubs[name] = { token: name };
      return { provide: getModelToken(name), useValue: stubs[name] };
    });
    const moduleRef = await Test.createTestingModule({
      providers: [TASKS_PORT_PROVIDER, ...providers],
    }).compile();

    const adapter = moduleRef.get(TasksPort) as unknown as Record<
      string,
      unknown
    >;

    expect(adapter).toBeInstanceOf(MongoTasksAdapter);
    expect({
      conversionModel: adapter.conversionModel,
      questConversionTransitionModel: adapter.questConversionTransitionModel,
      offerModel: adapter.offerModel,
      questModel: adapter.questModel,
      userModel: adapter.userModel,
      feeRateModel: adapter.feeRateModel,
      referralPayoutModel: adapter.referralPayoutModel,
    }).toEqual({
      conversionModel: stubs[Conversion.name],
      questConversionTransitionModel: stubs[QuestConversionTransition.name],
      offerModel: stubs[Offer.name],
      questModel: stubs[Quest.name],
      userModel: stubs[User.name],
      feeRateModel: stubs[FeeRate.name],
      referralPayoutModel: stubs[ReferralPayout.name],
    });
  });
});
