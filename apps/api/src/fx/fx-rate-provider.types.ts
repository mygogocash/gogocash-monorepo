export const EXCHANGERATE_API_SOURCE = 'exchangerate-api.com/v4/latest';
export const BOT_FX_SOURCE = 'bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE';

export const BOT_FX_API_BASE =
  'https://gateway.api.bot.or.th/Stat-ExchangeRate/v2';

export const FX_PROVIDER_IDS = ['bot', 'exchangerate-api'] as const;
export type FxProviderId = (typeof FX_PROVIDER_IDS)[number];

/** SEA local currencies priced to USD via THB, plus the THB/USD pair. */
export const BOT_SEA_CURRENCIES = [
  'PHP',
  'VND',
  'LAK',
  'KHR',
  'MYR',
  'IDR',
  'SGD',
] as const;
export type BotSeaCurrency = (typeof BOT_SEA_CURRENCIES)[number];

export const BOT_SUPPORTED_BASES: ReadonlySet<string> = new Set([
  'THB',
  'USD',
  ...BOT_SEA_CURRENCIES,
]);

/** Inclusive lookback from the Bangkok calendar day: BOT has no weekend/holiday rows. */
export const BOT_FX_LOOKBACK_DAYS = 10;

export type FxRateTable = {
  rates: Record<string, number>;
  source: string;
  period?: string;
};

export type FxFetchContext = {
  now: Date;
  fetchImpl: typeof fetch;
};

export type FxRateProvider = (
  base: string,
  ctx: FxFetchContext,
) => Promise<FxRateTable | null>;
