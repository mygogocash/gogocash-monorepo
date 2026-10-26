import {
  conversionConfiguredMaxCap,
  loadOfferMaxCapIndex,
  type ConversionCapIdentity,
} from './conversion-offer-identity.util';
import {
  parseUpsizeBound,
  resolveConversionUpsizeMaxCap,
  resolveUpsizeMaxCapEnforceFrom,
  upsizeMaxCapForConversion,
  upsizeSnapshotFor,
  upsizeWindowContains,
} from './upsize-max-cap';
import {
  cappedConversionNet,
  effectiveMaxCap,
  resolveMaxCapEnforceFrom,
} from './withdraw-conversion-cap';

/*
 * #2845: the upsize event's Max cap is what the app shows during the event,
 * so it is what a purchase made inside the event must be capped at.
 */

const ENFORCE_FROM = new Date('2026-10-01T00:00:00.000Z');
const BASE_CUTOFF = resolveMaxCapEnforceFrom(undefined);
const FEE = { system: 30, max_cap: 100_000 };

/** A 10–12 Oct 2026 event, Bangkok clock, 500 cap over a 200 base cap. */
const EVENT_OFFER = {
  offer_id: 42,
  source: 'involve',
  max_cap: 200,
  upsize_max_cap: 500,
  upsize_start_date: '2026-10-10',
  upsize_end_date: '2026-10-12',
  upsize_start_time: '09:00',
  upsize_end_time: '18:00',
};

const INSIDE = new Date('2026-10-11T05:00:00.000Z'); // 11 Oct 12:00 Bangkok
const BEFORE = new Date('2026-10-10T01:59:59.999Z'); // 10 Oct 08:59:59.999
const AFTER = new Date('2026-10-12T11:00:00.001Z'); // 12 Oct 18:00:00.001
const AT_START = new Date('2026-10-10T02:00:00.000Z'); // 10 Oct 09:00:00
const AT_END = new Date('2026-10-12T11:00:00.000Z'); // 12 Oct 18:00:00

function offerModel(offers: Record<string, unknown>[]) {
  return { find: jest.fn(() => ({ lean: async () => offers })) };
}

/** What the wallet pays a member for one purchase, via the JS twin. */
async function walletNet(
  offer: Record<string, unknown>,
  row: {
    payout: number;
    datetime_conversion: Date;
    upsize_window_matched?: boolean;
    upsize_max_cap_snapshot?: number;
  },
  enforceFrom: Date | null = ENFORCE_FROM,
): Promise<number> {
  const { payout: _payout, ...rest } = row;
  const conversion: ConversionCapIdentity & { datetime_conversion: Date } = {
    offer_id: offer.offer_id,
    source: offer.source,
    ...rest,
  };
  const index = await loadOfferMaxCapIndex(offerModel([offer]), [conversion]);
  const configured = conversionConfiguredMaxCap(conversion, index, {
    upsizeEnforceFrom: enforceFrom,
  });
  const maxCap = effectiveMaxCap({
    datetimeConversion: row.datetime_conversion,
    cutoff: BASE_CUTOFF,
    offerMaxCap: configured,
    feeMaxCap: FEE.max_cap,
  });
  return cappedConversionNet(row.payout, FEE.system, maxCap);
}

