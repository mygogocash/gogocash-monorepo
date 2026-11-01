import {
  mergeProgrammeWindows,
  shopOrdersNearMiss,
  shopOrdersVerdict,
  shopOrdersWatchMode,
  shopOrdersWatchPeriod,
  shopOrdersWatchWindows,
  type ProgrammeWatchCounts,
  type ShopOrdersVerdict,
} from './shop-orders-watch';

/** Thursday 29 Oct 2026, 07:30 Bangkok: the cron's own moment. */
const NOW = new Date('2026-10-29T00:30:00.000Z');

const counts = (
  fields: Partial<ProgrammeWatchCounts>,
): ProgrammeWatchCounts => ({
  source: 'involve',
  offer_id: 1001,
  shop: 'Shopee',
  baselineTaps: 2000,
  baselineOrders: 1660,
  recentTaps: 1000,
  recentOrders: 830,
  ...fields,
});

describe('shop orders watch (#3133 F2)', () => {
  it('turns on only for the literal 1, and runs dry only for dry-run', () => {
    expect(shopOrdersWatchMode('1')).toBe('apply');
    expect(shopOrdersWatchMode('dry-run')).toBe('dry-run');
    for (const raw of [
      undefined,
      '',
      '0',
      'true',
      ' 1',
      '1 ',
      'DRY-RUN',
      'dry_run',
    ]) {
      expect(shopOrdersWatchMode(raw)).toBe('off');
    }
  });

  it('compares the 7 Bangkok days that end 2 days ago with the 14 days before them', () => {
    const windows = shopOrdersWatchWindows(NOW);
    expect(windows.recentEnd.toISOString()).toBe('2026-10-26T17:00:00.000Z');
    expect(windows.recentStart.toISOString()).toBe('2026-10-19T17:00:00.000Z');
    expect(windows.baselineStart.toISOString()).toBe(
      '2026-10-05T17:00:00.000Z',
    );
    expect(shopOrdersWatchPeriod(windows)).toBe('20-10-2026 to 26-10-2026');
    // Bangkok midnight belongs to the new day.
    expect(
      shopOrdersWatchWindows(
        new Date('2026-10-28T17:00:00.000Z'),
      ).recentEnd.toISOString(),
    ).toBe('2026-10-26T17:00:00.000Z');
  });

  it('flags the Shopee fall (83% to 63% orders per tap)', () => {
    const verdict = shopOrdersVerdict(counts({ recentOrders: 630 }));
    expect(verdict.kind).toBe('drop');
    if (verdict.kind === 'too_few') throw new Error('expected a judgement');
    expect(verdict.expected).toBeCloseTo(830, 6);
    expect(verdict.z).toBeCloseTo(5.668, 2);
  });

  it('does not flag a fall of less than a fifth, however certain', () => {
    // 700 of 830 expected: z is about 3.68, but only 16% fewer.
    expect(shopOrdersVerdict(counts({ recentOrders: 700 })).kind).toBe('ok');
  });

  it('does not flag a small shop whose large fall could be chance', () => {
    // 12 of 20 expected: 40% fewer, but z is about 1.46.
    expect(
      shopOrdersVerdict(
        counts({
          baselineTaps: 100,
          baselineOrders: 40,
          recentTaps: 50,
          recentOrders: 12,
        }),
      ).kind,
    ).toBe('ok');
  });

  it('flags a small shop whose orders stopped', () => {
    // 0 of 20 expected: z is about 3.65.
    expect(
      shopOrdersVerdict(
        counts({
          baselineTaps: 100,
          baselineOrders: 40,
          recentTaps: 50,
          recentOrders: 0,
        }),
      ).kind,
    ).toBe('drop');
  });

  it('flags a judged shop whose orders stopped, even when its score stays under 3', () => {
    // 11 expected, 0 actual: z is about 2.71, under 3, but no order came in.
    expect(
      shopOrdersVerdict(
        counts({
          baselineTaps: 100,
          baselineOrders: 22,
          recentTaps: 50,
          recentOrders: 0,
        }),
      ).kind,
    ).toBe('drop');
  });

  it('does not flag zero orders on a thin baseline: one baseline order cannot back 10 expected', () => {
    // 10 expected from 1 order in 100 taps, then a surge of 1000 taps with 0 orders: z is about 0.95.
    expect(
      shopOrdersVerdict(
        counts({
          baselineTaps: 100,
          baselineOrders: 1,
          recentTaps: 1000,
          recentOrders: 0,
        }),
      ).kind,
    ).toBe('ok');
  });

  it('flags zero orders once the baseline has at least 10 orders', () => {
    // 10 expected from 100 baseline orders, 0 actual: z is about 3.02.
    expect(
      shopOrdersVerdict(
        counts({
          baselineTaps: 1000,
          baselineOrders: 100,
          recentTaps: 100,
          recentOrders: 0,
        }),
      ).kind,
    ).toBe('drop');
    // The boundary: 10 baseline orders, 10 expected, 0 actual. z is about 2.24,
    // so only the zero-orders rule flags it.
    expect(
      shopOrdersVerdict(
        counts({
          baselineTaps: 100,
          baselineOrders: 10,
          recentTaps: 100,
          recentOrders: 0,
        }),
      ).kind,
    ).toBe('drop');
  });

  it('PIN: a 9-order baseline does not back the zero-orders rule, so 0 of 10.8 expected is ok and a near miss', () => {
    // 10.8 expected from 9 baseline orders, 0 actual: z is about 2.22, under 3,
    // and one baseline order short of the zero-orders floor.
    const verdict = shopOrdersVerdict(
      counts({
        baselineTaps: 100,
        baselineOrders: 9,
        recentTaps: 120,
        recentOrders: 0,
      }),
    );
    expect(verdict.kind).toBe('ok');
    if (verdict.kind === 'too_few') throw new Error('expected a judgement');
    expect(verdict.z).toBeCloseTo(2.22, 2);
    expect(shopOrdersNearMiss(verdict)).toBe(true);
  });

  it('keeps the normal rule for a judged shop that still gets a few orders', () => {
    // 11 expected, 6 actual: z is about 1.23, so not flagged.
    expect(
      shopOrdersVerdict(
        counts({
          baselineTaps: 100,
          baselineOrders: 22,
          recentTaps: 50,
          recentOrders: 6,
        }),
      ).kind,
    ).toBe('ok');
  });

  it('PIN: half the orders gone at a score of 2.89 is not flagged (the cut-off is 3)', () => {
    // 50 expected, 25 actual: 50% fewer, but z is about 2.89.
    expect(
      shopOrdersVerdict(
        counts({
          baselineTaps: 200,
          baselineOrders: 100,
          recentTaps: 100,
          recentOrders: 25,
        }),
      ).kind,
    ).toBe('ok');
  });

  it('given more orders than expected > then it is ok', () => {
    expect(shopOrdersVerdict(counts({ recentOrders: 900 })).kind).toBe('ok');
  });

  it('PIN: given too few taps or too few expected orders > then it judges nothing', () => {
    expect(shopOrdersVerdict(counts({ baselineTaps: 99 })).kind).toBe(
      'too_few',
    );
    expect(shopOrdersVerdict(counts({ recentTaps: 29 })).kind).toBe('too_few');
    expect(
      shopOrdersVerdict(
        counts({
          baselineTaps: 1000,
          baselineOrders: 20,
          recentTaps: 400,
          recentOrders: 0,
        }),
      ).kind,
    ).toBe('too_few');
  });

  it('joins taps and orders per partner programme, keeping a one-sided programme and dropping a bad id', () => {
    const rows = mergeProgrammeWindows(
      [
        {
          source: 'involve',
          offer_id: 1001,
          shop: '',
          baseline: 60,
          recent: 30,
        },
        {
          source: 'involve',
          offer_id: 1001,
          shop: '',
          baseline: 40,
          recent: 20,
        },
        {
          source: 'involve',
          offer_id: 0,
          shop: '',
          baseline: 500,
          recent: 500,
        },
      ],
      [
        {
          source: 'involve',
          offer_id: 1001,
          shop: 'Shopee TH - CPS',
          baseline: 80,
          recent: 30,
        },
        {
          source: 'optimise',
          offer_id: 2002,
          shop: '',
          baseline: 5,
          recent: 1,
        },
      ],
    );
    expect(rows).toEqual([
      {
        source: 'involve',
        offer_id: 1001,
        shop: 'Shopee TH - CPS',
        baselineTaps: 100,
        recentTaps: 50,
        baselineOrders: 80,
        recentOrders: 30,
      },
      {
        source: 'optimise',
        offer_id: 2002,
        shop: 'Offer 2002',
        baselineTaps: 0,
        recentTaps: 0,
        baselineOrders: 5,
        recentOrders: 1,
      },
    ]);
  });

  it('a judged shop is a near miss on its score alone, or on its drop alone, and on neither it is not', () => {
    const judged = (z: number, dropShare: number): ShopOrdersVerdict => ({
      kind: 'ok',
      expected: 830,
      z,
      dropShare,
    });
    // Score only: z is 3.58 but only 4.8% of the expected orders are missing.
    expect(shopOrdersNearMiss(judged(3.58, 0.048))).toBe(true);
    // Drop only: 15% of the expected orders are missing but z is 0.55.
    expect(shopOrdersNearMiss(judged(0.55, 0.15))).toBe(true);
    // Neither: z is 0.28 and 1.2% of the expected orders are missing.
    expect(shopOrdersNearMiss(judged(0.28, 0.012))).toBe(false);
  });

  it('PIN: both near-miss bars are inclusive, and a flagged shop is never a near miss', () => {
    const judged = (z: number, dropShare: number): ShopOrdersVerdict => ({
      kind: 'ok',
      expected: 830,
      z,
      dropShare,
    });
    // Exactly 2 standard deviations, and exactly a tenth of the expected orders.
    expect(shopOrdersNearMiss(judged(2, 0.05))).toBe(true);
    expect(shopOrdersNearMiss(judged(0.5, 0.1))).toBe(true);
    // Just under both bars.
    expect(shopOrdersNearMiss(judged(1.99, 0.09))).toBe(false);
    // A flagged shop is reported as a drop, not a near miss, however it scores.
    expect(
      shopOrdersNearMiss({
        kind: 'drop',
        expected: 830,
        z: 5.67,
        dropShare: 0.24,
      }),
    ).toBe(false);
  });
});
