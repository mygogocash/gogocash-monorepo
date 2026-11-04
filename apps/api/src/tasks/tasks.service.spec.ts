import { ForbiddenException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { TasksService } from './tasks.service';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { Point } from 'src/point/schemas/point.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { ReferralPayout } from 'src/point/schemas/referral-payout.schema';
import { InvolveService } from 'src/involve/involve.service';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { NotificationService } from 'src/notification/notification.service';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { PointService } from 'src/point/point.service';
import { QuestConversionTransition } from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import { QuestTaskTransactionService } from 'src/quest-task-engine/quest-task-transaction.service';
import {
  legacyQuestPayoutConfigChecksum,
  legacyRewardManifestHash,
  legacyRewardManifestKey,
} from './legacy-reward-manifest';
import { legacySpecialPointKey } from './legacy-reward-identity';
import { User } from 'src/user/schemas/user.schema';

jest.mock('src/utils/helper', () => ({
  rateCurrencyUSD: jest.fn().mockResolvedValue({ THB: 35 }),
}));

/**
 * The `pointModel` is used as a constructor (`new this.pointModel(data)`),
 * so it must be a jest.fn that captures construction args and returns an
 * object exposing `.save()`. We track every constructed document so tests can
 * assert on the exact persisted payload (money/idempotency-sensitive).
 */
function makePointModelMock() {
  const constructed: Array<{ data: Record<string, unknown>; save: jest.Mock }> =
    [];
  const PointModel = jest
    .fn()
    .mockImplementation((data: Record<string, unknown>) => {
      const doc = { ...data, save: jest.fn().mockResolvedValue(undefined) };
      constructed.push({ data, save: doc.save });
      return doc;
    });
  return { PointModel, constructed };
}

interface Mocks {
  conversionModel: {
    updateMany: jest.Mock;
    findOneAndUpdate: jest.Mock;
    find: jest.Mock;
    updateOne: jest.Mock;
    findOne: jest.Mock;
  };
  questModel: {
    findOne: jest.Mock;
    findOneAndUpdate: jest.Mock;
    db: { collection: jest.Mock };
  };
  manifestCollection: { findOne: jest.Mock; updateOne: jest.Mock };
  offerModel: { find: jest.Mock };
  pointModel: jest.Mock;
  involveService: { getConversionAll: jest.Mock };
  conversionIngestService: {
    upsertConversion: jest.Mock;
    upsertFromAuthoritativePull: jest.Mock;
  };
  pointService: {
    getSpacialPointNextRound: jest.Mock;
    addPointsToUser: jest.Mock;
    hasOtherPurchaseCredit: jest.Mock;
  };
  notifications: { dispatch: jest.Mock };
  questConversionTransitionModel: { find: jest.Mock };
  questTaskTransactions: { durableJournalRequired: jest.Mock };
  constructedPoints: Array<{ data: Record<string, unknown>; save: jest.Mock }>;
}

function expectClosedUnrewardedDueQuestQuery(query: unknown) {
  expect(query).toMatchObject({
    status: 'close',
    legacy_payout_reconciliation_status: 'ready',
    legacy_special_point_completed_at: { $exists: false },
    $and: [
      {
        $or: [
          { reward_model: { $exists: false } },
          { reward_model: 'legacy_v1' },
        ],
      },
      {
        $or: [
          { reward_distribution_mode: { $exists: false } },
          { reward_distribution_mode: 'campaign_end' },
          {
            reward_distribution_mode: 'after_days',
            reward_distribution_scheduled_at: { $lte: expect.any(Date) },
          },
        ],
      },
    ],
  });
}

function reconciledSpecialQuest(questId: Types.ObjectId) {
  const quest = {
    _id: questId,
    start_date: '2026-05-01',
    end_date: '2026-05-31',
    reward_model: 'legacy_v1',
    rewards: [],
    facebook_page: '',
    facebook_post: '',
    line: '',
    legacy_payout_reconciliation_status: 'ready',
    legacy_payout_reconciliation_version: 1,
    legacy_payout_config_checksum: '',
  };
  quest.legacy_payout_config_checksum = legacyQuestPayoutConfigChecksum(quest);
  return quest;
}

async function buildService(): Promise<{
  service: TasksService;
  mocks: Mocks;
}> {
  const conversionModel = {
    updateMany: jest
      .fn()
      .mockResolvedValue({ matchedCount: 0, modifiedCount: 0 }),
    findOneAndUpdate: jest.fn().mockResolvedValue({}),
    find: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
    findOne: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue(null),
    }),
    updateOne: jest
      .fn()
      .mockResolvedValue({ modifiedCount: 1, matchedCount: 1 }),
  };
  const offerModel = {
    // Partner shops' live Max cap for the inviter bonus (#2847); none capped.
    find: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
  };
  const manifestCollection = {
    findOne: jest.fn().mockResolvedValue(null),
    updateOne: jest
      .fn()
      .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
  };
  const questModel = {
    findOne: jest.fn().mockResolvedValue(null),
    findOneAndUpdate: jest.fn().mockResolvedValue({}),
    db: { collection: jest.fn().mockReturnValue(manifestCollection) },
  };
  const { PointModel, constructed } = makePointModelMock();
  const involveService = { getConversionAll: jest.fn() };
  const conversionIngestService = {
    // Truthy = the lifecycle journaled the row. upsertConversion returns null
    // on its NON-THROWING failures (quarantined / duplicate / stale), which the
    // receipt must report as not_upserted rather than counting as success.
    upsertConversion: jest.fn().mockResolvedValue({ conversion_id: 1 }),
    upsertFromAuthoritativePull: jest
      .fn()
      .mockResolvedValue({ conversion_id: 1 }),
  };
  const pointService = {
    getSpacialPointNextRound: jest.fn(),
    addPointsToUser: jest.fn().mockResolvedValue({}),
    // #3100: the writer asks the ledger before it pays; nothing here is already credited.
    hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
  };
  const notifications = {
    dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
  };
  const analytics = {
    capture: jest.fn().mockResolvedValue(undefined),
  };
  // The receipt requires the LATEST transition to be a non-quarantined approved
  // one, matching what the backfill migration independently demands.
  const questConversionTransitionModel = {
    find: jest.fn().mockReturnValue({
      lean: jest
        .fn()
        .mockResolvedValue([{ transition_version: 1, to_status: 'approved' }]),
    }),
  };
  // The sweep refuses to run unless the durable journal is active.
  const questTaskTransactions = {
    durableJournalRequired: jest.fn().mockResolvedValue(true),
  };

  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      TasksService,
      { provide: getModelToken(Conversion.name), useValue: conversionModel },
      { provide: getModelToken(Offer.name), useValue: offerModel },
      { provide: getModelToken(Quest.name), useValue: questModel },
      { provide: getModelToken(Point.name), useValue: PointModel },
      {
        provide: getModelToken(User.name),
        useValue: {
          findById: jest
            .fn()
            .mockReturnValue({ lean: jest.fn().mockResolvedValue(null) }),
        },
      },
      {
        provide: getModelToken(FeeRate.name),
        useValue: {
          findOne: jest
            .fn()
            .mockReturnValue({ lean: jest.fn().mockResolvedValue(null) }),
        },
      },
      {
        provide: getModelToken(ReferralPayout.name),
        useValue: { updateOne: jest.fn().mockResolvedValue({}) },
      },
      { provide: InvolveService, useValue: involveService },
      { provide: ConversionIngestService, useValue: conversionIngestService },
      { provide: PointService, useValue: pointService },
      { provide: NotificationService, useValue: notifications },
      { provide: AnalyticsService, useValue: analytics },
      {
        provide: getModelToken(QuestConversionTransition.name),
        useValue: questConversionTransitionModel,
      },
      {
        provide: QuestTaskTransactionService,
        useValue: questTaskTransactions,
      },
    ],
  }).compile();

  const service = moduleRef.get<TasksService>(TasksService);
  return {
    service,
    mocks: {
      conversionModel,
      questModel,
      manifestCollection,
      pointModel: PointModel,
      involveService,
      conversionIngestService,
      pointService,
      notifications,
      questConversionTransitionModel,
      questTaskTransactions,
      constructedPoints: constructed,
      offerModel,
    },
  };
}

