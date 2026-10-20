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
      // Micro-USD rounding (Math.round(amount * rate * 1e6) / 1e6): the raw
      // product is 21.883750000000003 and must land on exact 21.88375, not a
      // float artifact and not a 2-decimal truncation.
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
