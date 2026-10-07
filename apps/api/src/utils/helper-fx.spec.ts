import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { configureFxRatePersistence } from 'src/fx/fx-rate-persistence';
import {
  BOT_FX_SOURCE,
  EXCHANGERATE_API_SOURCE,
} from 'src/fx/fx-rate-provider.types';
import {
  convertToTHB,
  convertToUSD,
  rateCurrencyUSD,
  resetFxRatesCacheForTests,
} from './helper';

const BOT_FIXTURE = JSON.parse(
  readFileSync(
    join(__dirname, '../fx/fixtures/bot-daily-avg-exg-rate.json'),
    'utf8',
  ),
) as unknown;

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
  const previousBotKey = process.env.BOT_FX_API_KEY;
  const previousProviderOrder = process.env.FX_RATE_PROVIDERS;

  beforeEach(() => {
    delete process.env.BOT_FX_API_KEY;
    delete process.env.FX_RATE_PROVIDERS;
    resetFxRatesCacheForTests();
    configureFxRatePersistence(null);
    fetchMock = jest.fn();
    (globalThis as unknown as { fetch: jest.Mock }).fetch = fetchMock;
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    configureFxRatePersistence(null);
    resetFxRatesCacheForTests();
    if (previousBotKey === undefined) delete process.env.BOT_FX_API_KEY;
    else process.env.BOT_FX_API_KEY = previousBotKey;
    if (previousProviderOrder === undefined) {
      delete process.env.FX_RATE_PROVIDERS;
    } else {
      process.env.FX_RATE_PROVIDERS = previousProviderOrder;
    }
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

  it('prices SEA ingest via BOT mid_rate when the key is set (#3009)', async () => {
    process.env.BOT_FX_API_KEY = 'test-bot-fx-key-not-a-secret';
    jest
      .spyOn(Date, 'now')
      .mockReturnValue(Date.parse('2026-10-03T05:00:00.000Z'));
    const saved: Array<{
      base: string;
      rates: Record<string, number>;
      meta?: { source: string; period?: string };
    }> = [];
    configureFxRatePersistence({
      loadLastGood: async () => null,
      saveLastGood: async (base, rates, meta) => {
        saved.push({ base, rates, meta });
      },
    });
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('gateway.api.bot.or.th')) {
        return { ok: true, json: async () => BOT_FIXTURE };
      }
      throw new Error(`unexpected fetch ${url}`);
    });

    await expect(convertToUSD('MYR', 10)).resolves.toEqual({
      usdAmount: 2,
      exchangeRate: 0.2,
    });
    expect(saved[0]?.meta).toEqual({
      source: BOT_FX_SOURCE,
      period: '2026-10-02',
    });
  });

  it('keeps exchangerate-api as fallback when BOT is unset', async () => {
    fetchMock.mockResolvedValue(okResponse({ USD: 0.22 }));
    const saved: Array<{ source?: string }> = [];
    configureFxRatePersistence({
      loadLastGood: async () => null,
      saveLastGood: async (_base, _rates, meta) => {
        saved.push({ source: meta?.source });
      },
    });

    await expect(convertToUSD('MYR', 10)).resolves.toEqual({
      usdAmount: 2.2,
      exchangeRate: 0.22,
    });
    expect(saved[0]?.source).toBe(EXCHANGERATE_API_SOURCE);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      'exchangerate-api.com',
    );
  });

  it('rateCurrencyUSD returns the rates map on success', async () => {
    fetchMock.mockResolvedValue(okResponse({ THB: 34.5, EUR: 0.9 }));

    const rates = await rateCurrencyUSD();

    expect((rates as unknown as Record<string, number>)['THB']).toBe(34.5);
  });
});
