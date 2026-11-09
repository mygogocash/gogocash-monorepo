/**
 * #5862 (F-M3) — plausibility checks on the exchangerate-api.com table, the
 * fallback FX source in `utils/helper.ts`.
 *
 * That site is a free public source we do not control. It always prices TWD,
 * VND, LAK and KHR, and prices THB, USD, MYR, SGD, PHP and IDR whenever the
 * Bank of Thailand cannot. Partner-order ingest pins the first rate it sees on
 * the order for good, so a unit slip there (VND at 0.04 USD instead of
 * 0.00004) would store a 2,000,000 VND order as 80,000 USD forever.
 *
 * Two checks, each per rate, so one bad rate never takes the others with it:
 * - a band per currency the fallback serves, modelled on `BOT_CURRENCIES` in
 *   `bot-fx-rates.ts`: wide enough that a real market move never leaves it,
 *   narrow enough that a unit slip (a factor of 100 or 1,000) cannot pass;
 * - a jump guard: a rate more than 20% away from the same rate in the last
 *   good table (the one `helper.ts` stores) is refused while that table is
 *   young enough to serve.
 *
 * A refused rate is left out of the table, so that currency has no rate from
 * it: a caller that prices money gets no rate and defers (ingest stores the
 * order as awaiting FX), never a guess. A currency with no band here (EUR,
 * JPY, ...) is not checked, exactly as before.
 *
 * These are sanity bounds, not prices: the comparisons read the rate and never
 * change it, so no money is computed in binary floating point here.
 */

/** THB per USD in the reference below: the anchor every band is measured in. */
const REFERENCE_THB_PER_USD = 35;

type FallbackCurrencyRule = {
  /** The reference value: THB per ONE unit (see the sources below). */
  readonly referenceThbPerUnit: number;
};

/**
 * Every currency the fallback serves, with its reference value, taken on
 * 2026-11-08 from the code and tests, not from the internet:
 * - THB per one unit from the Bank of Thailand fixture
 *   `fx/fixtures/bot-daily-avg-exg-rate.json` (published day 2026-10-02,
 *   added with #3097 on 2026-10-29): USD 35, MYR 7, SGD 27, PHP 0.6, IDR 2
 *   per 1,000, VND 0.0014, LAK 0.0017, KHR 0.0086. VND agrees with the 0.00004
 *   USD the ingest specs pin (0.0014 / 35).
 * - TWD, which BOT does not publish, from `utils/helper-fx.spec.ts`: 0.03 USD
 *   per TWD, so 1.05 THB at 35 THB per USD.
 */
const FALLBACK_FX_CURRENCIES: ReadonlyMap<string, FallbackCurrencyRule> =
  new Map<string, FallbackCurrencyRule>([
    ['THB', { referenceThbPerUnit: 1 }],
    ['USD', { referenceThbPerUnit: REFERENCE_THB_PER_USD }],
    ['MYR', { referenceThbPerUnit: 7 }],
    ['SGD', { referenceThbPerUnit: 27 }],
    ['PHP', { referenceThbPerUnit: 0.6 }],
    ['IDR', { referenceThbPerUnit: 0.002 }],
    ['VND', { referenceThbPerUnit: 0.0014 }],
    ['LAK', { referenceThbPerUnit: 0.0017 }],
    ['KHR', { referenceThbPerUnit: 0.0086 }],
    ['TWD', { referenceThbPerUnit: 1.05 }],
  ]);

/**
 * Each currency may sit anywhere from its reference / 3 to its reference x 3
 * in US dollars, the same width as `BOT_CURRENCIES`; USD is the anchor.
 */
export const FALLBACK_FX_BAND_FACTOR = 3;

/** A rate that moved more than this share from the last good table is refused. */
export const FALLBACK_FX_MAX_JUMP = 0.2;

