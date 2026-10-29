import { Types } from 'mongoose';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { queryReturning } from 'src/test-support/query-returning';

import { ConversionIngestService } from './conversion-ingest.service';

/*
 * #3107 D3-B: a partner rejection of an order the member already sees as
 * Confirmed is written as a take-back line on the balance, and the order keeps
 * its status. The switch is read on every call. Off, the notice goes to the
 * lifecycle exactly as before.
 */

afterEach(() => {
  delete process.env.PARTNER_REVERSAL_LINE_ENABLED;
});

type Doc = Record<string, unknown>;

const USER_ID = 'aaaaaaaaaaaaaaaaaaaa3107';
const CONVERSION_ID = 900001;
const ROW_ID = new Types.ObjectId('64b000000000000000003107');
const NOW = new Date('2026-10-29T03:00:00.000Z');
const TAKE_BACK_KEY = 'partner-reversal:64b000000000000000003107:1:take_back';
const RESTORE_KEY = 'partner-reversal:64b000000000000000003107:1:restore';
const REJECT_POSTBACK = { adapter: 'postback', authoritative: false } as const;
const PULL = { adapter: 'authoritative_pull', authoritative: true } as const;
const FEE = { system: 20, max_cap: 100 };

// The operators the ledger writes use, with MongoDB's semantics for the one
// filter the take-back reads: a line by member and idempotency key.
function sameLine(line: Doc, userId: unknown, key: unknown): boolean {
  return (
    String(line.user_id) === String(userId) && line.idempotency_key === key
  );
}

