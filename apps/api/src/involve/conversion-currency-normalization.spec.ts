import {
  normalizeConversionCurrency,
  type FxToUsd,
} from './conversion-currency-normalization';

const NOW = new Date('2026-08-15T00:00:00.000Z');

function fxReturning(rate: number | null): FxToUsd {
  return async () => ({
    usdAmount: rate === null ? null : rate,
    exchangeRate: rate,
  });
}

const fxUnavailable: FxToUsd = async () => ({
  usdAmount: null,
  exchangeRate: null,
});

describe('normalizeConversionCurrency', () => {
  it.each(['THB', 'USD', 'thb', ' usd '])(
    'passes ledger currency %s through with canonical casing only',
    async (currency) => {
      const result = await normalizeConversionCurrency(
        { conversion_id: 1, currency, payout: 70, sale_amount: 1000 },
        fxUnavailable, // must never be needed for ledger currencies
        null,
        NOW,
      );
      expect(result.outcome).toBe('ledger');
      if (result.outcome !== 'ledger') return;
      expect(result.conversion.currency).toBe(currency.trim().toUpperCase());
      expect(result.conversion.payout).toBe(70);
      expect(result.conversion.original_currency).toBeUndefined();
    },
  );

  it('treats an absent currency as THB (historical mapper fallback)', async () => {
    const result = await normalizeConversionCurrency(
      { conversion_id: 1, payout: 70 },
      fxUnavailable,
      null,
      NOW,
    );
    expect(result.outcome).toBe('ledger');
    if (result.outcome !== 'ledger') return;
    expect(result.conversion.currency).toBe('THB');
  });

  it('converts a VND conversion to USD and persists the audit trail', async () => {
    const result = await normalizeConversionCurrency(
      {
        conversion_id: 9,
        currency: 'VND',
        payout: 250_000, // VND is zero-decimal: integer amounts
        sale_amount: 5_000_000,
      },
      fxReturning(0.00004),
      null,
      NOW,
    );
    expect(result.outcome).toBe('converted');
    if (result.outcome !== 'converted') return;
    expect(result.conversion).toMatchObject({
      currency: 'USD',
      payout: 10,
      sale_amount: 200,
      original_currency: 'VND',
      original_payout: 250_000,
      original_sale_amount: 5_000_000,
      ingest_fx_rate: 0.00004,
      ingest_fx_at: NOW,
    });
  });

  it('converts a PHP conversion to USD and persists the audit trail', async () => {
    const result = await normalizeConversionCurrency(
      {
        conversion_id: 10,
        currency: 'PHP',
        payout: 1_250.5, // PHP is 2-decimal: centavo amounts
        sale_amount: 12_500.75,
      },
      fxReturning(0.0175),
      null,
      NOW,
    );
    expect(result.outcome).toBe('converted');
    if (result.outcome !== 'converted') return;
    expect(result.conversion).toMatchObject({
      currency: 'USD',
      // Micro-USD cut (#3106): the raw product is 21.883750000000003 and
      // must land on exact 21.88375, not a float artifact and not a 2-decimal
      // truncation.
      payout: 21.88375,
      sale_amount: 218.763125,
      original_currency: 'PHP',
      original_payout: 1_250.5,
      original_sale_amount: 12_500.75,
      ingest_fx_rate: 0.0175,
      ingest_fx_at: NOW,
    });
  });

  it('defers a row when FX is down: original currency and amounts, never zero (#3097)', async () => {
    const result = await normalizeConversionCurrency(
      { conversion_id: 9, currency: 'PHP', payout: 500, sale_amount: 2000 },
      fxUnavailable,
      null,
      NOW,
    );
    expect(result.outcome).toBe('deferred');
    if (result.outcome !== 'deferred') return;
    expect(result.currency).toBe('PHP');
    expect(result.conversion).toMatchObject({
      currency: 'PHP',
      payout: 500,
      sale_amount: 2000,
      original_currency: 'PHP',
      original_payout: 500,
      original_sale_amount: 2000,
      ingest_fx_pending: true,
    });
    // No rate was applied, so none is recorded.
    expect(result.conversion.ingest_fx_rate).toBeUndefined();
    expect(result.conversion.ingest_fx_at).toBeUndefined();
  });

  it('still refuses non-numeric money while FX is down: retrying cannot help (#3097)', async () => {
    const result = await normalizeConversionCurrency(
      { conversion_id: 9, currency: 'PHP', payout: 'n/a' },
      fxUnavailable,
      null,
      NOW,
    );
    expect(result).toEqual({ outcome: 'unpriceable', currency: 'PHP' });
  });

  it('fills USD on a previously deferred row once a rate returns (#3097)', async () => {
    const result = await normalizeConversionCurrency(
      { conversion_id: 9, currency: 'PHP', payout: 100 },
      fxReturning(0.0175),
      { original_currency: 'PHP', ingest_fx_pending: true },
      NOW,
    );
    expect(result.outcome).toBe('converted');
    if (result.outcome !== 'converted') return;
    expect(result.conversion).toMatchObject({
      currency: 'USD',
      payout: 1.75,
      original_currency: 'PHP',
      original_payout: 100,
      ingest_fx_rate: 0.0175,
      ingest_fx_pending: false,
    });
  });

  it('never reuses a leftover pin on a deferred row: it belongs to an earlier currency (#3097)', async () => {
    const result = await normalizeConversionCurrency(
      { conversion_id: 9, currency: 'PHP', payout: 100 },
      fxReturning(0.0175),
      // A row once priced in VND, then deferred in PHP with FX down.
      {
        original_currency: 'PHP',
        ingest_fx_rate: 0.00004,
        ingest_fx_pending: true,
      },
      NOW,
    );
    expect(result.outcome).toBe('converted');
    if (result.outcome !== 'converted') return;
    expect(result.rate).toBe(0.0175);
  });

  it('reuses the rate pinned at first ingest on re-pulls (no repricing drift)', async () => {
    const freshQuoteMustNotBeUsed = fxReturning(0.03);
    const result = await normalizeConversionCurrency(
      { conversion_id: 9, currency: 'PHP', payout: 100 },
      freshQuoteMustNotBeUsed,
      { original_currency: 'PHP', ingest_fx_rate: 0.0175 },
      NOW,
    );
    expect(result.outcome).toBe('converted');
    if (result.outcome !== 'converted') return;
    expect(result.rate).toBe(0.0175);
    expect(result.conversion.payout).toBeCloseTo(1.75);
  });

  it('re-prices at a fresh rate when the provider changed the currency', async () => {
    const result = await normalizeConversionCurrency(
      { conversion_id: 9, currency: 'PHP', payout: 100 },
      fxReturning(0.0175),
      { original_currency: 'VND', ingest_fx_rate: 0.00004 },
      NOW,
    );
    expect(result.outcome).toBe('converted');
    if (result.outcome !== 'converted') return;
    expect(result.rate).toBe(0.0175);
  });

  it('refuses to price non-numeric monetary fields', async () => {
    const result = await normalizeConversionCurrency(
      { conversion_id: 9, currency: 'VND', payout: 'not-a-number' },
      fxReturning(0.00004),
      null,
      NOW,
    );
    expect(result).toEqual({ outcome: 'unpriceable', currency: 'VND' });
  });

  it('skips absent monetary fields without inventing zeros', async () => {
    const result = await normalizeConversionCurrency(
      { conversion_id: 9, currency: 'VND', payout: 250_000 },
      fxReturning(0.00004),
      null,
      NOW,
    );
    expect(result.outcome).toBe('converted');
    if (result.outcome !== 'converted') return;
    expect(result.conversion.sale_amount).toBeUndefined();
    expect(result.conversion.original_sale_amount).toBeUndefined();
  });
});

