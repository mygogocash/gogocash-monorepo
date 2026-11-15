// prod-readiness F14/F15/F17/F18: the display/leaderboard/cron FX helpers used
// an un-cached, un-timed fetch that failed hard on any transient blip (silent
// under-reporting on dashboards; a mid-loop NaN throw that aborted the whole
// point-payout batch). Backport the withdraw path's fetchRate resilience: a
// short in-memory cache + request timeout + serve-last-known on failure, so a
// transient outage is absorbed rather than corrupting output. Only a genuine
// COLD-CACHE outage still returns the legacy null/[] sentinel, so every existing
// caller contract is preserved.
//
// #3097 — when Nest has wired persistence (`configureFxRatePersistence`), every
// good fetch is also stored in Mongo, so a process that restarts while the free
// site is down can still price from the stored table. Every fallback, memory or
// stored, is bounded by FX_LAST_GOOD_MAX_AGE_MS: past that age the helper
// returns the null sentinel and the caller defers rather than price money at an
// old rate. A failed fetch with nothing young enough fires the ops alert hook.
//
// #3928 — one request per base at a time (concurrent callers share it), no
// retry for FX_RETRY_AFTER_FAILURE_MS after a failure, and reads a person waits
// on may opt into stale-while-revalidate, so they never wait on the site while
// a table young enough for a fallback exists.
//
// #6458 — a withdrawal reads its tables before its lock opens (`warmInto`),
// and inside the lock reads only the tables that read obtained (`cacheOnly`),
// so no fetch runs while a withdrawal transaction is open. A fresh table must
// still be fresh inside; an outage's last good table keeps its day.
//
// #3097 (founder decision D7): with BOT_FX_ENABLED=1 and BOT_FX_API_KEY set,
// the Bank of Thailand daily rate (`src/fx/bot-fx-rates.ts`) is asked first for
// the currencies it publishes. exchangerate-api.com answers whenever BOT cannot,
// and is the only source while the switch is off. Every stored table names the
// source that priced it.
//
// #5862 (F-M3) — an exchangerate-api.com table is screened before it prices
// anything (`src/fx/fallback-fx-sanity.ts`): a rate outside its currency's band,
// or more than 20% from the last good table stored for that base, is left out,
// so that currency has no rate and a caller that prices money defers. A stored
// table loaded as a fallback is held to the same bands.
import {
  BOT_FX_SOURCE,
  fetchBotFxRates,
  isBotFxEnabled,
  resetBotFxStateForTests,
} from 'src/fx/bot-fx-rates';
import {
  cleanFxRates,
  EXCHANGERATE_API_FX_SOURCE,
  getFxRatePersistence,
  type FxRateSource,
} from 'src/fx/fx-rate-persistence';
import {
  reportFallbackFxScreen,
  screenFallbackFxRates,
  type ScreenedFallbackFxRates,
} from 'src/fx/fallback-fx-sanity';

const FX_TTL_MS = 10 * 60 * 1000;
const FX_TIMEOUT_MS = 5000;
/**
 * #3097 — the oldest rate table any fallback may serve, measured from when our
 * server fetched it. The free source publishes once a day, so a table younger
 * than a day is at most one publication behind. There was no limit before
 * #3097; a day is the conservative bound chosen with it.
 */
const FX_LAST_GOOD_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Clock skew tolerated between the server that stored a table and the reader. */
const FX_FUTURE_SKEW_MS = FX_TTL_MS;
/**
 * #3928 — after a failed fetch, how long every caller answers from the last
 * good table (or the null sentinel) instead of asking the site again. Without
 * it each conversion during an outage waited out FX_TIMEOUT_MS on its own: the
 * wallet balance did that once per conversion group, 20 s in all.
 */
const FX_RETRY_AFTER_FAILURE_MS = 60 * 1000;
/**
 * #3097 — one rate table and which table it is: the provider, the Bank of
 * Thailand day, and whether it answered as a last-good fallback.
 */
type FxTable = {
  readonly rates: Record<string, number>;
  readonly source: FxRateSource;
  /** When our server fetched the table (epoch ms). */
  readonly fetchedAt: number;
};