describe('conversion ingest > partner reversal (#3107 D3-B)', () => {
  let storedRow: Doc;
  let lineDocs: Doc[];

  const conversionModel = {
    findOne: jest.fn(() => queryReturning(storedRow)),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn(async (_filter: Doc, _update: Doc) => ({
      matchedCount: 1,
      modifiedCount: 1,
    })),
  };
  const offerModel = {
    findOne: jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({ merchant_id: 77 }),
      }),
    }),
    find: jest.fn(() => ({ lean: async () => [] })),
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
  const feeRateModel = {
    findOne: jest.fn(() => queryReturning(FEE)),
  };
  const walletAdjustmentModel = {
    findOne: jest.fn((filter: Doc) =>
      queryReturning(
        typeof filter?.idempotency_key === 'string'
          ? (lineDocs.find((line) =>
              sameLine(line, filter.user_id, filter.idempotency_key),
            ) ?? null)
          : null,
      ),
    ),
    create: jest.fn(async (doc: Doc) => {
      if (
        lineDocs.some((line) =>
          sameLine(line, doc.user_id, doc.idempotency_key),
        )
      ) {
        throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
      }
      lineDocs.push(doc);
      return doc;
    }),
  };
  const sponsorAttribution = {
    observeConversion: jest.fn(async (_priced: Doc) => undefined),
  };

  // The 15 positional arguments: `walletAdjustmentModel` is the last one, and
  // a missing argument would leave the take-back off without failing a test.
  function makeService(): ConversionIngestService {
    return new ConversionIngestService(
      conversionModel as never,
      offerModel as never,
      deeplinkModel as never,
      userModel as never,
      lifecycle as unknown as QuestConversionLifecycleService,
      undefined,
      undefined,
      undefined,
      undefined,
      sponsorAttribution as never,
      undefined,
      undefined,
      undefined,
      feeRateModel as never,
      walletAdjustmentModel as never,
    );
  }

  const involveRow = (overrides: Doc = {}): Doc => ({
    conversion_id: CONVERSION_ID,
    offer_id: 10,
    merchant_id: 77,
    source: 'involve',
    offer_name: 'Shop TH - CPS',
    aff_sub1: `user_id:${USER_ID}`,
    conversion_status: 'approved',
    currency: 'THB',
    sale_amount: 1200,
    payout: 170,
    base_payout: 170,
    bonus_payout: 0,
    datetime_conversion: new Date('2026-10-20T00:00:00.000Z'),
    ...overrides,
  });

  const takeBackLine = (): Doc => ({
    user_id: new Types.ObjectId(USER_ID),
    idempotency_key: TAKE_BACK_KEY,
    type: 'debit',
    amount: 50,
    currency: 'THB',
  });

  const ingested = (): Doc => {
    const calls = lifecycle.ingest.mock.calls;
    return calls[calls.length - 1][0] as Doc;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    storedRow = involveRow({
      _id: ROW_ID,
      user_id: new Types.ObjectId(USER_ID),
      terms_fee_percent: 20,
      terms_max_cap: 50,
      createdAt: new Date('2026-10-20T00:05:00.000Z'),
    });
    lineDocs = [];
    feeRateModel.findOne.mockImplementation(() => queryReturning(FEE));
    lifecycle.ingest.mockReset().mockResolvedValue({
      outcome: 'legacy_applied',
      from_status: 'approved',
      to_status: 'rejected',
    });
  });

  it('switch on: a partner rejection of a Confirmed order writes the take-back line and never reaches the lifecycle', async () => {
    process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
    const service = makeService();
    const receipt = {} as never;

    await service.upsertConversion(
      involveRow({ conversion_status: 'rejected' }),
      REJECT_POSTBACK,
      { network: 'involve', word: 'rejected' },
      receipt,
    );

    expect(lifecycle.ingest).not.toHaveBeenCalled();
    expect((receipt as { outcome?: string }).outcome).toBe(
      'ignored_regression',
    );
    expect(lineDocs).toHaveLength(1);
    expect(lineDocs[0]).toMatchObject({
      type: 'debit',
      amount: 50,
      currency: 'THB',
    });
    expect(sponsorAttribution.observeConversion).toHaveBeenCalledTimes(1);
    expect(sponsorAttribution.observeConversion.mock.calls[0][0]).toMatchObject(
      { conversion_status: 'rejected' },
    );
    expect(conversionModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $set: expect.objectContaining({ partner_reversal_count: 1 }),
      }),
    );
  });

  it('switch off: the same notice goes to the lifecycle exactly as before', async () => {
    const service = makeService();
    const receipt = {} as never;

    await service.upsertConversion(
      involveRow({ conversion_status: 'rejected' }),
      REJECT_POSTBACK,
      { network: 'involve', word: 'rejected' },
      receipt,
    );

    expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
    expect(ingested()).toMatchObject({ conversion_status: 'rejected' });
    expect((receipt as { outcome?: string }).outcome).toBe('legacy_applied');
    expect(lineDocs).toHaveLength(0);
  });

  it('switch on: a repeat reversal is refused with no second line and no second sponsor call', async () => {
    process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
    storedRow = {
      ...storedRow,
      partner_reversal_open_at: new Date('2026-10-29T00:00:00Z'),
      partner_reversal_count: 1,
    };
    const service = makeService();
    const receipt = {} as never;

    await service.upsertConversion(
      involveRow({ conversion_status: 'rejected' }),
      REJECT_POSTBACK,
      { network: 'involve', word: 'rejected' },
      receipt,
    );

    expect(lifecycle.ingest).not.toHaveBeenCalled();
    expect((receipt as { outcome?: string }).outcome).toBe(
      'ignored_regression',
    );
    expect(lineDocs).toHaveLength(0);
    expect(sponsorAttribution.observeConversion).not.toHaveBeenCalled();
  });

  it('switch on: an order the line cannot price keeps the status move', async () => {
    process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
    feeRateModel.findOne.mockImplementation(() => queryReturning(null));
    const service = makeService();

    await service.upsertConversion(
      involveRow({ conversion_status: 'rejected' }),
      REJECT_POSTBACK,
      { network: 'involve', word: 'rejected' },
    );

    expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
    expect(lineDocs).toHaveLength(0);
  });

  it('switch on: the pull confirming a taken-back order restores the line, then writes the notice as before', async () => {
    process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
    storedRow = {
      ...storedRow,
      partner_reversal_open_at: NOW,
      partner_reversal_count: 1,
    };
    lineDocs.push(takeBackLine());
    const service = makeService();

    await service.upsertConversion(
      involveRow({ conversion_status: 'approved' }),
      PULL,
      { network: 'involve', word: 'approved' },
    );

    const credits = lineDocs.filter((line) => line.type === 'credit');
    expect(credits).toHaveLength(1);
    expect(credits[0]).toMatchObject({
      amount: 50,
      currency: 'THB',
      idempotency_key: RESTORE_KEY,
    });
    expect(conversionModel.updateOne).toHaveBeenCalledWith(expect.anything(), {
      $unset: { partner_reversal_open_at: '' },
    });
    expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
  });

  it('a feed cannot set the take-back marker', async () => {
    await makeService().upsertConversion(
      {
        ...involveRow({ conversion_status: 'pending' }),
        partner_reversal_open_at: new Date(),
        partner_reversal_count: 5,
      },
      REJECT_POSTBACK,
    );

    expect(ingested()).not.toHaveProperty('partner_reversal_open_at');
    expect(ingested()).not.toHaveProperty('partner_reversal_count');
  });

  it('a line-store error reaches the caller and nothing is written', async () => {
    process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
    walletAdjustmentModel.create.mockRejectedValueOnce(new Error('down'));
    const service = makeService();

    await expect(
      service.upsertConversion(
        involveRow({ conversion_status: 'rejected' }),
        REJECT_POSTBACK,
        { network: 'involve', word: 'rejected' },
      ),
    ).rejects.toThrow('down');
    expect(lifecycle.ingest).not.toHaveBeenCalled();
  });

  it('an admin write is never judged', async () => {
    process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
    const service = makeService();

    await service.upsertConversion(
      involveRow({ conversion_status: 'rejected' }),
      { adapter: 'admin' },
      { network: 'involve', word: 'rejected' },
    );

    expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
    expect(lineDocs).toHaveLength(0);
  });

  it('a postback approval of a taken-back order restores nothing', async () => {
    process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
    storedRow = {
      ...storedRow,
      partner_reversal_open_at: NOW,
      partner_reversal_count: 1,
    };
    lineDocs.push(takeBackLine());
    const service = makeService();

    await service.upsertConversion(
      involveRow({ conversion_status: 'approved' }),
      REJECT_POSTBACK,
      { network: 'involve', word: 'approved' },
    );

    expect(lineDocs).toHaveLength(1);
    const unsets = conversionModel.updateOne.mock.calls.filter(
      ([, update]) => update !== undefined && '$unset' in update,
    );
    expect(unsets).toHaveLength(0);
  });

  it('the line records the partner word, not the folded status', async () => {
    process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';

    await makeService().upsertConversion(
      involveRow({ conversion_status: 'rejected' }),
      REJECT_POSTBACK,
      { network: 'involve', word: 'reversed' },
    );

    expect(lineDocs[0]?.partner_reversal).toMatchObject({
      partner_status: 'reversed',
    });
  });

  it('a refused notice still answers with the payload, as a refused backwards move does', async () => {
    process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';

    const result = await makeService().upsertConversion(
      involveRow({ conversion_status: 'rejected' }),
      REJECT_POSTBACK,
      { network: 'involve', word: 'rejected' },
    );

    expect(lineDocs).toHaveLength(1);
    expect(result).toEqual(
      expect.objectContaining({ conversion_id: CONVERSION_ID }),
    );
  });

  it('with no sponsor module wired, a take-back still completes', async () => {
    process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
    const service = new ConversionIngestService(
      conversionModel as never,
      offerModel as never,
      deeplinkModel as never,
      userModel as never,
      lifecycle as unknown as QuestConversionLifecycleService,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      feeRateModel as never,
      walletAdjustmentModel as never,
    );
    const receipt = {} as never;

    await service.upsertConversion(
      involveRow({ conversion_status: 'rejected' }),
      REJECT_POSTBACK,
      { network: 'involve', word: 'rejected' },
      receipt,
    );

    expect(lineDocs).toHaveLength(1);
    expect((receipt as { outcome?: string }).outcome).toBe(
      'ignored_regression',
    );
    expect(lifecycle.ingest).not.toHaveBeenCalled();
  });
});
