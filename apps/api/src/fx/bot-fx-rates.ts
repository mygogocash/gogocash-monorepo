/**
 * #3097 (founder decision D7): the Bank of Thailand daily average exchange
 * rate, the main FX source when switched on. exchangerate-api.com, in
 * `utils/helper.ts`, stays the fallback, and is the only source while the
 * switch is off.
 *
 * - Switch: BOT_FX_ENABLED, fail-closed (only the literal `1`). The helper asks
 *   `isBotFxEnabled` before it calls `fetchBotFxRates`.
 * - Key: BOT_FX_API_KEY, the token from the BOT API portal, sent only as the
 *   raw Authorization header (no `Bearer ` prefix). It never reaches a URL or
 *   a log line. With the switch on and no key, BOT is skipped and that is
 *   logged once per process.
 * - Every failure returns null, so the helper falls back; nothing here throws
 *   to a caller. A failed request is not retried for a minute, and each
 *   currency logs a failure once until BOT prices it again.
 * - Each BOT request's outcome (an answer, a failed request, or no key while
 *   switched on) goes to the outcome sink `BotFxOutageService` registers at
 *   boot, which raises the ops alert after 24 hours of failures in a row. A
 *   currency BOT answers without a usable row is not reported.
 * - BOT publishes on Thai business days only, as THB per unit of each currency
 *   (IDR per 1,000). A currency is priced from the latest published day on or
 *   before today in Bangkok, at most BOT_FX_LOOKBACK_DAYS back, on which both
 *   its own row and the USD row exist, so a cross never mixes two days.
 * - #5862 (R-L5): that day is used only while it is at most
 *   BOT_FX_MAX_AGE_DAYS Bangkok calendar days before today; an older one
 *   falls back to exchangerate-api.com. An answer whose newest USD row is
 *   older than that is reported to the outage sink as `stale_rate`, never as
 *   an answer, so a stale feed keeps the outage count running.
 * - A row is used only when its English name states the quote unit expected
 *   below and its THB rate sits inside a wide sanity band, so a changed label
 *   or a misread unit can never price an order 100 or 1,000 times off: that
 *   currency falls back to exchangerate-api.com instead.
 * - Divisions are exact decimals cut, never rounded (`fx-decimal.ts`).
 */
import { bangkokDayKey } from 'src/utils/bangkok-day';
import {
  divideRates,
  exactRateToNumber,
  invertRate,
  parsePlainDecimal,
  perUnitRate,
  quoteUnitFromCurrencyName,
  type ExactRate,
} from './fx-decimal';

/** The `source` stored on a snapshot this module priced. */
export const BOT_FX_SOURCE =
  'bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE';

const BOT_FX_ENDPOINT =
  'https://gateway.api.bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE/';
const BOT_FX_TIMEOUT_MS = 5000;
/** One BOT answer prices every currency this long: BOT publishes once a business day. */
export const BOT_FX_TABLE_TTL_MS = 60 * 60 * 1000;
/** After a failed request, BOT is not asked again for this long. */
export const BOT_FX_RETRY_AFTER_FAILURE_MS = 60 * 1000;
/** Calendar days back from today in Bangkok: covers weekends and Thai holidays. */
const BOT_FX_LOOKBACK_DAYS = 10;
/**
 * #5862 (R-L5): the oldest published day used, in Bangkok calendar days before
 * today. Six covers a weekend followed by a three-day holiday run: Songkran
 * 2026 falls on Monday 13 to Wednesday 15 April, so on Thursday 16 April,
 * until BOT publishes that day, the newest rate is Friday 10 April's, 6 days
 * old. The request still looks BOT_FX_LOOKBACK_DAYS back, so an answer
 * between the two ages is told apart from one with no USD row at all.
 */
const BOT_FX_MAX_AGE_DAYS = 6;
const DAY_MS = 24 * 60 * 60 * 1000;

type BotCurrencyRule = {
  /** BOT's figure is THB per this many units; the English name must state the same count. */
  readonly quoteUnit: number;
  /**
   * Sanity band for THB per ONE unit, about a third to three times the
   * late-2026 level. A real market move stays inside; a misread quote unit (a
   * factor of 100 or 1,000) cannot.
   */
  readonly minThbPerUnit: number;
  readonly maxThbPerUnit: number;
};

