import {
  EXCHANGERATE_API_SOURCE,
  type FxFetchContext,
  type FxRateTable,
} from './fx-rate-provider.types';

const FX_TIMEOUT_MS = 5000;

export async function fetchExchangerateApiRates(
  base: string,
  ctx: FxFetchContext,
): Promise<FxRateTable | null> {
  const key = String(base ?? '')
    .trim()
    .toUpperCase();
  if (!key) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FX_TIMEOUT_MS);
  try {
    const response = await ctx.fetchImpl(
      `https://api.exchangerate-api.com/v4/latest/${encodeURIComponent(key)}`,
      { signal: controller.signal },
    );
    if (!response.ok) return null;
    const data: unknown = await response.json();
    const rates =
      data !== null &&
      typeof data === 'object' &&
      'rates' in data &&
      (data as { rates: unknown }).rates !== null &&
      typeof (data as { rates: unknown }).rates === 'object'
        ? ((data as { rates: Record<string, unknown> }).rates ?? null)
        : null;
    if (!rates) return null;
    const cleaned: Record<string, number> = {};
    for (const [code, value] of Object.entries(rates)) {
      const n = Number(value);
      if (Number.isFinite(n) && n > 0) cleaned[code] = n;
    }
    return Object.keys(cleaned).length > 0
      ? { rates: cleaned, source: EXCHANGERATE_API_SOURCE }
      : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