// #3106: a converted amount is cut toward zero to whole micro-USD, never
// rounded, and a re-pull never re-prices what an earlier ingest stored.
describe('normalizeConversionCurrency cuts, never rounds (#3106)', () => {
  async function convertedPayout(
    conversion: Record<string, unknown>,
    fx: FxToUsd,
    existing?: Parameters<typeof normalizeConversionCurrency>[2],
  ): Promise<unknown> {
    const result = await normalizeConversionCurrency(
      conversion,
      fx,
      existing,
      NOW,
    );
    if (result.outcome !== 'converted') {
      throw new Error(`expected converted, got ${result.outcome}`);
    }
    return result.conversion.payout;
  }

  it('cuts every converted amount toward zero at micro-USD, never rounding up', async () => {
    const result = await normalizeConversionCurrency(
      {
        conversion_id: 1,
        currency: 'VND',
        payout: 123_456,
        sale_amount: 123_459,
        base_payout: 123_456,
        bonus_payout: 123_459,
      },
      fxReturning(0.0000393),
      undefined,
      NOW,
    );
    expect(result.outcome).toBe('converted');
    if (result.outcome !== 'converted') {
      throw new Error(`expected converted, got ${result.outcome}`);
    }
    expect(result.conversion).toMatchObject({
      payout: 4.85182,
      sale_amount: 4.851938,
      base_payout: 4.85182,
      bonus_payout: 4.851938,
    });
    expect(
      await convertedPayout(
        { conversion_id: 2, currency: 'VND', payout: -123_456 },
        fxReturning(0.0000393),
      ),
    ).toBe(-4.85182);
  });

  it('settles float noise before the cut, so a whole micro-USD is never lost', async () => {
    expect(
      await convertedPayout(
        { conversion_id: 3, currency: 'PHP', payout: 147 },
        fxReturning(0.028),
      ),
    ).toBe(4.116);
    expect(
      await convertedPayout(
        { conversion_id: 4, currency: 'VND', payout: 13 },
        fxReturning(0.000039),
      ),
    ).toBe(0.000507);
    // 125,243,440 x 0.0000393 is 4922.0671919999995: x 1e6 is 4922067191.999999,
    // which a six-place cut takes to 4922.067191 instead of 4922.067192.
    expect(
      await convertedPayout(
        { conversion_id: 8, currency: 'VND', payout: 125_243_440 },
        fxReturning(0.0000393),
      ),
    ).toBe(4922.067192);
  });

  it('never stores -0 for a tiny negative amount', async () => {
    // -0.01 x 0.0000393 x 1e6 is -0.393: Math.trunc returns -0, which toBe
    // rejects against 0 (Object.is), so the zero guard must return +0.
    expect(
      await convertedPayout(
        { conversion_id: 10, currency: 'VND', payout: -0.01 },
        fxReturning(0.0000393),
      ),
    ).toBe(0);
  });

  it('keeps the USD amount an earlier ingest stored at the pinned rate, so a re-pull never re-prices it', async () => {
    expect(
      await convertedPayout(
        { conversion_id: 5, currency: 'VND', payout: 123_456 },
        fxUnavailable,
        {
          original_currency: 'VND',
          ingest_fx_rate: 0.0000393,
          payout: 4.851821,
        },
      ),
    ).toBe(4.851821);
  });

  it('keeps a cut amount stored after #3106 on a re-pull', async () => {
    expect(
      await convertedPayout(
        { conversion_id: 5, currency: 'VND', payout: 123_456 },
        fxUnavailable,
        {
          original_currency: 'VND',
          ingest_fx_rate: 0.0000393,
          payout: 4.85182,
        },
      ),
    ).toBe(4.85182);
  });

  it('keeps every stored USD amount on a re-pull at the pinned rate, not only payout', async () => {
    const result = await normalizeConversionCurrency(
      {
        conversion_id: 11,
        currency: 'VND',
        payout: 123_456,
        sale_amount: 123_459,
      },
      fxUnavailable,
      {
        original_currency: 'VND',
        ingest_fx_rate: 0.0000393,
        payout: 4.851821,
        sale_amount: 4.851939,
      },
      NOW,
    );
    expect(result.outcome).toBe('converted');
    if (result.outcome !== 'converted') {
      throw new Error(`expected converted, got ${result.outcome}`);
    }
    // 123,459 x 0.0000393 x 1e6 is 4851938.7: the stored 4.851939 is kept,
    // where a fresh cut would give 4.851938.
    expect(result.conversion).toMatchObject({
      payout: 4.851821,
      sale_amount: 4.851939,
    });
  });

  it('cuts a changed partner amount even at the pinned rate', async () => {
    expect(
      await convertedPayout(
        { conversion_id: 5, currency: 'VND', payout: 123_459 },
        fxUnavailable,
        {
          original_currency: 'VND',
          ingest_fx_rate: 0.0000393,
          payout: 4.851821,
        },
      ),
    ).toBe(4.851938);
  });

  it('never keeps a stored amount priced in another currency', async () => {
    expect(
      await convertedPayout(
        { conversion_id: 6, currency: 'VND', payout: 123_456 },
        fxReturning(0.0000393),
        {
          original_currency: 'PHP',
          ingest_fx_rate: 0.0175,
          payout: 4.851821,
        },
      ),
    ).toBe(4.85182);
  });

  it('never keeps an amount stored while the row waited for a rate', async () => {
    expect(
      await convertedPayout(
        { conversion_id: 7, currency: 'VND', payout: 123_456 },
        fxReturning(0.0000393),
        {
          original_currency: 'VND',
          ingest_fx_pending: true,
          ingest_fx_rate: 0.0000393,
          payout: 4.851821,
        },
      ),
    ).toBe(4.85182);
  });
});