/**
 * The currencies priced here: the partner currencies among the 19 that BOT's
 * daily average (DAILY_AVG_EXG_RATE v2.0.2, commercial-bank rates) publishes.
 * THB is the base of every row. BOT does not publish TWD, VND, LAK or KHR
 * there, so they never reach BOT and exchangerate-api.com prices them at once.
 */
const BOT_CURRENCIES: ReadonlyMap<string, BotCurrencyRule> = new Map<
  string,
  BotCurrencyRule
>([
  ['USD', { quoteUnit: 1, minThbPerUnit: 11, maxThbPerUnit: 100 }],
  ['MYR', { quoteUnit: 1, minThbPerUnit: 2.5, maxThbPerUnit: 23 }],
  ['SGD', { quoteUnit: 1, minThbPerUnit: 8, maxThbPerUnit: 75 }],
  ['PHP', { quoteUnit: 1, minThbPerUnit: 0.19, maxThbPerUnit: 1.7 }],
  ['IDR', { quoteUnit: 1000, minThbPerUnit: 0.0007, maxThbPerUnit: 0.006 }],
]);
const BOT_FX_BASES: ReadonlySet<string> = new Set([
  'THB',
  ...BOT_CURRENCIES.keys(),
]);

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Published day (YYYY-MM-DD) -> currency -> THB per one unit. */
type BotDays = ReadonlyMap<string, ReadonlyMap<string, ExactRate>>;

/** A currency's rates (THB and/or USD only) and the BOT day they were published. */
type BotFxTable = {
  readonly rates: Record<string, number>;
  readonly period: string;
};

type BotFxFetch = (input: string, init?: RequestInit) => Promise<Response>;

type BotFxContext = {
  readonly now: Date;
  readonly fetchImpl: BotFxFetch;
  /** Defaults to `process.env`; specs pass their own. */
  readonly env?: NodeJS.ProcessEnv;
};

let daysCache: { asOf: string; days: BotDays; expiresAt: number } | null = null;
let daysLoad: { asOf: string; promise: Promise<BotDays> } | null = null;
let retryAfter = 0;
const failingBases = new Set<string>();
let keyMissingLogged = false;

/**
 * #3097 (D7 follow-up): why a BOT request failed or was not made, as the
 * closed vocabulary the ops alert prints.
 */
type BotFxFailureReason = 'key_missing' | 'request_failed' | 'stale_rate';

/**
 * Where each BOT request outcome goes. `BotFxOutageService` registers itself
 * at boot; unit tests and scripts leave it unset.
 */
type BotFxOutcomeSink = {
  readonly failed: (reason: BotFxFailureReason, at: Date) => void;
  readonly answered: (at: Date) => void;
};

let outcomeSink: BotFxOutcomeSink | null = null;

/** Boot seam for `BotFxOutageService`; null unregisters it. */
export function configureBotFxOutcomeSink(sink: BotFxOutcomeSink | null): void {
  outcomeSink = sink;
}

/** Tells the sink, if any. A throwing sink never changes a rate or a fallback. */
function tellSink(call: (sink: BotFxOutcomeSink) => void): void {
  if (!outcomeSink) return;
  try {
    call(outcomeSink);
  } catch {
    // The alert path is best-effort; pricing goes on.
  }
}

/** Test seam: forget the cached answer, the backoff and what was logged. */
export function resetBotFxStateForTests(): void {
  daysCache = null;
  daysLoad = null;
  retryAfter = 0;
  failingBases.clear();
  keyMissingLogged = false;
}

/** The switch. Fail-closed: only the literal `1` turns BOT on. */
export function isBotFxEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BOT_FX_ENABLED === '1';
}

/**
 * The Bank of Thailand table for `base`, or null when BOT cannot price it: no
 * key, a currency it does not price here, a failed or unusable answer, or the
 * minute after a failed request. Never throws. The caller checks the switch.
 */
