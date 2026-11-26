import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { queryReturning } from 'src/test-support/query-returning';

import { ConversionIngestService } from './conversion-ingest.service';
import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';
import { MongoRejectionReasonAdapter } from './rejection-reason.mongo.adapter';
import { RejectionReasonService } from './rejection-reason.service';

/**
 * #3131 — ingest gives every rejected order a reason type before it is
 * stored, and the type is bookkeeping only: the payload the lifecycle stores
 * is otherwise exactly what it would have been, so no status, amount or
 * payout can move because of it.
 */
describe('conversion ingest > rejection reason type (#3131)', () => {
  const conversionModel = {
    findOne: jest.fn(() => queryReturning(null)),
    findOneAndUpdate: jest.fn(),
  };
  const offerModel = {
    findOne: jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({ merchant_id: 77 }),
      }),
    }),
  };
  const deeplinkModel = {
    exists: jest.fn().mockResolvedValue({ _id: 'dl-stub' }),
    findOne: jest.fn(() => queryReturning({ _id: 'dl-stub' })),
  };
  const userModel = {
    findById: jest.fn(() => ({
      lean: () => ({ exec: () => Promise.resolve(null) }),
    })),
  };
  const lifecycle = { ingest: jest.fn() };
  const unmappedModel = {
    updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
  };
  const mapModel = {
    find: jest.fn(() => ({
      lean: () => ({ exec: () => Promise.resolve([]) }),
    })),
  };

  function makeService(withReasons: boolean): ConversionIngestService {
    return new ConversionIngestService(
      conversionModel as never,
      offerModel as never,
      new MongoConversionIngestAdapter(
        offerModel as never,
        deeplinkModel as never,
        conversionModel as never,
        undefined as never,
        undefined as never,
        userModel as never,
      ),
      userModel as never,
      lifecycle as unknown as QuestConversionLifecycleService,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      // #3109 tap linker and #3133 notice log: not under test here.
      undefined,
      undefined,
      withReasons
        ? new RejectionReasonService(
            new MongoRejectionReasonAdapter(
              unmappedModel as never,
              mapModel as never,
            ),
          )
        : undefined,
    );
  }

  const ingestedPayload = (): Record<string, unknown> => {
    const calls = lifecycle.ingest.mock.calls;
    return calls[calls.length - 1][0] as Record<string, unknown>;
  };

  const rejectedRow = (overrides: Record<string, unknown> = {}) => ({
    conversion_id: 763322654,
    offer_id: 10,
    offer_name: 'Shopee TH - CPS',
    conversion_status: 'rejected',
    affiliate_remarks: 'Not match with advertiser report',
    currency: 'THB',
    sale_amount: 1200,
    payout: 170.13,
    base_payout: 170.13,
    bonus_payout: 0,
    datetime_conversion: '2026-06-06T00:00:00.000Z',
    ...overrides,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    lifecycle.ingest.mockResolvedValue({
      outcome: 'applied',
      transition_version: 1,
    });
  });

  it('stores a rejected order with its reason type and nothing else changed', async () => {
    await makeService(false).upsertConversion(rejectedRow());
    const without = ingestedPayload();

    await makeService(true).upsertConversion(rejectedRow());
    const withType = ingestedPayload();

    expect(withType.rejection_reason_type).toBe('shop_cant_find');
    const { rejection_reason_type: _type, ...rest } = withType;
    expect(rest).toEqual(without);
    expect(withType).toEqual(
      expect.objectContaining({
        conversion_status: 'rejected',
        sale_amount: 1200,
        payout: 170.13,
        affiliate_remarks: 'Not match with advertiser report',
      }),
    );
    expect(unmappedModel.updateOne).not.toHaveBeenCalled();
  });

  it('queues a note the rules cannot sort and still stores the order', async () => {
    await makeService(true).upsertConversion(
      rejectedRow({ affiliate_remarks: 'Brand-new partner wording' }),
    );

    expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
    expect(ingestedPayload().rejection_reason_type).toBe('other');
    expect(unmappedModel.updateOne).toHaveBeenCalledWith(
      { note_key: 'brand-new partner wording' },
      expect.anything(),
      { upsert: true },
    );
  });

  it('gives an open order no type, even when the feed sends one', async () => {
    await makeService(true).upsertConversion(
      rejectedRow({
        conversion_status: 'pending',
        rejection_reason_type: 'repeat',
      }),
    );

    expect(ingestedPayload()).not.toHaveProperty('rejection_reason_type');
    expect(mapModel.find).not.toHaveBeenCalled();
  });

  it('never lets a feed choose the type of a rejected order', async () => {
    await makeService(true).upsertConversion(
      rejectedRow({ rejection_reason_type: 'repeat' }),
    );

    expect(ingestedPayload().rejection_reason_type).toBe('shop_cant_find');
  });

  it('stores the order untyped when the service is not wired', async () => {
    await makeService(false).upsertConversion(rejectedRow());

    expect(ingestedPayload()).not.toHaveProperty('rejection_reason_type');
  });

  it('types an Optimise code and an AccessTrade cancel word from the partner payload (#3131 S1)', async () => {
    await makeService(true).upsertConversion(
      rejectedRow({
        source: 'optimise',
        affiliate_remarks: '',
        raw: {
          status: 'rejected',
          rejectionCode: 320,
          source: 'optimise_pull',
        },
      }),
    );
    expect(ingestedPayload().rejection_reason_type).toBe(
      'cancelled_or_returned',
    );

    await makeService(true).upsertConversion(
      rejectedRow({
        source: 'accesstrade',
        affiliate_remarks: '',
        raw: { status: 'cancel', source: 'accesstrade_pull' },
      }),
    );
    expect(ingestedPayload().rejection_reason_type).toBe(
      'cancelled_or_returned',
    );
    expect(unmappedModel.updateOne).not.toHaveBeenCalled();
  });
});
