import {
  mapPostbackQueryToConversion,
  normalizeConversionStatus,
  sanitizePostbackQuery,
} from './involve-postback.mapper';

describe('normalizeConversionStatus', () => {
  it('given paid > then returns approved', () => {
    expect(normalizeConversionStatus('paid')).toBe('approved');
  });

  it('given pending > then returns pending', () => {
    expect(normalizeConversionStatus('pending')).toBe('pending');
  });

  it('given undefined > then defaults to pending', () => {
    expect(normalizeConversionStatus(undefined)).toBe('pending');
  });
});

describe('mapPostbackQueryToConversion', () => {
  const HEX24 = '68bf99fed9667685c1637607';

  it('given aff_sub user_id:hex > then sets aff_sub1 and omits aff_sub', () => {
    const mapped = mapPostbackQueryToConversion(
      {
        conversion_id: '12345',
        offer_id: '99',
        offer_name: 'Shopee%20TH',
        datetime_conversion: '2026-06-01 12:00:00',
        sale_amount_local: '100.50',
        payout_local: '5.25',
        conversion_currency: 'THB',
        aff_sub: `user_id:${HEX24}`,
        status: 'pending',
      },
      42,
    );

    expect(mapped).toMatchObject({
      conversion_id: 12345,
      offer_id: 99,
      offer_name: 'Shopee TH',
      merchant_id: 42,
      aff_sub1: `user_id:${HEX24}`,
      conversion_status: 'pending',
      currency: 'THB',
      sale_amount: 100.5,
      payout: 5.25,
    });
    expect((mapped?.raw as Record<string, unknown>)?.source).toBe(
      'involve_postback',
    );
  });

  it('given status paid > then stores approved', () => {
    const mapped = mapPostbackQueryToConversion(
      {
        conversion_id: '1',
        offer_id: '2',
        offer_name: 'Offer',
        datetime_conversion: '2026-06-01 12:00:00',
        status: 'paid',
      },
      10,
    );

    expect(mapped?.conversion_status).toBe('approved');
  });

  it('given missing conversion_id > then returns null', () => {
    expect(mapPostbackQueryToConversion({ offer_id: '1' }, 0)).toBeNull();
  });

  it('given unknown offer (merchant_id 0) > then flags missing_merchant_id', () => {
    const mapped = mapPostbackQueryToConversion(
      {
        conversion_id: '1',
        offer_id: '999',
        offer_name: 'Unknown',
        datetime_conversion: '2026-06-01 12:00:00',
        status: 'pending',
      },
      0,
    );

    expect(mapped).toMatchObject({
      merchant_id: 0,
      flagged: true,
      flag_reason: 'missing_merchant_id',
      // #5305: the system's own flag says so.
      flag_source: 'system',
    });
  });

  it('given adv_sub > then maps to adv_sub1', () => {
    const mapped = mapPostbackQueryToConversion(
      {
        conversion_id: '1',
        offer_id: '2',
        offer_name: 'Offer',
        datetime_conversion: '2026-06-01 12:00:00',
        adv_sub: 'order-abc',
        status: 'approved',
      },
      5,
    );

    expect(mapped?.adv_sub1).toBe('order-abc');
  });

  it('sanitizePostbackQuery > given array query values > then keeps first string only', () => {
    const sanitized = sanitizePostbackQuery({
      conversion_id: ['123', '456'],
      offer_id: '99',
      datetime_conversion: ['2026-06-01 12:00:00', 'ignored'],
    });

    expect(sanitized).toEqual({
      conversion_id: '123',
      offer_id: '99',
      datetime_conversion: '2026-06-01 12:00:00',
    });
  });

  it('given malformed datetime > then falls back without throwing', () => {
    const mapped = mapPostbackQueryToConversion(
      {
        conversion_id: '1',
        offer_id: '2',
        offer_name: 'Offer',
        datetime_conversion: 'not-a-date',
        status: 'pending',
      },
      5,
    );

    expect(mapped?.datetime_conversion).toBeInstanceOf(Date);
  });

  describe('mapPostbackQueryToConversion > amount bounds', () => {
    const base = { conversion_id: '1', offer_id: '2', status: 'paid' };

    it('given a normal payout > is not flagged', () => {
      const result = mapPostbackQueryToConversion(
        { ...base, payout: '250.5', sale_amount: '1000' },
        7,
      );
      expect(result?.payout).toBe(250.5);
      expect(result?.flagged).toBeUndefined();
      expect(result?.flag_source).toBeUndefined();
    });

    it('given a payout above the ceiling > flags the row', () => {
      const result = mapPostbackQueryToConversion(
        { ...base, payout: '99999999999', sale_amount: '1000' },
        7,
      );
      expect(result?.flagged).toBe(true);
      expect(result?.flag_reason).toBe('amount_out_of_range');
      // #5305: the system's own flag says so.
      expect(result?.flag_source).toBe('system');
    });

    it('given a sale_amount above the ceiling > flags the row', () => {
      const result = mapPostbackQueryToConversion(
        { ...base, payout: '10', sale_amount: '99999999999' },
        7,
      );
      expect(result?.flagged).toBe(true);
    });

    it('given a negative payout correction within range > stays unflagged', () => {
      const result = mapPostbackQueryToConversion(
        { ...base, payout: '-250.5', sale_amount: '-1000' },
        7,
      );
      expect(result?.payout).toBe(-250.5);
      expect(result?.flagged).toBeUndefined();
    });

    it('given a huge negative payout > flags the row', () => {
      const result = mapPostbackQueryToConversion(
        { ...base, payout: '-99999999999', sale_amount: '-10' },
        7,
      );
      expect(result?.flagged).toBe(true);
    });
  });

  describe('mapPostbackQueryToConversion > raw payload hygiene', () => {
    const base = { conversion_id: '1', offer_id: '2', status: 'paid' };

    it('given a token in the query > never persists it in raw', () => {
      const result = mapPostbackQueryToConversion(
        { ...base, token: 'super-secret-value' },
        7,
      );
      expect(JSON.stringify(result?.raw)).not.toContain('super-secret-value');
      expect((result?.raw as Record<string, unknown>)?.token).toBeUndefined();
    });

    it('given a token in the query > still keeps the business fields in raw', () => {
      const result = mapPostbackQueryToConversion(
        { ...base, token: 's3cr3t', aff_sub: 'user_id:abc' },
        7,
      );
      const raw = result?.raw as Record<string, unknown>;
      expect(raw.conversion_id).toBe('1');
      expect(raw.aff_sub).toBe('user_id:abc');
      expect(raw.source).toBe('involve_postback');
    });

    it("given the Keep stamp's keys in the query > never puts them in raw (#5218)", () => {
      const raw = mapPostbackQueryToConversion(
        {
          ...base,
          hold_kept_at: '2026-11-01T00:00:00.000Z',
          hold_kept_by: 'partner',
          hold_kept_note: 'kept by the partner',
          hold_keep: 'x',
          note: 'kept',
        },
        7,
      )?.raw as Record<string, unknown>;
      expect(raw.hold_kept_at).toBeUndefined();
      expect(raw.hold_kept_by).toBeUndefined();
      expect(raw.hold_kept_note).toBeUndefined();
      // Only the legacy stamp's keys go; the rest of the query stays.
      expect(raw.hold_keep).toBe('x');
      expect(raw.note).toBe('kept');
    });

    it('given no token > raw is unchanged in shape', () => {
      const raw = mapPostbackQueryToConversion(base, 7)?.raw as Record<
        string,
        unknown
      >;
      expect(raw.source).toBe('involve_postback');
      expect(raw.conversion_id).toBe('1');
    });
  });
});
