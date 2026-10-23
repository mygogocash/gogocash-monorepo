import {
  configureFxRatePersistence,
  type FxRateSnapshotValue,
} from 'src/fx/fx-rate-persistence';
import {
  convertToTHB,
  convertToUSD,
  fetchExchangeRates,
  FX_LAST_GOOD_MAX_AGE_MS,
  FX_RETRY_AFTER_FAILURE_MS,
  rateCurrencyUSD,
  resetFxRatesCacheForTests,
  settleFxRefreshesForTests,
} from './helper';

// prod-readiness F14/F15/F17/F18: the shared FX helpers now cache rates, apply a
// timeout, and serve the last-known rate through a transient outage (fail-soft),
// only returning the legacy null/[] sentinel on a genuine cold-cache failure.
// #3097 — a wired Mongo last-good snapshot also covers post-deploy cold starts,
// and no fallback (memory or stored) may serve a table older than a day.
describe('FX helpers resilience', () => {
  const okResponse = (rates: Record<string, number>) => ({
    ok: true,
    json: async () => ({ rates }),
  });

  let fetchMock: jest.Mock;

  beforeEach(() => {
    resetFxRatesCacheForTests();
    configureFxRatePersistence(null);
    fetchMock = jest.fn();
    (globalThis as unknown as { fetch: jest.Mock }).fetch = fetchMock;
  });

  afterEach(async () => {
    await settleFxRefreshesForTests();
    jest.useRealTimers();
    jest.restoreAllMocks();
    configureFxRatePersistence(null);
    resetFxRatesCacheForTests();
  });

  /** In-memory stand-in for the Mongo store, with a controllable clock. */
  function memoryStore() {
    const saved = new Map<string, FxRateSnapshotValue>();
    const onCold = jest.fn();
    configureFxRatePersistence({
      loadLastGood: async (base) => saved.get(base) ?? null,
      saveLastGood: async (base, rates, fetchedAt) => {
        saved.set(base, { rates, fetchedAt });
      },
      onColdFetchFailure: onCold,
    });
    return { saved, onCold };
  }

  it('caches rates so repeated conversions hit the network once', async () => {
    fetchMock.mockResolvedValue(okResponse({ USD: 0.03, THB: 35 }));

    const a = await convertToUSD('EUR', 100);
    const b = await convertToUSD('EUR', 200);

    expect(a.usdAmount).toBeCloseTo(3);
    expect(b.usdAmount).toBeCloseTo(6);
    expect(fetchMock).toHaveBeenCalledTimes(1); // second call served from cache
  });

  it('serves the last-known rate through a transient outage instead of nulling', async () => {
    fetchMock.mockResolvedValueOnce(okResponse({ THB: 35 })); // warms cache
    const first = await convertToTHB('SGD', 10);
    expect(first.amount).toBeCloseTo(350);

    // Force cache expiry so the next call attempts a fresh fetch, which fails.
    jest.useFakeTimers();
    jest.setSystemTime(Date.now() + 11 * 60 * 1000);
    fetchMock.mockRejectedValueOnce(new Error('upstream down'));

    const second = await convertToTHB('SGD', 10);
    jest.useRealTimers();

    // Fail-soft: still the real converted amount, NOT a silent null.
    expect(second.amount).toBeCloseTo(350);
  });

  it('returns the null sentinel only on a cold-cache failure', async () => {
    fetchMock.mockRejectedValue(new Error('upstream down'));

    const result = await convertToUSD('AUD', 5);

    expect(result.usdAmount).toBeNull();
    expect(result.exchangeRate).toBeNull();
  });

  it('stores each good table, and prices from it after a restart while the site is down (#3097)', async () => {
    const { saved, onCold } = memoryStore();

    fetchMock.mockResolvedValueOnce(okResponse({ USD: 0.22 }));
    await expect(convertToUSD('MYR', 10)).resolves.toEqual({
      usdAmount: 2.2,
      exchangeRate: 0.22,
    });
    await Promise.resolve();
    expect(saved.get('MYR')?.rates).toEqual({ USD: 0.22 });

    // A deploy: process memory is empty, the free site is still down.
    resetFxRatesCacheForTests();
    fetchMock.mockRejectedValue(new Error('upstream down'));

    await expect(convertToUSD('MYR', 10)).resolves.toEqual({
      usdAmount: 2.2,
      exchangeRate: 0.22,
    });
    expect(onCold).not.toHaveBeenCalled();
  });

  it('refuses a stored table older than a day and fires the alert hook (#3097)', async () => {
    const { saved, onCold } = memoryStore();
    saved.set('PHP', {
      rates: { USD: 0.0175 },
      fetchedAt: new Date(Date.now() - FX_LAST_GOOD_MAX_AGE_MS - 60_000),
    });
    fetchMock.mockRejectedValue(new Error('upstream down'));

    await expect(convertToUSD('PHP', 100)).resolves.toEqual({
      usdAmount: null,
      exchangeRate: null,
    });
    expect(onCold).toHaveBeenCalledWith('PHP');
  });

  it('fires the alert hook when nothing is stored at all (#3097)', async () => {
    const { onCold } = memoryStore();
    fetchMock.mockRejectedValue(new Error('upstream down'));

    await expect(convertToUSD('VND', 50_000)).resolves.toEqual({
      usdAmount: null,
      exchangeRate: null,
    });
    expect(onCold).toHaveBeenCalledWith('VND');
  });

  it('stops serving an in-memory rate once it is over a day old (#3097)', async () => {
    fetchMock.mockResolvedValueOnce(okResponse({ USD: 0.03 }));
    await convertToUSD('IDR', 100);

    jest.useFakeTimers();
    jest.setSystemTime(Date.now() + FX_LAST_GOOD_MAX_AGE_MS + 60_000);
    fetchMock.mockRejectedValue(new Error('upstream down'));

    await expect(convertToUSD('IDR', 100)).resolves.toEqual({
      usdAmount: null,
      exchangeRate: null,
    });
  });

  it('never stores keys that are not currency codes or rates that are not positive (#3097)', async () => {
    const { saved } = memoryStore();
    fetchMock.mockResolvedValueOnce(
      okResponse({ USD: 0.03, $where: 1, 'A.B': 2, ZZZ: 0, BAD: -1 }),
    );

    await convertToUSD('TWD', 10);
    await Promise.resolve();

    expect(saved.get('TWD')?.rates).toEqual({ USD: 0.03 });
  });

  it('leaves THB conversions off the network and off the store (#3097)', async () => {
    const { saved, onCold } = memoryStore();
    fetchMock.mockRejectedValue(new Error('upstream down'));

    await expect(convertToTHB('THB', 120)).resolves.toEqual({
      amount: 120,
      exchangeRate: 1,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(saved.size).toBe(0);
    expect(onCold).not.toHaveBeenCalled();
  });

  describe('wallet balance latency (#3928)', () => {
    const TEN_MINUTES_AND_A_BIT = 11 * 60 * 1000;
    let clock: jest.SpyInstance<number, []>;
    let now: number;

    beforeEach(() => {
      now = Date.now();
      clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
      jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    function deferred<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    }

    it('given concurrent USD and THB conversions of one currency > then the site is asked once', async () => {
      fetchMock.mockResolvedValue(okResponse({ USD: 0.03, THB: 1.07 }));

      const [usd, thb] = await Promise.all([
        convertToUSD('TWD', 100),
        convertToTHB('TWD', 100),
      ]);

      expect(usd.exchangeRate).toBe(0.03);
      expect(thb.exchangeRate).toBe(1.07);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('given a stale table and the opt-in > then it answers at once and refreshes in the background', async () => {
      fetchMock.mockResolvedValueOnce(okResponse({ USD: 0.03 }));
      await fetchExchangeRates('EUR');
      now += TEN_MINUTES_AND_A_BIT;
      const slowSite = deferred<ReturnType<typeof okResponse>>();
      fetchMock.mockReturnValueOnce(slowSite.promise);

      const served = await fetchExchangeRates('EUR', {
        staleWhileRevalidate: true,
      });

      expect(served).toEqual({ USD: 0.03 });
      expect(fetchMock).toHaveBeenCalledTimes(2);

      slowSite.resolve(okResponse({ USD: 0.04 }));
      await settleFxRefreshesForTests();

      await expect(fetchExchangeRates('EUR')).resolves.toEqual({ USD: 0.04 });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('given a stale table and no opt-in > then it still waits for the fresh one', async () => {
      fetchMock.mockResolvedValueOnce(okResponse({ USD: 0.03 }));
      await convertToUSD('EUR', 1);
      now += TEN_MINUTES_AND_A_BIT;
      fetchMock.mockResolvedValueOnce(okResponse({ USD: 0.04 }));

      await expect(convertToUSD('EUR', 100)).resolves.toEqual({
        usdAmount: 4,
        exchangeRate: 0.04,
      });
    });

    it('given the opt-in and only a table over a day old > then it does not serve it (#3097)', async () => {
      fetchMock.mockResolvedValueOnce(okResponse({ USD: 0.03 }));
      await fetchExchangeRates('EUR');
      now += FX_LAST_GOOD_MAX_AGE_MS + 60_000;
      fetchMock.mockRejectedValue(new Error('upstream down'));

      await expect(
        fetchExchangeRates('EUR', { staleWhileRevalidate: true }),
      ).resolves.toBeNull();
    });

    it('given a failed fetch > then callers use the last good table for a minute without asking the site again', async () => {
      fetchMock.mockResolvedValueOnce(okResponse({ USD: 0.03 }));
      await convertToUSD('EUR', 1);
      now += TEN_MINUTES_AND_A_BIT;
      fetchMock.mockRejectedValue(new Error('upstream down'));

      await expect(convertToUSD('EUR', 100)).resolves.toEqual({
        usdAmount: 3,
        exchangeRate: 0.03,
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);

      now += FX_RETRY_AFTER_FAILURE_MS - 1;
      await expect(convertToUSD('EUR', 100)).resolves.toEqual({
        usdAmount: 3,
        exchangeRate: 0.03,
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);

      now += 1;
      await convertToUSD('EUR', 100);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('given a 200 answer with no usable rates > then it is a failure and the last good table is served', async () => {
      fetchMock.mockResolvedValueOnce(okResponse({ USD: 0.03 }));
      await convertToUSD('EUR', 1);
      now += TEN_MINUTES_AND_A_BIT;
      fetchMock.mockResolvedValueOnce(okResponse({ USD: 0, $where: 2 }));

      await expect(convertToUSD('EUR', 100)).resolves.toEqual({
        usdAmount: 3,
        exchangeRate: 0.03,
      });
      expect(console.warn).toHaveBeenCalledTimes(1);
    });

    it('given a cold cache and a failed fetch > then the next minute fails fast instead of waiting again', async () => {
      fetchMock.mockRejectedValue(new Error('upstream down'));

      await expect(convertToUSD('AUD', 5)).resolves.toEqual({
        usdAmount: null,
        exchangeRate: null,
      });
      await expect(convertToUSD('AUD', 5)).resolves.toEqual({
        usdAmount: null,
        exchangeRate: null,
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('given an outage across many retries > then it warns once, and once more after the site recovers and fails again', async () => {
      const info = jest
        .spyOn(console, 'log')
        .mockImplementation(() => undefined);
      fetchMock.mockResolvedValueOnce(okResponse({ USD: 0.03 }));
      await convertToUSD('EUR', 1);
      now += TEN_MINUTES_AND_A_BIT;
      fetchMock.mockRejectedValue(new Error('upstream down'));

      for (let attempt = 0; attempt < 3; attempt += 1) {
        await convertToUSD('EUR', 1);
        now += FX_RETRY_AFTER_FAILURE_MS;
      }
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(console.warn).toHaveBeenCalledTimes(1);
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          'FX rates for EUR: the exchange-rate site failed (upstream down)',
        ),
      );

      fetchMock.mockResolvedValueOnce(okResponse({ USD: 0.031 }));
      await convertToUSD('EUR', 1);
      expect(info).toHaveBeenCalledWith(
        'FX rates for EUR: the exchange-rate site answers again',
      );

      now += TEN_MINUTES_AND_A_BIT;
      await convertToUSD('EUR', 1);
      expect(console.warn).toHaveBeenCalledTimes(2);
      expect(clock).toHaveBeenCalled();
    });
  });

  it('rateCurrencyUSD returns the rates map on success', async () => {
    fetchMock.mockResolvedValue(okResponse({ THB: 34.5, EUR: 0.9 }));

    const rates = await rateCurrencyUSD();

    expect((rates as unknown as Record<string, number>)['THB']).toBe(34.5);
  });
});
