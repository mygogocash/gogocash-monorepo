import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { queryReturning } from 'src/test-support/query-returning';

import { ConversionIngestService } from './conversion-ingest.service';

/*
 * #3484 S1: every partner ingest records the partner's own status word before
 * the paid -> approved fold, `partner_paid_at` is written only by a guarded
 * write that never moves it, and a feed can set none of the server-owned
 * fields (the partner word, the paid time, any referral_bonus_* field).
 */

type Doc = Record<string, unknown>;

const USER_ID = 'aaaaaaaaaaaaaaaaaaaa3516';
const CONVERSION_ID = 900001;
const PAID_EVERY_TIME = { $exists: false };
const INVOLVE_SOURCE = { $in: ['involve', null] };

// The operators the ingest writes use, with MongoDB's semantics: `$in` holding
// null matches a missing or null field; `$ne: null` matches a present field.
function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Doc[]).some((part) => matches(doc, part));
    }
    const value = doc[key];
    if (
      condition !== null &&
      typeof condition === 'object' &&
      !(condition instanceof Date)
    ) {
      return Object.entries(condition as Doc).every(([operator, operand]) => {
        switch (operator) {
          case '$in':
            return (operand as unknown[]).some((option) =>
              option === null
                ? value === undefined || value === null
                : value === option,
            );
          case '$ne':
            return operand === null
              ? value !== undefined && value !== null
              : value !== operand;
          case '$exists':
            return (value !== undefined) === operand;
          default:
            throw new Error(`unsupported operator ${operator}`);
        }
      });
    }
    return value === condition;
  });
}

