/**
 * The no-stale THB/USD quote for the Solana payout rail (contract v0 §6.6,
 * decision D-L4).
 *
 * `WithdrawService.fetchRate` is deliberately not reused: it serves a cached
 * rate when the provider fails and returns a float. This quote fetches on
 * every call, never falls back, and turns the provider's decimal token into an
 * exact `bigint` without float arithmetic. It reads the same provider family
 * as the ledger (`exchangerate-api.com` v4, base USD, `rates.THB`).
 *
 * Pure apart from the injected `fetch` and clock; specs never touch the
 * network. Two independent sources (P2, §12 O9) are out of v0.
 */
import { formatSolanaUint } from './solana-amounts';

/** Stored as `fx_source` on the challenge and `solana_fx_source` on the row. */
export const SOLANA_FX_SOURCE = 'exchangerate-api.com/v4/latest/USD';
export const SOLANA_FX_URL = 'https://api.exchangerate-api.com/v4/latest/USD';
/** Same bound as the ledger's `FX_TIMEOUT_MS`. */
export const SOLANA_FX_TIMEOUT_MS = 5000;

/** `as_of` may lead the server clock by at most this much (§6.6). */
const MAX_FUTURE_SKEW_MS = 300_000;
/** §6.6: the provider token, at most 6 integer digits and 8 decimals. */
const FX_RAW_PATTERN = /^([0-9]{1,6})(?:\.([0-9]{1,8}))?$/;
const RATE_SCALE_DIGITS = 8;
const BPS_SCALE = 10_000n;

/** The §7.10 FX settings, already parsed by the rail config. */
export interface SolanaFxQuoteConfig {
  /** Integer basis points, 0 to 10000; contract default 0. */
  SOLANA_WITHDRAW_FX_SPREAD_BPS: number;
  /** Contract default 93600 (26 h; the provider publishes once per UTC day). */
  SOLANA_WITHDRAW_FX_MAX_AGE_SECONDS: number;
  /** Inclusive lower band; contract default 2500000000 (25 THB/USD). */
  SOLANA_WITHDRAW_FX_MIN_E8: bigint;
  /** Inclusive upper band; contract default 4500000000 (45 THB/USD). */
  SOLANA_WITHDRAW_FX_MAX_E8: bigint;
}

/** The subset of `fetch` the quote uses; pass `globalThis.fetch` in production. */
export type SolanaFxFetch = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/**
 * The FX fields stored on both the challenge and the row (§6.6), in their
 * storage types (§6.7: e8 rate as a decimal string, instants as dates).
 */
export interface SolanaFxQuote {
  fx_source: typeof SOLANA_FX_SOURCE;
  /** The provider's token, e.g. `"33.67"`. */
  fx_raw: string;
  /** Effective rate after the spread, THB per 1 USD x 10^8. */
  fx_thb_per_usd_e8: string;
  fx_spread_bps: number;
  /** The provider's `time_last_updated`. */
  fx_as_of: Date;
  /** Server clock when the response was validated. */
  fx_fetched_at: Date;
}

/** Internal detail only; every reason maps to `503 SOLANA_QUOTE_UNAVAILABLE`. */
export type SolanaFxQuoteFailureReason =
  | 'fetch_failed'
  | 'timeout'
  | 'http_error'
  | 'malformed_response'
  | 'invalid_rate'
  | 'stale'
  | 'future_as_of'
  | 'out_of_band';

export type SolanaFxQuoteResult =
  | { ok: true; quote: SolanaFxQuote; thbPerUsdE8: bigint }
  | { ok: false; reason: SolanaFxQuoteFailureReason };

function assertConfig(config: SolanaFxQuoteConfig): void {
  const spread = config.SOLANA_WITHDRAW_FX_SPREAD_BPS;
  if (!Number.isSafeInteger(spread) || spread < 0 || spread > 10_000) {
    throw new RangeError('SOLANA_WITHDRAW_FX_SPREAD_BPS must be 0 to 10000.');
  }
  const maxAge = config.SOLANA_WITHDRAW_FX_MAX_AGE_SECONDS;
  if (!Number.isSafeInteger(maxAge) || maxAge <= 0) {
    throw new RangeError(
      'SOLANA_WITHDRAW_FX_MAX_AGE_SECONDS must be a positive integer.',
    );
  }
  if (
    config.SOLANA_WITHDRAW_FX_MIN_E8 <= 0n ||
    config.SOLANA_WITHDRAW_FX_MIN_E8 > config.SOLANA_WITHDRAW_FX_MAX_E8
  ) {
    throw new RangeError(
      'SOLANA_WITHDRAW_FX band must satisfy 0 < MIN_E8 <= MAX_E8.',
    );
  }
}

