import { HttpException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { buildUserConversionScopeFilter } from 'src/withdraw/conversion-user-id.util';
import { SYNTHETIC_PAYOUT_OFFER_NAMES } from 'src/withdraw/synthetic-payout-conversion';
import { buildConversionPayoutStages } from 'src/withdraw/conversion-payout-stages';
import { cutMoney2Expression } from 'src/withdraw/cut-money';
import { resolveMaxCapEnforceFrom } from 'src/withdraw/withdraw-conversion-cap';
import { Offer } from '../offer/schemas/offer.schema';
import { User } from '../user/schemas/user.schema';
import { Conversion } from '../withdraw/schemas/conversion.schema';
import { FeeRate } from '../withdraw/schemas/feeRate.schema';
import { InvolveReportingService } from './involve-reporting.service';

// convertToUSD / convertToTHB hit a live exchange-rate API via global fetch.
// Mock the wrapper module so currency math is deterministic and offline.
jest.mock('src/utils/helper', () => ({
  convertToUSD: jest.fn(),
  convertToTHB: jest.fn(),
}));
import { convertToUSD, convertToTHB } from 'src/utils/helper';
const mockConvertToUSD = convertToUSD as jest.Mock;
const mockConvertToTHB = convertToTHB as jest.Mock;

type AnyMockMap = Record<string, jest.Mock>;

describe('InvolveReportingService', () => {
  let service: InvolveReportingService;
  let offerModel: AnyMockMap;
  let userModel: AnyMockMap;
  let conversionModel: AnyMockMap;
  let feeRateModel: AnyMockMap;

  beforeEach(async () => {
    jest.clearAllMocks();
    offerModel = { find: jest.fn(), aggregate: jest.fn() };
    userModel = { findOne: jest.fn() };
    conversionModel = { aggregate: jest.fn() };
    feeRateModel = { findOne: jest.fn() };

    // Doubles as the DI wiring check: every @InjectModel token the service
    // declares must resolve, or compile() throws UnknownDependenciesException.
    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        InvolveReportingService,
        { provide: getModelToken(Offer.name), useValue: offerModel },
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getModelToken(Conversion.name), useValue: conversionModel },
        { provide: getModelToken(FeeRate.name), useValue: feeRateModel },
      ],
    }).compile();

    service = moduleRef.get<InvolveReportingService>(InvolveReportingService);
  });

  it('resolves through Nest DI with only its four model tokens', () => {
    expect(service).toBeInstanceOf(InvolveReportingService);
  });

  describe('checkOfferDuplicate', () => {
    it('checkOfferDuplicate > groups by offer_id and returns ids seen more than once', async () => {
      offerModel.aggregate.mockResolvedValue([{ _id: 7, count: 2 }]);

      await expect(service.checkOfferDuplicate()).resolves.toEqual([
        { _id: 7, count: 2 },
      ]);
      expect(offerModel.aggregate).toHaveBeenCalledWith([
        { $group: { _id: '$offer_id', count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
        { $sort: { count: -1 } },
      ]);
    });
  });

  describe('getConversationAllPage', () => {
    function makeConversion(over: Record<string, unknown>) {
      return {
        conversion_status: 'approved',
        currency: 'USD',
        payoutNew: 0,
        ...over,
      };
    }

    it('getConversationAllPage > given an unknown user id > then throws User not found', async () => {
      userModel.findOne.mockResolvedValue(null);

      await expect(
        service.getConversationAllPage(
          { page: 1, limit: 10 } as never,
          new Types.ObjectId().toString(),
        ),
      ).rejects.toMatchObject({
        message: 'User not found',
        response: { statusCode: 404 },
      });
    });

    // A malformed (non-24-hex) id must take the not-found path, not throw a raw
    // BSON cast error — new Types.ObjectId(id) was constructed before the lookup.
    it('getConversationAllPage > given a malformed (non-24-hex) id > then throws User not found, not a BSON cast error', async () => {
      await expect(
        service.getConversationAllPage(
          { page: 1, limit: 10 } as never,
          'not-a-valid-object-id',
        ),
      ).rejects.toMatchObject({
        message: 'User not found',
        response: { statusCode: 404 },
      });
      expect(userModel.findOne).not.toHaveBeenCalled();
    });

    // Without a fee-rate config the payout cap is undefined; the service must
    // refuse the request rather than compute wrong money.
    it('getConversationAllPage > given no fee rate configured > then throws a 400 HttpException', async () => {
      userModel.findOne.mockResolvedValue({ _id: new Types.ObjectId() });
      feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue(null),
      });

      await expect(
        service.getConversationAllPage(
          { page: 1, limit: 10 } as never,
          new Types.ObjectId().toString(),
        ),
      ).rejects.toBeInstanceOf(HttpException);
    });

    // Money totals: approved vs pending must be bucketed by status, and
    // non-USD/non-THB rows converted via the (mocked) FX wrapper before summing.
    it('getConversationAllPage > given USD and EUR rows > then totals are bucketed by status and currency-converted', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.findOne.mockResolvedValue(user);
      feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ system: 30, max_cap: 1000 }),
      });

      const rows = [
        makeConversion({
          conversion_status: 'approved',
          currency: 'USD',
          payoutNew: 100,
        }),
        makeConversion({
          conversion_status: 'pending',
          currency: 'USD',
          payoutNew: 50,
        }),
        makeConversion({
          conversion_status: 'approved',
          currency: 'EUR',
          payoutNew: 10,
        }),
      ];
      conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue(rows),
      });
      // EUR -> USD doubles, EUR -> THB x40 (deterministic stub rates)
      mockConvertToUSD.mockResolvedValue({ usdAmount: 20 });
      mockConvertToTHB.mockResolvedValue({ amount: 400 });

      const result = await service.getConversationAllPage(
        { page: 1, limit: 10 } as never,
        user._id.toString(),
      );

      // approved USD 100 + approved EUR converted to USD 20 = 120
      expect(result.totalUSD.approved).toBe(120);
      // pending USD 50, no pending non-USD rows
      expect(result.totalUSD.pending).toBe(50);
      // THB totals treat ANY non-THB currency (incl. USD) as needing conversion,
      // so each contributing row adds the stubbed 400 THB:
      // approved: USD row + EUR row = 800; pending: the single USD row = 400.
      expect(result.totalTHB.approved).toBe(800);
      expect(result.totalTHB.pending).toBe(400);
      expect(result.pagination).toEqual({
        total: 3,
        limit: 10,
        page: 1,
        totalPages: 1,
      });
      // #3131 attachRejectionMemberFieldsToRows always returns a new array
      // (same element refs when no rejection fields apply).
      expect(result.data).toEqual(rows);
    });

    it('getConversationAllPage > given a user > then aggregate $match uses indexed scope filter (no $regex)', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.findOne.mockResolvedValue(user);
      feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ system: 30, max_cap: 1000 }),
      });
      conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      });

      await service.getConversationAllPage(
        { page: 1, limit: 10 } as never,
        user._id.toString(),
      );

      const matchStage = conversionModel.aggregate.mock.calls[0][0][0].$match;
      expect(matchStage).toEqual(buildUserConversionScopeFilter(user._id));
      expect(JSON.stringify(matchStage)).not.toContain('$regex');
    });

    // The legacy frontend wraps the payload as { data: {...} }; the service must
    // unwrap it so pagination reflects the inner page/limit, not the envelope.
    it('getConversationAllPage > given the legacy { data } envelope > then unwraps it for pagination', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.findOne.mockResolvedValue(user);
      feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ system: 30, max_cap: 1000 }),
      });
      conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      });

      const result = await service.getConversationAllPage(
        { data: { page: 3, limit: 5 } } as never,
        user._id.toString(),
      );

      expect(result.pagination.page).toBe(3);
      expect(result.pagination.limit).toBe(5);
    });

    // offer_id is only unique WITHIN a source. The offers $lookup must pin
    // offer.source to the CONVERSION's source (defaulted to 'involve' for legacy
    // rows that predate the schema field), not a hardcoded 'involve'. For all
    // Involve-only data $$src === 'involve', so the result is byte-identical.
    it('getConversationAllPage > given the offers join > then it pins offer.source to the conversion source ($$src), not a hardcoded literal', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.findOne.mockResolvedValue(user);
      feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ system: 30, max_cap: 1000 }),
      });
      conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      });

      await service.getConversationAllPage(
        { page: 1, limit: 10 } as never,
        user._id.toString(),
      );

      const pipeline = conversionModel.aggregate.mock.calls[0][0] as Array<
        Record<string, any>
      >;
      const lookup = pipeline.find(
        (s) => s.$lookup && s.$lookup.from === 'offers',
      )?.$lookup as Record<string, any>;
      expect(lookup.let).toMatchObject({
        oid: { $ifNull: ['$catalog_offer_id', '$offer_id'] },
        src: {
          $ifNull: [
            '$catalog_offer_source',
            { $ifNull: ['$source', 'involve'] },
          ],
        },
      });
      const andClauses = (lookup.pipeline as Array<Record<string, any>>).find(
        (s) => s.$match,
      )?.$match.$expr.$and;
      expect(andClauses).toEqual(
        expect.arrayContaining([
          { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
        ]),
      );
      // The old hardcoded literal must be gone.
      expect(JSON.stringify(andClauses)).not.toContain(
        JSON.stringify({ $eq: ['$source', 'involve'] }),
      );
    });

    // #2848: the purchase list must show what the wallet pays. The wallet pays
    // every payout GoGoCash minted — quest prizes, referral bonuses and
    // quest-synthetic rewards — in full; this list exempted quest prizes only.
    it('getConversationAllPage > payoutNew exempts every payout GoGoCash minted, as the wallet does', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.findOne.mockResolvedValue(user);
      feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ system: 30, max_cap: 1000 }),
      });
      conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      });

      await service.getConversationAllPage(
        { page: 1, limit: 10 } as never,
        user._id.toString(),
      );

      const pipeline = conversionModel.aggregate.mock.calls[0][0] as Array<
        Record<string, any>
      >;
      const payoutNew = pipeline.find((s) => s.$addFields?.payoutNew)
        ?.$addFields.payoutNew;
      expect(payoutNew.$cond[0]).toEqual({
        $or: [
          { $in: ['$offer_name', SYNTHETIC_PAYOUT_OFFER_NAMES] },
          { $eq: ['$quest_synthetic_reward', true] },
        ],
      });
      // #3106 — synthetic full payout is still cut to 2dp.
      expect(payoutNew.$cond[1]).toEqual(cutMoney2Expression('$payout'));
    });

    // #2848: the same builder as the wallet, so this list cannot drift again.
    it("getConversationAllPage > given the cap and payoutNew stages > then they are the wallet's shared stages", async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.findOne.mockResolvedValue(user);
      feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ system: 30, max_cap: 1000 }),
      });
      conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      });

      await service.getConversationAllPage(
        { page: 1, limit: 10 } as never,
        user._id.toString(),
      );

      const pipeline = conversionModel.aggregate.mock.calls[0][0] as Array<
        Record<string, any>
      >;
      const capIndex = pipeline.findIndex(
        (s) => s.$addFields && 'max_cap' in s.$addFields,
      );
      expect(pipeline.slice(capIndex, capIndex + 2)).toStrictEqual(
        buildConversionPayoutStages({
          feeSystemPercent: 30,
          feeMaxCap: 1000,
          maxCapEnforceFrom: resolveMaxCapEnforceFrom(
            process.env.MAX_CAP_ENFORCE_FROM,
          ),
        }),
      );
    });
  });

  describe('getCategoryList', () => {
    it('getCategoryList > reads only the categories field as plain objects', async () => {
      const lean = jest.fn().mockResolvedValue([]);
      offerModel.find.mockReturnValue({ lean });

      await service.getCategoryList();

      expect(offerModel.find).toHaveBeenCalledWith(
        {},
        { categories: 1, _id: 0 },
      );
      expect(lean).toHaveBeenCalledTimes(1);
    });

    it('getCategoryList > keeps the first-seen order, drops blanks and repeats', async () => {
      offerModel.find.mockReturnValue({
        lean: jest
          .fn()
          .mockResolvedValue([
            { categories: 'Fashion' },
            {},
            { categories: 'Travel' },
            { categories: '' },
            { categories: null },
            { categories: 'Fashion' },
            { categories: 'Beauty' },
          ]),
      });

      await expect(service.getCategoryList()).resolves.toEqual([
        'Fashion',
        'Travel',
        'Beauty',
      ]);
    });
  });
});