describe('conversion ingest > partner status (#3484 S1)', () => {
  const conversionModel = {
    findOne: jest.fn(() => queryReturning(null)),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn(),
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
      undefined,
      undefined,
      undefined,
      undefined,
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

  const POSTBACK = { adapter: 'postback', authoritative: false } as const;

  const ingested = (): Doc => {
    const calls = lifecycle.ingest.mock.calls;
    return calls[calls.length - 1][0] as Doc;
  };

  const partnerWrites = (): Doc[] =>
    conversionModel.updateOne.mock.calls.map(([filter]) => filter as Doc);

  beforeEach(() => {
    jest.clearAllMocks();
    conversionModel.updateOne
      .mockReset()
      .mockResolvedValue({ acknowledged: true });
    lifecycle.ingest
      .mockReset()
      .mockResolvedValue({ outcome: 'applied', transition_version: 1 });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('given an Involve paid notice, then the word and the paid time are written and the status stays folded', async () => {
    await makeService().upsertConversion(
      involveRow({ conversion_status: 'paid' }),
      POSTBACK,
      { network: 'involve', word: 'paid' },
    );

    expect(ingested().conversion_status).toBe('approved');
    expect(conversionModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        conversion_id: CONVERSION_ID,
        source: INVOLVE_SOURCE,
        partner_status: { $ne: 'paid' },
      }),
      { $set: { partner_status: 'paid' } },
    );
    expect(conversionModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        conversion_id: CONVERSION_ID,
        partner_paid_at: PAID_EVERY_TIME,
      }),
      { $set: { partner_paid_at: expect.any(Date) } },
    );
  });

  it('given an Involve approved notice, then the word is written and no paid time is', async () => {
    await makeService().upsertConversion(involveRow(), POSTBACK, {
      network: 'involve',
      word: 'approved',
    });

    expect(conversionModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ partner_status: { $ne: 'approved' } }),
      { $set: { partner_status: 'approved' } },
    );
    expect(partnerWrites().some((filter) => 'partner_paid_at' in filter)).toBe(
      false,
    );
  });

  it('keeps the first paid time through a later approved read and a second paid read', async () => {
    jest.useFakeTimers({ now: new Date('2026-10-20T04:00:00.000Z') });
    const store: Doc = {
      conversion_id: CONVERSION_ID,
      source: 'involve',
      conversion_status: 'approved',
    };
    lifecycle.ingest.mockImplementation(async (payload: Doc) => {
      Object.assign(store, payload);
      return { outcome: 'applied', transition_version: 1 };
    });
    conversionModel.updateOne.mockImplementation(
      async (filter: Doc, update: { $set: Doc }) => {
        const found = matches(store, filter);
        if (found) Object.assign(store, update.$set);
        return { matchedCount: found ? 1 : 0 };
      },
    );
    const service = makeService();

    await service.upsertConversion(
      involveRow({ conversion_status: 'paid' }),
      POSTBACK,
      { network: 'involve', word: 'paid' },
    );
    const firstPaidAt = store.partner_paid_at;
    expect(firstPaidAt).toBeInstanceOf(Date);

    jest.setSystemTime(new Date('2026-10-22T04:00:00.000Z'));
    await service.upsertConversion(involveRow(), POSTBACK, {
      network: 'involve',
      word: 'approved',
    });
    expect(store.partner_status).toBe('approved');
    expect(store.partner_paid_at).toEqual(firstPaidAt);

    jest.setSystemTime(new Date('2026-10-25T04:00:00.000Z'));
    await service.upsertConversion(
      involveRow({ conversion_status: 'paid' }),
      POSTBACK,
      { network: 'involve', word: 'paid' },
    );
    expect(store.partner_status).toBe('paid');
    expect(store.partner_paid_at).toEqual(firstPaidAt);
    expect(store.conversion_status).toBe('approved');
  });

  it('given an AccessTrade success notice, then its word is kept and no paid time is written', async () => {
    await makeService().upsertConversion(
      involveRow({ source: 'accesstrade' }),
      POSTBACK,
      { network: 'accesstrade', word: 'success' },
    );

    expect(conversionModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        conversion_id: CONVERSION_ID,
        source: 'accesstrade',
        partner_status: { $ne: 'success' },
      }),
      { $set: { partner_status: 'success' } },
    );
    expect(partnerWrites().some((filter) => 'partner_paid_at' in filter)).toBe(
      false,
    );
  });

  it('an Involve pull that reads paid writes the word and the paid time, and stores the status folded', async () => {
    await makeService().upsertFromAuthoritativePull(
      involveRow({ conversion_status: 'paid' }),
      'involve',
    );

    expect(ingested().conversion_status).toBe('approved');
    expect(conversionModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        conversion_id: CONVERSION_ID,
        source: INVOLVE_SOURCE,
        partner_status: { $ne: 'paid' },
      }),
      { $set: { partner_status: 'paid' } },
    );
    expect(conversionModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        conversion_id: CONVERSION_ID,
        partner_paid_at: PAID_EVERY_TIME,
      }),
      { $set: { partner_paid_at: expect.any(Date) } },
    );
  });

  it('an AccessTrade postback keeps the word its raw payload carries, before the fold', async () => {
    await makeService().upsertFromNetworkPostback(
      involveRow({
        source: 'accesstrade',
        conversion_status: 'approved',
        raw: { status: 'success', source: 'accesstrade_pull' },
      }),
      'accesstrade',
    );

    expect(conversionModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        conversion_id: CONVERSION_ID,
        source: 'accesstrade',
        partner_status: { $ne: 'success' },
      }),
      { $set: { partner_status: 'success' } },
    );
    expect(partnerWrites().some((filter) => 'partner_paid_at' in filter)).toBe(
      false,
    );
  });

  it('a feed payload cannot set the partner word, the paid time or any referral_bonus field', async () => {
    await makeService().upsertFromAuthoritativePull(
      involveRow({
        conversion_status: 'pending',
        partner_status: 'paid',
        partner_paid_at: new Date('2026-10-01T00:00:00.000Z'),
        referral_bonus_payout_key: 'referral:bonus:v1:source:forged',
        referral_bonus_source_conversion_id: 5,
      }),
      'involve',
    );

    const payload = ingested();
    expect(payload).not.toHaveProperty('partner_status');
    expect(payload).not.toHaveProperty('partner_paid_at');
    expect(payload).not.toHaveProperty('referral_bonus_payout_key');
    expect(payload).not.toHaveProperty('referral_bonus_source_conversion_id');
    expect(conversionModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ partner_status: { $ne: 'pending' } }),
      { $set: { partner_status: 'pending' } },
    );
    expect(partnerWrites().some((filter) => 'partner_paid_at' in filter)).toBe(
      false,
    );
  });

  it('a feed row named referral_bonus_conversion is quarantined, not stored as a bonus', async () => {
    await makeService().upsertFromAuthoritativePull(
      involveRow({
        offer_name: 'referral_bonus_conversion',
        conversion_status: 'approved',
      }),
      'involve',
    );

    expect(ingested()).toEqual(
      expect.objectContaining({
        conversion_status: 'quarantined',
        flag_reason: 'forged_referral_bonus_name',
      }),
    );
  });
});