/**
 * #6458 Part 3 — one table a withdrawal read before its lock, and how it got
 * it: `fresh` from a source, or `outage`, the last good table the outage path
 * serves when the source fails (founder decision, 15 Nov 2026: "Keep outage
 * table").
 */
type WarmedFxTable = {
  readonly rates: Record<string, number>;
  readonly fetchedAt: number;
  readonly mode: 'fresh' | 'outage';
};

/**
 * #6458 Part 3 — the tables one withdrawal read before its lock, by base.
 * Made per request (`createFxWarmup`) and handed into the lock, so nothing
 * another request does to the shared table between the two can change what
 * the read inside the lock decides.
 */
type FxWarmup = {
  readonly tables: Map<string, WarmedFxTable>;
};

function createFxWarmup(): FxWarmup {
  return { tables: new Map() };
}

/**
 * #6458 Part 3 — a copy of the warm-up's tables as they are now, for the
 * lock. A read of the warm-up still in flight when the request goes on to its
 * lock (a failed warm-up stops waiting for its other reads) records into the
 * original, never into this copy, so what the lock reads is fixed here.
 */
function sealFxWarmup(warmup: FxWarmup): FxWarmup {
  return { tables: new Map(warmup.tables) };
}

const fxRatesCache = new Map<
  string,
  {
    rates: Record<string, number>;
    expiresAt: number;
    fetchedAt: number;
    source: FxRateSource;
  }
>();
/** The one upstream request per base in flight; concurrent callers share it. */
const fxRefreshes = new Map<string, Promise<FxTable | null>>();
/**
 * Bases whose last fetch failed, with the moment the site may be asked again.
 * An entry stays until a fetch succeeds, so an outage is logged once.
 */
const fxRetryAfter = new Map<string, number>();
/**
 * #5862 — the last table stored as the last good one for each base, as stored:
 * what the jump guard measures an exchangerate-api.com rate from. Kept apart
 * from `fxRatesCache`, which also holds a table served with a refused rate
 * left out: measuring from that table would let the refused rate in on the
 * next fetch.
 */
const fxLastStored = new Map<
  string,
  { rates: Record<string, number>; fetchedAt: number }
>();

type FxReadOptions = {
  /**
   * #3928 — answer from a table that is past FX_TTL_MS but still young enough
   * for a fallback, and refresh it in the background. Only for reads a person
   * waits on (the wallet balance); withdrawal gates and jobs that price money
   * leave it out and keep waiting for a fresh table.
   */
  readonly staleWhileRevalidate?: boolean;
  /**
   * #6458 Part 3 — a read before the withdrawal lock: the usual gate read
   * (a table under FX_TTL_MS, else a fetch, else the outage's last good
   * table), which also records each table it answers with into this warm-up.
   */
  readonly warmInto?: FxWarmup;
  /**
   * #6458 Part 3 — a read inside the withdrawal lock: answer only from this
   * warm-up's tables, and never fetch, read the shared table or the store, or
   * refresh in the background.
   * - A `fresh` table answers while it is under FX_TTL_MS. Past that it gives
   *   the null sentinel, never an older table, so the caller refuses with its
   *   retryable 503 and computes nothing (founder decision, 15 Nov 2026:
   *   "Refuse and retry").
   * - An `outage` table answers while it is under FX_LAST_GOOD_MAX_AGE_MS,
   *   as the outage path serves it ("Keep outage table").
   * - A base the warm-up did not read gives the null sentinel.
   * Wins over staleWhileRevalidate.
   */
  readonly cacheOnly?: FxWarmup;
};

function isYoungEnough(fetchedAt: number, now: number): boolean {
  const age = now - fetchedAt;
  return (
    Number.isFinite(age) &&
    age <= FX_LAST_GOOD_MAX_AGE_MS &&
    age >= -FX_FUTURE_SKEW_MS
  );
}

/** Test seam: drop the process-local FX table so the next call is cold. */
function resetFxRatesCacheForTests(): void {
  fxRatesCache.clear();
  fxRefreshes.clear();
  fxRetryAfter.clear();
  fxLastStored.clear();
  resetBotFxStateForTests();
}

/** Test seam: wait for the background refreshes still in flight. */
async function settleFxRefreshesForTests(): Promise<void> {
  await Promise.allSettled(fxRefreshes.values());
}