/**
 * Bases whose table gets the jump guard but not yet the band. THB: a
 * founder-locked withdraw spec (`withdraw/withdraw.service.spec.ts`, the
 * wallet-history brand-logo test) answers every base with
 * `{ THB: 36.5, USD: 1 }`, so its THB table says 1 THB = 1 USD; the band
 * refuses that and the spec's summary answers 503. Banding the THB table needs
 * that fixture corrected in the same change, which only the founder-locked PR
 * may edit (#5862). Rates TO THB (USD to THB, VND to THB, ...) are banded.
 */
export const BAND_DEFERRED_BASES: ReadonlySet<string> = new Set(['THB']);

type UsdBand = { readonly min: number; readonly max: number };

/** USD per one unit of each banded currency: reference / 3 to reference x 3, USD exactly 1. */
const USD_BANDS: ReadonlyMap<string, UsdBand> = new Map(
  [...FALLBACK_FX_CURRENCIES].map(([code, rule]): [string, UsdBand] => {
    if (code === 'USD') return [code, { min: 1, max: 1 }];
    const usdPerUnit = rule.referenceThbPerUnit / REFERENCE_THB_PER_USD;
    return [
      code,
      {
        min: usdPerUnit / FALLBACK_FX_BAND_FACTOR,
        max: usdPerUnit * FALLBACK_FX_BAND_FACTOR,
      },
    ];
  }),
);

function normalizeCode(code: string): string {
  return String(code ?? '')
    .trim()
    .toUpperCase();
}

/**
 * The band for one table rate: `target` units per one `base` unit, or null
 * when either currency has no band. A rate is refused only when no pair of
 * values inside both currencies' bands could produce it, so a real move that
 * keeps each currency inside its band is never refused. A rate to or from USD
 * is therefore checked at reference / 3 to x 3, a cross such as VND to THB at
 * / 9 to x 9; a unit slip fails either.
 */
export function fallbackFxRateBand(
  base: string,
  target: string,
): UsdBand | null {
  const from = USD_BANDS.get(normalizeCode(base));
  const to = USD_BANDS.get(normalizeCode(target));
  if (!from || !to) return null;
  return { min: from.min / to.max, max: from.max / to.min };
}

export type FallbackFxRefusal = {
  /** The table key that was refused (the target currency). */
  readonly code: string;
  readonly rate: number;
  readonly reason: 'outside_band' | 'jumped';
  /** For the warning: the band, or the last good rate it moved from. */
  readonly detail: string;
};

export type ScreenedFallbackFxRates = {
  /** The table without the refused rates. */
  readonly rates: Record<string, number>;
  readonly refused: readonly FallbackFxRefusal[];
  /**
   * The kept table keys a check covered: the band applied, or the jump guard
   * had the code's last good rate to measure from. A kept rate nothing
   * checked (no band, the THB table without a reference) is not here.
   */
  readonly checked: readonly string[];
};

/**
 * The exchangerate-api.com table for `base` without the rates that fail a
 * check. `lastGood` is the last good table for the same base, or null when
 * there is none young enough: then only the band applies.
 */
export function screenFallbackFxRates(
  base: string,
  rates: Readonly<Record<string, number>>,
  lastGood: Readonly<Record<string, number>> | null,
): ScreenedFallbackFxRates {
  const baseCode = normalizeCode(base);
  const bandApplies = !BAND_DEFERRED_BASES.has(baseCode);
  const kept: Record<string, number> = {};
  const refused: FallbackFxRefusal[] = [];
  const checked: string[] = [];
  for (const [code, rate] of Object.entries(rates)) {
    const band = code === baseCode ? null : fallbackFxRateBand(baseCode, code);
    if (band === null) {
      kept[code] = rate;
      continue;
    }
    if (bandApplies && !(rate >= band.min && rate <= band.max)) {
      refused.push({
        code,
        rate,
        reason: 'outside_band',
        detail: `outside the plausible ${band.min.toPrecision(3)} to ${band.max.toPrecision(3)}`,
      });
      continue;
    }
    const previous = lastGood?.[code];
    const hasReference =
      typeof previous === 'number' && Number.isFinite(previous) && previous > 0;
    if (
      hasReference &&
      Math.abs(rate - previous) > previous * FALLBACK_FX_MAX_JUMP
    ) {
      refused.push({
        code,
        rate,
        reason: 'jumped',
        detail: `more than ${FALLBACK_FX_MAX_JUMP * 100}% from the last good ${previous}`,
      });
      continue;
    }
    kept[code] = rate;
    if (bandApplies || hasReference) checked.push(code);
  }
  return { rates: kept, refused, checked };
}

