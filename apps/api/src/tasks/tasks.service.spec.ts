import { ConflictException, ForbiddenException, Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { TasksService } from './tasks.service';
import { TASKS_PORT_PROVIDER } from './tasks.mongo.adapter';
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
import { MEMBER_CREDIT_STATE_PROJECTION } from 'src/admin/wallets/frozen-wallet-refusal';
import { captureEveryLog } from 'src/test-support/capture-every-log';
import { Lease } from 'src/data-access/lease.port';
import { DailyPointsLeaseLostError } from 'src/point/daily-points-run-fence';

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
  userModel: { findById: jest.Mock };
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
  // #6401 Part 10b: the stand-in for a hydrated quest document carries
  // toObject(), as the adapter reads it; not enumerable, so the row compares
  // as before.
  Object.defineProperty(quest, 'toObject', {
    value: () => ({ ...quest }),
    enumerable: false,
  });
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
  // #5602: the purchase writer reads the member's account state here. No row
  // (null) is an account the hold does not know, so it is paid as before.
  const userModel = {
    findById: jest
      .fn()
      .mockReturnValue({ lean: jest.fn().mockResolvedValue(null) }),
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
      TASKS_PORT_PROVIDER,
      { provide: getModelToken(Conversion.name), useValue: conversionModel },
      { provide: getModelToken(Offer.name), useValue: offerModel },
      { provide: getModelToken(Quest.name), useValue: questModel },
      { provide: getModelToken(Point.name), useValue: PointModel },
      { provide: getModelToken(User.name), useValue: userModel },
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
      userModel,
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

    /*
     * #6401 Part 10a: the sweep reads and writes through TasksPort. These pin,
     * in CI, what the real-MongoDB command recording pins on a replica set:
     * the same filters and selections, and the stored row handed to the
     * lifecycle unchanged (an id turned into text, or a field dropped, would
     * change what the lifecycle writes).
     */
    it('reads the candidates, re-reads each one and reads its journal with the filters and selections it always sent', async () => {
      const { service, mocks } = await buildService();
      const id = new Types.ObjectId();
      const row = {
        _id: id,
        conversion_id: 61,
        source: 'involve',
        provider_account: 'th',
        provider_conversion_id: 'p-61',
        conversion_status: 'Approved',
      };
      mocks.conversionModel.find.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue([{ _id: id }]),
      });
      mocks.conversionModel.findOne.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue(row),
      });
      const status = {
        $in: [/^\s*approved\s*$/i, /^\s*paid\s*$/i],
        $ne: 'approved',
      };

      await service.changeConversionPaid();

      expect(mocks.conversionModel.find).toHaveBeenCalledWith(
        { conversion_status: status },
        { _id: 1 },
      );
      expect(mocks.conversionModel.findOne).toHaveBeenCalledWith({
        _id: id,
        conversion_status: status,
      });
      expect(mocks.conversionModel.findOne.mock.calls[0][0]._id).toBe(id);
      expect(mocks.questConversionTransitionModel.find).toHaveBeenCalledWith(
        {
          source: 'involve',
          provider_account: 'th',
          provider_conversion_id: 'p-61',
        },
        { transition_version: 1, to_status: 1, quarantined: 1 },
      );
    });

    it('hands the lifecycle the stored row as read, ids and dates as stored, without _id, __v, createdAt and updatedAt', async () => {
      const { service, mocks } = await buildService();
      const id = new Types.ObjectId();
      const memberId = new Types.ObjectId();
      const boughtAt = new Date('2026-10-20T05:00:00.000Z');
      const row = {
        _id: id,
        __v: 3,
        createdAt: boughtAt,
        updatedAt: boughtAt,
        conversion_id: 62,
        source: 'involve',
        provider_account: 'th',
        provider_conversion_id: 'p-62',
        user_id: memberId,
        datetime_conversion: boughtAt,
        provider_payload: { order: 'A-62' },
        // A padded spelling: the paid word is fenced on the status as read.
        conversion_status: ' Paid ',
      };
      mocks.conversionModel.find.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue([{ _id: id }]),
      });
      mocks.conversionModel.findOne.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue(row),
      });

      await service.changeConversionPaid();

      expect(
        mocks.conversionIngestService.upsertConversion,
      ).toHaveBeenCalledWith(
        {
          conversion_id: 62,
          source: 'involve',
          provider_account: 'th',
          provider_conversion_id: 'p-62',
          user_id: memberId,
          datetime_conversion: boughtAt,
          provider_payload: { order: 'A-62' },
          conversion_status: 'approved',
        },
        { adapter: 'admin', authoritative: true },
      );
      const [payload] =
        mocks.conversionIngestService.upsertConversion.mock.calls[0];
      expect(payload.user_id).toBe(memberId);
      expect(mocks.conversionModel.updateOne).toHaveBeenCalledWith(
        { _id: id, conversion_status: ' Paid ' },
        { $set: { partner_status: 'paid' } },
      );
      expect(mocks.conversionModel.updateOne.mock.calls[0][0]._id).toBe(id);
    });

    it.each<[string, (mocks: Mocks, error: Error) => void, number]>([
      [
        'the candidate read',
        (mocks, error) =>
          mocks.conversionModel.find.mockReturnValueOnce({
            lean: jest.fn().mockRejectedValue(error),
          }),
        0,
      ],
      [
        'the re-read',
        (mocks, error) =>
          mocks.conversionModel.findOne.mockReturnValueOnce({
            lean: jest.fn().mockRejectedValue(error),
          }),
        0,
      ],
      [
        'the paid word write',
        (mocks, error) =>
          mocks.conversionModel.updateOne.mockRejectedValueOnce(error),
        0,
      ],
      [
        'the journal read',
        (mocks, error) =>
          mocks.questConversionTransitionModel.find.mockReturnValueOnce({
            lean: jest.fn().mockRejectedValue(error),
          }),
        1,
      ],
    ])(
      'given %s fails > then the sweep rejects with that error and goes no further',
      async (_step, fail, ingested) => {
        const { service, mocks } = await buildService();
        const rows = [
          { _id: 'first', conversion_id: 71, conversion_status: 'paid' },
          { _id: 'second', conversion_id: 72, conversion_status: 'paid' },
        ];
        mocks.conversionModel.find.mockReturnValue({
          lean: jest.fn().mockResolvedValue(rows),
        });
        const storeError = Object.assign(new Error('mongo down'), {
          code: 6,
        });
        // The failure is queued first, so the step under test meets it at
        // its first call; the re-reads below answer the calls after it.
        fail(mocks, storeError);
        for (const row of rows) {
          mocks.conversionModel.findOne.mockReturnValueOnce({
            lean: jest.fn().mockResolvedValue(row),
          });
        }

        await expect(service.changeConversionPaid()).rejects.toBe(storeError);
        expect(
          mocks.conversionIngestService.upsertConversion,
        ).toHaveBeenCalledTimes(ingested);
      },
    );

    it('writes no log line on any channel, neither for a sweep nor for a store failure', async () => {
      const { service, mocks } = await buildService();
      const id = new Types.ObjectId();
      const row = {
        _id: id,
        conversion_id: 81,
        source: 'involve',
        conversion_status: 'paid',
      };
      mocks.conversionModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([{ _id: id }]),
      });
      mocks.conversionModel.findOne
        .mockReturnValueOnce({ lean: jest.fn().mockResolvedValue(row) })
        .mockReturnValueOnce({
          lean: jest
            .fn()
            .mockRejectedValue(
              Object.assign(new Error('mongo down'), { code: 6 }),
            ),
        });

      const capture = captureEveryLog();
      try {
        await expect(service.changeConversionPaid()).resolves.toMatchObject({
          modifiedCount: 1,
        });
        await expect(service.changeConversionPaid()).rejects.toThrow(
          'mongo down',
        );

        expect(capture.calls).toEqual([]);
        expect(capture.writes).toEqual([]);
      } finally {
        capture.restore();
      }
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

    /*
     * #5602 item 2 (founder answer A, "hold", 6 Nov 2026). A purchase whose
     * member is closed, disabled or frozen, read exactly as every admin credit
     * reads it (#5376, #5559), is not paid now. It stays unpaid and is stamped
     * held, so a later run pays it once the member is open again, whatever its
     * age: the points are never lost.
     */
    describe('#5602: a closed, disabled or frozen member is held, not paid', () => {
      const MEMBER = new Types.ObjectId();
      const INVITER = new Types.ObjectId();
      const PAYOUT_KEY =
        'legacy:purchase:conversion:involve:publisher-th:provider%2F701';
      const NOW = new Date('2026-11-06T00:00:00.000Z');
      const DAY = 24 * 60 * 60 * 1000;

      function readyRow(overrides: Record<string, unknown> = {}) {
        return {
          _id: 'conversion-row',
          conversion_id: 701,
          provider_conversion_id: 'provider/701',
          source: 'involve',
          network_account: 'publisher-th',
          user_id: MEMBER,
          currency: 'THB',
          sale_amount: 250.9,
          payout: 20,
          datetime_conversion: new Date(NOW.getTime() - 3 * DAY),
          legacy_point_reconciliation_status: 'ready',
          legacy_point_reconciliation_version: 1,
          legacy_point_payout_key: PAYOUT_KEY,
          legacy_point_amount: 250,
          ...overrides,
        };
      }

      /*
       * The member rows, by id. The account-state read sends an object
       * projection; the referral hook reads the friend and follows the
       * inviter with a field list in a string, answered by `friends`.
       */
      function accountsAre(
        mocks: Mocks,
        states: Record<string, Record<string, unknown>>,
        friends: Record<string, Record<string, unknown>> = {},
      ) {
        mocks.userModel.findById.mockImplementation(
          (id: unknown, projection: unknown) => ({
            lean: jest
              .fn()
              .mockImplementation(async () =>
                typeof projection === 'string'
                  ? (friends[String(id)] ?? null)
                  : (states[String(id)] ?? null),
              ),
          }),
        );
      }

      const completionWrites = (mocks: Mocks) =>
        mocks.conversionModel.updateOne.mock.calls.filter(
          ([, update]) =>
            (update as { $set?: { add_point?: unknown } }).$set?.add_point ===
            true,
        );

      const holdWrites = (mocks: Mocks) =>
        mocks.conversionModel.updateOne.mock.calls.filter(
          ([, update]) => (update as { $min?: unknown }).$min !== undefined,
        );

      it.each([
        ['frozen', 'frozen', { wallet_frozen: true }],
        [
          'closed (anonymized)',
          'closed',
          { anonymized_at: new Date('2026-10-01T00:00:00.000Z') },
        ],
        [
          'closed (deletion scheduled)',
          'closed',
          { deletion_scheduled_for: new Date('2026-12-01T00:00:00.000Z') },
        ],
        ['disabled', 'disabled', { disabled: true }],
        // The admin credits' order: anonymizing also sets `disabled`, so an
        // anonymized account reads as closed, and closed comes first.
        [
          'closed, disabled and frozen',
          'closed',
          {
            anonymized_at: new Date('2026-10-01T00:00:00.000Z'),
            disabled: true,
            wallet_frozen: true,
          },
        ],
        [
          'disabled and frozen',
          'disabled',
          { disabled: true, wallet_frozen: true },
        ],
      ])(
        'given the member is %s > then no points, no completion and no inviter bonus; the row is stamped held as %s and counted',
        async (_label, reason, state) => {
          const { service, mocks } = await buildService();
          mocks.conversionModel.find.mockReturnValue({
            lean: jest.fn().mockResolvedValue([readyRow()]),
          });
          accountsAre(mocks, { [MEMBER.toHexString()]: state });
          const warn = jest
            .spyOn(Logger.prototype, 'warn')
            .mockImplementation(() => undefined);

          try {
            const result = await service.awardApprovedConversionPoints(NOW);

            expect(mocks.pointService.addPointsToUser).not.toHaveBeenCalled();
            // No completion write, so no inviter bonus is owed or attempted.
            expect(completionWrites(mocks)).toHaveLength(0);
            expect(result).toEqual({ scanned: 1, held: 1 });
            // Read as the admin credits read it: their projection, lean.
            expect(mocks.userModel.findById).toHaveBeenCalledWith(
              MEMBER.toHexString(),
              MEMBER_CREDIT_STATE_PROJECTION,
            );
            // The one write is the hold stamp, fenced so a row another run
            // paid meanwhile is never stamped.
            expect(mocks.conversionModel.updateOne).toHaveBeenCalledTimes(1);
            expect(mocks.conversionModel.updateOne).toHaveBeenCalledWith(
              {
                _id: 'conversion-row',
                add_point: { $ne: true },
                legacy_point_reconciliation_status: 'ready',
                legacy_point_payout_key: PAYOUT_KEY,
              },
              {
                $min: { purchase_points_held_at: expect.any(Date) },
                $set: { purchase_points_hold_reason: reason },
              },
            );
            // One structured line per held row: ids and the reason only.
            // P-L3 (#5862): the member by the last 6 characters of the id,
            // never the whole id (logs leave the API and outlive the account).
            expect(warn).toHaveBeenCalledWith({
              event: 'purchase_points_held',
              conversion: 'conversion-row',
              member: MEMBER.toHexString().slice(-6),
              reason,
            });
            expect(JSON.stringify(warn.mock.calls)).not.toContain(
              MEMBER.toHexString(),
            );
          } finally {
            warn.mockRestore();
          }
        },
      );

      it('given a row already held for the same reason > then it is counted held but not logged again and not rewritten', async () => {
        const { service, mocks } = await buildService();
        mocks.conversionModel.find.mockReturnValue({
          lean: jest.fn().mockResolvedValue([
            readyRow({
              purchase_points_held_at: new Date(NOW.getTime() - 45 * DAY),
              purchase_points_hold_reason: 'frozen',
            }),
          ]),
        });
        accountsAre(mocks, {
          [MEMBER.toHexString()]: { wallet_frozen: true },
        });
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);

        try {
          const result = await service.awardApprovedConversionPoints(NOW);

          expect(result).toEqual({ scanned: 1, held: 1 });
          expect(mocks.pointService.addPointsToUser).not.toHaveBeenCalled();
          expect(mocks.conversionModel.updateOne).not.toHaveBeenCalled();
          // An erased account never opens again: its held rows must not
          // log a line every night.
          expect(warn).not.toHaveBeenCalledWith(
            expect.objectContaining({ event: 'purchase_points_held' }),
          );
        } finally {
          warn.mockRestore();
        }
      });

      it('given the member is open > then the purchase is paid as before and nothing is held', async () => {
        const { service, mocks } = await buildService();
        mocks.conversionModel.find.mockReturnValue({
          lean: jest.fn().mockResolvedValue([readyRow()]),
        });
        accountsAre(mocks, {
          [MEMBER.toHexString()]: {
            wallet_frozen: false,
            disabled: false,
            anonymized_at: null,
            deletion_scheduled_for: null,
          },
        });

        const result = await service.awardApprovedConversionPoints(NOW);

        expect(mocks.pointService.addPointsToUser).toHaveBeenCalledTimes(1);
        expect(mocks.pointService.addPointsToUser).toHaveBeenCalledWith(
          MEMBER.toHexString(),
          250,
          701,
          undefined,
          PAYOUT_KEY,
        );
        expect(completionWrites(mocks)).toHaveLength(1);
        expect(holdWrites(mocks)).toHaveLength(0);
        expect(result).toEqual({ scanned: 1, held: 0 });
      });

      it('scans a held row whatever its age, and every other row only inside the 30-day window', async () => {
        const { service, mocks } = await buildService();

        await service.awardApprovedConversionPoints(NOW);

        const filter = mocks.conversionModel.find.mock.calls[0][0] as Record<
          string,
          unknown
        >;
        const from = new Date(NOW);
        from.setDate(from.getDate() - 30);
        expect(filter).toMatchObject({
          add_point: { $ne: true },
          payout: { $gt: 0 },
          legacy_point_reconciliation_status: 'ready',
          legacy_point_reconciliation_version: 1,
        });
        expect(filter.datetime_conversion).toBeUndefined();
        expect(filter.$or).toBeUndefined();
        expect(filter.$and).toEqual([
          {
            $or: [
              { user_id: { $exists: true, $ne: null } },
              { aff_sub1: { $regex: '^user_id:' } },
            ],
          },
          {
            $or: [
              { datetime_conversion: { $gte: from, $lt: NOW } },
              { purchase_points_held_at: { $exists: true } },
            ],
          },
        ]);
      });

      it('given a row held 45 days ago on a purchase 60 days old > when the member is open again > then it is paid once and completed', async () => {
        const { service, mocks } = await buildService();
        mocks.conversionModel.find.mockReturnValue({
          lean: jest.fn().mockResolvedValue([
            readyRow({
              datetime_conversion: new Date(NOW.getTime() - 60 * DAY),
              purchase_points_held_at: new Date(NOW.getTime() - 45 * DAY),
              purchase_points_hold_reason: 'frozen',
            }),
          ]),
        });
        accountsAre(mocks, { [MEMBER.toHexString()]: {} });

        const result = await service.awardApprovedConversionPoints(NOW);

        expect(mocks.pointService.addPointsToUser).toHaveBeenCalledTimes(1);
        expect(completionWrites(mocks)).toHaveLength(1);
        expect(holdWrites(mocks)).toHaveLength(0);
        expect(result).toEqual({ scanned: 1, held: 0 });
      });

      it('given a held row > when the member is unfrozen and two runs overlap > then the purchase is credited exactly once', async () => {
        const { service, mocks } = await buildService();
        // One stored row, read and written the way the real fences read it.
        const row: Record<string, unknown> = readyRow();
        mocks.conversionModel.find.mockImplementation(() => ({
          lean: jest.fn().mockImplementation(async () => {
            await Promise.resolve();
            return row.add_point === true ? [] : [{ ...row }];
          }),
        }));
        mocks.conversionModel.findOne.mockImplementation(() => ({
          lean: jest.fn().mockImplementation(async () => ({ ...row })),
        }));
        mocks.conversionModel.updateOne.mockImplementation(
          async (
            filter: Record<string, unknown>,
            update: {
              $set?: Record<string, unknown>;
              $min?: Record<string, unknown>;
            },
          ) => {
            await Promise.resolve();
            const fenced =
              filter.legacy_point_reconciliation_status === 'ready' &&
              (update.$set?.add_point === true || update.$min !== undefined);
            if (fenced && row.legacy_point_reconciliation_status !== 'ready') {
              return { matchedCount: 0, modifiedCount: 0 };
            }
            if (update.$min) {
              row.purchase_points_held_at ??=
                update.$min.purchase_points_held_at;
            }
            Object.assign(row, update.$set ?? {});
            return { matchedCount: 1, modifiedCount: 1 };
          },
        );
        // The ledger's own guard: one credit per idempotency key.
        const ledger = new Map<string, number>();
        mocks.pointService.addPointsToUser.mockImplementation(
          async (
            _userId: string,
            amount: number,
            _conversionId: number,
            _action: string | undefined,
            key: string,
          ) => {
            await Promise.resolve();
            if (!ledger.has(key)) ledger.set(key, amount);
            return {};
          },
        );
        const states: Record<string, Record<string, unknown>> = {
          [MEMBER.toHexString()]: { wallet_frozen: true },
        };
        accountsAre(mocks, states);
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);

        try {
          const first = await service.awardApprovedConversionPoints(NOW);
          expect(ledger.size).toBe(0);
          expect(row.add_point).toBeUndefined();
          expect(row.purchase_points_hold_reason).toBe('frozen');
          expect(first).toEqual({ scanned: 1, held: 1 });

          // Unfrozen; the purchase is now past the 30-day window.
          states[MEMBER.toHexString()] = { wallet_frozen: false };
          const later = new Date(NOW.getTime() + 40 * DAY);
          const runs = await Promise.all([
            service.awardApprovedConversionPoints(later),
            service.awardApprovedConversionPoints(later),
          ]);

          expect(runs.map((run) => run.held)).toEqual([0, 0]);
          expect([...ledger.entries()]).toEqual([[PAYOUT_KEY, 250]]);
          expect(row.add_point).toBe(true);
          expect(row.legacy_point_reconciliation_status).toBe('completed');

          // A third run finds nothing left to pay.
          await expect(
            service.awardApprovedConversionPoints(later),
          ).resolves.toEqual({ scanned: 0, held: 0 });
          expect(ledger.size).toBe(1);
        } finally {
          warn.mockRestore();
        }
      });

      /*
       * Point 2 of the brief: the admin credits (#5376, #5559) check only the
       * member they credit; none reads an inviter's account. So no inviter
       * rule is invented here: the hold follows the member, and an open
       * member's purchase owes and attempts the inviter's bonus as before.
       */
      it('given the member is open and their inviter is closed, disabled and frozen > then the purchase is paid and the inviter bonus is owed as before', async () => {
        const { service, mocks } = await buildService();
        mocks.conversionModel.find.mockReturnValue({
          lean: jest.fn().mockResolvedValue([readyRow()]),
        });
        accountsAre(
          mocks,
          {
            [MEMBER.toHexString()]: {},
            [INVITER.toHexString()]: {
              anonymized_at: new Date('2026-10-01T00:00:00.000Z'),
              disabled: true,
              wallet_frozen: true,
            },
          },
          {
            [MEMBER.toHexString()]: {
              _id: MEMBER,
              referred_by: INVITER.toHexString(),
              referral_bonus_eligible: true,
              createdAt: new Date('2026-09-01T00:00:00.000Z'),
            },
            [INVITER.toHexString()]: { _id: INVITER },
          },
        );

        const result = await service.awardApprovedConversionPoints(NOW);

        expect(mocks.pointService.addPointsToUser).toHaveBeenCalledTimes(1);
        const [completion] = completionWrites(mocks);
        expect(
          (completion[1] as { $set: Record<string, unknown> }).$set,
        ).toMatchObject({ referral_bonus_dispatch_status: 'pending' });
        // The account-state read asks about the member only.
        const stateReads = mocks.userModel.findById.mock.calls.filter(
          ([, projection]) => typeof projection !== 'string',
        );
        expect(stateReads.map(([id]) => String(id))).toEqual([
          MEMBER.toHexString(),
        ]);
        expect(result).toEqual({ scanned: 1, held: 0 });
      });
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

