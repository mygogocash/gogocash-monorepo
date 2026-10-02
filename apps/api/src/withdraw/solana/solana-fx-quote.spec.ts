import {
  SOLANA_FX_SOURCE,
  SOLANA_FX_TIMEOUT_MS,
  SOLANA_FX_URL,
  type SolanaFxFetch,
  type SolanaFxQuoteConfig,
  quoteThbPerUsdForSolana,
} from './solana-fx-quote';

/** 2026-10-02T00:00:01Z, the provider's daily publication (contract §7.1 example). */
const AS_OF = 1_790_899_201;
const NOW_MS = (AS_OF + 3_600) * 1_000 + 123;

const CONFIG: SolanaFxQuoteConfig = {
  SOLANA_WITHDRAW_FX_SPREAD_BPS: 0,
  SOLANA_WITHDRAW_FX_MAX_AGE_SECONDS: 93_600,
  SOLANA_WITHDRAW_FX_MIN_E8: 2_500_000_000n,
  SOLANA_WITHDRAW_FX_MAX_E8: 4_500_000_000n,
};

function provider(body: unknown, ok = true): jest.Mock {
  return jest.fn(async () => ({ ok, json: async () => body }));
}

function body(thb: unknown, timeLastUpdated: unknown = AS_OF): unknown {
  return {
    base: 'USD',
    rates: { USD: 1, THB: thb },
    time_last_updated: timeLastUpdated,
  };
}

function quote(
  fetch: SolanaFxFetch,
  config: Partial<SolanaFxQuoteConfig> = {},
  nowMs = NOW_MS,
) {
  return quoteThbPerUsdForSolana(
    { fetch, now: () => nowMs },
    { ...CONFIG, ...config },
  );
}