/**
 * #5862 (#5869 review R7): where each live screen of an exchangerate-api.com
 * table goes. `FallbackFxRefusalAlertService` registers itself at boot, as
 * `BotFxOutageService` does onto `bot-fx-rates.ts`; unit tests and scripts
 * leave it unset. A refused currency starts or continues its refusal episode;
 * a pair a check covered and kept takes that pair off it.
 */
export type FallbackFxScreenSink = {
  /**
   * One call per currency a screen refused: `currency` is the code whose rate
   * looks wrong (`refusedFallbackFxCurrency`), `refusals` the table keys of
   * `base` refused because of it.
   */
  readonly refused: (
    base: string,
    currency: string,
    refusals: readonly FallbackFxRefusal[],
    at: Date,
  ) => void;
  /** The table keys a check covered and kept, never the base itself. */
  readonly accepted: (base: string, codes: readonly string[], at: Date) => void;
};

let screenSink: FallbackFxScreenSink | null = null;

/** Boot seam for `FallbackFxRefusalAlertService`; null unregisters it. */
export function configureFallbackFxScreenSink(
  sink: FallbackFxScreenSink | null,
): void {
  screenSink = sink;
}

/**
 * #5862 (#5907 review L1): the currency whose rate a refusal in the `base`
 * table points at. Every table holds USD, and the band of a rate to USD is
 * exactly the base's own band (USD is the anchor), so a refused USD entry
 * says the table's own currency is off: one slipped currency fails every
 * banded entry of its own table, and all of them name it. Otherwise each
 * refused entry names its own code. The USD table's base is never the one.
 */
export function refusedFallbackFxCurrency(
  base: string,
  refusal: FallbackFxRefusal,
  refused: readonly FallbackFxRefusal[],
): string {
  const baseCode = normalizeCode(base);
  const baseIsOff =
    baseCode !== 'USD' &&
    refused.some((entry) => normalizeCode(entry.code) === 'USD');
  return baseIsOff ? baseCode : normalizeCode(refusal.code);
}

/**
 * Tells the sink, if any, what one live screen of the `base` table refused and
 * kept, at `at`: the refusals grouped by the currency they point at, so one
 * slipped currency is one call per table, and the kept rates a check covered
 * (`checked`): a rate nothing checked says nothing about a refusal. A
 * throwing sink never changes a rate.
 */
export function reportFallbackFxScreen(
  base: string,
  screened: ScreenedFallbackFxRates,
  at: Date,
): void {
  const sink = screenSink;
  if (!sink) return;
  const baseCode = normalizeCode(base);
  const byCurrency = new Map<string, FallbackFxRefusal[]>();
  for (const refusal of screened.refused) {
    const currency = refusedFallbackFxCurrency(
      baseCode,
      refusal,
      screened.refused,
    );
    const group = byCurrency.get(currency);
    if (group) group.push(refusal);
    else byCurrency.set(currency, [refusal]);
  }
  for (const [currency, refusals] of byCurrency) {
    try {
      sink.refused(baseCode, currency, refusals, at);
    } catch {
      // The alert path is best-effort; pricing goes on.
    }
  }
  // `checked` never holds the base: its own rate has no band.
  if (screened.checked.length === 0) return;
  try {
    sink.accepted(baseCode, screened.checked, at);
  } catch {
    // The alert path is best-effort; pricing goes on.
  }
}