/** The provider's decimal token scaled to 10^8, or null if it is not one. */
function parseRawE8(raw: string): bigint | null {
  const match = FX_RAW_PATTERN.exec(raw);
  if (!match) {
    return null;
  }
  const [, whole, fraction = ''] = match;
  return (
    BigInt(whole) * 10n ** BigInt(RATE_SCALE_DIGITS) +
    BigInt(fraction.padEnd(RATE_SCALE_DIGITS, '0'))
  );
}

function readProviderBody(
  body: unknown,
): { rate: number; asOfSeconds: number } | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return null;
  }
  const { rates, time_last_updated: asOfSeconds } = body as {
    rates?: unknown;
    time_last_updated?: unknown;
  };
  if (typeof rates !== 'object' || rates === null) {
    return null;
  }
  const rate = (rates as { THB?: unknown }).THB;
  if (typeof rate !== 'number' || !Number.isFinite(rate)) {
    return null;
  }
  if (
    typeof asOfSeconds !== 'number' ||
    !Number.isSafeInteger(asOfSeconds) ||
    asOfSeconds <= 0
  ) {
    return null;
  }
  return { rate, asOfSeconds };
}

type Fetched =
  | { kind: 'body'; body: unknown }
  | { kind: 'http_error' }
  | { kind: 'malformed_response' }
  | { kind: 'timeout' };

/**
 * `quoteThbPerUsdForSolana()` of §6.6. Every call fetches; any failure is a
 * refusal (the caller answers `503 SOLANA_QUOTE_UNAVAILABLE` and creates no
 * challenge). The whole request, body included, is bounded by 5 s even if the
 * injected `fetch` ignores the abort signal.
 */
export async function quoteThbPerUsdForSolana(
  deps: { fetch: SolanaFxFetch; now: () => number },
  config: SolanaFxQuoteConfig,
): Promise<SolanaFxQuoteResult> {
  assertConfig(config);

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Fetched>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ kind: 'timeout' });
    }, SOLANA_FX_TIMEOUT_MS);
  });
  const request = (async (): Promise<Fetched> => {
    const response = await deps.fetch(SOLANA_FX_URL, {
      signal: controller.signal,
    });
    if (!response.ok) {
      return { kind: 'http_error' };
    }
    try {
      return { kind: 'body', body: await response.json() };
    } catch {
      return { kind: 'malformed_response' };
    }
  })();

  let fetched: Fetched;
  try {
    fetched = await Promise.race([request, timeout]);
  } catch {
    // Only a rejection before the timer fires lands here: the timer resolves
    // the race in the same tick it aborts, ahead of any abort rejection.
    return { ok: false, reason: 'fetch_failed' };
  } finally {
    clearTimeout(timer);
  }
  if (fetched.kind !== 'body') {
    return { ok: false, reason: fetched.kind };
  }

  const parsed = readProviderBody(fetched.body);
  if (!parsed) {
    return { ok: false, reason: 'malformed_response' };
  }

  // `String(number)` is the shortest round-trip decimal, i.e. the provider's
  // token ("33.67"); exponent forms fail the pattern. No arithmetic on floats.
  const fxRaw = String(parsed.rate);
  const rawE8 = parseRawE8(fxRaw);
  if (rawE8 === null || rawE8 <= 0n) {
    return { ok: false, reason: 'invalid_rate' };
  }
  const spreadBps = config.SOLANA_WITHDRAW_FX_SPREAD_BPS;
  const scaled = rawE8 * (BPS_SCALE + BigInt(spreadBps));
  // Round up: the treasury never sends more USDC than the raw rate implies.
  const thbPerUsdE8 = (scaled + BPS_SCALE - 1n) / BPS_SCALE;

  const fetchedAtMs = deps.now();
  if (!Number.isSafeInteger(fetchedAtMs)) {
    throw new RangeError('Server clock must be integer epoch milliseconds.');
  }
  const asOfMs = parsed.asOfSeconds * 1_000;
  if (
    fetchedAtMs - asOfMs >
    config.SOLANA_WITHDRAW_FX_MAX_AGE_SECONDS * 1_000
  ) {
    return { ok: false, reason: 'stale' };
  }
  if (asOfMs - fetchedAtMs > MAX_FUTURE_SKEW_MS) {
    return { ok: false, reason: 'future_as_of' };
  }
  if (
    thbPerUsdE8 < config.SOLANA_WITHDRAW_FX_MIN_E8 ||
    thbPerUsdE8 > config.SOLANA_WITHDRAW_FX_MAX_E8
  ) {
    return { ok: false, reason: 'out_of_band' };
  }

  return {
    ok: true,
    thbPerUsdE8,
    quote: {
      fx_source: SOLANA_FX_SOURCE,
      fx_raw: fxRaw,
      fx_thb_per_usd_e8: formatSolanaUint(thbPerUsdE8),
      fx_spread_bps: spreadBps,
      fx_as_of: new Date(asOfMs),
      fx_fetched_at: new Date(fetchedAtMs),
    },
  };
}
