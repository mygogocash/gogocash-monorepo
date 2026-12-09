import { ACTIVE_OFFER_FILTER } from './active-offer-filter';
import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  programmeDistinct,
  programmeRows,
} from 'src/test-support/offer-programme-rows';
import {
  customerLiveOfferClauses,
  customerLiveOfferFilter,
} from './customer-live-offer-filter';
import { OfferSchema } from './schemas/offer.schema';
import {
  assertCashbackAllowedAnswered,
  assertInvolveCardAllowsCashback,
  assertInvolveProgrammeAllowsCashback,
  assertInvolveWrappedProgrammeAllowsCashback,
  CASHBACK_ALLOWED_ALREADY_ANSWERED,
  CASHBACK_ALLOWED_CLAUSE,
  cashbackAllowedAnswerToSave,
  CASHBACK_ALLOWED_UNANSWERED,
  involveProgrammeForbidsCashback,
  isCashbackAllowedAnswered,
  isCashbackAllowedOffer,
  KNOWN_CASHBACK_DISALLOWED_PROGRAMMES,
  programmeForbidsCashbackFor,
} from './cashback-allowed';

/*
 * #2874: Involve lets us promote Shopee TH KOL (5030) on social media only.
 * Cashback is not allowed. `cashback_allowed: false` on an offer must keep it
 * out of every surface that serves or mints a cashback link, so switching the
 * programme back on by mistake cannot put cashback traffic on it again.
 *
 * The clause is written out literally here, not read from the module, so this
 * file pins the query shape the guard sends.
 */
const CLAUSE = { cashback_allowed: { $ne: false } };

