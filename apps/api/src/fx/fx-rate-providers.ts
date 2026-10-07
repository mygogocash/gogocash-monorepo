import { fetchBotFxRates, resetBotFxCacheForTests } from './bot-fx.provider';
import { fetchExchangerateApiRates } from './exchangerate-api.provider';
import {
  FX_PROVIDER_IDS,
  type FxFetchContext,
  type FxProviderId,
  type FxRateTable,
} from './fx-rate-provider.types';

const DEFAULT_PROVIDER_ORDER: readonly FxProviderId[] = [
  'bot',
  'exchangerate-api',
];

function isFxProviderId(value: string): value is FxProviderId {
  return (FX_PROVIDER_IDS as readonly string[]).includes(value);
}

async function runProvider(
  id: FxProviderId,
  base: string,
  ctx: FxFetchContext,
): Promise<FxRateTable | null> {
  switch (id) {
    case 'bot':
      return fetchBotFxRates(base, ctx);
    case 'exchangerate-api':
      return fetchExchangerateApiRates(base, ctx);
    default: {
      const _exhaustive: never = id;
      return _exhaustive;
    }
  }
}

/**
 * `FX_RATE_PROVIDERS` is a comma-separated list of `bot` and/or
 * `exchangerate-api`. Unknown ids are ignored. Empty / unset uses BOT then
 * the free source. Duplicates keep the first occurrence.
 */
export function parseFxProviderOrder(
  raw: string | undefined = process.env.FX_RATE_PROVIDERS,
): FxProviderId[] {
  const tokens = String(raw ?? '')
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0);
  const ordered: FxProviderId[] = [];
  for (const token of tokens) {
    if (!isFxProviderId(token)) continue;
    if (ordered.includes(token)) continue;
    ordered.push(token);
  }
  return ordered.length > 0 ? ordered : [...DEFAULT_PROVIDER_ORDER];
}

export async function fetchLiveFxRates(
  base: string,
  ctx: FxFetchContext,
): Promise<FxRateTable | null> {
  for (const id of parseFxProviderOrder()) {
    let table: FxRateTable | null = null;
    try {
      table = await runProvider(id, base, ctx);
    } catch {
      table = null;
    }
    if (table && hasUsableRates(table.rates)) return table;
  }
  return null;
}

export function resetFxProviderCachesForTests(): void {
  resetBotFxCacheForTests();
}

function hasUsableRates(rates: Record<string, number>): boolean {
  for (const value of Object.values(rates)) {
    if (Number.isFinite(value) && value > 0) return true;
  }
  return false;
}