describe('UPSIZE_MAX_CAP_ENFORCE_FROM (the kill switch)', () => {
  it('unset: not enforced', () => {
    expect(resolveUpsizeMaxCapEnforceFrom(undefined)).toBeNull();
    expect(resolveUpsizeMaxCapEnforceFrom(null)).toBeNull();
    expect(resolveUpsizeMaxCapEnforceFrom('   ')).toBeNull();
  });

  it('invalid: not enforced, and says so', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    for (const raw of ['soon', '2026-13-01T00:00:00Z', '2026-10-05']) {
      expect(resolveUpsizeMaxCapEnforceFrom(raw)).toBeNull();
    }
    // A bare date would be read in the host timezone, so it is refused.
    expect(warn).toHaveBeenCalledTimes(3);
    warn.mockRestore();
  });

  it('set to an ISO instant: enforced from exactly that time', () => {
    expect(
      resolveUpsizeMaxCapEnforceFrom('2026-10-05T03:00:00.000Z')?.toISOString(),
    ).toBe('2026-10-05T03:00:00.000Z');
    expect(
      resolveUpsizeMaxCapEnforceFrom(
        '2026-10-05T10:00:00+07:00',
      )?.toISOString(),
    ).toBe('2026-10-05T03:00:00.000Z');
  });

  it('unset or invalid pays exactly the base cap, even inside a live window with a snapshot', async () => {
    for (const enforceFrom of [null]) {
      expect(
        await walletNet(
          EVENT_OFFER,
          { payout: 1000, datetime_conversion: INSIDE },
          enforceFrom,
        ),
      ).toBe(200);
      expect(
        await walletNet(
          EVENT_OFFER,
          {
            payout: 1000,
            datetime_conversion: INSIDE,
            upsize_window_matched: true,
            upsize_max_cap_snapshot: 500,
          },
          enforceFrom,
        ),
      ).toBe(200);
    }
  });

  it('set: purchases at or after it get the upsize cap, earlier ones do not', async () => {
    const row = { payout: 1000, datetime_conversion: INSIDE };
    expect(await walletNet(EVENT_OFFER, row, INSIDE)).toBe(500);
    expect(
      await walletNet(EVENT_OFFER, row, new Date(INSIDE.getTime() + 1)),
    ).toBe(200);
  });
});

describe('upsize window', () => {
  it('reads admin clocks as Bangkok time with both ends inclusive', () => {
    expect(upsizeWindowContains(EVENT_OFFER, AT_START.getTime())).toBe(true);
    expect(upsizeWindowContains(EVENT_OFFER, AT_END.getTime())).toBe(true);
    expect(upsizeWindowContains(EVENT_OFFER, INSIDE.getTime())).toBe(true);
    expect(upsizeWindowContains(EVENT_OFFER, BEFORE.getTime())).toBe(false);
    expect(upsizeWindowContains(EVENT_OFFER, AFTER.getTime())).toBe(false);
  });

  it('runs a date-only window from 00:00:00 to 23:59:59 Bangkok', () => {
    const offer = {
      upsize_start_date: '2026-10-10',
      upsize_end_date: '2026-10-10',
    };
    expect(
      upsizeWindowContains(offer, Date.parse('2026-10-09T17:00:00.000Z')),
    ).toBe(true);
    expect(
      upsizeWindowContains(offer, Date.parse('2026-10-10T16:59:59.000Z')),
    ).toBe(true);
    expect(
      upsizeWindowContains(offer, Date.parse('2026-10-10T16:59:59.001Z')),
    ).toBe(false);
  });

  it('treats an unset or unreadable end as open, and refuses impossible days', () => {
    expect(upsizeWindowContains({}, INSIDE.getTime())).toBe(true);
    expect(parseUpsizeBound('2026-02-30', '', '00:00:00')).toBeNull();
    expect(parseUpsizeBound('2026-10-10', '25:00', '00:00:00')).toBeNull();
    expect(parseUpsizeBound('10/10/2026', '', '00:00:00')).toBeNull();
    expect(parseUpsizeBound(' 2026-10-10 ', ' 9:05 ', '00:00:00')).toBe(
      Date.parse('2026-10-10T02:05:00.000Z'),
    );
  });
});

describe('upsizeMaxCapForConversion', () => {
  const at = (
    datetimeConversion: unknown,
    offer: Record<string, unknown> = EVENT_OFFER,
  ) =>
    upsizeMaxCapForConversion({
      offer,
      datetimeConversion: datetimeConversion as Date,
      enforceFrom: ENFORCE_FROM,
    });

  it('returns the upsize cap for a purchase inside the window', () => {
    expect(at(INSIDE)).toBe(500);
    expect(at(AT_START)).toBe(500);
    expect(at(AT_END)).toBe(500);
  });

  it('reads only a stored date as the purchase time, as the aggregation does', () => {
    // `$type: 'date'` in buildUpsizeMaxCapExpression: a legacy string or
    // number time is no time on both sides, so they cannot disagree.
    expect(at(INSIDE.toISOString())).toBeNull();
    expect(at(INSIDE.getTime())).toBeNull();
  });

  it('returns null outside the window, before the cutoff, or without a purchase time', () => {
    expect(at(BEFORE)).toBeNull();
    expect(at(AFTER)).toBeNull();
    expect(at(null)).toBeNull();
    expect(at('not a date')).toBeNull();
    // Inside an open-ended window but bought before the rule shipped.
    expect(
      at(new Date('2026-09-30T23:59:59.999Z'), { upsize_max_cap: 500 }),
    ).toBeNull();
    expect(at(ENFORCE_FROM, { upsize_max_cap: 500 })).toBe(500);
  });

  it.each([
    ['0', 0],
    ['negative', -10],
    ['null', null],
    ['missing', undefined],
    ['a string', '500'],
    ['NaN', Number.NaN],
  ])('an upsize cap that is %s is no upsize cap', (_label, cap) => {
    expect(at(INSIDE, { ...EVENT_OFFER, upsize_max_cap: cap })).toBeNull();
  });
});