describe('TasksService', () => {
  // Console is noisy in the SUT; silence it so test output stays readable.
  let logSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
    jest.clearAllMocks();
  });

  it('should be defined', async () => {
    const { service } = await buildService();
    expect(service).toBeDefined();
  });

  describe('changeConversionPaid', () => {
    it('routes every paid -> approved transition through the authoritative lifecycle', async () => {
      const { service, mocks } = await buildService();
      const conversions = [
        {
          _id: 'mongo-row-11',
          __v: 0,
          createdAt: new Date('2026-07-01T00:00:00.000Z'),
          updatedAt: new Date('2026-07-17T00:00:00.000Z'),
          conversion_id: 11,
          conversion_status: 'paid',
        },
        { conversion_id: 12, conversion_status: 'paid' },
      ];
      mocks.conversionModel.find.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue(conversions),
      });
      // Each row is re-read immediately before its write.
      for (const conversion of conversions) {
        mocks.conversionModel.findOne.mockReturnValueOnce({
          lean: jest.fn().mockResolvedValue(conversion),
        });
      }

      await expect(service.changeConversionPaid()).resolves.toEqual({
        acknowledged: true,
        scanned: 2,
        matchedCount: 2,
        modifiedCount: 2,
        not_upserted: [],
        skipped_changed_underfoot: [],
      });
    });

    /**
     * `upsertConversion` fails NON-THROWINGLY — quarantined, duplicate and
     * stale outcomes all return null. Counting attempts would report those rows
     * as swept, and the backfill migration would then canonicalise them and
     * strand their quest transition permanently. The receipt must name them.
     */
    it('given a row the lifecycle did not journal > then it is reported, not counted as modified', async () => {
      const { service, mocks } = await buildService();
      const conversions = [
        { _id: 'ok-row', conversion_id: 11, conversion_status: 'paid' },
        {
          _id: 'quarantined-row',
          conversion_id: 12,
          conversion_status: 'Paid',
        },
      ];
      mocks.conversionModel.find.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue(conversions),
      });
      for (const conversion of conversions) {
        mocks.conversionModel.findOne.mockReturnValueOnce({
          lean: jest.fn().mockResolvedValue(conversion),
        });
      }
      // upsertConversion returns a TRUTHY payload even when the outcome was
      // quarantined/duplicate/stale, so the receipt is derived from the JOURNAL:
      // the second row has no approved transition.
      mocks.questConversionTransitionModel.find
        .mockReturnValueOnce({
          lean: jest
            .fn()
            .mockResolvedValue([
              { transition_version: 1, to_status: 'approved' },
            ]),
        })
        .mockReturnValueOnce({ lean: jest.fn().mockResolvedValue([]) });

      await expect(service.changeConversionPaid()).resolves.toEqual({
        acknowledged: true,
        scanned: 2,
        matchedCount: 2,
        modifiedCount: 1,
        not_upserted: ['quarantined-row'],
        skipped_changed_underfoot: [],
      });

      // Same scope as the backfill migration: every stored spelling of approved
      // EXCEPT the canonical one. Matching only lowercase 'paid' would report
      // success while leaving 'Paid' / '  PAID  ' rows behind for the contract
      // phase to drop; omitting the $ne would re-ingest every already-canonical
      // row through the authoritative lifecycle.
      const filter = mocks.conversionModel.find.mock.calls[0][0] as {
        conversion_status: { $in: RegExp[]; $ne: string };
      };
      expect(filter.conversion_status.$ne).toBe('approved');
      for (const swept of ['paid', 'Paid', 'PAID', '  PAID  ']) {
        expect(filter.conversion_status.$in.some((p) => p.test(swept))).toBe(
          true,
        );
      }
      for (const untouched of ['pending', 'rejected', 'quarantined']) {
        expect(
          filter.conversion_status.$in.some((p) => p.test(untouched)),
        ).toBe(false);
      }
      expect(
        mocks.conversionIngestService.upsertConversion,
      ).toHaveBeenCalledTimes(2);
      expect(
        mocks.conversionIngestService.upsertConversion,
      ).toHaveBeenNthCalledWith(
        1,
        { conversion_id: 11, conversion_status: 'approved' },
        { adapter: 'admin', authoritative: true },
      );
      expect(mocks.conversionModel.updateMany).not.toHaveBeenCalled();
    });

    /**
     * With the task-v2 fence absent and the flag off, ConversionLifecycleService
     * takes its LEGACY branch and rewrites the row to `approved` without writing
     * a transition. The row then leaves both this sweep's filter and the
     * backfill's non-canonical filter, so residual reads zero while the quest
     * lifecycle event is lost silently and permanently.
     */
    it('given the durable journal is not active > then it refuses to sweep', async () => {
      const { service, mocks } = await buildService();
      mocks.questTaskTransactions.durableJournalRequired.mockResolvedValue(
        false,
      );

      await expect(service.changeConversionPaid()).rejects.toThrow(
        /durable journal is not active/i,
      );
      expect(mocks.conversionModel.find).not.toHaveBeenCalled();
      expect(
        mocks.conversionIngestService.upsertConversion,
      ).not.toHaveBeenCalled();
    });

    /*
     * #3484 S1 review L7. The fold to `approved` erases the only record that the
     * partner said paid, so an Involve or no-source row keeps the word `paid`.
     * The word is written before the fold, while the row still reads `paid`.
     * AccessTrade never counts as paid, so its row gets no word.
     */
    it('given a legacy paid Involve or no-source row > then it keeps the paid word, written before the fold', async () => {
      const { service, mocks } = await buildService();
      const conversions = [
        {
          _id: 'involve-paid',
          conversion_id: 51,
          source: 'involve',
          conversion_status: 'paid',
        },
        { _id: 'no-source-paid', conversion_id: 52, conversion_status: 'paid' },
      ];
      mocks.conversionModel.find.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue(conversions),
      });
      mocks.conversionModel.findOne
        .mockReturnValueOnce({
          lean: jest.fn().mockResolvedValue(conversions[0]),
        })
        .mockReturnValueOnce({
          lean: jest.fn().mockResolvedValue(conversions[1]),
        });

      await service.changeConversionPaid();

      expect(mocks.conversionModel.updateOne).toHaveBeenCalledWith(
        { _id: 'involve-paid', conversion_status: 'paid' },
        { $set: { partner_status: 'paid' } },
      );
      expect(mocks.conversionModel.updateOne).toHaveBeenCalledWith(
        { _id: 'no-source-paid', conversion_status: 'paid' },
        { $set: { partner_status: 'paid' } },
      );
      expect(
        mocks.conversionModel.updateOne.mock.invocationCallOrder[0],
      ).toBeLessThan(
        mocks.conversionIngestService.upsertConversion.mock
          .invocationCallOrder[0],
      );
    });

    it('given a legacy paid AccessTrade row > then no paid word is written, because AccessTrade never counts as paid', async () => {
      const { service, mocks } = await buildService();
      const conversions = [
        {
          _id: 'accesstrade-paid',
          conversion_id: 53,
          source: 'accesstrade',
          conversion_status: 'paid',
        },
      ];
      mocks.conversionModel.find.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue(conversions),
      });
      mocks.conversionModel.findOne.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue(conversions[0]),
      });

      await service.changeConversionPaid();

      expect(mocks.conversionModel.updateOne).not.toHaveBeenCalledWith(
        expect.anything(),
        { $set: { partner_status: 'paid' } },
      );
    });

    /**
     * A postback can reverse a row to `rejected` mid-sweep. Replaying the
     * snapshot payload with `authoritative: true` would force it back to
     * `approved` and make deliberately reversed cashback withdrawable again, so
     * each row is re-read and skipped when it is no longer non-canonical.
     */
    it('given a row reversed mid-sweep > then it is skipped, not forced back to approved', async () => {
      const { service, mocks } = await buildService();
      const conversions = [
        { _id: 'stable', conversion_id: 21, conversion_status: 'paid' },
        { _id: 'reversed', conversion_id: 22, conversion_status: 'paid' },
      ];
      mocks.conversionModel.find.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue(conversions),
      });
      mocks.conversionModel.findOne
        .mockReturnValueOnce({
          lean: jest.fn().mockResolvedValue(conversions[0]),
        })
        // Re-read finds nothing: the row is no longer non-canonical approved.
        .mockReturnValueOnce({ lean: jest.fn().mockResolvedValue(null) });

      const result = await service.changeConversionPaid();

      expect(result.modifiedCount).toBe(1);
      expect(result.skipped_changed_underfoot).toEqual(['reversed']);
      expect(
        mocks.conversionIngestService.upsertConversion,
      ).toHaveBeenCalledTimes(1);
    });

    /**
     * The receipt must agree with what the backfill will accept. The migration
     * requires the LATEST transition to be approved, so a bare existence check
     * here would report success for a row whose old approved transition was
     * followed by a reversal — and the migration would then reject that same
     * row, leaving the operator with a receipt that claims a success the
     * backfill disagrees with.
     */
    it('given an approved transition superseded by a reversal > then it is not reported as modified', async () => {
      const { service, mocks } = await buildService();
      const conversions = [
        { _id: 'stale', conversion_id: 41, conversion_status: 'paid' },
      ];
      mocks.conversionModel.find.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue(conversions),
      });
      mocks.conversionModel.findOne.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue(conversions[0]),
      });
      mocks.questConversionTransitionModel.find.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue([
          { transition_version: 1, to_status: 'approved' },
          { transition_version: 2, to_status: 'rejected' },
        ]),
      });

      const result = await service.changeConversionPaid();

      expect(result.modifiedCount).toBe(0);
      expect(result.not_upserted).toEqual(['stale']);
    });

    /**
     * canonicalConversionAddress throws when a row has neither
     * provider_conversion_id nor conversion_id. Letting that escape would abort
     * the whole sweep with no receipt, so every later candidate stays unswept
     * and the backfill can never proceed.
     */
    it('given an identity-less row > then it is reported and the sweep continues', async () => {
      const { service, mocks } = await buildService();
      const conversions = [
        { _id: 'nameless', conversion_status: 'paid' },
        { _id: 'fine', conversion_id: 31, conversion_status: 'paid' },
      ];
      mocks.conversionModel.find.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue(conversions),
      });
      for (const conversion of conversions) {
        mocks.conversionModel.findOne.mockReturnValueOnce({
          lean: jest.fn().mockResolvedValue(conversion),
        });
      }

      const result = await service.changeConversionPaid();

      expect(result.not_upserted).toEqual(['nameless']);
      expect(result.modifiedCount).toBe(1);
      // The later candidate was still processed — the sweep did not abort.
      expect(
        mocks.conversionIngestService.upsertConversion,
      ).toHaveBeenCalledTimes(2);
    });

    it('does not directly mutate source rows when there are no paid conversions', async () => {
      const { service, mocks } = await buildService();

      await expect(service.changeConversionPaid()).resolves.toMatchObject({
        matchedCount: 0,
        modifiedCount: 0,
      });

      expect(
        mocks.conversionIngestService.upsertConversion,
      ).not.toHaveBeenCalled();
      expect(mocks.conversionModel.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('awardApprovedConversionPoints', () => {
    it('uses the canonical provider account identity and marks only after the Point write', async () => {
      const { service, mocks } = await buildService();
      const userId = new Types.ObjectId();
      mocks.conversionModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([
          {
            _id: 'conversion-row',
            conversion_id: 701,
            provider_conversion_id: 'provider/701',
            source: 'involve',
            network_account: 'publisher-th',
            user_id: userId,
            currency: 'THB',
            sale_amount: 250.9,
            payout: 20,
            legacy_point_reconciliation_status: 'ready',
            legacy_point_reconciliation_version: 1,
            legacy_point_payout_key:
              'legacy:purchase:conversion:involve:publisher-th:provider%2F701',
            legacy_point_amount: 250,
          },
        ]),
      });

      await service.awardApprovedConversionPoints(
        new Date('2026-07-17T00:00:00.000Z'),
      );

      expect(mocks.pointService.addPointsToUser).toHaveBeenCalledWith(
        userId.toString(),
        250,
        701,
        undefined,
        'legacy:purchase:conversion:involve:publisher-th:provider%2F701',
      );
      expect(mocks.conversionModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: 'conversion-row',
          legacy_point_reconciliation_status: 'ready',
          legacy_point_payout_key:
            'legacy:purchase:conversion:involve:publisher-th:provider%2F701',
          legacy_point_amount: 250,
        }),
        {
          $set: expect.objectContaining({
            add_point: true,
            legacy_point_reconciliation_status: 'completed',
          }),
        },
      );
    });

    // The #4731 review F3: GET /tasks/update-points/:id runs this pass. A
    // purchase stamped `ready` with the balance-only mark is read whole and
    // credited to the balance only, never as `purchase`.
    it('given a ready purchase with the balance-only mark > then the scan reads the whole row and credits purchase_balance_only', async () => {
      const { service, mocks } = await buildService();
      const userId = new Types.ObjectId();
      mocks.conversionModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([
          {
            _id: 'conversion-row',
            conversion_id: 701,
            provider_conversion_id: 'provider/701',
            source: 'involve',
            network_account: 'publisher-th',
            user_id: userId,
            currency: 'THB',
            sale_amount: 250.9,
            payout: 20,
            legacy_point_reconciliation_status: 'ready',
            legacy_point_reconciliation_version: 1,
            legacy_point_payout_key:
              'legacy:purchase:conversion:involve:publisher-th:provider%2F701',
            legacy_point_amount: 250,
            legacy_point_balance_only: true,
          },
        ]),
      });

      await service.awardApprovedConversionPoints(
        new Date('2026-07-17T00:00:00.000Z'),
      );

      expect(mocks.conversionModel.find.mock.calls[0]).toHaveLength(1);
      expect(mocks.pointService.addPointsToUser).toHaveBeenCalledWith(
        userId.toString(),
        250,
        701,
        'purchase_balance_only',
        'legacy:purchase:conversion:involve:publisher-th:provider%2F701',
      );
    });

    // #2847: the inviter's share is taken from the friend's capped cashback,
    // so the pass reads the partner shops' live Max cap — once per batch.
    it('reads the partner shops in one offers query for the whole batch', async () => {
      const { service, mocks } = await buildService();
      const row = (id: string, offerId: number) => ({
        _id: id,
        conversion_id: 701,
        provider_conversion_id: 'provider/701',
        source: 'involve',
        network_account: 'publisher-th',
        offer_id: offerId,
        user_id: new Types.ObjectId(),
        currency: 'THB',
        sale_amount: 250,
        payout: 20,
        legacy_point_reconciliation_status: 'ready',
        legacy_point_reconciliation_version: 1,
        legacy_point_payout_key:
          'legacy:purchase:conversion:involve:publisher-th:provider%2F701',
        legacy_point_amount: 250,
      });
      mocks.conversionModel.find.mockReturnValue({
        lean: jest
          .fn()
          .mockResolvedValue([row('a', 11), row('b', 11), row('c', 12)]),
      });

      await service.awardApprovedConversionPoints(
        new Date('2026-07-17T00:00:00.000Z'),
      );

      expect(mocks.offerModel.find).toHaveBeenCalledTimes(1);
      expect(mocks.offerModel.find.mock.calls[0][0]).toEqual({
        offer_id: { $in: [11, 12] },
      });
    });

    it('does not mark add_point after a failed ledger write', async () => {
      const { service, mocks } = await buildService();
      mocks.conversionModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([
          {
            _id: 'conversion-row',
            conversion_id: 701,
            source: 'involve',
            aff_sub1: `user_id:${new Types.ObjectId()}`,
            currency: 'THB',
            sale_amount: 250,
            payout: 20,
            legacy_point_reconciliation_status: 'ready',
            legacy_point_reconciliation_version: 1,
            legacy_point_payout_key:
              'legacy:purchase:conversion:involve:default:701',
            legacy_point_amount: 250,
          },
        ]),
      });
      mocks.pointService.addPointsToUser.mockRejectedValue(
        new Error('ledger unavailable'),
      );

      await expect(service.awardApprovedConversionPoints()).rejects.toThrow(
        'ledger unavailable',
      );
      expect(mocks.conversionModel.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('updateStatusConversionIsPending', () => {
    // #5211: the partner re-read switch is read on every call, so each test
    // starts with it unset and puts back what it found.
    const SWITCH_BEFORE = process.env.INVOLVE_RECONCILIATION_ENABLED;
    beforeEach(() => {
      delete process.env.INVOLVE_RECONCILIATION_ENABLED;
    });
    afterEach(() => {
      if (SWITCH_BEFORE === undefined)
        delete process.env.INVOLVE_RECONCILIATION_ENABLED;
      else process.env.INVOLVE_RECONCILIATION_ENABLED = SWITCH_BEFORE;
    });

    // The job filters upstream by approved status and the customer ledger is
    // financial data — it must request the 'approved' filter, not anything else.
    it('updateStatusConversionIsPending > given approved conversions upstream > then it requests them with the approved filter', async () => {
      const { service, mocks } = await buildService();
      mocks.involveService.getConversionAll.mockResolvedValueOnce({
        data: { data: [{ conversion_id: 1 }], nextPage: false },
      });

      await service.updateStatusConversionIsPending();

      expect(mocks.involveService.getConversionAll).toHaveBeenCalledTimes(1);
      const [page, filter] =
        mocks.involveService.getConversionAll.mock.calls[0];
      expect(page).toEqual({ page: 1, limit: 100 });
      expect(filter).toEqual({ conversion_status: 'approved' });
    });

    it('routes every authoritative pull through the conversion lifecycle', async () => {
      const { service, mocks } = await buildService();
      const conversions = [
        { conversion_id: 101, payout: 50 },
        { conversion_id: 102, payout: 75 },
      ];
      mocks.involveService.getConversionAll.mockResolvedValueOnce({
        data: { data: conversions, nextPage: false },
      });

      await service.updateStatusConversionIsPending();

      expect(
        mocks.conversionIngestService.upsertFromAuthoritativePull,
      ).toHaveBeenCalledTimes(2);
      expect(
        mocks.conversionIngestService.upsertFromAuthoritativePull,
      ).toHaveBeenNthCalledWith(1, conversions[0], 'involve');
      expect(
        mocks.conversionIngestService.upsertFromAuthoritativePull,
      ).toHaveBeenNthCalledWith(2, conversions[1], 'involve');
      expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('updateStatusConversionIsPending > given upstream conversions > then it does not print raw conversion payloads', async () => {
      const { service, mocks } = await buildService();
      const conversions = [
        {
          conversion_id: 101,
          payout: 50,
          aff_sub1: 'user_id:507f1f77bcf86cd799439011',
        },
      ];
      mocks.involveService.getConversionAll.mockResolvedValueOnce({
        data: { data: conversions, nextPage: false },
      });

      await service.updateStatusConversionIsPending();

      expect(logSpy).not.toHaveBeenCalledWith('batch', conversions);
    });

    // Pagination must follow `nextPage` until it is falsy and aggregate every
    // page — a dropped page would silently lose payouts.
    it('updateStatusConversionIsPending > given multiple pages > then it follows nextPage until exhausted and upserts all', async () => {
      const { service, mocks } = await buildService();
      mocks.involveService.getConversionAll
        .mockResolvedValueOnce({
          data: { data: [{ conversion_id: 1 }], nextPage: true },
        })
        .mockResolvedValueOnce({
          data: { data: [{ conversion_id: 2 }], nextPage: true },
        })
        .mockResolvedValueOnce({
          data: { data: [{ conversion_id: 3 }], nextPage: false },
        });

      await service.updateStatusConversionIsPending();

      expect(mocks.involveService.getConversionAll).toHaveBeenCalledTimes(3);
      // Page numbers increment 1,2,3 across the loop.
      expect(
        mocks.involveService.getConversionAll.mock.calls.map((c) => c[0].page),
      ).toEqual([1, 2, 3]);
      expect(
        mocks.conversionIngestService.upsertFromAuthoritativePull,
      ).toHaveBeenCalledTimes(3);
      expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    // Empty result is the no-op guard: it must early-return before any write
    // so a quiet day never mutates the ledger.
    it('updateStatusConversionIsPending > given no conversions upstream > then it writes nothing', async () => {
      const { service, mocks } = await buildService();
      mocks.involveService.getConversionAll.mockResolvedValueOnce({
        data: { data: [], nextPage: false },
      });

      await service.updateStatusConversionIsPending();

      expect(
        mocks.conversionIngestService.upsertFromAuthoritativePull,
      ).not.toHaveBeenCalled();
      expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    // Error path: upstream failure must propagate (caught, logged, rethrown)
    // so the scheduler/caller sees the failure rather than a false success.
    it('updateStatusConversionIsPending > given the upstream service throws > then the error is rethrown', async () => {
      const { service, mocks } = await buildService();
      mocks.involveService.getConversionAll.mockRejectedValueOnce(
        new Error('involve down'),
      );

      await expect(service.updateStatusConversionIsPending()).rejects.toThrow(
        'involve down',
      );
      expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('updateStatusConversionIsPending > given pending Involve conversions in Mongo > then queries by pipe-separated filters[conversion_id]', async () => {
      const { service, mocks } = await buildService();
      mocks.conversionModel.find.mockReturnValueOnce({
        lean: jest
          .fn()
          .mockResolvedValue([
            { conversion_id: 899191 },
            { conversion_id: 7008168 },
          ]),
      });
      mocks.involveService.getConversionAll.mockResolvedValueOnce({
        data: {
          data: [{ conversion_id: 899191, conversion_status: 'approved' }],
          nextPage: false,
        },
      });

      await service.updateStatusConversionIsPending();

      expect(mocks.involveService.getConversionAll).toHaveBeenCalledWith(
        { page: 1, limit: 100 },
        {
          conversion_id: '899191|7008168',
          conversion_status: 'approved|rejected',
        },
      );
      expect(
        mocks.conversionIngestService.upsertFromAuthoritativePull,
      ).toHaveBeenCalledWith(
        { conversion_id: 899191, conversion_status: 'approved' },
        'involve',
      );
    });

    // #5211 (founder, 4 Nov 2026: "Yes, gate it"): one switch stops every
    // partner re-read, this break-glass too. Its guards (admin sign-in, Super
    // Admin, rate limit) and its key run first, in the controller; then this
    // refuses before anything is read or written.
    it('updateStatusConversionIsPending > given INVOLVE_RECONCILIATION_ENABLED=false > then it answers 403 in the month Apply words and reads, asks and writes nothing (#5211)', async () => {
      const { service, mocks } = await buildService();
      process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
      // With the switch on and no Pending row stored, this would send every
      // approved conversion Involve holds through the ingest.
      mocks.involveService.getConversionAll.mockResolvedValue({
        data: {
          data: [{ conversion_id: 101 }, { conversion_id: 102 }],
          nextPage: false,
        },
      });

      let refusal: unknown = 'not refused';
      try {
        await service.updateStatusConversionIsPending();
      } catch (error) {
        refusal = error;
      }

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getResponse()).toEqual({
        statusCode: 403,
        message:
          'Involve reconciliation is switched off on this server (INVOLVE_RECONCILIATION_ENABLED=false).',
        error: 'Forbidden',
      });
      expect(mocks.conversionModel.find).not.toHaveBeenCalled();
      expect(mocks.involveService.getConversionAll).not.toHaveBeenCalled();
      expect(
        mocks.conversionIngestService.upsertFromAuthoritativePull,
      ).not.toHaveBeenCalled();
      // Refused outside the catch, so it is not logged as a failed update.
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it('updateStatusConversionIsPending > given the switch flips between calls > then each call reads it afresh (#5211)', async () => {
      const { service, mocks } = await buildService();
      mocks.involveService.getConversionAll.mockResolvedValue({
        data: { data: [], nextPage: false },
      });

      process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
      await expect(service.updateStatusConversionIsPending()).rejects.toThrow(
        new ForbiddenException(
          'Involve reconciliation is switched off on this server (INVOLVE_RECONCILIATION_ENABLED=false).',
        ),
      );
      expect(mocks.involveService.getConversionAll).not.toHaveBeenCalled();

      delete process.env.INVOLVE_RECONCILIATION_ENABLED;
      await service.updateStatusConversionIsPending();
      expect(mocks.conversionModel.find).toHaveBeenCalledTimes(1);
      expect(mocks.involveService.getConversionAll).toHaveBeenCalledTimes(1);
    });

    it.each(['true', '1', '0', '', 'False', 'FALSE', ' false'])(
      'updateStatusConversionIsPending > given INVOLVE_RECONCILIATION_ENABLED=%p > then it still re-reads, since only the exact word false stops it (#5211)',
      async (value) => {
        const { service, mocks } = await buildService();
        process.env.INVOLVE_RECONCILIATION_ENABLED = value;
        mocks.involveService.getConversionAll.mockResolvedValueOnce({
          data: { data: [{ conversion_id: 1 }], nextPage: false },
        });

        await service.updateStatusConversionIsPending();

        expect(mocks.involveService.getConversionAll).toHaveBeenCalledTimes(1);
        expect(
          mocks.conversionIngestService.upsertFromAuthoritativePull,
        ).toHaveBeenCalledTimes(1);
      },
    );
  });

  describe('getSpacialPointNextRound', () => {
    function setSpecialManifest(
      mocks: Mocks,
      questId: Types.ObjectId,
      recipients: Array<{
        user_id: string;
        amount: number;
        excluded?: boolean;
        exclusion_reason?: string;
      }>,
    ) {
      const quest = reconciledSpecialQuest(questId);
      const entries = recipients.map((recipient) => ({
        ...recipient,
        payout_key: legacySpecialPointKey(questId, recipient.user_id),
      }));
      const noRecipientReason =
        entries.length === 0
          ? 'Reviewed evidence found no recipients'
          : undefined;
      mocks.manifestCollection.findOne.mockResolvedValue({
        manifest_key: legacyRewardManifestKey(questId, 'special-next-round'),
        quest_id: questId.toString(),
        reward_type: 'special-next-round',
        reconciliation_version: 1,
        status: 'ready',
        recipients: entries,
        quest_config_checksum: quest.legacy_payout_config_checksum,
        ...(noRecipientReason
          ? { no_recipient_reason: noRecipientReason }
          : {}),
        manifest_hash: legacyRewardManifestHash(
          questId,
          'special-next-round',
          1,
          entries,
          noRecipientReason,
          quest.legacy_payout_config_checksum,
        ),
      });
    }
    // No eligible quest is a hard guard: the reward job must early-return and
    // never mint points when there is no closed/un-rewarded round.
    it('getSpacialPointNextRound > given no closed unrewarded quest > then it mints no points', async () => {
      const { service, mocks } = await buildService();
      mocks.questModel.findOne.mockResolvedValueOnce(null);

      await service.getSpacialPointNextRound();

      expect(
        mocks.pointService.getSpacialPointNextRound,
      ).not.toHaveBeenCalled();
      expect(mocks.pointModel).not.toHaveBeenCalled();
    });

    // The quest selection contract: only closed, not-yet-rewarded rounds whose
    // configured automatic distribution time is due are eligible.
    it('getSpacialPointNextRound > given a quest exists > then it selects a closed, not-yet-rewarded round', async () => {
      const { service, mocks } = await buildService();
      const questId = new Types.ObjectId();
      mocks.questModel.findOne.mockResolvedValueOnce(
        reconciledSpecialQuest(questId),
      );
      setSpecialManifest(mocks, questId, []);

      await service.getSpacialPointNextRound();

      expectClosedUnrewardedDueQuestQuery(
        mocks.questModel.findOne.mock.calls[0][0],
      );
    });

    it('getSpacialPointNextRound > given a reward list > then it atomically writes one durable recipient identity per user', async () => {
      const { service, mocks } = await buildService();
      const questId = new Types.ObjectId();
      const userA = new Types.ObjectId();
      const userB = new Types.ObjectId();
      mocks.questModel.findOne.mockResolvedValueOnce(
        reconciledSpecialQuest(questId),
      );
      setSpecialManifest(mocks, questId, [
        { user_id: userA.toString(), amount: 80 },
        { user_id: userB.toString(), amount: 110 },
      ]);

      await service.getSpacialPointNextRound();

      expect(mocks.pointService.addPointsToUser).toHaveBeenNthCalledWith(
        1,
        userA.toString(),
        80,
        0,
        'special_point_quest',
        `legacy:quest:${questId}:special-next-round:user:${userA}`,
      );
      expect(mocks.pointService.addPointsToUser).toHaveBeenNthCalledWith(
        2,
        userB.toString(),
        110,
        0,
        'special_point_quest',
        `legacy:quest:${questId}:special-next-round:user:${userB}`,
      );
      expect(mocks.questModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: questId,
          legacy_payout_reconciliation_status: 'ready',
          legacy_payout_reconciliation_version: 1,
          legacy_payout_config_checksum:
            reconciledSpecialQuest(questId).legacy_payout_config_checksum,
          legacy_special_point_completed_at: { $exists: false },
        },
        { $set: { legacy_special_point_completed_at: expect.any(Date) } },
        { returnDocument: 'after' },
      );
    });

    // Defensive default: a missing/zero special_point_next_round must persist
    // as 0 points, never undefined/NaN, so the ledger stays numerically valid.
    it('getSpacialPointNextRound > given an entry without a reward amount > then it defaults the points to 0', async () => {
      const { service, mocks } = await buildService();
      const questId = new Types.ObjectId();
      const userId = new Types.ObjectId();
      mocks.questModel.findOne.mockResolvedValueOnce(
        reconciledSpecialQuest(questId),
      );
      setSpecialManifest(mocks, questId, [
        { user_id: userId.toString(), amount: 0 },
      ]);

      await service.getSpacialPointNextRound();

      expect(mocks.pointService.addPointsToUser).toHaveBeenCalledWith(
        expect.any(String),
        0,
        0,
        'special_point_quest',
        expect.stringContaining('special-next-round'),
      );
    });

    it('getSpacialPointNextRound > given multiple entries > then each gets a distinct durable payout key', async () => {
      const { service, mocks } = await buildService();
      const questId = new Types.ObjectId();
      const users = [
        new Types.ObjectId(),
        new Types.ObjectId(),
        new Types.ObjectId(),
      ];
      mocks.questModel.findOne.mockResolvedValueOnce(
        reconciledSpecialQuest(questId),
      );
      setSpecialManifest(
        mocks,
        questId,
        users.map((user) => ({ user_id: user.toString(), amount: 30 })),
      );

      await service.getSpacialPointNextRound();

      const keys = mocks.pointService.addPointsToUser.mock.calls.map(
        (call) => call[4],
      );
      expect(new Set(keys).size).toBe(keys.length);
    });

    // Empty reward list (quest exists but nobody qualified) must mint nothing.
    it('getSpacialPointNextRound > given a quest but an empty reward list > then no points are saved', async () => {
      const { service, mocks } = await buildService();
      const questId = new Types.ObjectId();
      mocks.questModel.findOne.mockResolvedValueOnce(
        reconciledSpecialQuest(questId),
      );
      setSpecialManifest(mocks, questId, []);

      await service.getSpacialPointNextRound();

      expect(mocks.pointModel).not.toHaveBeenCalled();
      expect(mocks.pointService.addPointsToUser).not.toHaveBeenCalled();
      expect(mocks.questModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    });

    it('does not mark the quest complete when the immutable manifest hash fence is lost', async () => {
      const { service, mocks } = await buildService();
      const questId = new Types.ObjectId();
      const userId = new Types.ObjectId();
      mocks.questModel.findOne.mockResolvedValue(
        reconciledSpecialQuest(questId),
      );
      setSpecialManifest(mocks, questId, [
        { user_id: userId.toString(), amount: 80 },
      ]);
      mocks.manifestCollection.updateOne.mockResolvedValue({ matchedCount: 0 });

      await expect(service.getSpacialPointNextRound()).rejects.toThrow(
        /completion fence/i,
      );
      expect(mocks.questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('fails closed before any payout when the immutable recipient manifest was tampered with', async () => {
      const { service, mocks } = await buildService();
      const questId = new Types.ObjectId();
      const userId = new Types.ObjectId();
      const quest = reconciledSpecialQuest(questId);
      mocks.questModel.findOne.mockResolvedValue(quest);
      const originalRecipients = [
        {
          user_id: userId.toString(),
          amount: 80,
          payout_key: legacySpecialPointKey(questId, userId),
        },
      ];
      mocks.manifestCollection.findOne.mockResolvedValue({
        manifest_key: legacyRewardManifestKey(questId, 'special-next-round'),
        quest_id: questId.toString(),
        reward_type: 'special-next-round',
        reconciliation_version: 1,
        status: 'ready',
        recipients: [{ ...originalRecipients[0], amount: 8_000 }],
        quest_config_checksum: quest.legacy_payout_config_checksum,
        manifest_hash: legacyRewardManifestHash(
          questId,
          'special-next-round',
          1,
          originalRecipients,
          undefined,
          quest.legacy_payout_config_checksum,
        ),
      });

      await expect(service.getSpacialPointNextRound()).rejects.toThrow(
        /manifest hash mismatch/i,
      );
      expect(mocks.pointService.addPointsToUser).not.toHaveBeenCalled();
      expect(mocks.manifestCollection.updateOne).not.toHaveBeenCalled();
      expect(mocks.questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('excludes task_v2 and missing reconciliation state in the database query', async () => {
      const { service, mocks } = await buildService();
      await service.getSpacialPointNextRound();

      const query = mocks.questModel.findOne.mock.calls[0][0];
      expect(JSON.stringify(query)).toContain('legacy_v1');
      expect(JSON.stringify(query)).not.toContain('task_v2');
      expect(query.legacy_payout_reconciliation_status).toBe('ready');
    });

    it('does not mark the round complete if a recipient write fails and retries use the same key', async () => {
      const { service, mocks } = await buildService();
      const questId = new Types.ObjectId();
      const userId = new Types.ObjectId();
      mocks.questModel.findOne.mockResolvedValue(
        reconciledSpecialQuest(questId),
      );
      setSpecialManifest(mocks, questId, [
        { user_id: userId.toString(), amount: 80 },
      ]);
      mocks.pointService.addPointsToUser
        .mockRejectedValueOnce(new Error('crash after recipient claim'))
        .mockResolvedValueOnce({});

      await expect(service.getSpacialPointNextRound()).rejects.toThrow(
        'crash after recipient claim',
      );
      expect(mocks.questModel.findOneAndUpdate).not.toHaveBeenCalled();
      await expect(service.getSpacialPointNextRound()).resolves.toBeUndefined();

      expect(mocks.pointService.addPointsToUser.mock.calls[0][4]).toBe(
        mocks.pointService.addPointsToUser.mock.calls[1][4],
      );
      expect(mocks.questModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    });

    it('ignores a changed live leaderboard and retries only the frozen manifest recipients', async () => {
      const { service, mocks } = await buildService();
      const questId = new Types.ObjectId();
      const frozenUser = new Types.ObjectId();
      mocks.questModel.findOne.mockResolvedValue(
        reconciledSpecialQuest(questId),
      );
      setSpecialManifest(mocks, questId, [
        { user_id: frozenUser.toString(), amount: 80 },
      ]);
      mocks.pointService.getSpacialPointNextRound.mockResolvedValue([
        {
          user_id: new Types.ObjectId().toString(),
          special_point_next_round: 999,
        },
      ]);

      await service.getSpacialPointNextRound();

      expect(
        mocks.pointService.getSpacialPointNextRound,
      ).not.toHaveBeenCalled();
      expect(mocks.pointService.addPointsToUser).toHaveBeenCalledWith(
        frozenUser.toString(),
        80,
        0,
        'special_point_quest',
        legacySpecialPointKey(questId, frozenUser),
      );
    });
  });
});