describe('cashback_allowed guard (#2874)', () => {
  it('is an optional Boolean on the offer schema with no default, so legacy rows need no migration', () => {
    const path = OfferSchema.path('cashback_allowed');
    expect(path).toBeDefined();
    expect(path.instance).toBe('Boolean');
    expect(path.isRequired).toBeFalsy();
    expect(
      (path as unknown as { defaultValue?: unknown }).defaultValue,
    ).toBeUndefined();
  });

  it('is part of the shared liveness rule every browse and mint query spreads', () => {
    expect(ACTIVE_OFFER_FILTER).toMatchObject(CLAUSE);
    expect(CASHBACK_ALLOWED_CLAUSE).toEqual(CLAUSE);
  });

  it('is part of the customer catalogue rule that browse and GoGoTrack list from', () => {
    expect(customerLiveOfferClauses()).toMatchObject(CLAUSE);
    expect(customerLiveOfferFilter('TH')).toMatchObject(CLAUSE);
    expect(customerLiveOfferFilter(null)).toMatchObject(CLAUSE);
  });

  it('adds only the one clause: the rest of the liveness rule is unchanged', () => {
    expect(ACTIVE_OFFER_FILTER).toEqual({
      disabled: { $ne: true },
      status: { $nin: ['pending_review', 'rejected'] },
      partner_availability: { $ne: 'unavailable' },
      ...CLAUSE,
    });
    expect(customerLiveOfferClauses()).toEqual({
      disabled: { $ne: true },
      status: { $nin: ['pending_review', 'rejected'] },
      partner_availability: { $ne: 'unavailable' },
      ...CLAUSE,
    });
  });

  // #3112 leaves serving as it was: a new partner row is born null, but also
  // pending_review and switched off, so it is never served; the go-live gate
  // below, not this clause, keeps it out until an admin answers.
  it.each([
    [{}, true],
    [{ cashback_allowed: undefined }, true],
    [{ cashback_allowed: null }, true],
    [{ cashback_allowed: true }, true],
    [{ cashback_allowed: false }, false],
  ])('treats %p as allowed=%p, matching the $ne:false query', (offer, ok) => {
    expect(isCashbackAllowedOffer(offer)).toBe(ok);
  });

  /*
   * #3112 adds an admin answer with no default, but must not change what
   * customers see: a programme that is live today and was never answered
   * stays browsable and mintable. Only a "No" saved on the brand page takes
   * it out. Evaluated with MongoDB's rules for the two operators these
   * filters use: `$ne` and `$nin` both match a missing field.
   */
  describe('what customers see once the question exists (#3112)', () => {
    function matches(filter: Record<string, unknown>, row: object): boolean {
      return Object.entries(filter).every(([key, condition]) => {
        const value = (row as Record<string, unknown>)[key];
        const operators = condition as { $ne?: unknown; $nin?: unknown[] };
        if ('$ne' in operators) return value !== operators.$ne;
        if ('$nin' in operators) return !operators.$nin!.includes(value);
        throw new Error(`no evaluator for ${key}`);
      });
    }
    // A live row from before the question: the field is not there at all.
    const liveToday: {
      status: string;
      disabled: boolean;
      cashback_allowed?: boolean | null;
    } = { status: 'approved', disabled: false };
    const surfaces: Array<[string, Record<string, unknown>]> = [
      [
        'the liveness rule browse, spend and the mint spread',
        ACTIVE_OFFER_FILTER,
      ],
      ['the customer catalogue rule', customerLiveOfferClauses()],
    ];

    it.each(surfaces)(
      'a live programme that was never answered (missing or null) stays in %s',
      (_surface, filter) => {
        expect(matches(filter, liveToday)).toBe(true);
        expect(matches(filter, { ...liveToday, cashback_allowed: null })).toBe(
          true,
        );
        expect(isCashbackAllowedOffer(liveToday)).toBe(true);
      },
    );

    it.each(surfaces)(
      'answering "No" takes the programme out of %s',
      (_surface, filter) => {
        const answeredNo = { ...liveToday, cashback_allowed: false };
        expect(matches(filter, answeredNo)).toBe(false);
        expect(isCashbackAllowedOffer(answeredNo)).toBe(false);
        expect(matches(filter, { ...liveToday, cashback_allowed: true })).toBe(
          true,
        );
      },
    );
  });

  it.each([
    [true, true],
    [false, true],
    [null, false],
    [undefined, false],
    ['true', false],
  ])('counts %p as answered=%p (#3112)', (value, answered) => {
    expect(isCashbackAllowedAnswered(value)).toBe(answered);
  });

  it('refuses to approve or switch on an unanswered programme with a 409 and a code (#3112)', () => {
    for (const value of [null, undefined]) {
      let thrown: unknown;
      try {
        assertCashbackAllowedAnswered(value);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ConflictException);
      const response = (thrown as ConflictException).getResponse();
      expect(response).toMatchObject({
        statusCode: 409,
        code: CASHBACK_ALLOWED_UNANSWERED,
        message: expect.stringContaining('Partner allows cashback'),
      });
    }
    expect(() => assertCashbackAllowedAnswered(true)).not.toThrow();
    expect(() => assertCashbackAllowedAnswered(false)).not.toThrow();
  });

  // #3112 review M1: approve and attach may record the answer only while
  // none is stored. Changing a stored Yes/No is a brand page edit.
  it.each([
    [true, null, true],
    [false, null, false],
    [true, undefined, true],
    [true, true, undefined],
    [false, false, undefined],
    [undefined, null, undefined],
    [undefined, false, undefined],
    ['true', null, undefined],
  ])(
    'given the answer %p sent and %p stored > then it saves %p',
    (sent, stored, saved) => {
      expect(cashbackAllowedAnswerToSave(stored, sent)).toBe(saved);
    },
  );

  it.each([
    [true, false],
    [false, true],
  ])(
    'given the answer %p sent and a different %p stored > then it refuses with 409 and points to the brand page',
    (sent, stored) => {
      let thrown: unknown;
      try {
        cashbackAllowedAnswerToSave(stored, sent);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ConflictException);
      expect((thrown as ConflictException).getResponse()).toEqual({
        statusCode: 409,
        code: CASHBACK_ALLOWED_ALREADY_ANSWERED,
        message:
          'Change "Partner allows cashback" on the brand page. Approving or attaching cannot change an answer that is already saved.',
      });
    },
  );

  it('records Shopee TH KOL (Involve 5030) as confirmed, and the #3118 reports as unconfirmed', () => {
    expect(KNOWN_CASHBACK_DISALLOWED_PROGRAMMES).toContainEqual(
      expect.objectContaining({
        source: 'involve',
        offer_id: 5030,
        confirmed: true,
      }),
    );
    const reported = KNOWN_CASHBACK_DISALLOWED_PROGRAMMES.filter(
      (programme) => !programme.confirmed,
    ).map((programme) => programme.offer_id);
    expect(reported.sort((a, b) => a - b)).toEqual([
      1732, 3337, 4406, 4635, 4648,
    ]);
  });
});