describe('what the wallet pays with an upsize cap (JS twin)', () => {
  // Payout 1000 at 30% fee → 700 after fee, well over both caps.
  it('below the cap: pays payout minus fee', async () => {
    expect(
      await walletNet(EVENT_OFFER, {
        payout: 600,
        datetime_conversion: INSIDE,
      }),
    ).toBe(420);
  });

  it('at the cap: pays exactly the cap', async () => {
    expect(
      await walletNet(EVENT_OFFER, {
        payout: 500 / 0.7,
        datetime_conversion: INSIDE,
      }),
    ).toBeCloseTo(500, 9);
    // After-fee exactly 500 (payout 5000/7 is inexact, so use a 0% view):
    expect(cappedConversionNet(500, 0, 500)).toBe(500);
  });

  it('above the cap: pays the upsize cap, not the base cap (the #2845 fix)', async () => {
    // Before #2845 this purchase paid the base cap: 200.
    expect(
      await walletNet(EVENT_OFFER, {
        payout: 1000,
        datetime_conversion: INSIDE,
      }),
    ).toBe(500);
  });

  it('outside the window or before the cutoff: the base cap still applies', async () => {
    expect(
      await walletNet(EVENT_OFFER, {
        payout: 1000,
        datetime_conversion: AFTER,
      }),
    ).toBe(200);
    expect(
      await walletNet(
        EVENT_OFFER,
        { payout: 1000, datetime_conversion: INSIDE },
        new Date('2026-10-20T00:00:00.000Z'),
      ),
    ).toBe(200);
  });

  it('an upsize cap below the base cap lowers the payout, as displayed', async () => {
    expect(
      await walletNet(
        { ...EVENT_OFFER, upsize_max_cap: 150 },
        { payout: 1000, datetime_conversion: INSIDE },
      ),
    ).toBe(150);
  });

  it('upsize cap 0 or missing: falls back to the base rule, a base cap of 0 is Off (#2837 / D1)', async () => {
    for (const upsize_max_cap of [0, null, undefined]) {
      expect(
        await walletNet(
          { ...EVENT_OFFER, upsize_max_cap },
          { payout: 1000, datetime_conversion: INSIDE },
        ),
      ).toBe(200);
      // #2837 / D1: a base cap of 0 is Off, so the global limit applies: 700
      // after the 30% fee, under the 100,000 limit.
      expect(
        await walletNet(
          { ...EVENT_OFFER, max_cap: 0, upsize_max_cap },
          { payout: 1000, datetime_conversion: INSIDE },
        ),
      ).toBe(700);
    }
  });

  it('caps each order on its own: multiple orders are not pooled', async () => {
    const orders = [
      { payout: 1000, datetime_conversion: INSIDE }, // 700 → 500
      { payout: 400, datetime_conversion: INSIDE }, // 280 → 280
      { payout: 1000, datetime_conversion: AFTER }, // 700 → 200 (base)
      { payout: 1000, datetime_conversion: AT_END }, // 700 → 500
    ];
    const nets = await Promise.all(
      orders.map((order) => walletNet(EVENT_OFFER, order)),
    );
    expect(nets).toEqual([500, 280, 200, 500]);
    expect(nets.reduce((sum, net) => sum + net, 0)).toBe(1480);
  });

  it('re-running the computation gives the same amount and never stacks the cap', async () => {
    const offer = { ...EVENT_OFFER };
    const row = { payout: 1000, datetime_conversion: INSIDE };
    const first = await walletNet(offer, row);
    const second = await walletNet(offer, row);
    const third = await walletNet(offer, row);
    expect([first, second, third]).toEqual([500, 500, 500]);
    // Inputs are read, never written.
    expect(offer).toEqual(EVENT_OFFER);
    expect(row).toEqual({ payout: 1000, datetime_conversion: INSIDE });
  });

  it('currency rounding: a decimal cap is returned exactly, and no rounding is added', async () => {
    const offer = { ...EVENT_OFFER, upsize_max_cap: 99.99 };
    // 142.85 * 0.7 = 99.995 after fee → capped to exactly 99.99.
    expect(
      await walletNet(offer, { payout: 142.85, datetime_conversion: INSIDE }),
    ).toBe(99.99);
    // Under the cap the amount is the fee formula's own result, untouched.
    expect(
      await walletNet(offer, { payout: 142.8, datetime_conversion: INSIDE }),
    ).toBe(cappedConversionNet(142.8, FEE.system, Number.POSITIVE_INFINITY));
    // A satang-precise USD cap works the same way.
    expect(
      await walletNet(
        { ...offer, upsize_max_cap: 12.34 },
        { payout: 100, datetime_conversion: INSIDE },
      ),
    ).toBe(12.34);
  });
});

