import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { queryReturning } from 'src/test-support/query-returning';

import { ConversionIngestService } from './conversion-ingest.service';
import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';

// #3107 D36: a test that pins the earlier postback rule sets the brake off
// itself; every other test runs with the guard on, as production does.
afterEach(() => {
  delete process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED;
});

/*
 * #3484 S1: every partner ingest records the partner's own status word before
 * the paid -> approved fold, `partner_paid_at` is written only by a guarded
 * write that never moves it, and a feed can set none of the server-owned
 * fields (the partner word, the paid time, any referral_bonus_* field).
 */

type Doc = Record<string, unknown>;

const USER_ID = 'aaaaaaaaaaaaaaaaaaaa3516';
const CONVERSION_ID = 900001;
const NO_PAID_TIME_YET = null;
const INVOLVE_SOURCE = { $in: ['involve', null] };

// The operators the ingest writes use, with MongoDB's semantics: `$in` holding
// null, and a bare null, match a missing or null field; `$ne: null` matches a
// present field; `$gte` compares a stored Date with a Date operand.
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
          case '$gte':
            return (
              value instanceof Date &&
              value.getTime() >= (operand as Date).getTime()
            );
          default:
            throw new Error(`unsupported operator ${operator}`);
        }
      });
    }
    return condition === null
      ? value === undefined || value === null
      : value === condition;
  });
}

