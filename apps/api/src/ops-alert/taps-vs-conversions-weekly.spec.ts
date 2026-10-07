import {
  isTapsVsConversionsWeeklyEnabled,
  mergeTapConversionRows,
  ordersPerTapPercent,
  TAPS_VS_CONVERSIONS_WEEKLY_ENABLED_ENV,
} from './taps-vs-conversions-weekly';

describe('ordersPerTapPercent (#3096)', () => {
  it('rounds conversions / taps to a whole percent', () => {
    expect(ordersPerTapPercent(10, 8)).toBe('80%');
    expect(ordersPerTapPercent(1932, 1202)).toBe('62%');
  });

  it('uses an em dash when no tap was recorded', () => {
    expect(ordersPerTapPercent(0, 5)).toBe('—');
    expect(ordersPerTapPercent(-1, 5)).toBe('—');
  });
});

describe('isTapsVsConversionsWeeklyEnabled (#3096)', () => {
  it('is opt-in: only the literal true turns it on', () => {
    expect(isTapsVsConversionsWeeklyEnabled(undefined)).toBe(false);
    expect(isTapsVsConversionsWeeklyEnabled('')).toBe(false);
    expect(isTapsVsConversionsWeeklyEnabled('1')).toBe(false);
    expect(isTapsVsConversionsWeeklyEnabled('yes')).toBe(false);
    expect(isTapsVsConversionsWeeklyEnabled('true')).toBe(true);
    expect(isTapsVsConversionsWeeklyEnabled(' TRUE ')).toBe(true);
  });

  it('names the env key so deploy docs and the cron stay in lockstep', () => {
    expect(TAPS_VS_CONVERSIONS_WEEKLY_ENABLED_ENV).toBe(
      'TAPS_VS_CONVERSIONS_WEEKLY_ENABLED',
    );
  });
});

describe('mergeTapConversionRows (#3096)', () => {
  const networkName = (source: string) =>
    source === 'involve' ? 'Involve Asia' : source;

  it('joins taps and conversions on partner + offer id', () => {
    const merged = mergeTapConversionRows({
      taps: [
        {
          source: 'involve',
          offer_id: 5031,
          shop: 'Shopee TH - CPS',
          count: 100,
        },
      ],
      conversions: [
        {
          source: 'involve',
          offer_id: 5031,
          shop: 'Shopee TH - CPS',
          count: 62,
        },
      ],
      networkName,
    });

    expect(merged).toEqual({
      totalTaps: 100,
      totalConversions: 62,
      trimmed: 0,
      rows: [
        {
          source: 'involve',
          network: 'Involve Asia',
          offer_id: 5031,
          shop: 'Shopee TH - CPS',
          taps: 100,
          conversions: 62,
          orders_per_tap: '62%',
        },
      ],
    });
  });

  it('keeps a conversion-only shop so under-recording stays visible', () => {
    const merged = mergeTapConversionRows({
      taps: [],
      conversions: [
        { source: 'involve', offer_id: 1, shop: 'Quiet shop', count: 12 },
      ],
      networkName,
    });

    expect(merged.rows).toEqual([
      expect.objectContaining({
        shop: 'Quiet shop',
        taps: 0,
        conversions: 12,
        orders_per_tap: '—',
      }),
    ]);
  });

  it('trims the table but keeps the full totals', () => {
    const taps = Array.from({ length: 3 }, (_, i) => ({
      source: 'involve',
      offer_id: i + 1,
      shop: `Shop ${i + 1}`,
      count: 10 - i,
    }));
    const merged = mergeTapConversionRows({
      taps,
      conversions: [],
      networkName,
      maxRows: 2,
    });

    expect(merged.rows).toHaveLength(2);
    expect(merged.rows.map((r) => r.shop)).toEqual(['Shop 1', 'Shop 2']);
    expect(merged.totalTaps).toBe(27);
    expect(merged.trimmed).toBe(1);
  });
});