export async function fetchBotFxRates(
  base: string,
  ctx: BotFxContext,
): Promise<BotFxTable | null> {
  const env = ctx.env ?? process.env;
  const code = String(base ?? '')
    .trim()
    .toUpperCase();
  if (!BOT_FX_BASES.has(code)) return null;
  const key = env.BOT_FX_API_KEY?.trim();
  if (!key) {
    if (!keyMissingLogged) {
      keyMissingLogged = true;
      console.warn(
        'FX rates: BOT_FX_ENABLED is 1 but BOT_FX_API_KEY is not set, so the Bank of Thailand rate is skipped and exchangerate-api.com is used',
      );
    }
    tellSink((sink) => sink.failed('key_missing', ctx.now));
    return null;
  }
  const today = bangkokDayKey(ctx.now);
  let table: BotFxTable | null;
  try {
    const days = await loadDays(today, key, ctx);
    // Backing off after a failed request: exchangerate-api.com answers.
    if (days === null) return null;
    table = tableFor(days, code);
  } catch (error) {
    noteFailure(code, describeBotError(error, key));
    return null;
  }
  if (table === null) {
    noteFailure(
      code,
      `no usable ${code} rate on a day that also has the USD rate in the last ${BOT_FX_LOOKBACK_DAYS} days`,
    );
    return null;
  }
  if (isStaleDay(table.period, today)) {
    noteFailure(
      code,
      `the newest ${code} rate is from ${table.period}, more than ${BOT_FX_MAX_AGE_DAYS} days before ${today} in Bangkok`,
    );
    return null;
  }
  if (failingBases.delete(code)) {
    console.log(
      `FX rates for ${code}: the Bank of Thailand rate answers again`,
    );
  }
  return table;
}

/**
 * The parsed answer for Bangkok day `asOf`: from the cache while it is fresh,
 * else from the request already in flight, else from a new request. Null
 * while a failed request is backing off. Throws when the request fails.
 */
async function loadDays(
  asOf: string,
  key: string,
  ctx: BotFxContext,
): Promise<BotDays | null> {
  const nowMs = ctx.now.getTime();
  if (daysCache && daysCache.asOf === asOf && daysCache.expiresAt > nowMs) {
    return daysCache.days;
  }
  if (daysLoad && daysLoad.asOf === asOf) return daysLoad.promise;
  if (nowMs < retryAfter) return null;
  const load = {
    asOf,
    promise: requestDays(asOf, key, ctx).then(
      (days) => {
        daysCache = { asOf, days, expiresAt: nowMs + BOT_FX_TABLE_TTL_MS };
        // #5862: only a fresh answer ends an outage; a stale one is another
        // failure, so the outage row keeps counting toward the alert.
        if (isStaleDay(newestUsdDay(days), asOf)) {
          tellSink((sink) => sink.failed('stale_rate', ctx.now));
        } else {
          tellSink((sink) => sink.answered(ctx.now));
        }
        return days;
      },
      (error: unknown) => {
        retryAfter = nowMs + BOT_FX_RETRY_AFTER_FAILURE_MS;
        tellSink((sink) => sink.failed('request_failed', ctx.now));
        throw error;
      },
    ),
  };
  daysLoad = load;
  try {
    return await load.promise;
  } finally {
    if (daysLoad === load) daysLoad = null;
  }
}