/**
 * #3097 — the last good table for `base` without calling the upstream: process
 * memory first, then the stored snapshot. Either is used only while it is
 * younger than FX_LAST_GOOD_MAX_AGE_MS, and either answers as a last-good
 * table (`source.lastGood`), with the provider and BOT day it was fetched
 * with. Never throws; null means "no usable rate", which callers already
 * treat as unpriceable.
 */
async function lastGoodExchangeRates(
  base: string,
  now: number = Date.now(),
): Promise<FxTable | null> {
  const cached = fxRatesCache.get(base);
  if (cached && isYoungEnough(cached.fetchedAt, now)) {
    return {
      rates: cached.rates,
      source: { ...cached.source, lastGood: true },
      fetchedAt: cached.fetchedAt,
    };
  }
  const persistence = getFxRatePersistence();
  if (!persistence) return null;
  let snapshot: Awaited<ReturnType<typeof persistence.loadLastGood>> = null;
  try {
    snapshot = await persistence.loadLastGood(base);
  } catch {
    snapshot = null;
  }
  const fetchedAt = snapshot?.fetchedAt?.getTime();
  const rates = bandedStoredRates(base, snapshot?.rates);
  if (!rates || fetchedAt === undefined || !isYoungEnough(fetchedAt, now)) {
    return null;
  }
  // A stored table names the provider it was saved with. A row stored before
  // that names none, and none is guessed. A BOT day only travels with a BOT
  // table: a row an older server re-saved from exchangerate-api.com can still
  // carry the day an earlier BOT table left on it.
  const source: FxRateSource = {
    provider: snapshot?.source ?? null,
    botDay:
      snapshot?.source === BOT_FX_SOURCE ? (snapshot?.botDay ?? null) : null,
    lastGood: true,
  };
  // Hold the stored table for one TTL so a sustained outage does not read
  // Mongo on every conversion, but never past the age limit.
  fxRatesCache.set(base, {
    rates,
    fetchedAt,
    expiresAt: Math.min(now + FX_TTL_MS, fetchedAt + FX_LAST_GOOD_MAX_AGE_MS),
    source,
  });
  return { rates, source, fetchedAt };
}

/**
 * The rate table for `base`: one table prices every target, so the USD and THB
 * conversions of a currency share one fetch. Fresh for FX_TTL_MS, then one
 * shared request per base asks the site again.
 */
async function fetchExchangeRates(
  base: string,
  { staleWhileRevalidate = false, warmInto, cacheOnly }: FxReadOptions = {},
): Promise<Record<string, number> | null> {
  const now = Date.now();
  if (cacheOnly) {
    return warmedRates(cacheOnly, base, now);
  }
  const cached = fxRatesCache.get(base);
  if (cached && cached.expiresAt > now) {
    if (warmInto) recordWarmedTable(warmInto, base, cached);
    return cached.rates;
  }
  if (staleWhileRevalidate && cached && isYoungEnough(cached.fetchedAt, now)) {
    // Nobody awaits this refresh, so a throwing alert hook must not surface as
    // an unhandled rejection.
    refreshExchangeRates(base).catch(() => undefined);
    return cached.rates;
  }
  const table = await refreshExchangeRates(base);
  if (table && warmInto) recordWarmedTable(warmInto, base, table);
  return table?.rates ?? null;
}

/** #6458 Part 3 — notes the table a read before the lock answered with. */
function recordWarmedTable(
  warmup: FxWarmup,
  base: string,
  table: Pick<FxTable, 'rates' | 'source' | 'fetchedAt'>,
): void {
  warmup.tables.set(base, {
    rates: { ...table.rates },
    fetchedAt: table.fetchedAt,
    mode: table.source.lastGood ? 'outage' : 'fresh',
  });
}

/** #6458 Part 3 — the read inside the lock: see `FxReadOptions.cacheOnly`. */
function warmedRates(
  warmup: FxWarmup,
  base: string,
  now: number,
): Record<string, number> | null {
  const table = warmup.tables.get(base);
  if (!table) return null;
  const usable =
    table.mode === 'fresh'
      ? table.fetchedAt + FX_TTL_MS > now
      : isYoungEnough(table.fetchedAt, now);
  return usable ? table.rates : null;
}