/**
 * #3097 — which rate priced the row: written with a fresh rate, never on a
 * re-pull at the pinned rate, never from the incoming payload.
 */
describe('normalizeConversionCurrency records which rate priced the row (#3097)', () => {
  const BOT_SOURCE = 'bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE';
  const FREE_SOURCE = 'exchangerate-api.com/v4/latest';
  const SOURCE_FIELDS = [
    'ingest_fx_source',
    'ingest_fx_bot_day',
    'ingest_fx_last_good',
  ];
  const FORGED = {
    ingest_fx_source: 'forged-by-feed',
    ingest_fx_bot_day: '1999-01-01',
    ingest_fx_last_good: false,
  };

  function fxWithSource(
    rate: number,
    fxSource: {
      provider: string | null;
      botDay: string | null;
      lastGood: boolean;
    },
  ): FxToUsd {
    return async () => ({ usdAmount: rate, exchangeRate: rate, fxSource });
  }

  function presentSourceFields(conversion: Record<string, unknown>): string[] {
    return SOURCE_FIELDS.filter((field) => field in conversion);
  }

  it('given a fresh Bank of Thailand quote > then the row stores the provider, the BOT day and lastGood false', async () => {
    const result = await normalizeConversionCurrency(
      { conversion_id: 1, currency: 'MYR', payout: 10 },
      fxWithSource(0.2, {
        provider: BOT_SOURCE,
        botDay: '2026-10-02',
        lastGood: false,
      }),
      null,
      NOW,
    );

    expect(result).toEqual(
      expect.objectContaining({
        outcome: 'converted',
        conversion: expect.objectContaining({
          ingest_fx_rate: 0.2,
          ingest_fx_source: BOT_SOURCE,
          ingest_fx_bot_day: '2026-10-02',
          ingest_fx_last_good: false,
        }),
      }),
    );
  });

  it('given a last-good exchangerate-api.com quote > then lastGood is true and there is no BOT day', async () => {
    const result = await normalizeConversionCurrency(
      { conversion_id: 1, currency: 'MYR', payout: 10 },
      fxWithSource(0.2, {
        provider: FREE_SOURCE,
        botDay: null,
        lastGood: true,
      }),
      null,
      NOW,
    );

    expect(result).toEqual(
      expect.objectContaining({
        outcome: 'converted',
        conversion: expect.objectContaining({
          ingest_fx_source: FREE_SOURCE,
          ingest_fx_bot_day: null,
          ingest_fx_last_good: true,
        }),
      }),
    );
  });

  it('given a quote that names no source > then the three fields are stored as null, never guessed', async () => {
    const result = await normalizeConversionCurrency(
      { conversion_id: 1, currency: 'MYR', payout: 10 },
      fxReturning(0.2),
      null,
      NOW,
    );

    expect(result).toEqual(
      expect.objectContaining({
        outcome: 'converted',
        conversion: expect.objectContaining({
          ingest_fx_rate: 0.2,
          ingest_fx_source: null,
          ingest_fx_bot_day: null,
          ingest_fx_last_good: null,
        }),
      }),
    );
  });

  it('given a re-pull at the pinned rate > then none of the three fields is written and no quote is asked', async () => {
    const fx = jest.fn(
      fxWithSource(0.21, {
        provider: FREE_SOURCE,
        botDay: null,
        lastGood: true,
      }),
    );

    const result = await normalizeConversionCurrency(
      { conversion_id: 1, currency: 'MYR', payout: 10 },
      fx,
      { original_currency: 'MYR', ingest_fx_rate: 0.2 },
      NOW,
    );

    expect({
      outcome: result.outcome,
      present:
        'conversion' in result ? presentSourceFields(result.conversion) : null,
      asked: fx.mock.calls.length,
    }).toEqual({ outcome: 'converted', present: [], asked: 0 });
  });

  it.each([
    [
      'a re-pull at the pinned rate',
      { currency: 'MYR' },
      { original_currency: 'MYR', ingest_fx_rate: 0.2 },
      'converted',
    ],
    ['a THB row', { currency: 'THB' }, null, 'ledger'],
    [
      'a row deferred while no rate exists',
      { currency: 'MYR' },
      null,
      'deferred',
    ],
  ])(
    'given %s whose payload carries the source fields > then none of them reaches the write',
    async (_label, row, existing, expectedOutcome) => {
      const result = await normalizeConversionCurrency(
        { conversion_id: 1, payout: 10, ...row, ...FORGED },
        fxUnavailable,
        existing,
        NOW,
      );

      expect({
        outcome: result.outcome,
        present:
          'conversion' in result
            ? presentSourceFields(result.conversion)
            : null,
      }).toEqual({ outcome: expectedOutcome, present: [] });
    },
  );

  it('given a row that waited for a rate > then the write that prices it stores the source', async () => {
    const result = await normalizeConversionCurrency(
      { conversion_id: 1, currency: 'MYR', payout: 10 },
      fxWithSource(0.2, {
        provider: BOT_SOURCE,
        botDay: '2026-10-02',
        lastGood: false,
      }),
      { original_currency: 'MYR', ingest_fx_pending: true },
      NOW,
    );

    expect(result).toEqual(
      expect.objectContaining({
        outcome: 'converted',
        conversion: expect.objectContaining({
          ingest_fx_pending: false,
          ingest_fx_rate: 0.2,
          ingest_fx_source: BOT_SOURCE,
          ingest_fx_bot_day: '2026-10-02',
          ingest_fx_last_good: false,
        }),
      }),
    );
  });

  it("given the provider changed the currency > then the fresh quote's source replaces the stored one", async () => {
    const result = await normalizeConversionCurrency(
      { conversion_id: 1, currency: 'MYR', payout: 10 },
      fxWithSource(0.2, {
        provider: FREE_SOURCE,
        botDay: null,
        lastGood: false,
      }),
      { original_currency: 'PHP', ingest_fx_rate: 0.017 },
      NOW,
    );

    expect(result).toEqual(
      expect.objectContaining({
        outcome: 'converted',
        conversion: expect.objectContaining({
          original_currency: 'MYR',
          ingest_fx_rate: 0.2,
          ingest_fx_source: FREE_SOURCE,
          ingest_fx_bot_day: null,
          ingest_fx_last_good: false,
        }),
      }),
    );
  });
});
