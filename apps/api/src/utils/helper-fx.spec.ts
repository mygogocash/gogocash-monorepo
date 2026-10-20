import {
  configureFxRatePersistence,
  type FxRateSnapshotValue,
} from 'src/fx/fx-rate-persistence';
import {
  convertToTHB,
  convertToUSD,
  FX_LAST_GOOD_MAX_AGE_MS,
  rateCurrencyUSD,
  resetFxRatesCacheForTests,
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

  afterEach(() => {
    jest.useRealTimers();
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

  it('rateCurrencyUSD returns the rates map on success', async () => {
    fetchMock.mockResolvedValue(okResponse({ THB: 34.5, EUR: 0.9 }));

    const rates = await rateCurrencyUSD();

    expect((rates as unknown as Record<string, number>)['THB']).toBe(34.5);
  });
});