/**
 * #3097 — the table for `base` with its source, for the one caller that stores
 * it (`convertToUSDWithSource`). The same cache, the same shared request and
 * the same fallbacks as `fetchExchangeRates`, without stale-while-revalidate.
 */
async function fetchExchangeTable(base: string): Promise<FxTable | null> {
  const cached = fxRatesCache.get(base);
  if (cached && cached.expiresAt > Date.now()) {
    return {
      rates: cached.rates,
      source: cached.source,
      fetchedAt: cached.fetchedAt,
    };
  }
  return refreshExchangeRates(base);
}

/** Every caller for `base` shares the request already in progress. */
function refreshExchangeRates(base: string): Promise<FxTable | null> {
  const inFlight = fxRefreshes.get(base);
  if (inFlight) return inFlight;
  const refresh = loadExchangeRates(base).finally(() => {
    fxRefreshes.delete(base);
  });
  fxRefreshes.set(base, refresh);
  return refresh;
}

function describeFxError(error: unknown): string {
  if (error instanceof Error && error.name === 'AbortError') {
    return `no answer within ${FX_TIMEOUT_MS} ms`;
  }
  return error instanceof Error ? error.message : String(error);
}

/** A rate table and the moment our server fetched it (epoch ms). */
type StoredFxTable = {
  readonly rates: Record<string, number>;
  readonly fetchedAt: number;
};

/** One live rate table and the source that priced it. */
type LiveFxTable = {
  readonly rates: Record<string, number>;
  readonly source: string;
  /** #3097 — the Bank of Thailand day of a BOT table; null for exchangerate-api.com. */
  readonly botDay: string | null;
  /**
   * #5862 — what to store as the last good table, or null to keep the one
   * stored before (`lastGoodAfterScreen`). It can differ from `rates`, the
   * table served now.
   */
  readonly lastGood: StoredFxTable | null;
};

/**
 * #5862 — a stored table's rates, cleaned and without any rate outside its
 * currency's band (a table stored before the bands existed may hold one).
 * Null when nothing usable is left.
 */
function bandedStoredRates(
  base: string,
  rates: unknown,
): Record<string, number> | null {
  const cleaned = cleanFxRates(rates);
  if (!cleaned) return null;
  return cleanFxRates(screenFallbackFxRates(base, cleaned, null).rates);
}

/**
 * #5862 — the last good table the jump guard measures from: the one this
 * process last stored, else the stored snapshot, each only while younger than
 * FX_LAST_GOOD_MAX_AGE_MS. Never throws; null means "band only".
 */
async function jumpReferenceTable(
  base: string,
  now: number,
): Promise<StoredFxTable | null> {
  const stored = fxLastStored.get(base);
  if (stored && isYoungEnough(stored.fetchedAt, now)) return stored;
  const persistence = getFxRatePersistence();
  if (!persistence) return null;
  try {
    const snapshot = await persistence.loadLastGood(base);
    const fetchedAt = snapshot?.fetchedAt?.getTime();
    const rates = bandedStoredRates(base, snapshot?.rates);
    if (!rates || fetchedAt === undefined || !isYoungEnough(fetchedAt, now)) {
      return null;
    }
    const table = { rates, fetchedAt };
    fxLastStored.set(base, table);
    return table;
  } catch {
    return null;
  }
}

/**
 * #5862 — the last good table to store after a screen, or null to keep the
 * one stored before.
 * - A jump refusal: null. The table is served without the rate, but the next
 *   fetch is measured from the same last good rate. Once that table is older
 *   than FX_LAST_GOOD_MAX_AGE_MS the guard stops applying, so a real move is
 *   priced again within a day.
 * - A band refusal whose code the last good table (`reference`, young enough)
 *   holds (#5882 review L-1): the screened table plus that last good rate, so
 *   a restart followed by a site outage still finds the old good rate instead
 *   of none (a 503). The table is stamped with the reference's fetch time
 *   plus 1 ms (the store keeps only a newer table): stamped now, each store
 *   would carry the old rate a day further for as long as the slip lasts, so
 *   it could price money long past the day. The trade-off: the table's fresh
 *   rates count as old as the carried one, so after a restart they serve as a
 *   fallback only until its day is up; then the reference is too old and the
 *   next screen stores the table without the refused rate, stamped now.
 * - Otherwise: the screened table, stamped now (with a band refusal, without
 *   the refused rate, as before).
 */