describe('quoteThbPerUsdForSolana', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('quoteThbPerUsdForSolana > given a fresh 33.67 rate > then it returns the storable quote and the exact e8 rate', async () => {
    const fetch = provider(body(33.67));
    await expect(quote(fetch)).resolves.toEqual({
      ok: true,
      thbPerUsdE8: 3_367_000_000n,
      quote: {
        fx_source: SOLANA_FX_SOURCE,
        fx_raw: '33.67',
        fx_thb_per_usd_e8: '3367000000',
        fx_spread_bps: 0,
        fx_as_of: new Date('2026-10-02T00:00:01.000Z'),
        fx_fetched_at: new Date(NOW_MS),
      },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(SOLANA_FX_URL, {
      signal: expect.any(AbortSignal),
    });
    expect(SOLANA_FX_URL).toBe(
      'https://api.exchangerate-api.com/v4/latest/USD',
    );
  });

  it.each([
    [34, '34', 3_400_000_000n],
    [33.12345678, '33.12345678', 3_312_345_678n],
    [25, '25', 2_500_000_000n],
    [45, '45', 4_500_000_000n],
  ])(
    'quoteThbPerUsdForSolana > given the provider rate %p > then fx_raw is %j and the e8 rate is exact',
    async (rate, raw, e8) => {
      await expect(quote(provider(body(rate)))).resolves.toMatchObject({
        ok: true,
        thbPerUsdE8: e8,
        quote: { fx_raw: raw, fx_thb_per_usd_e8: e8.toString() },
      });
    },
  );

  it('quoteThbPerUsdForSolana > given a spread > then the effective rate rounds up, never down', async () => {
    // 3367123400 x 10025 / 10000 = 3375541208.5, so ceil gives ...209.
    await expect(
      quote(provider(body(33.671234)), { SOLANA_WITHDRAW_FX_SPREAD_BPS: 25 }),
    ).resolves.toMatchObject({
      ok: true,
      thbPerUsdE8: 3_375_541_209n,
      quote: {
        fx_raw: '33.671234',
        fx_thb_per_usd_e8: '3375541209',
        fx_spread_bps: 25,
      },
    });
  });

  it('quoteThbPerUsdForSolana > given a spread that divides exactly > then nothing is added', async () => {
    await expect(
      quote(provider(body(33.67)), { SOLANA_WITHDRAW_FX_SPREAD_BPS: 25 }),
    ).resolves.toMatchObject({ ok: true, thbPerUsdE8: 3_375_417_500n });
  });

  it.each([
    ['nine decimals', 33.123456789],
    ['seven integer digits', 1_234_567],
    ['an exponent (large)', 1e21],
    ['an exponent (small)', 1e-7],
    ['zero', 0],
    ['a negative rate', -33.67],
  ])(
    'quoteThbPerUsdForSolana > given a rate with %s > then invalid_rate',
    async (_label, rate) => {
      await expect(quote(provider(body(rate)))).resolves.toEqual({
        ok: false,
        reason: 'invalid_rate',
      });
    },
  );

  it.each([
    ['a null body', null],
    ['an array body', [33.67]],
    ['no rates', { time_last_updated: AS_OF }],
    ['null rates', { rates: null, time_last_updated: AS_OF }],
    ['no THB rate', { rates: { USD: 1 }, time_last_updated: AS_OF }],
    ['a string THB rate', body('33.67')],
    ['an array THB rate', body([33.67])],
    ['a missing time_last_updated', { rates: { THB: 33.67 } }],
    ['a string time_last_updated', body(33.67, String(AS_OF))],
    ['a fractional time_last_updated', body(33.67, AS_OF + 0.5)],
    ['a zero time_last_updated', body(33.67, 0)],
    ['a negative time_last_updated', body(33.67, -1)],
  ])(
    'quoteThbPerUsdForSolana > given %s > then malformed_response',
    async (_label, response) => {
      await expect(quote(provider(response))).resolves.toEqual({
        ok: false,
        reason: 'malformed_response',
      });
    },
  );

  it('quoteThbPerUsdForSolana > given a non-2xx response > then http_error and no stale fallback', async () => {
    await expect(quote(provider(body(33.67), false))).resolves.toEqual({
      ok: false,
      reason: 'http_error',
    });
  });

  it('quoteThbPerUsdForSolana > given a body that is not JSON > then malformed_response', async () => {
    const fetch: SolanaFxFetch = async () => ({
      ok: true,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      },
    });
    await expect(quote(fetch)).resolves.toEqual({
      ok: false,
      reason: 'malformed_response',
    });
  });

  it('quoteThbPerUsdForSolana > given a network failure > then fetch_failed', async () => {
    const fetch: SolanaFxFetch = async () => {
      throw new TypeError('fetch failed');
    };
    await expect(quote(fetch)).resolves.toEqual({
      ok: false,
      reason: 'fetch_failed',
    });
  });

  it('quoteThbPerUsdForSolana > given a success after an earlier failure > then each call fetches again (no cache)', async () => {
    const fetch = jest
      .fn()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce({ ok: true, json: async () => body(33.67) })
      .mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(quote(fetch)).resolves.toMatchObject({ ok: false });
    await expect(quote(fetch)).resolves.toMatchObject({ ok: true });
    // A cached rate must never be served after a failure (contract §6.6).
    await expect(quote(fetch)).resolves.toEqual({
      ok: false,
      reason: 'fetch_failed',
    });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('quoteThbPerUsdForSolana > given a provider that never answers > then it aborts at 5 s with timeout', async () => {
    jest.useFakeTimers();
    let signal: AbortSignal | undefined;
    const fetch: SolanaFxFetch = (_url, init) => {
      signal = init.signal;
      return new Promise(() => undefined);
    };
    const pending = quote(fetch);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await jest.advanceTimersByTimeAsync(SOLANA_FX_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    expect(signal?.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toEqual({ ok: false, reason: 'timeout' });
    expect(signal?.aborted).toBe(true);
    expect(SOLANA_FX_TIMEOUT_MS).toBe(5_000);
  });

  it('quoteThbPerUsdForSolana > given a body that never finishes > then the timeout still applies', async () => {
    jest.useFakeTimers();
    const fetch: SolanaFxFetch = async () => ({
      ok: true,
      json: () => new Promise(() => undefined),
    });
    const pending = quote(fetch);
    await jest.advanceTimersByTimeAsync(SOLANA_FX_TIMEOUT_MS);
    await expect(pending).resolves.toEqual({ ok: false, reason: 'timeout' });
  });

  it('quoteThbPerUsdForSolana > given a fetch that rejects on abort > then it reports timeout, not fetch_failed', async () => {
    jest.useFakeTimers();
    const fetch: SolanaFxFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      });
    const pending = quote(fetch);
    await jest.advanceTimersByTimeAsync(SOLANA_FX_TIMEOUT_MS);
    await expect(pending).resolves.toEqual({ ok: false, reason: 'timeout' });
  });

  it('quoteThbPerUsdForSolana > given a settled quote > then no timer is left running', async () => {
    jest.useFakeTimers();
    await quote(provider(body(33.67)));
    expect(jest.getTimerCount()).toBe(0);
    await quote(provider(body(33.67), false));
    expect(jest.getTimerCount()).toBe(0);
  });

  it('quoteThbPerUsdForSolana > given an as_of exactly the maximum age old > then it is accepted, and 1 ms older is stale', async () => {
    const edge = (AS_OF + 93_600) * 1_000;
    await expect(quote(provider(body(33.67)), {}, edge)).resolves.toMatchObject(
      {
        ok: true,
      },
    );
    await expect(quote(provider(body(33.67)), {}, edge + 1)).resolves.toEqual({
      ok: false,
      reason: 'stale',
    });
  });

  it('quoteThbPerUsdForSolana > given a configured maximum age > then that bound is used', async () => {
    await expect(
      quote(provider(body(33.67)), {
        SOLANA_WITHDRAW_FX_MAX_AGE_SECONDS: 3_599,
      }),
    ).resolves.toEqual({ ok: false, reason: 'stale' });
  });

  it('quoteThbPerUsdForSolana > given an as_of 300 s in the future > then it is accepted, and 1 ms further is refused', async () => {
    const edge = (AS_OF - 300) * 1_000;
    await expect(quote(provider(body(33.67)), {}, edge)).resolves.toMatchObject(
      {
        ok: true,
      },
    );
    await expect(quote(provider(body(33.67)), {}, edge - 1)).resolves.toEqual({
      ok: false,
      reason: 'future_as_of',
    });
  });

  it('quoteThbPerUsdForSolana > given rates just outside the band > then out_of_band', async () => {
    await expect(quote(provider(body(24.99999999)))).resolves.toEqual({
      ok: false,
      reason: 'out_of_band',
    });
    await expect(quote(provider(body(45.00000001)))).resolves.toEqual({
      ok: false,
      reason: 'out_of_band',
    });
  });

  it('quoteThbPerUsdForSolana > given a spread that lifts the effective rate over the band > then out_of_band', async () => {
    await expect(
      quote(provider(body(45)), { SOLANA_WITHDRAW_FX_SPREAD_BPS: 1 }),
    ).resolves.toEqual({ ok: false, reason: 'out_of_band' });
  });

  it.each([
    [{ SOLANA_WITHDRAW_FX_SPREAD_BPS: -1 }],
    [{ SOLANA_WITHDRAW_FX_SPREAD_BPS: 10_001 }],
    [{ SOLANA_WITHDRAW_FX_SPREAD_BPS: 1.5 }],
    [{ SOLANA_WITHDRAW_FX_MAX_AGE_SECONDS: 0 }],
    [{ SOLANA_WITHDRAW_FX_MAX_AGE_SECONDS: 1.5 }],
    [{ SOLANA_WITHDRAW_FX_MIN_E8: 0n }],
    [
      {
        SOLANA_WITHDRAW_FX_MIN_E8: 4_500_000_001n,
        SOLANA_WITHDRAW_FX_MAX_E8: 4_500_000_000n,
      },
    ],
  ])(
    'quoteThbPerUsdForSolana > given the invalid config %p > then it rejects before fetching',
    async (config) => {
      const fetch = provider(body(33.67));
      await expect(quote(fetch, config)).rejects.toThrow(RangeError);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('quoteThbPerUsdForSolana > given a non-integer clock reading > then it throws', async () => {
    await expect(quote(provider(body(33.67)), {}, Number.NaN)).rejects.toThrow(
      RangeError,
    );
  });
});