async function requestDays(
  asOf: string,
  key: string,
  ctx: BotFxContext,
): Promise<BotDays> {
  const startPeriod = shiftIsoDay(asOf, -BOT_FX_LOOKBACK_DAYS);
  const url = new URL(BOT_FX_ENDPOINT);
  url.searchParams.set('start_period', startPeriod);
  url.searchParams.set('end_period', asOf);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BOT_FX_TIMEOUT_MS);
  try {
    const response = await ctx.fetchImpl(url.toString(), {
      method: 'GET',
      signal: controller.signal,
      headers: { Authorization: key, Accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const days = parseBotDays(await response.json(), startPeriod, asOf);
    if (![...days.values()].some((day) => day.has('USD'))) {
      throw new Error(
        `no usable USD rate in the last ${BOT_FX_LOOKBACK_DAYS} days`,
      );
    }
    return days;
  } finally {
    clearTimeout(timer);
  }
}

function parseBotDays(
  payload: unknown,
  startPeriod: string,
  asOf: string,
): BotDays {
  const days = new Map<string, Map<string, ExactRate>>();
  const details = asRecord(
    asRecord(asRecord(payload)?.result)?.data,
  )?.data_detail;
  if (!Array.isArray(details)) return days;
  for (const item of details) {
    const row = asRecord(item);
    if (!row) continue;
    const code =
      typeof row.currency_id === 'string'
        ? row.currency_id.trim().toUpperCase()
        : '';
    const rule = BOT_CURRENCIES.get(code);
    if (rule === undefined) continue;
    const period = typeof row.period === 'string' ? row.period.trim() : '';
    if (!ISO_DAY.test(period) || period < startPeriod || period > asOf) {
      continue;
    }
    const name =
      typeof row.currency_name_eng === 'string' ? row.currency_name_eng : '';
    if (quoteUnitFromCurrencyName(name) !== rule.quoteUnit) continue;
    const mid = parseMidRate(row.mid_rate);
    if (mid === null) continue;
    const thbPerUnit = perUnitRate(mid, rule.quoteUnit);
    const thb = exactRateToNumber(thbPerUnit);
    if (thb < rule.minThbPerUnit || thb > rule.maxThbPerUnit) continue;
    let day = days.get(period);
    if (!day) {
      day = new Map<string, ExactRate>();
      days.set(period, day);
    }
    if (!day.has(code)) day.set(code, thbPerUnit);
  }
  return days;
}

function parseMidRate(raw: unknown): ExactRate | null {
  try {
    return parsePlainDecimal(raw as string);
  } catch {
    return null;
  }
}

/** The latest day holding every row `code` needs, priced from that day only. */
function tableFor(days: BotDays, code: string): BotFxTable | null {
  const needed = code === 'USD' || code === 'THB' ? ['USD'] : [code, 'USD'];
  const latestFirst = [...days.keys()].sort().reverse();
  for (const period of latestFirst) {
    const day = days.get(period);
    if (!needed.every((need) => day.has(need))) continue;
    const usd = day.get('USD');
    if (code === 'USD') {
      return { rates: { THB: exactRateToNumber(usd) }, period };
    }
    if (code === 'THB') {
      return { rates: { USD: exactRateToNumber(invertRate(usd)) }, period };
    }
    const thb = day.get(code);
    return {
      rates: {
        THB: exactRateToNumber(thb),
        USD: exactRateToNumber(divideRates(thb, usd)),
      },
      period,
    };
  }
  return null;
}

function noteFailure(code: string, reason: string): void {
  if (failingBases.has(code)) return;
  failingBases.add(code);
  console.warn(
    `FX rates for ${code}: the Bank of Thailand rate failed (${reason}); using exchangerate-api.com`,
  );
}

function describeBotError(error: unknown, key: string): string {
  if (error instanceof Error && error.name === 'AbortError') {
    return `no answer within ${BOT_FX_TIMEOUT_MS} ms`;
  }
  const text = error instanceof Error ? error.message : String(error);
  return text.split(key).join('[redacted]');
}

/** The newest published day holding a USD row; `requestDays` ensures one exists. */
function newestUsdDay(days: BotDays): string {
  let newest = '';
  for (const [period, day] of days) {
    if (day.has('USD') && period > newest) newest = period;
  }
  return newest;
}

/**
 * #5862 (R-L5): true when `period` is more than BOT_FX_MAX_AGE_DAYS calendar
 * days before `today` (both Bangkok days, YYYY-MM-DD), or not a day at all.
 * Pure calendar arithmetic, so the server's time zone never matters.
 */
function isStaleDay(period: string, today: string): boolean {
  if (!ISO_DAY.test(period) || !ISO_DAY.test(today)) return true;
  const ageDays = (isoDayMs(today) - isoDayMs(period)) / DAY_MS;
  return !(ageDays <= BOT_FX_MAX_AGE_DAYS);
}

function isoDayMs(day: string): number {
  const [year, month, date] = day.split('-').map(Number);
  return Date.UTC(year, month - 1, date);
}

function shiftIsoDay(day: string, offsetDays: number): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date + offsetDays))
    .toISOString()
    .slice(0, 10);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