function lastGoodAfterScreen(
  screened: ScreenedFallbackFxRates,
  reference: StoredFxTable | null,
  now: number,
): StoredFxTable | null {
  if (screened.refused.some((refusal) => refusal.reason === 'jumped')) {
    return null;
  }
  const carried: Record<string, number> = {};
  for (const refusal of screened.refused) {
    const previous = reference?.rates[refusal.code];
    if (typeof previous === 'number') carried[refusal.code] = previous;
  }
  if (!reference || Object.keys(carried).length === 0) {
    return { rates: screened.rates, fetchedAt: now };
  }
  return {
    rates: { ...screened.rates, ...carried },
    fetchedAt: reference.fetchedAt + 1,
  };
}

/**
 * #5862 — the exchangerate-api.com table without the rates that fail the band
 * or the jump guard, with one warning per refused rate: the currencies and
 * the rate only, never an order or a member. Each screen also reaches the
 * refusal alert (#5869 review R7), which raises a currency refused for 6 hours.
 */
async function screenedExchangerateApiTable(
  base: string,
  now: number,
): Promise<LiveFxTable> {
  const fetched = await fetchExchangerateApiRates(base);
  const reference = await jumpReferenceTable(base, now);
  const screened = screenFallbackFxRates(
    base,
    fetched,
    reference?.rates ?? null,
  );
  for (const refusal of screened.refused) {
    console.warn(
      `FX rates for ${base}: refused the exchangerate-api.com rate to ${refusal.code}, ` +
        `${refusal.rate} (${refusal.detail}); ${base} to ${refusal.code} has no rate from this table, ` +
        'so money waits for a plausible one',
    );
  }
  reportFallbackFxScreen(base, screened, new Date(now));
  return {
    rates: screened.rates,
    source: EXCHANGERATE_API_FX_SOURCE,
    botDay: null,
    lastGood: lastGoodAfterScreen(screened, reference, now),
  };
}

/**
 * #3097 (D7): the Bank of Thailand first when its switch is on and it prices
 * this base, else exchangerate-api.com. Throws only when exchangerate-api.com
 * fails, so the outage handling in loadExchangeRates is unchanged. With the
 * switch off this asks exchangerate-api.com at once, exactly as before.
 */
async function fetchLiveRates(base: string, now: number): Promise<LiveFxTable> {
  if (isBotFxEnabled()) {
    const bot = await fetchBotFxRates(base, {
      now: new Date(now),
      fetchImpl: (input, init) => fetch(input, init),
    });
    if (bot) {
      return {
        rates: bot.rates,
        source: BOT_FX_SOURCE,
        botDay: bot.period,
        lastGood: { rates: bot.rates, fetchedAt: now },
      };
    }
  }
  return screenedExchangerateApiTable(base, now);
}

/**
 * exchangerate-api.com v4: free, no key, no contract, every base it serves.
 * Throws on any failure, with the messages the outage log has always shown.
 */
async function fetchExchangerateApiRates(
  base: string,
): Promise<Record<string, number>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FX_TIMEOUT_MS);
  try {
    const response = await fetch(
      `https://api.exchangerate-api.com/v4/latest/${base}`,
      { signal: controller.signal },
    );
    if (!response.ok) {
      throw new Error(`Failed to fetch exchange rate for ${base}`);
    }
    const data = await response.json();
    // #3928: keep only positive rates under currency codes, and treat a 200
    // with none as a failure: a broken answer then falls back to the last good
    // table instead of being cached as fresh for FX_TTL_MS.
    const rates = cleanFxRates(data?.rates);
    if (!rates) {
      throw new Error(`Exchange rates not found for ${base}`);
    }
    return rates;
  } finally {
    clearTimeout(timer);
  }
}