/**
 * #6401 Part 10b: the purchase points, the pending pull and the special
 * points on a stand-in port. Each port call fails alone, and the service
 * rejects with that error and goes no further: nothing after the failing call
 * runs. The tests also pin what the service hands the store: its own ledger,
 * the dollar rate, the hook and the rate the store built, the offer caps, and
 * the admin programme's settings reader when the composition has one
 * (#6575 review: dropping that injection would pay inviters at the fee rate).
 */
describe('TasksService on the tasks port (#6401 Part 10b)', () => {
  const STORE_ERROR = Object.assign(new Error('store down'), { code: 6 });
  const NOW = new Date('2026-12-15T05:00:00.000Z');

  function stubPort() {
    const hook = jest.fn();
    const percent = jest.fn();
    const index = new Map();
    const port = {
      purchasesDueForPoints: jest.fn().mockResolvedValue([]),
      offerMaxCaps: jest.fn().mockResolvedValue(index),
      referralBonusHook: jest.fn().mockReturnValue(hook),
      referralBonusPercent: jest.fn().mockReturnValue(percent),
      awardPurchasePoints: jest
        .fn()
        .mockResolvedValue({ payout_key: 'k', amount: 1 }),
      pendingPartnerConversionIds: jest.fn().mockResolvedValue([]),
      dueSpecialPointQuest: jest.fn().mockResolvedValue(null),
      specialPointManifest: jest.fn().mockResolvedValue(null),
      completeSpecialPointManifest: jest.fn().mockResolvedValue('completed'),
      markSpecialPointsPaid: jest.fn().mockResolvedValue(undefined),
    };
    return { port, hook, percent, index };
  }

  function serviceOn(port: unknown, options: { programme?: boolean } = {}) {
    const pointService = {
      addPointsToUser: jest.fn().mockResolvedValue({}),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };
    const involveService = {
      getConversionAll: jest
        .fn()
        .mockResolvedValue({ data: { data: [], nextPage: false } }),
    };
    const ingest = { upsertFromAuthoritativePull: jest.fn() };
    const programme = {
      rewardSettings: jest
        .fn()
        .mockResolvedValue({ inviter_reward_percent: 12 }),
    };
    const service = new TasksService(
      involveService as never,
      ingest as never,
      pointService as never,
      { dispatch: jest.fn() } as never,
      { capture: jest.fn() } as never,
      port as never,
      {} as never,
      options.programme === false ? undefined : (programme as never),
    );
    return { service, pointService, involveService, ingest, programme };
  }

  let consoleError: jest.SpyInstance;
  let consoleWarn: jest.SpyInstance;
  let rateFetch: jest.Mock;
  beforeEach(() => {
    consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    consoleWarn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    rateFetch = jest.requireMock<{ rateCurrencyUSD: jest.Mock }>(
      'src/utils/helper',
    ).rateCurrencyUSD;
    delete process.env.INVOLVE_RECONCILIATION_ENABLED;
  });
  afterEach(() => {
    consoleError.mockRestore();
    consoleWarn.mockRestore();
    jest.clearAllMocks();
  });

  describe('awardApprovedConversionPoints', () => {
    it("asks the store for the purchases of the 30 local days before now, and hands each to the store's award with the service's own collaborators", async () => {
      const { port, hook, percent, index } = stubPort();
      const purchases = [{ _id: 'p-1' }, { _id: 'p-2' }];
      port.purchasesDueForPoints.mockResolvedValue(purchases);
      const { service, pointService, programme } = serviceOn(port);
      const from = new Date(NOW);
      from.setDate(from.getDate() - 30);

      await expect(service.awardApprovedConversionPoints(NOW)).resolves.toEqual(
        { scanned: 2, held: 0 },
      );

      expect(port.purchasesDueForPoints).toHaveBeenCalledWith(from, NOW);
      expect(port.offerMaxCaps).toHaveBeenCalledWith(
        purchases,
        expect.any(Function),
      );
      expect(port.referralBonusHook).toHaveBeenCalledTimes(1);
      const [callbacks] = port.referralBonusHook.mock.calls[0];
      expect(Object.keys(callbacks)).toEqual([
        'rewardSettings',
        'notify',
        'onAttributed',
      ]);
      await callbacks.rewardSettings();
      expect(programme.rewardSettings).toHaveBeenCalledTimes(1);
      expect(port.awardPurchasePoints.mock.calls).toEqual(
        purchases.map((purchase) => [
          purchase,
          {
            pointService,
            thbPerUsd: 35,
            referralBonus: hook,
            referralBonusPercent: percent,
            offerMaxCaps: index,
          },
        ]),
      );
      const [reader] = port.referralBonusPercent.mock.calls[0];
      await reader();
      expect(programme.rewardSettings).toHaveBeenCalledTimes(2);
    });

    it('gives the hook and the rate no settings reader when the composition has no programme, so the shipped defaults pay', async () => {
      const { port } = stubPort();
      port.purchasesDueForPoints.mockResolvedValue([{ _id: 'p-1' }]);
      const { service } = serviceOn(port, { programme: false });

      await service.awardApprovedConversionPoints(NOW);

      expect(port.referralBonusHook.mock.calls[0][0].rewardSettings).toBe(
        undefined,
      );
      expect(port.referralBonusPercent).toHaveBeenCalledWith(undefined);
    });

    it('warns through the console, as before, when the store reports the offer caps could not be read', async () => {
      const { port } = stubPort();
      const { service } = serviceOn(port);

      await service.awardApprovedConversionPoints(NOW);
      const [, warn] = port.offerMaxCaps.mock.calls[0];
      warn('Offer Max cap lookup failed; partner referral bonuses wait');

      expect(consoleWarn).toHaveBeenCalledWith(
        '[TasksService] Offer Max cap lookup failed; partner referral bonuses wait',
      );
    });

    it.each<[string, (port: ReturnType<typeof stubPort>['port']) => void]>([
      [
        'the purchase read',
        (port) => port.purchasesDueForPoints.mockRejectedValue(STORE_ERROR),
      ],
      [
        'the offer caps read',
        (port) => port.offerMaxCaps.mockRejectedValue(STORE_ERROR),
      ],
      [
        "the first purchase's award",
        (port) => port.awardPurchasePoints.mockRejectedValueOnce(STORE_ERROR),
      ],
    ])(
      'given %s fails > then the run rejects with that error and goes no further',
      async (failing, fail) => {
        const { port } = stubPort();
        port.purchasesDueForPoints.mockResolvedValue([
          { _id: 'p-1' },
          { _id: 'p-2' },
        ]);
        fail(port);
        const { service } = serviceOn(port);

        await expect(service.awardApprovedConversionPoints(NOW)).rejects.toBe(
          STORE_ERROR,
        );

        const later = {
          'the purchase read': () => {
            expect(rateFetch).not.toHaveBeenCalled();
            expect(port.offerMaxCaps).not.toHaveBeenCalled();
            expect(port.awardPurchasePoints).not.toHaveBeenCalled();
          },
          'the offer caps read': () => {
            expect(port.awardPurchasePoints).not.toHaveBeenCalled();
          },
          "the first purchase's award": () => {
            expect(port.awardPurchasePoints).toHaveBeenCalledTimes(1);
          },
        }[failing];
        later!();
      },
    );
  });

  describe('updateStatusConversionIsPending', () => {
    it("asks Involve once for each distinct partner id the store's pending rows hold", async () => {
      const { port } = stubPort();
      port.pendingPartnerConversionIds.mockResolvedValue([
        { conversion_id: 9301 },
        { conversion_id: 9301 },
        { conversion_id: 9302 },
      ]);
      const { service, involveService } = serviceOn(port);

      await service.updateStatusConversionIsPending();

      expect(port.pendingPartnerConversionIds).toHaveBeenCalledWith();
      expect(involveService.getConversionAll).toHaveBeenCalledWith(
        { page: 1, limit: 100 },
        { conversion_id: '9301|9302', conversion_status: 'approved|rejected' },
      );
    });

    it('given the pending read fails > then it logs the failed update, rejects with that error, and asks Involve nothing', async () => {
      const { port } = stubPort();
      port.pendingPartnerConversionIds.mockRejectedValue(STORE_ERROR);
      const { service, involveService } = serviceOn(port);

      await expect(service.updateStatusConversionIsPending()).rejects.toBe(
        STORE_ERROR,
      );

      expect(consoleError.mock.calls).toEqual([
        ['Error updating conversion status:', STORE_ERROR],
      ]);
      expect(involveService.getConversionAll).not.toHaveBeenCalled();
    });
  });

  describe('getSpacialPointNextRound', () => {
    const questId = new Types.ObjectId('65610d000000000000000001');
    const userA = new Types.ObjectId('65610d000000000000000002');
    const userB = new Types.ObjectId('65610d000000000000000003');

    function dueRound(port: ReturnType<typeof stubPort>['port']) {
      const quest = reconciledSpecialQuest(questId);
      const checksum = quest.legacy_payout_config_checksum;
      const entries = [
        {
          user_id: userA.toString(),
          amount: 80,
          payout_key: legacySpecialPointKey(questId, userA),
        },
        {
          user_id: userB.toString(),
          amount: 110,
          payout_key: legacySpecialPointKey(questId, userB),
        },
      ];
      const manifest = {
        manifest_key: legacyRewardManifestKey(questId, 'special-next-round'),
        quest_id: questId.toString(),
        reward_type: 'special-next-round',
        reconciliation_version: 1,
        status: 'ready',
        recipients: entries,
        quest_config_checksum: checksum,
        manifest_hash: legacyRewardManifestHash(
          questId,
          'special-next-round',
          1,
          entries,
          undefined,
          checksum,
        ),
      };
      port.dueSpecialPointQuest.mockResolvedValue({ ...quest });
      port.specialPointManifest.mockResolvedValue(manifest);
      return { checksum, manifest };
    }

    it('reads the round due now and the manifest under its key, credits each recipient, then completes the fence it read, then stamps the quest', async () => {
      const { port } = stubPort();
      const { checksum, manifest } = dueRound(port);
      const { service, pointService } = serviceOn(port);

      await expect(service.getSpacialPointNextRound()).resolves.toBeUndefined();

      expect(port.dueSpecialPointQuest).toHaveBeenCalledWith(expect.any(Date));
      expect(port.specialPointManifest).toHaveBeenCalledWith(
        manifest.manifest_key,
      );
      expect(pointService.addPointsToUser).toHaveBeenCalledTimes(2);
      expect(port.completeSpecialPointManifest).toHaveBeenCalledWith(
        {
          manifest_key: manifest.manifest_key,
          manifest_hash: manifest.manifest_hash,
          quest_config_checksum: checksum,
        },
        expect.any(Date),
      );
      expect(port.markSpecialPointsPaid).toHaveBeenCalledWith(
        questId,
        checksum,
        expect.any(Date),
      );
      const order = [
        ...pointService.addPointsToUser.mock.invocationCallOrder,
        ...port.completeSpecialPointManifest.mock.invocationCallOrder,
        ...port.markSpecialPointsPaid.mock.invocationCallOrder,
      ];
      expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    it('given the fence was lost > then the round rejects and leaves the quest unstamped', async () => {
      const { port } = stubPort();
      dueRound(port);
      port.completeSpecialPointManifest.mockResolvedValue('fence_lost');
      const { service } = serviceOn(port);

      await expect(service.getSpacialPointNextRound()).rejects.toThrow(
        'Legacy special-point manifest completion fence was lost',
      );
      expect(port.markSpecialPointsPaid).not.toHaveBeenCalled();
    });

    it.each<[string, (port: ReturnType<typeof stubPort>['port']) => void]>([
      [
        'the quest read',
        (port) => port.dueSpecialPointQuest.mockRejectedValue(STORE_ERROR),
      ],
      [
        'the manifest read',
        (port) => port.specialPointManifest.mockRejectedValue(STORE_ERROR),
      ],
      [
        'the manifest completion write',
        (port) =>
          port.completeSpecialPointManifest.mockRejectedValue(STORE_ERROR),
      ],
      [
        'the quest stamp write',
        (port) => port.markSpecialPointsPaid.mockRejectedValue(STORE_ERROR),
      ],
    ])(
      'given %s fails > then the round rejects with that error and goes no further',
      async (failing, fail) => {
        const { port } = stubPort();
        dueRound(port);
        fail(port);
        const { service, pointService } = serviceOn(port);

        await expect(service.getSpacialPointNextRound()).rejects.toBe(
          STORE_ERROR,
        );

        const calls = {
          manifest: port.specialPointManifest.mock.calls.length,
          credits: pointService.addPointsToUser.mock.calls.length,
          fence: port.completeSpecialPointManifest.mock.calls.length,
          stamp: port.markSpecialPointsPaid.mock.calls.length,
        };
        expect(calls).toEqual(
          {
            'the quest read': { manifest: 0, credits: 0, fence: 0, stamp: 0 },
            'the manifest read': {
              manifest: 1,
              credits: 0,
              fence: 0,
              stamp: 0,
            },
            'the manifest completion write': {
              manifest: 1,
              credits: 2,
              fence: 1,
              stamp: 0,
            },
            'the quest stamp write': {
              manifest: 1,
              credits: 2,
              fence: 1,
              stamp: 1,
            },
          }[failing],
        );
      },
    );
  });
});

/**
 * #6403: GET /tasks/update-points takes the daily points lease, the same one
 * as the point run (src/point/daily-points-run-fence.ts). A stand-in lease
 * store here; the real one and both trees are in
 * src/point/tasksService.overlap.mongo.spec.ts.
 */
describe('awardApprovedConversionPoints under the daily points lease (#6403)', () => {
  const SWITCH = 'DAILY_POINTS_FENCE_ENABLED';
  const savedSwitch = process.env[SWITCH];
  const NOW = new Date('2026-12-15T05:00:00.000Z');
  let consoleWarn: jest.SpyInstance;

  beforeEach(() => {
    consoleWarn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
  });
  afterEach(() => {
    consoleWarn.mockRestore();
    if (savedSwitch === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = savedSwitch;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  function build(leases?: unknown) {
    const port = {
      purchasesDueForPoints: jest.fn().mockResolvedValue([]),
      offerMaxCaps: jest.fn().mockResolvedValue(new Map()),
      referralBonusHook: jest.fn().mockReturnValue(jest.fn()),
      referralBonusPercent: jest.fn().mockReturnValue(jest.fn()),
      awardPurchasePoints: jest
        .fn()
        .mockResolvedValue({ payout_key: 'k', amount: 1 }),
    };
    const lease = new Lease('point:daily-points:v1', 'token-1', 60_000);
    const store = {
      acquire: jest.fn(async (): Promise<Lease | null> => lease),
      renew: jest.fn(async (): Promise<boolean> => true),
      release: jest.fn(async (): Promise<boolean> => true),
    };
    const service = new TasksService(
      {} as never,
      {} as never,
      {} as never,
      { dispatch: jest.fn() } as never,
      { capture: jest.fn() } as never,
      port as never,
      {} as never,
      undefined,
      (leases === undefined ? store : leases) as never,
    );
    return { service, port, store, lease };
  }

  it('with the switch unset, awards as before and never calls the lease store', async () => {
    delete process.env[SWITCH];
    const { service, port, store } = build();
    port.purchasesDueForPoints.mockResolvedValue([{ _id: 'p-1' }]);

    await expect(service.awardApprovedConversionPoints(NOW)).resolves.toEqual({
      scanned: 1,
      held: 0,
    });

    expect([
      store.acquire.mock.calls.length,
      store.renew.mock.calls.length,
      store.release.mock.calls.length,
    ]).toEqual([0, 0, 0]);
  });

  it('with the switch on, takes the lease for 60 s, awards, and releases it', async () => {
    process.env[SWITCH] = '1';
    const { service, port, store, lease } = build();
    port.purchasesDueForPoints.mockResolvedValue([{ _id: 'p-1' }]);

    await expect(service.awardApprovedConversionPoints(NOW)).resolves.toEqual({
      scanned: 1,
      held: 0,
    });

    expect(store.acquire.mock.calls).toEqual([
      ['point:daily-points:v1', 60_000],
    ]);
    expect(port.awardPurchasePoints).toHaveBeenCalledTimes(1);
    expect(store.release.mock.calls).toEqual([[lease]]);
  });

  it('with the switch on, answers 409 while another run holds the lease, and reads nothing', async () => {
    process.env[SWITCH] = '1';
    const { service, port, store } = build();
    store.acquire.mockResolvedValue(null);

    const refusal = await service
      .awardApprovedConversionPoints(NOW)
      .catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(ConflictException);
    expect([
      (refusal as ConflictException).getStatus(),
      (refusal as ConflictException).getResponse(),
    ]).toEqual([
      409,
      {
        code: 'DAILY_POINTS_RUN_IN_PROGRESS',
        message:
          'A daily points run is already in progress. Nothing was run. Try again when it has finished.',
      },
    ]);
    expect(port.purchasesDueForPoints).not.toHaveBeenCalled();
  });

  it('with the switch on and no lease store wired, refuses with a logged error and reads nothing', async () => {
    process.env[SWITCH] = '1';
    const errored = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const { service, port } = build(null);

    await expect(service.awardApprovedConversionPoints(NOW)).rejects.toThrow(
      'Daily points run refused: DAILY_POINTS_FENCE_ENABLED=1 but no lease store is wired, so the run would not be fenced.',
    );

    expect(port.purchasesDueForPoints).not.toHaveBeenCalled();
    expect(errored).toHaveBeenCalledTimes(1);
  });

  it('with the switch on, releases the lease when the award throws', async () => {
    process.env[SWITCH] = '1';
    const { service, port, store, lease } = build();
    const storeDown = new Error('store down');
    port.purchasesDueForPoints.mockRejectedValue(storeDown);

    await expect(service.awardApprovedConversionPoints(NOW)).rejects.toBe(
      storeDown,
    );

    expect(store.release.mock.calls).toEqual([[lease]]);
  });

  it('with the switch on, a refused renewal stops the award before its next purchase', async () => {
    process.env[SWITCH] = '1';
    jest.useFakeTimers();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, port, store } = build();
    store.renew.mockResolvedValue(false);
    port.purchasesDueForPoints.mockResolvedValue([
      { _id: 'p-1' },
      { _id: 'p-2' },
    ]);
    let resume: () => void = () => undefined;
    port.awardPurchasePoints.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resume = () => done({ payout_key: 'k', amount: 1 });
        }),
    );

    const outcome = service
      .awardApprovedConversionPoints(NOW)
      .catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(15_000);
    resume();

    expect(await outcome).toBeInstanceOf(DailyPointsLeaseLostError);
    expect(port.awardPurchasePoints.mock.calls.map(([row]) => row)).toEqual([
      { _id: 'p-1' },
    ]);
  });
});