// Applies an update to one row the way the database would: the filter must
// match the row, and a matched update applies its `$set`.
function storeUpdateOne(row: Doc) {
  return async (filter: Doc, update: { $set: Doc }) => {
    const found = matches(row, filter);
    if (found) Object.assign(row, update.$set);
    return { matchedCount: found ? 1 : 0, modifiedCount: found ? 1 : 0 };
  };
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

  function makeService(offers: unknown = offerModel): ConversionIngestService {
    return new ConversionIngestService(
      conversionModel as never,
      offers as never,
      new MongoConversionIngestAdapter(
        offers as never,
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
    conversionModel.findOne
      .mockReset()
      .mockImplementation(() => queryReturning(null));
    conversionModel.findOneAndUpdate.mockReset();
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
        partner_paid_at: NO_PAID_TIME_YET,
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
        partner_paid_at: NO_PAID_TIME_YET,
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

  // 18B (#4812), PIN (passes on main): the clawback marker is ours alone.
  it('a feed payload cannot open or count a referral bonus take-back', async () => {
    await makeService().upsertFromAuthoritativePull(
      involveRow({
        conversion_status: 'pending',
        referral_bonus_reversal_open_at: new Date('2026-10-01T00:00:00.000Z'),
        referral_bonus_reversal_count: 3,
      }),
      'involve',
    );

    const payload = ingested();
    expect(payload).not.toHaveProperty('referral_bonus_reversal_open_at');
    expect(payload).not.toHaveProperty('referral_bonus_reversal_count');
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

  it.each(['stale', 'quarantined', 'ignored_regression', 'excluded_synthetic'])(
    'a lifecycle outcome of %s writes no partner word (#3484 M2a)',
    async (outcome) => {
      lifecycle.ingest.mockResolvedValue({ outcome, transition_version: 1 });

      await makeService().upsertConversion(
        involveRow({ conversion_status: 'paid' }),
        POSTBACK,
        { network: 'involve', word: 'paid' },
      );

      expect(conversionModel.updateOne).not.toHaveBeenCalled();
    },
  );

  it('a row held in quarantine takes no partner word and no paid time (#3484 M2b)', async () => {
    const row: Doc = {
      conversion_id: CONVERSION_ID,
      source: 'involve',
      conversion_status: 'quarantined',
    };
    conversionModel.updateOne.mockImplementation(storeUpdateOne(row));

    await makeService().upsertConversion(
      involveRow({ conversion_status: 'paid' }),
      POSTBACK,
      { network: 'involve', word: 'paid' },
    );

    expect(row).not.toHaveProperty('partner_status');
    expect(row).not.toHaveProperty('partner_paid_at');
  });

  it('an Involve postback sends its query word through the lifecycle outcome gate (#3484 M2c)', async () => {
    // #3107 D36: pins the earlier postback rule, which the brake restores.
    process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED = 'false';
    conversionModel.findOne.mockImplementation(() =>
      queryReturning({ conversion_status: 'pending' }),
    );
    // A manual-binding lookup finds nothing, as it does for a plain Involve offer.
    const offers = {
      findOne: (filter: Doc) => ({
        select: () => ({
          lean: async () =>
            filter.source === 'manual' ? null : { merchant_id: 77 },
        }),
      }),
    };

    await makeService(offers).upsertFromPostback({
      conversion_id: String(CONVERSION_ID),
      offer_id: '10',
      status: 'paid',
      aff_sub: `user_id:${USER_ID}`,
      payout: '170',
      sale_amount: '1200',
    });

    expect(ingested().conversion_status).toBe('approved');
    expect(conversionModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        conversion_id: CONVERSION_ID,
        partner_status: { $ne: 'paid' },
      }),
      { $set: { partner_status: 'paid' } },
    );
  });

  it('the word write only reaches a row that is not quarantined (#3484 M2d)', async () => {
    await makeService().upsertConversion(
      involveRow({ conversion_status: 'paid' }),
      POSTBACK,
      { network: 'involve', word: 'paid' },
    );

    expect(conversionModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ conversion_status: { $ne: 'quarantined' } }),
      { $set: { partner_status: 'paid' } },
    );
  });

  it('stamps the paid time on a row that stores it as null (#3484 L2)', async () => {
    const row: Doc = {
      conversion_id: CONVERSION_ID,
      source: 'involve',
      conversion_status: 'approved',
      partner_paid_at: null,
    };
    conversionModel.updateOne.mockImplementation(storeUpdateOne(row));

    await makeService().upsertConversion(
      involveRow({ conversion_status: 'paid' }),
      POSTBACK,
      { network: 'involve', word: 'paid' },
    );

    expect(row.partner_paid_at).toBeInstanceOf(Date);
  });

  describe('approval time (#3107 D3)', () => {
    const BEFORE = new Date('2026-11-01T03:00:00.000Z');
    const approvalWrites = () =>
      conversionModel.updateOne.mock.calls.filter(
        ([filter]) => 'partner_approved_at' in (filter as Doc),
      );
    const NOW = new Date('2026-11-20T03:00:00.000Z');
    // The stored row as it reads after the ingest's own write: approved, and
    // created long before this ingest, so only the stamp's guards decide.
    const OLD_ROW = (): Doc => ({
      conversion_id: CONVERSION_ID,
      source: 'involve',
      conversion_status: 'approved',
      createdAt: new Date('2026-09-01T00:00:00.000Z'),
    });

    it('a legacy re-read that moves an existing pending row into approved stamps it, however old the row', async () => {
      jest.useFakeTimers({ now: NOW });
      const row = OLD_ROW();
      conversionModel.updateOne.mockImplementation(storeUpdateOne(row));
      lifecycle.ingest.mockResolvedValue({ outcome: 'legacy_applied' });

      await makeService().upsertConversion(involveRow(), POSTBACK, {
        network: 'involve',
        word: 'approved',
      });

      expect(row.partner_approved_at).toEqual(NOW);
    });

    it('a v2 move from pending to approved stamps an existing row created long before this ingest', async () => {
      jest.useFakeTimers({ now: NOW });
      const row = OLD_ROW();
      conversionModel.updateOne.mockImplementation(storeUpdateOne(row));
      lifecycle.ingest.mockResolvedValue({
        outcome: 'applied',
        from_status: 'pending',
        to_status: 'approved',
        transition_version: 2,
      });

      await makeService().upsertConversion(involveRow(), POSTBACK, {
        network: 'involve',
        word: 'approved',
      });

      expect(row.partner_approved_at).toEqual(NOW);
    });

    it('a legacy_applied approved notice stamps the approval time, guarded on approved and absent', async () => {
      lifecycle.ingest.mockResolvedValue({ outcome: 'legacy_applied' });

      await makeService().upsertConversion(involveRow(), POSTBACK, {
        network: 'involve',
        word: 'approved',
      });

      expect(conversionModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          conversion_id: CONVERSION_ID,
          source: INVOLVE_SOURCE,
          conversion_status: { $in: ['approved', 'paid'] },
          partner_approved_at: null,
        }),
        { $set: { partner_approved_at: expect.any(Date) } },
      );
    });

    it('a duplicate approved notice never stamps, so a row approved before the stamp existed stays unstamped', async () => {
      lifecycle.ingest.mockResolvedValue({ outcome: 'duplicate' });

      await makeService().upsertConversion(involveRow(), POSTBACK, {
        network: 'involve',
        word: 'approved',
      });

      expect(approvalWrites()).toHaveLength(0);
      expect(conversionModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ partner_status: { $ne: 'approved' } }),
        { $set: { partner_status: 'approved' } },
      );
    });

    it('a pending notice never stamps', async () => {
      lifecycle.ingest.mockResolvedValue({ outcome: 'legacy_applied' });

      await makeService().upsertConversion(
        involveRow({ conversion_status: 'pending' }),
        POSTBACK,
        { network: 'involve', word: 'pending' },
      );

      expect(approvalWrites()).toHaveLength(0);
    });

    it('a v2 move from pending to approved stamps; approved to approved does not', async () => {
      lifecycle.ingest.mockResolvedValue({
        outcome: 'applied',
        from_status: 'pending',
        to_status: 'approved',
        transition_version: 2,
      });
      await makeService().upsertConversion(involveRow(), POSTBACK, {
        network: 'involve',
        word: 'approved',
      });
      expect(approvalWrites()).toHaveLength(1);

      conversionModel.updateOne.mockClear();
      lifecycle.ingest.mockResolvedValue({
        outcome: 'applied',
        from_status: 'approved',
        to_status: 'approved',
        transition_version: 3,
      });
      await makeService().upsertConversion(involveRow(), POSTBACK, {
        network: 'involve',
        word: 'approved',
      });
      expect(approvalWrites()).toHaveLength(0);
    });

    it('a pre-v2 row whose first v2 re-read is approved gets no approval time', async () => {
      const row: Doc = {
        conversion_id: CONVERSION_ID,
        source: 'involve',
        conversion_status: 'approved',
        createdAt: new Date('2026-09-01T00:00:00.000Z'),
      };
      conversionModel.updateOne.mockImplementation(storeUpdateOne(row));
      lifecycle.ingest.mockResolvedValue({
        outcome: 'applied',
        to_status: 'approved',
        transition_version: 1,
      });

      await makeService().upsertConversion(involveRow(), POSTBACK, {
        network: 'involve',
        word: 'approved',
      });

      expect(row.partner_approved_at).toBeUndefined();
    });

    it('a v2 approval that names no prior status stamps a row this ingest first stored', async () => {
      const FIRST_STORED = new Date('2026-10-28T03:00:00.000Z');
      jest.useFakeTimers({ now: FIRST_STORED });
      const row: Doc = {
        conversion_id: CONVERSION_ID,
        source: 'involve',
        conversion_status: 'approved',
        createdAt: FIRST_STORED,
      };
      conversionModel.updateOne.mockImplementation(storeUpdateOne(row));
      lifecycle.ingest.mockResolvedValue({
        outcome: 'applied',
        to_status: 'approved',
        transition_version: 1,
      });

      await makeService().upsertConversion(involveRow(), POSTBACK, {
        network: 'involve',
        word: 'approved',
      });

      expect(row.partner_approved_at).toEqual(FIRST_STORED);
    });

    it('a v2 outcome whose to_status is pending never stamps, even when the stored row reads approved', async () => {
      lifecycle.ingest.mockResolvedValue({
        outcome: 'applied',
        from_status: 'pending',
        to_status: 'pending',
        transition_version: 2,
      });

      await makeService().upsertConversion(involveRow(), POSTBACK, {
        network: 'involve',
        word: 'approved',
      });

      expect(approvalWrites()).toHaveLength(0);
    });

    it('an Involve paid notice that first stores the row stamps the approval time and the paid time', async () => {
      lifecycle.ingest.mockResolvedValue({ outcome: 'legacy_applied' });

      await makeService().upsertConversion(
        involveRow({ conversion_status: 'paid' }),
        POSTBACK,
        { network: 'involve', word: 'paid' },
      );

      expect(
        partnerWrites().filter((filter) => 'partner_paid_at' in filter),
      ).toHaveLength(1);
      expect(approvalWrites()).toHaveLength(1);
    });

    it('keeps the first approval time through a later transition into approved', async () => {
      const row: Doc = {
        conversion_id: CONVERSION_ID,
        source: 'involve',
        conversion_status: 'approved',
        partner_approved_at: BEFORE,
      };
      conversionModel.updateOne.mockImplementation(storeUpdateOne(row));
      lifecycle.ingest.mockResolvedValue({ outcome: 'legacy_applied' });

      await makeService().upsertConversion(involveRow(), POSTBACK, {
        network: 'involve',
        word: 'approved',
      });

      expect(row.partner_approved_at).toEqual(BEFORE);
    });

    it('a feed payload cannot set the approval time', async () => {
      await makeService().upsertConversion(
        involveRow({
          partner_approved_at: new Date('2020-01-01T00:00:00.000Z'),
        }),
        POSTBACK,
        { network: 'involve', word: 'approved' },
      );

      expect(ingested()).not.toHaveProperty('partner_approved_at');
    });

    it('an AccessTrade transition into approved stamps on its own source', async () => {
      lifecycle.ingest.mockResolvedValue({ outcome: 'legacy_applied' });

      await makeService().upsertConversion(
        involveRow({ source: 'accesstrade' }),
        POSTBACK,
        { network: 'accesstrade', word: 'success' },
      );

      expect(approvalWrites()).toEqual([
        [
          expect.objectContaining({ source: 'accesstrade' }),
          { $set: { partner_approved_at: expect.any(Date) } },
        ],
      ]);
    });

    it.each([
      'stale',
      'quarantined',
      'ignored_regression',
      'excluded_synthetic',
    ])('a %s outcome writes no approval time', async (outcome) => {
      lifecycle.ingest.mockResolvedValue({ outcome, transition_version: 1 });

      await makeService().upsertConversion(
        involveRow({ conversion_status: 'paid' }),
        POSTBACK,
        { network: 'involve', word: 'paid' },
      );

      expect(approvalWrites()).toHaveLength(0);
    });
  });

  describe('a rejected partner word write (#3484 M1)', () => {
    const WORD_REJECTED = 'partner word write rejected';
    const previousEnv = process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
    const OFFER = {
      offer_id: 42,
      source: 'involve',
      max_cap: 50,
      commission_store: 2.94,
    };
    let row: Doc;
    let offers: Record<string, jest.Mock>;
    let feeRateModel: Record<string, jest.Mock>;
    let sponsor: Record<string, jest.Mock>;
    let provisional: Record<string, jest.Mock>;

    beforeEach(() => {
      process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = '2026-10-01T00:00:00.000Z';
      row = {};
      // The stored row exists once the write has inserted it, as in the database.
      conversionModel.findOne.mockImplementation(() =>
        queryReturning(row._id === undefined ? null : { ...row }),
      );
      offers = {
        find: jest.fn(() => ({ lean: async () => [{ ...OFFER }] })),
        findOne: jest.fn(() => ({
          select: () => ({ lean: async () => null }),
          lean: async () => null,
        })),
      };
      feeRateModel = {
        findOne: jest.fn(() => ({
          lean: async () => ({ system: 30, max_cap: 1000 }),
        })),
      };
      sponsor = { observeConversion: jest.fn().mockResolvedValue(undefined) };
      provisional = {
        enabledForIngestion: jest.fn(() => true),
        enqueuePersistedConversion: jest.fn().mockResolvedValue(undefined),
      };
    });

    afterEach(() => {
      if (previousEnv === undefined) {
        delete process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
      } else {
        process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = previousEnv;
      }
    });

    // The constructor arguments after the lifecycle service, in order: analytics,
    // notifications, activation events, provisional score, sponsor observer, tap
    // linker, partner notices, rejection reasons, fee rate.
    function makeFullService(withLifecycle: boolean): ConversionIngestService {
      return new ConversionIngestService(
        conversionModel as never,
        offers as never,
        new MongoConversionIngestAdapter(
          offers as never,
          deeplinkModel as never,
          conversionModel as never,
          undefined as never,
          undefined as never,
          userModel as never,
          feeRateModel as never,
        ),
        userModel as never,
        (withLifecycle ? lifecycle : undefined) as never,
        undefined,
        undefined,
        undefined,
        provisional as never,
        sponsor as never,
        undefined,
        undefined,
        undefined,
        feeRateModel as never,
      );
    }

    // Only the partner-word write fails; every other write lands in `row`.
    function rejectWordWrite() {
      const apply = storeUpdateOne(row);
      return async (filter: Doc, update: { $set: Doc }) => {
        if ('partner_status' in update.$set) throw new Error(WORD_REJECTED);
        return apply(filter, update);
      };
    }

    const purchase = () =>
      involveRow({ offer_id: 42, conversion_status: 'paid' });

    it('the lifecycle branch finishes the upsize snapshot, the purchase terms, the score and the sponsor observation first', async () => {
      lifecycle.ingest.mockImplementation(async (payload: Doc) => {
        Object.assign(row, { _id: 'row-1', createdAt: new Date() }, payload);
        return { outcome: 'applied', transition_version: 1 };
      });
      conversionModel.updateOne.mockImplementation(rejectWordWrite());

      await expect(
        makeFullService(true).upsertConversion(purchase(), POSTBACK, {
          network: 'involve',
          word: 'paid',
        }),
      ).rejects.toThrow(WORD_REJECTED);

      expect(row).toHaveProperty('upsize_snapshot_at');
      expect(row).toHaveProperty('terms_fee_percent', 30);
      expect(sponsor.observeConversion).toHaveBeenCalledTimes(1);
      expect(provisional.enqueuePersistedConversion).toHaveBeenCalledTimes(1);
    });

    it('the direct-write branch finishes the upsize snapshot, the purchase terms and the score first', async () => {
      conversionModel.findOneAndUpdate.mockImplementation(
        async (_filter: Doc, write: Doc) => {
          Object.assign(row, { _id: 'row-1', createdAt: new Date() }, write);
          return row;
        },
      );
      conversionModel.updateOne.mockImplementation(rejectWordWrite());

      await expect(
        makeFullService(false).upsertConversion(purchase(), POSTBACK, {
          network: 'involve',
          word: 'paid',
        }),
      ).rejects.toThrow(WORD_REJECTED);

      expect(row).toHaveProperty('upsize_snapshot_at');
      expect(row).toHaveProperty('terms_fee_percent', 30);
      expect(provisional.enqueuePersistedConversion).toHaveBeenCalledTimes(1);
    });

    it('the lifecycle branch stamps the approval time before the word write fails (#3107 D3)', async () => {
      lifecycle.ingest.mockImplementation(async (payload: Doc) => {
        Object.assign(row, { _id: 'row-1', createdAt: new Date() }, payload);
        return { outcome: 'applied', transition_version: 1 };
      });
      conversionModel.updateOne.mockImplementation(rejectWordWrite());

      await expect(
        makeFullService(true).upsertConversion(purchase(), POSTBACK, {
          network: 'involve',
          word: 'paid',
        }),
      ).rejects.toThrow(WORD_REJECTED);

      // The re-send that recovers the word comes back `duplicate`, which never
      // stamps, so the stamp must already be on the row.
      expect(row.partner_approved_at).toBeInstanceOf(Date);
    });
  });
});