async function loadExchangeRates(base: string): Promise<FxTable | null> {
  const now = Date.now();
  const retryAt = fxRetryAfter.get(base);
  if (retryAt !== undefined && retryAt > now) {
    // The site failed moments ago: answer from the last good table now
    // instead of waiting on it again.
    return lastGoodExchangeRates(base, now);
  }

  try {
    const live = await fetchLiveRates(base, now);
    const source: FxRateSource = {
      provider: live.source,
      botDay: live.botDay,
      lastGood: false,
    };
    fxRatesCache.set(base, {
      rates: live.rates,
      expiresAt: now + FX_TTL_MS,
      fetchedAt: now,
      source,
    });
    if (live.lastGood) {
      persistLastGood(
        base,
        live.lastGood.rates,
        live.lastGood.fetchedAt,
        live.source,
        live.botDay,
      );
    }
    if (fxRetryAfter.delete(base)) {
      // Name the source that priced it: with BOT on, BOT can come back while
      // exchangerate-api.com, which other currencies depend on, is still down.
      console.log(`FX rates for ${base}: priced again by ${live.source}`);
    }
    return { rates: live.rates, source, fetchedAt: now };
  } catch (error) {
    // #3928 — one warning per outage, not one per conversion.
    if (!fxRetryAfter.has(base)) {
      console.warn(
        `FX rates for ${base}: the exchange-rate site failed (${describeFxError(error)}); ` +
          `serving the last good table while it is under ${FX_LAST_GOOD_MAX_AGE_MS / 3_600_000} h old ` +
          `and asking again every ${FX_RETRY_AFTER_FAILURE_MS / 1000} s`,
      );
    }
    fxRetryAfter.set(base, now + FX_RETRY_AFTER_FAILURE_MS);
    // Fail-soft: serve the last-known rates through a transient outage — from
    // process memory, else from the stored snapshot that survives deploys
    // (#3097) — but only while they are young enough. Anything else falls
    // through to the caller's null/[] sentinel.
    const lastGood = await lastGoodExchangeRates(base, now);
    if (lastGood) {
      return lastGood;
    }
    getFxRatePersistence()?.onColdFetchFailure?.(base);
    console.error(`Error fetching exchange rates for ${base}:`, error);
    return null;
  }
}

/** Fire-and-forget: storing the table must never slow down or break pricing. */
function persistLastGood(
  base: string,
  rates: Record<string, number>,
  fetchedAt: number,
  source: string,
  botDay: string | null,
): void {
  const cleaned = cleanFxRates(rates);
  if (!cleaned) return;
  // #5862: the jump guard's reference, in this process too.
  fxLastStored.set(base, { rates: cleaned, fetchedAt });
  const persistence = getFxRatePersistence();
  if (!persistence) return;
  persistence
    .saveLastGood(base, cleaned, new Date(fetchedAt), source, botDay)
    .catch(() => undefined);
}

async function convertToUSD(
  currency: string,
  amount: number,
): Promise<{ usdAmount: number | null; exchangeRate: number | null }> {
  if (currency === 'USD') {
    return { usdAmount: amount, exchangeRate: 1 };
  }

  const rates = await fetchExchangeRates(currency);
  const exchangeRate = rates?.USD;
  if (!exchangeRate || !Number.isFinite(exchangeRate)) {
    return { usdAmount: null, exchangeRate: null };
  }
  return { usdAmount: amount * exchangeRate, exchangeRate };
}

/**
 * #3097 — `convertToUSD` plus which table priced the rate (`fxSource`), for
 * partner-order ingest, which stores it on the order. `fxSource` is null
 * whenever no table priced anything: USD itself, or no usable rate.
 */
async function convertToUSDWithSource(
  currency: string,
  amount: number,
): Promise<{
  usdAmount: number | null;
  exchangeRate: number | null;
  fxSource: FxRateSource | null;
}> {
  if (currency === 'USD') {
    return { usdAmount: amount, exchangeRate: 1, fxSource: null };
  }

  const table = await fetchExchangeTable(currency);
  const exchangeRate = table?.rates.USD;
  if (!table || !exchangeRate || !Number.isFinite(exchangeRate)) {
    return { usdAmount: null, exchangeRate: null, fxSource: null };
  }
  return {
    usdAmount: amount * exchangeRate,
    exchangeRate,
    fxSource: table.source,
  };
}

