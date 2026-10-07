import { bangkokDayKey } from 'src/utils/bangkok-day';
import {
  divideRates,
  invertRate,
  isPositiveRate,
  parsePlainDecimal,
  quoteUnitFromCurrencyName,
  scaleToPerUnit,
  exactRateToNumber,
  type ExactRate,
} from './fx-decimal';
import {
  BOT_FX_API_BASE,
  BOT_FX_LOOKBACK_DAYS,
  BOT_FX_SOURCE,
  BOT_SEA_CURRENCIES,
  BOT_SUPPORTED_BASES,
  type FxFetchContext,
  type FxRateTable,
} from './fx-rate-provider.types';

const FX_TIMEOUT_MS = 5000;

type BotDetailRow = {
  period: string;
  currency_id: string;
  perUnit: ExactRate;
};

type BotTableCache = {
  asOf: string;
  startPeriod: string;
  endPeriod: string;
  rows: BotDetailRow[];
  expiresAt: number;
};

let botTableCache: BotTableCache | null = null;

export function resetBotFxCacheForTests(): void {
  botTableCache = null;
}

export function readBotFxApiKey(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const key = env.BOT_FX_API_KEY?.trim();
  return key ? key : null;
}

function shiftIsoDate(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split('-').map(Number);
  const utc = Date.UTC(year, month - 1, day + days);
  return new Date(utc).toISOString().slice(0, 10);
}

function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseMidRate(raw: unknown): ExactRate | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text) return null;
  try {
    const rate = parsePlainDecimal(text);
    return isPositiveRate(rate) ? rate : null;
  } catch {
    return null;
  }
}

function parseDetailRow(item: unknown): BotDetailRow | null {
  const row = asRecord(item);
  if (!row) return null;
  const period = typeof row.period === 'string' ? row.period.trim() : '';
  const currencyId =
    typeof row.currency_id === 'string'
      ? row.currency_id.trim().toUpperCase()
      : '';
  if (!isIsoDate(period) || !currencyId) return null;
  const mid = parseMidRate(row.mid_rate);
  if (!mid) return null;
  const unit = quoteUnitFromCurrencyName(
    typeof row.currency_name_eng === 'string' ? row.currency_name_eng : '',
  );
  const perUnit = scaleToPerUnit(mid, unit);
  if (!isPositiveRate(perUnit)) return null;
  return { period, currency_id: currencyId, perUnit };
}

function parseBotResponse(payload: unknown): BotDetailRow[] {
  const root = asRecord(payload);
  const result = asRecord(root?.result);
  const data = asRecord(result?.data);
  const details = data?.data_detail;
  if (!Array.isArray(details)) return [];
  const rows: BotDetailRow[] = [];
  for (const item of details) {
    const parsed = parseDetailRow(item);
    if (parsed) rows.push(parsed);
  }
  return rows;
}

function latestRowOnOrBefore(
  rows: BotDetailRow[],
  currencyId: string,
  asOf: string,
): BotDetailRow | null {
  let best: BotDetailRow | null = null;
  for (const row of rows) {
    if (row.currency_id !== currencyId) continue;
    if (row.period > asOf) continue;
    if (!best || row.period > best.period) best = row;
  }
  return best;
}

function usdQuoteDate(rows: BotDetailRow[], asOf: string): string | null {
  return latestRowOnOrBefore(rows, 'USD', asOf)?.period ?? null;
}

function buildRatesForBase(
  rows: BotDetailRow[],
  base: string,
  asOf: string,
): FxRateTable | null {
  const usd = latestRowOnOrBefore(rows, 'USD', asOf);
  if (!usd) return null;

  if (base === 'USD') {
    const rates: Record<string, number> = {
      THB: exactRateToNumber(usd.perUnit),
    };
    for (const code of BOT_SEA_CURRENCIES) {
      const foreign = latestRowOnOrBefore(rows, code, asOf);
      if (!foreign) continue;
      rates[code] = exactRateToNumber(
        divideRates(usd.perUnit, foreign.perUnit),
      );
    }
    return { rates, source: BOT_FX_SOURCE, period: usd.period };
  }

  if (base === 'THB') {
    const rates: Record<string, number> = {
      USD: exactRateToNumber(invertRate(usd.perUnit)),
    };
    for (const code of BOT_SEA_CURRENCIES) {
      const foreign = latestRowOnOrBefore(rows, code, asOf);
      if (!foreign) continue;
      rates[code] = exactRateToNumber(invertRate(foreign.perUnit));
    }
    return { rates, source: BOT_FX_SOURCE, period: usd.period };
  }

  const foreign = latestRowOnOrBefore(rows, base, asOf);
  if (!foreign) return null;
  return {
    rates: {
      THB: exactRateToNumber(foreign.perUnit),
      USD: exactRateToNumber(divideRates(foreign.perUnit, usd.perUnit)),
    },
    source: BOT_FX_SOURCE,
    period: foreign.period,
  };
}

async function loadBotTable(
  ctx: FxFetchContext,
  asOf: string,
): Promise<BotDetailRow[] | null> {
  const key = readBotFxApiKey();
  if (!key) return null;

  const startPeriod = shiftIsoDate(asOf, -BOT_FX_LOOKBACK_DAYS);
  const nowMs = ctx.now.getTime();
  if (
    botTableCache &&
    botTableCache.asOf === asOf &&
    botTableCache.expiresAt > nowMs
  ) {
    return botTableCache.rows;
  }

  const url = new URL(`${BOT_FX_API_BASE}/DAILY_AVG_EXG_RATE/`);
  url.searchParams.set('start_period', startPeriod);
  url.searchParams.set('end_period', asOf);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FX_TIMEOUT_MS);
  try {
    const response = await ctx.fetchImpl(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Authorization: key,
        Accept: 'application/json',
      },
    });
    if (!response.ok) return null;
    const payload: unknown = await response.json();
    const rows = parseBotResponse(payload);
    if (rows.length === 0) return null;
    botTableCache = {
      asOf,
      startPeriod,
      endPeriod: asOf,
      rows,
      expiresAt: nowMs + 10 * 60 * 1000,
    };
    return rows;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Bank of Thailand daily average mid_rate. Returns null when the key is
 * missing, the base is outside the SEA/THB/USD set, or no USD (and, for a
 * SEA base, no local) row exists in the lookback window — so the free
 * source can take over.
 */
export async function fetchBotFxRates(
  base: string,
  ctx: FxFetchContext,
): Promise<FxRateTable | null> {
  const key = normalizeBase(base);
  if (!BOT_SUPPORTED_BASES.has(key)) return null;
  if (!readBotFxApiKey()) return null;

  const asOf = bangkokDayKey(ctx.now);
  const rows = await loadBotTable(ctx, asOf);
  if (!rows) return null;
  if (!usdQuoteDate(rows, asOf)) return null;
  return buildRatesForBase(rows, key, asOf);
}

function normalizeBase(base: string): string {
  return String(base ?? '')
    .trim()
    .toUpperCase();
}