/*
 * #3118: "Partner allows cashback: No" also stops links made before the flag.
 * Every path that hands a tracked link back calls this check, so its rule is
 * pinned here against the in-memory `exists` double.
 */
describe('assertInvolveProgrammeAllowsCashback (#3118)', () => {
  const OFFER_ID = 4635;
  const REFUSAL = {
    statusCode: 422,
    code: 'CASHBACK_NOT_ALLOWED',
    message:
      'This cashback program is not available right now. Please try another shop.',
  };

  function guard(rows: Record<string, unknown>[]) {
    const exists = jest.fn(programmeRows(rows));
    const offerModel = { exists } as never;
    return {
      exists,
      check: () => assertInvolveProgrammeAllowsCashback(offerModel, OFFER_ID),
    };
  }

  it('P1: resolves when no row flags the programme, after one flag query', async () => {
    const { exists, check } = guard([]);

    await expect(check()).resolves.toBeUndefined();
    expect(exists).toHaveBeenCalledTimes(1);
    expect(exists).toHaveBeenCalledWith({
      offer_id: OFFER_ID,
      source: { $in: ['involve', null] },
      cashback_allowed: false,
    });
  });

  it('P2: refuses an Involve row that says No with the owned mint 422', async () => {
    const { check } = guard([
      { source: 'involve', offer_id: OFFER_ID, cashback_allowed: false },
    ]);

    const error = await check().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect((error as UnprocessableEntityException).getResponse()).toEqual(
      REFUSAL,
    );
  });

  it('P3: refuses a legacy row with no source that says No', async () => {
    const { check } = guard([{ offer_id: OFFER_ID, cashback_allowed: false }]);

    await expect(check()).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it.each<[string, Record<string, unknown>]>([
    ['is missing', { source: 'involve', offer_id: OFFER_ID }],
    [
      'is null',
      { source: 'involve', offer_id: OFFER_ID, cashback_allowed: null },
    ],
    [
      'is true',
      { source: 'involve', offer_id: OFFER_ID, cashback_allowed: true },
    ],
  ])(
    'P4: resolves when the Involve row answers nothing or Yes (flag %s)',
    async (_label, row) => {
      const { check } = guard([row]);

      await expect(check()).resolves.toBeUndefined();
    },
  );

  it('P5: one No is enough beside an unanswered legacy row for the same offer id', async () => {
    const { check } = guard([
      { source: 'involve', offer_id: OFFER_ID, cashback_allowed: false },
      { offer_id: OFFER_ID },
    ]);

    await expect(check()).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('P6: only Involve rows decide, so manual and optimise rows that say No do not refuse', async () => {
    const { check } = guard([
      { source: 'manual', offer_id: OFFER_ID, cashback_allowed: false },
      { source: 'optimise', offer_id: OFFER_ID, cashback_allowed: false },
    ]);

    await expect(check()).resolves.toBeUndefined();
  });
});

/*
 * #3118: a manual link wraps a live Involve programme by `provider_offer_id`.
 * An in-place relinked Involve row keeps its catalogue `offer_id` and stores
 * the live programme in `provider_offer_id`, so the "No" can sit under either
 * id. One query matches both ids; the rows that count are the guard's.
 */
describe('assertInvolveWrappedProgrammeAllowsCashback (#3118)', () => {
  const PROGRAMME_ID = 4635;
  const CATALOGUE_ID = 2001;
  const REFUSAL = {
    statusCode: 422,
    code: 'CASHBACK_NOT_ALLOWED',
    message:
      'This cashback program is not available right now. Please try another shop.',
  };

  function wrapped(rows: Record<string, unknown>[]) {
    const exists = jest.fn(programmeRows(rows));
    const offerModel = { exists } as never;
    return {
      exists,
      check: () =>
        assertInvolveWrappedProgrammeAllowsCashback(offerModel, PROGRAMME_ID),
    };
  }

  it('W1: resolves when no row flags the programme, after one flag query that matches either id', async () => {
    const { exists, check } = wrapped([]);

    await expect(check()).resolves.toBeUndefined();
    expect(exists).toHaveBeenCalledTimes(1);
    expect(exists).toHaveBeenCalledWith({
      source: { $in: ['involve', null] },
      cashback_allowed: false,
      $or: [{ offer_id: PROGRAMME_ID }, { provider_offer_id: PROGRAMME_ID }],
    });
  });

  it('W2: refuses an Involve row on the programme id with the owned mint 422', async () => {
    const { check } = wrapped([
      { source: 'involve', offer_id: PROGRAMME_ID, cashback_allowed: false },
    ]);

    const error = await check().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect((error as UnprocessableEntityException).getResponse()).toEqual(
      REFUSAL,
    );
  });

  it('W3: refuses a relinked Involve row that keeps its catalogue id and stores the programme in provider_offer_id', async () => {
    const { check } = wrapped([
      {
        source: 'involve',
        offer_id: CATALOGUE_ID,
        provider_offer_id: PROGRAMME_ID,
        cashback_allowed: false,
      },
    ]);

    await expect(check()).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('W4: refuses a legacy row with no source that stores the programme in provider_offer_id', async () => {
    const { check } = wrapped([
      {
        offer_id: CATALOGUE_ID,
        provider_offer_id: PROGRAMME_ID,
        cashback_allowed: false,
      },
    ]);

    await expect(check()).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it.each(['manual', 'optimise'])(
    'W5: a %s row that says No does not refuse, on either id',
    async (source) => {
      const { check } = wrapped([
        {
          source,
          offer_id: CATALOGUE_ID,
          provider_offer_id: PROGRAMME_ID,
          cashback_allowed: false,
        },
        { source, offer_id: PROGRAMME_ID, cashback_allowed: false },
      ]);

      await expect(check()).resolves.toBeUndefined();
    },
  );

  it.each<[string, Record<string, unknown>]>([
    [
      'is missing',
      {
        source: 'involve',
        offer_id: CATALOGUE_ID,
        provider_offer_id: PROGRAMME_ID,
      },
    ],
    [
      'is null',
      {
        source: 'involve',
        offer_id: CATALOGUE_ID,
        provider_offer_id: PROGRAMME_ID,
        cashback_allowed: null,
      },
    ],
    [
      'is true',
      {
        source: 'involve',
        offer_id: CATALOGUE_ID,
        provider_offer_id: PROGRAMME_ID,
        cashback_allowed: true,
      },
    ],
  ])(
    'W6: resolves when the relinked Involve row answers nothing or Yes (flag %s)',
    async (_label, row) => {
      const { check } = wrapped([row]);

      await expect(check()).resolves.toBeUndefined();
    },
  );
});

/*
 * #3118 follow-up (fresh review of #4346): an in-place relinked Involve card
 * keeps its catalogue id and mints the programme in its provider_offer_id, so
 * the card check reads the programmes the card wraps as well as its own id.
 */
describe('assertInvolveCardAllowsCashback (#3118 follow-up)', () => {
  const CARD_ID = 120045;
  const PROGRAMME_ID = 4635;
  const REFUSAL = {
    statusCode: 422,
    code: 'CASHBACK_NOT_ALLOWED',
    message:
      'This cashback program is not available right now. Please try another shop.',
  };

  function card(rows: Record<string, unknown>[]) {
    const exists = jest.fn(programmeRows(rows));
    const distinct = jest.fn(programmeDistinct(rows));
    const offerModel = { exists, distinct } as never;
    return {
      exists,
      distinct,
      check: () => assertInvolveCardAllowsCashback(offerModel, CARD_ID),
    };
  }

  it('C1: resolves when nothing flags the card, after one card flag query and one distinct read of the programmes it wraps', async () => {
    const { exists, distinct, check } = card([
      { source: 'involve', offer_id: CARD_ID },
    ]);

    await expect(check()).resolves.toBeUndefined();
    expect(exists).toHaveBeenCalledTimes(1);
    expect(exists).toHaveBeenCalledWith({
      offer_id: CARD_ID,
      source: { $in: ['involve', null] },
      cashback_allowed: false,
    });
    expect(distinct).toHaveBeenCalledTimes(1);
    expect(distinct).toHaveBeenCalledWith('provider_offer_id', {
      offer_id: CARD_ID,
      source: { $in: ['involve', null] },
    });
  });

  it('C2: refuses a relinked card whose wrapped programme says No, though the card row says nothing', async () => {
    const { check } = card([
      {
        source: 'involve',
        offer_id: CARD_ID,
        provider_offer_id: PROGRAMME_ID,
        provider_merchant_id: 94635,
      },
      { source: 'involve', offer_id: PROGRAMME_ID, cashback_allowed: false },
    ]);

    const error = await check().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect((error as UnprocessableEntityException).getResponse()).toEqual(
      REFUSAL,
    );
  });

  it('C3: refuses a legacy card with no source whose wrapped programme says No', async () => {
    const { check } = card([
      { offer_id: CARD_ID, provider_offer_id: PROGRAMME_ID },
      { offer_id: PROGRAMME_ID, cashback_allowed: false },
    ]);

    await expect(check()).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it.each<[string, Record<string, unknown>]>([
    ['is missing', { source: 'involve', offer_id: PROGRAMME_ID }],
    [
      'is null',
      { source: 'involve', offer_id: PROGRAMME_ID, cashback_allowed: null },
    ],
    [
      'is true',
      { source: 'involve', offer_id: PROGRAMME_ID, cashback_allowed: true },
    ],
  ])(
    'C4: resolves when the wrapped programme row answers nothing or Yes (flag %s)',
    async (_label, programmeRow) => {
      const { check } = card([
        {
          source: 'involve',
          offer_id: CARD_ID,
          provider_offer_id: PROGRAMME_ID,
          provider_merchant_id: 94635,
        },
        programmeRow,
      ]);

      await expect(check()).resolves.toBeUndefined();
    },
  );

  it('C5: refuses a card whose own row says No, without reading the programmes it wraps', async () => {
    const { distinct, check } = card([
      {
        source: 'involve',
        offer_id: CARD_ID,
        provider_offer_id: PROGRAMME_ID,
        cashback_allowed: false,
      },
    ]);

    await expect(check()).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(distinct).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([
    ['the card id itself', CARD_ID],
    ['zero', 0],
    ['a negative number', -4635],
    ['a fraction', 46.35],
    ['a non-number', 'abc'],
  ])(
    'C6: ignores a card provider_offer_id that is not a programme id (%s)',
    async (_label, value) => {
      const { exists, check } = card([
        { source: 'involve', offer_id: CARD_ID, provider_offer_id: value },
        { source: 'involve', offer_id: PROGRAMME_ID, cashback_allowed: false },
      ]);

      await expect(check()).resolves.toBeUndefined();
      expect(exists).toHaveBeenCalledTimes(1);
    },
  );

  it("C6b: refuses a card whose provider_offer_id is the string '4635', which the mint reads as 4635", async () => {
    const { check } = card([
      { source: 'involve', offer_id: CARD_ID, provider_offer_id: '4635' },
      { source: 'involve', offer_id: PROGRAMME_ID, cashback_allowed: false },
    ]);

    await expect(check()).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it.each<[string, Record<string, unknown>[]]>([
    [
      'the second',
      [
        { source: 'involve', offer_id: CARD_ID, provider_offer_id: 5001 },
        { offer_id: CARD_ID, provider_offer_id: PROGRAMME_ID },
      ],
    ],
    [
      'the first',
      [
        {
          source: 'involve',
          offer_id: CARD_ID,
          provider_offer_id: PROGRAMME_ID,
        },
        { offer_id: CARD_ID, provider_offer_id: 5001 },
      ],
    ],
  ])(
    'C8: refuses a card when %s of the two programmes its rows wrap says No (#4414)',
    async (_label, cardRows) => {
      // A card has at most two Involve rows (source involve, and a legacy row
      // with no source), so it can wrap two programmes. Every one is read.
      const { exists, check } = card([
        ...cardRows,
        { source: 'involve', offer_id: 5001 },
        { source: 'involve', offer_id: PROGRAMME_ID, cashback_allowed: false },
      ]);

      await expect(check()).rejects.toBeInstanceOf(
        UnprocessableEntityException,
      );
      expect(exists).toHaveBeenCalledWith({
        offer_id: PROGRAMME_ID,
        source: { $in: ['involve', null] },
        cashback_allowed: false,
      });
    },
  );

  it('C7: resolves when only a manual row or another network says No', async () => {
    const { check } = card([
      { source: 'manual', offer_id: CARD_ID, provider_offer_id: PROGRAMME_ID },
      { source: 'involve', offer_id: CARD_ID },
      { source: 'optimise', offer_id: PROGRAMME_ID, cashback_allowed: false },
    ]);

    await expect(check()).resolves.toBeUndefined();
  });

  it('C9: checks multiple wrapped programme IDs concurrently once the card row clears', async () => {
    const seen: number[] = [];
    let releaseFirst: (() => void) | undefined;
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const fakeModel = {
      exists: jest.fn(async (filter: { offer_id: number }) => {
        seen.push(filter.offer_id);
        if (filter.offer_id === 5001) {
          await firstBlocked;
        }
        return null;
      }),
      distinct: jest.fn(async () => [5001, 5002]),
    };

    const pending = assertInvolveCardAllowsCashback(
      fakeModel as unknown as Parameters<
        typeof assertInvolveCardAllowsCashback
      >[0],
      CARD_ID,
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(seen).toEqual([CARD_ID, 5001, 5002]);
    releaseFirst?.();
    await expect(pending).resolves.toBeUndefined();
  });
});

describe('involveProgrammeForbidsCashback (#3118 follow-up)', () => {
  const PROGRAMME_ID = 4635;

  it.each<[string, Record<string, unknown>]>([
    [
      'under its own offer id',
      { source: 'involve', offer_id: PROGRAMME_ID, cashback_allowed: false },
    ],
    [
      'as the programme a relinked row wraps',
      {
        offer_id: 2001,
        provider_offer_id: PROGRAMME_ID,
        cashback_allowed: false,
      },
    ],
  ])('F1: says yes when an Involve row says No %s', async (_label, row) => {
    const exists = jest.fn(programmeRows([row]));

    await expect(
      involveProgrammeForbidsCashback({ exists } as never, PROGRAMME_ID),
    ).resolves.toBe(true);
    expect(exists).toHaveBeenCalledWith({
      source: { $in: ['involve', null] },
      cashback_allowed: false,
      $or: [{ offer_id: PROGRAMME_ID }, { provider_offer_id: PROGRAMME_ID }],
    });
  });

  it('F2: says no for another network, or for an Involve row that says Yes', async () => {
    const exists = jest.fn(
      programmeRows([
        { source: 'optimise', offer_id: PROGRAMME_ID, cashback_allowed: false },
        { source: 'involve', offer_id: PROGRAMME_ID, cashback_allowed: true },
      ]),
    );

    await expect(
      involveProgrammeForbidsCashback({ exists } as never, PROGRAMME_ID),
    ).resolves.toBe(false);
  });

  it('F3: a failed read rejects with the read error, so the manual-link check fails closed (#4414)', async () => {
    // The in-mint relink catches this error at its own call site (#4414). The
    // shared read must keep throwing for every other caller.
    const failure = Object.assign(new Error('operation exceeded time limit'), {
      name: 'MongoServerError',
      code: 50,
      codeName: 'MaxTimeMSExpired',
    });
    const exists = jest.fn().mockRejectedValue(failure);

    await expect(
      involveProgrammeForbidsCashback({ exists } as never, PROGRAMME_ID),
    ).rejects.toBe(failure);
    await expect(
      assertInvolveWrappedProgrammeAllowsCashback(
        { exists } as never,
        PROGRAMME_ID,
      ),
    ).rejects.toBe(failure);
  });
});

describe('programmeForbidsCashbackFor (#3118 item 5)', () => {
  const ROWS = [
    { source: 'involve', offer_id: 1732, cashback_allowed: false },
    { offer_id: 3337, cashback_allowed: false },
    { source: 'involve', offer_id: 4648, cashback_allowed: true },
    {
      source: 'involve',
      offer_id: 5555,
      provider_offer_id: 4648,
      cashback_allowed: false,
    },
    { source: 'accesstrade', offer_id: 777, cashback_allowed: false },
  ];

  it("C1: reads the programme's own Involve rows, legacy rows with no source included, in one exact query", async () => {
    const exists = jest.fn(programmeRows(ROWS));
    await expect(
      programmeForbidsCashbackFor({ exists } as never, 'involve', 1732),
    ).resolves.toBe(true);
    expect(exists).toHaveBeenCalledTimes(1);
    expect(exists).toHaveBeenCalledWith({
      offer_id: 1732,
      source: { $in: ['involve', null] },
      cashback_allowed: false,
    });
    await expect(
      programmeForbidsCashbackFor({ exists } as never, 'involve', 3337),
    ).resolves.toBe(true);
  });

  it('C2 (PIN): a No on a relinked card does not mark the programme it wraps', async () => {
    const exists = jest.fn(programmeRows(ROWS));
    await expect(
      programmeForbidsCashbackFor({ exists } as never, 'involve', 4648),
    ).resolves.toBe(false);
  });

  it("C3: reads only the order's own network", async () => {
    const exists = jest.fn(programmeRows(ROWS));
    await expect(
      programmeForbidsCashbackFor({ exists } as never, 'accesstrade', 777),
    ).resolves.toBe(true);
    expect(exists).toHaveBeenLastCalledWith({
      offer_id: 777,
      source: { $in: ['accesstrade'] },
      cashback_allowed: false,
    });
    await expect(
      programmeForbidsCashbackFor({ exists } as never, 'involve', 777),
    ).resolves.toBe(false);
    await expect(
      programmeForbidsCashbackFor({ exists } as never, 'optimise', 1732),
    ).resolves.toBe(false);
  });

  it('C4: reads a numeric text id as the number', async () => {
    const exists = jest.fn(programmeRows(ROWS));
    await expect(
      programmeForbidsCashbackFor({ exists } as never, 'involve', '1732'),
    ).resolves.toBe(true);
    expect(exists).toHaveBeenCalledWith(
      expect.objectContaining({ offer_id: 1732 }),
    );
  });

  it.each([0, -5, 1.5, Number.NaN, '', '  ', 'abc', null, undefined])(
    'C5 (PIN): an id of %p names no programme, so nothing is read',
    async (offerId) => {
      const exists = jest.fn(programmeRows(ROWS));
      await expect(
        programmeForbidsCashbackFor({ exists } as never, 'involve', offerId),
      ).resolves.toBe(false);
      expect(exists).not.toHaveBeenCalled();
    },
  );

  it('C6: a failed read rejects, so the ingest writes nothing (fails closed)', async () => {
    const failure = new Error('read failed');
    const exists = jest.fn().mockRejectedValue(failure);
    await expect(
      programmeForbidsCashbackFor({ exists } as never, 'involve', 1732),
    ).rejects.toBe(failure);
  });
});