async function convertToTHB(
  currency: string,
  amount: number,
): Promise<{ amount: number | null; exchangeRate: number | null }> {
  if (currency === 'THB') {
    return { amount: amount, exchangeRate: 1 };
  }

  const rates = await fetchExchangeRates(currency);
  const exchangeRate = rates?.THB;
  if (!exchangeRate || !Number.isFinite(exchangeRate)) {
    return { amount: null, exchangeRate: null };
  }
  return { amount: amount * exchangeRate, exchangeRate };
}

async function rateCurrencyUSD(
  options?: FxReadOptions,
): Promise<{ [key: string]: number }[]> {
  const rates = await fetchExchangeRates('USD', options);
  // Preserve the legacy sentinel: callers read rate['THB'] and guard on it.
  return (rates as unknown as { [key: string]: number }[]) ?? [];
}

const thaiBanks = [
  {
    code: '002',
    shortName: 'BBL',
    nameEn: 'Bangkok Bank',
    nameTh: 'ธนาคารกรุงเทพ',
  },
  {
    code: '004',
    shortName: 'KBANK',
    nameEn: 'Kasikornbank',
    nameTh: 'ธนาคารกสิกรไทย',
  },
  {
    code: '006',
    shortName: 'KTB',
    nameEn: 'Krungthai Bank',
    nameTh: 'ธนาคารกรุงไทย',
  },
  {
    code: '011',
    shortName: 'TTB',
    nameEn: 'TMBThanachart Bank',
    nameTh: 'ธนาคารทหารไทยธนชาต',
  },
  {
    code: '014',
    shortName: 'SCB',
    nameEn: 'Siam Commercial Bank',
    nameTh: 'ธนาคารไทยพาณิชย์',
  },
  {
    code: '025',
    shortName: 'BAY',
    nameEn: 'Bank of Ayudhya (Krungsri)',
    nameTh: 'ธนาคารกรุงศรีอยุธยา',
  },
  {
    code: '030',
    shortName: 'GSB',
    nameEn: 'Government Savings Bank',
    nameTh: 'ธนาคารออมสิน',
  },
  {
    code: '034',
    shortName: 'BAAC',
    nameEn: 'Bank for Agriculture and Agricultural Cooperatives',
    nameTh: 'ธนาคารเพื่อการเกษตรและสหกรณ์การเกษตร',
  },
  {
    code: '066',
    shortName: 'ISBT',
    nameEn: 'Islamic Bank of Thailand',
    nameTh: 'ธนาคารอิสลามแห่งประเทศไทย',
  },
  {
    code: '069',
    shortName: 'SMEB',
    nameEn: 'SME Development Bank',
    nameTh: 'ธนาคารพัฒนาวิสาหกิจขนาดกลางและขนาดย่อมแห่งประเทศไทย',
  },
  {
    code: '067',
    shortName: 'CIMBT',
    nameEn: 'CIMB Thai Bank',
    nameTh: 'ธนาคารซีไอเอ็มบีไทย',
  },
  {
    code: '068',
    shortName: 'UOBT',
    nameEn: 'United Overseas Bank (Thai)',
    nameTh: 'ธนาคารยูโอบี',
  },
  {
    code: '070',
    shortName: 'LHFG',
    nameEn: 'Land and Houses Bank',
    nameTh: 'ธนาคารแลนด์ แอนด์ เฮ้าส์',
  },
  {
    code: '071',
    shortName: 'TTI',
    nameEn: 'TISCO Bank',
    nameTh: 'ธนาคารทิสโก้',
  },
  {
    code: '073',
    shortName: 'KKP',
    nameEn: 'Kiatnakin Phatra Bank',
    nameTh: 'ธนาคารเกียรตินาคินภัทร',
  },
];
export {
  convertToUSD,
  convertToUSDWithSource,
  thaiBanks,
  convertToTHB,
  rateCurrencyUSD,
  fetchExchangeRates,
  createFxWarmup,
  sealFxWarmup,
  resetFxRatesCacheForTests,
  settleFxRefreshesForTests,
  FX_LAST_GOOD_MAX_AGE_MS,
  FX_RETRY_AFTER_FAILURE_MS,
};
export type { FxReadOptions, FxWarmup };
