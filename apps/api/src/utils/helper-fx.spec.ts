import { configureFxRatePersistence } from 'src/fx/fx-rate-persistence';
import {
  convertToTHB,
  convertToUSD,
  rateCurrencyUSD,
  resetFxRatesCacheForTests,
} from './helper';

// prod-readiness F14/F15/F17/F18: the shared FX helpers now cache rates, apply a
// timeout, and serve the last-known rate through a transient outage (fail-soft),
// only returning the legacy null/[] sentinel on a genuine cold-cache failure.
// #3097 — a wired Mongo last-good snapshot also covers post-deploy cold starts.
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
    configureFxRatePersistence(null);
    resetFxRatesCacheForTests();
  });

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

  it('persists last-good rates and serves them after a cold restart (#3097)', async () => {
    const saved = new Map<string, Record<string, number>>();
    const onCold = jest.fn();
    configureFxRatePersistence({
      loadLastGood: async (base) => saved.get(base) ?? null,
      saveLastGood: async (base, rates) => {
        saved.set(base, rates);
      },
      onColdFetchFailure: onCold,
    });

    fetchMock.mockResolvedValueOnce(okResponse({ USD: 0.22 }));
    await expect(convertToUSD('MYR', 10)).resolves.toEqual({
      usdAmount: 2.2,
      exchangeRate: 0.22,
    });
    expect(saved.get('MYR')).toEqual({ USD: 0.22 });

    // Simulate a deploy: empty process memory, upstream still down.
    resetFxRatesCacheForTests();
    fetchMock.mockRejectedValue(new Error('upstream down'));

    await expect(convertToUSD('MYR', 10)).resolves.toEqual({
      usdAmount: 2.2,
      exchangeRate: 0.22,
    });
    expect(onCold).not.toHaveBeenCalled();
  });

  it('alerts only when live fetch and DB last-good are both empty (#3097)', async () => {
    const onCold = jest.fn();
    configureFxRatePersistence({
      loadLastGood: async () => null,
      saveLastGood: async () => undefined,
      onColdFetchFailure: onCold,
    });
    fetchMock.mockRejectedValue(new Error('upstream down'));

    await expect(convertToUSD('PHP', 100)).resolves.toEqual({
      usdAmount: null,
      exchangeRate: null,
    });
    expect(onCold).toHaveBeenCalledWith('PHP');
  });

  it('rateCurrencyUSD returns the rates map on success', async () => {
    fetchMock.mockResolvedValue(okResponse({ THB: 34.5, EUR: 0.9 }));

    const rates = await rateCurrencyUSD();

    expect((rates as unknown as Record<string, number>)['THB']).toBe(34.5);
  });
});