describe('saved upsize snapshot', () => {
  it('records the decision: the cap when inside the window, false otherwise', () => {
    const now = new Date('2026-10-11T06:00:00.000Z');
    expect(
      upsizeSnapshotFor({
        offer: EVENT_OFFER,
        datetimeConversion: INSIDE,
        enforceFrom: ENFORCE_FROM,
        now,
      }),
    ).toEqual({
      upsize_window_matched: true,
      upsize_max_cap_snapshot: 500,
      upsize_snapshot_at: now,
    });
    expect(
      upsizeSnapshotFor({
        offer: EVENT_OFFER,
        datetimeConversion: AFTER,
        enforceFrom: ENFORCE_FROM,
        now,
      }),
    ).toEqual({ upsize_window_matched: false, upsize_snapshot_at: now });
  });

  it('a snapshot wins over the live offer; only a row without one reads the offer', () => {
    const resolve = (conversion: Record<string, unknown>, offer: object) =>
      resolveConversionUpsizeMaxCap({
        conversion: { datetime_conversion: INSIDE, ...conversion },
        offer,
        enforceFrom: ENFORCE_FROM,
      });
    const matched = {
      upsize_window_matched: true,
      upsize_max_cap_snapshot: 500,
    };
    const outside = { upsize_window_matched: false };
    const noEvent = { max_cap: 200 };
    expect(resolve(matched, noEvent)).toBe(500);
    expect(resolve(outside, EVENT_OFFER)).toBeNull();
    expect(resolve({}, EVENT_OFFER)).toBe(500);
    expect(resolve({}, noEvent)).toBeNull();
    // A corrupt snapshot pays the base rule rather than a guessed cap.
    expect(
      resolve(
        { upsize_window_matched: true, upsize_max_cap_snapshot: 0 },
        EVENT_OFFER,
      ),
    ).toBeNull();
  });

  it("editing or reusing the offer's upsize fields never changes a snapshotted purchase", async () => {
    const snapshotted = {
      payout: 1000,
      datetime_conversion: INSIDE,
      upsize_window_matched: true,
      upsize_max_cap_snapshot: 500,
    };
    const decidedOutside = {
      payout: 1000,
      datetime_conversion: INSIDE,
      upsize_window_matched: false,
    };
    const edits = [
      // Next event reuses the fields with a new window and cap.
      {
        ...EVENT_OFFER,
        upsize_max_cap: 900,
        upsize_start_date: '2026-11-11',
        upsize_end_date: '2026-11-12',
      },
      // Cap lowered and the window widened to cover the old purchase.
      { ...EVENT_OFFER, upsize_max_cap: 50, upsize_start_date: '2026-01-01' },
      // Upsize removed entirely.
      { ...EVENT_OFFER, upsize_max_cap: null, upsize_start_date: null },
    ];
    for (const offer of edits) {
      expect(await walletNet(offer, snapshotted)).toBe(500);
      expect(await walletNet(offer, decidedOutside)).toBe(200);
    }
  });
});
