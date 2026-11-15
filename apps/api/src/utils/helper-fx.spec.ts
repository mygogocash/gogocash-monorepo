import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BOT_FX_SOURCE } from 'src/fx/bot-fx-rates';
import {
  configureFxRatePersistence,
  EXCHANGERATE_API_FX_SOURCE,
  type FxRateSnapshotValue,
} from 'src/fx/fx-rate-persistence';
import {
  convertToTHB,
  convertToUSD,
  createFxWarmup,
  fetchExchangeRates,
  FX_LAST_GOOD_MAX_AGE_MS,
  FX_RETRY_AFTER_FAILURE_MS,
  rateCurrencyUSD,
  resetFxRatesCacheForTests,
  sealFxWarmup,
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
    const sources = new Map<string, string>();
    const onCold = jest.fn();
    configureFxRatePersistence({
      loadLastGood: async (base) => saved.get(base) ?? null,
      saveLastGood: async (base, rates, fetchedAt, source) => {
        saved.set(base, { rates, fetchedAt });
        sources.set(base, source);
      },
      onColdFetchFailure: onCold,
    });
    return { saved, sources, onCold };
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
    // A plausible IDR rate (#5862 refuses one outside its band).
    fetchMock.mockResolvedValueOnce(okResponse({ USD: 0.00006 }));
    await expect(convertToUSD('IDR', 100)).resolves.toEqual({
      usdAmount: 0.006,
      exchangeRate: 0.00006,
    });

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
        'FX rates for EUR: priced again by exchangerate-api.com/v4/latest',
      );

      now += TEN_MINUTES_AND_A_BIT;
      await convertToUSD('EUR', 1);
      expect(console.warn).toHaveBeenCalledTimes(2);
      expect(clock).toHaveBeenCalled();
    });
  });

  // #6458 Part 3: a withdrawal reads its tables before its lock (`warmInto`)
  // and, inside the lock, only those tables (`cacheOnly`), so nothing runs
  // outside the database while the lock is held. Founder decisions, 15 Nov
  // 2026: a fresh table that ran out by the read inside refuses ("Refuse and
  // retry"); an outage's last good table keeps its day ("Keep outage table").
  describe('warmInto and cacheOnly, for the withdrawal lock (#6458)', () => {
    const TEN_MINUTES_AND_A_BIT = 11 * 60 * 1000;
    let now: number;

    beforeEach(() => {
      now = Date.now();
      jest.spyOn(Date, 'now').mockImplementation(() => now);
      jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    it('given a fresh table at the warm-up > then the read inside answers from it and never asks the site', async () => {
      fetchMock.mockResolvedValue(okResponse({ USD: 0.03 }));
      const warmup = createFxWarmup();

      await expect(
        fetchExchangeRates('EUR', { warmInto: warmup }),
      ).resolves.toEqual({ USD: 0.03 });
      await expect(
        fetchExchangeRates('EUR', { cacheOnly: warmup }),
      ).resolves.toEqual({ USD: 0.03 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('given a base the warm-up did not read > then the null sentinel, and the site is never asked', async () => {
      fetchMock.mockResolvedValue(okResponse({ USD: 0.03 }));
      const warmup = createFxWarmup();
      await fetchExchangeRates('EUR', { warmInto: warmup });

      await expect(
        fetchExchangeRates('GBP', { cacheOnly: warmup }),
      ).resolves.toBeNull();
      await expect(rateCurrencyUSD({ cacheOnly: warmup })).resolves.toEqual([]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('given a fresh table at the warm-up that ran out by the read inside > then the null sentinel: no fetch, no older table from memory or the store, no background refresh', async () => {
      const { saved, onCold } = memoryStore();
      fetchMock.mockResolvedValue(okResponse({ USD: 0.03 }));
      const warmup = createFxWarmup();
      await fetchExchangeRates('EUR', { warmInto: warmup });
      await Promise.resolve();
      expect(saved.get('EUR')?.rates).toEqual({ USD: 0.03 });
      now += TEN_MINUTES_AND_A_BIT;

      await expect(
        fetchExchangeRates('EUR', { cacheOnly: warmup }),
      ).resolves.toBeNull();
      await expect(
        fetchExchangeRates('EUR', {
          cacheOnly: warmup,
          staleWhileRevalidate: true,
        }),
      ).resolves.toBeNull();
      await settleFxRefreshesForTests();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(onCold).not.toHaveBeenCalled();
    });

    it('given an outage at the warm-up, with the last good table in memory > then the read inside answers from it until it is a day old', async () => {
      fetchMock.mockResolvedValueOnce(okResponse({ USD: 0.03 }));
      await fetchExchangeRates('EUR');
      now += TEN_MINUTES_AND_A_BIT;
      fetchMock.mockRejectedValue(new Error('upstream down'));
      const warmup = createFxWarmup();
      // The warm-up: the gate read, which falls back to the last good table.
      await expect(
        fetchExchangeRates('EUR', { warmInto: warmup }),
      ).resolves.toEqual({ USD: 0.03 });

      await expect(
        fetchExchangeRates('EUR', { cacheOnly: warmup }),
      ).resolves.toEqual({ USD: 0.03 });
      now += FX_LAST_GOOD_MAX_AGE_MS;
      await expect(
        fetchExchangeRates('EUR', { cacheOnly: warmup }),
      ).resolves.toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('given an outage after a restart, with the stored table > then the read inside answers from it', async () => {
      const { saved } = memoryStore();
      saved.set('EUR', {
        rates: { USD: 0.03 },
        fetchedAt: new Date(now - 60 * 60 * 1000),
      });
      fetchMock.mockRejectedValue(new Error('upstream down'));
      const warmup = createFxWarmup();
      await expect(
        fetchExchangeRates('EUR', { warmInto: warmup }),
      ).resolves.toEqual({ USD: 0.03 });

      await expect(
        fetchExchangeRates('EUR', { cacheOnly: warmup }),
      ).resolves.toEqual({ USD: 0.03 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('given an outage with no usable table > then the null sentinel', async () => {
      fetchMock.mockRejectedValue(new Error('upstream down'));
      const warmup = createFxWarmup();
      await expect(
        fetchExchangeRates('EUR', { warmInto: warmup }),
      ).resolves.toBeNull();

      await expect(
        fetchExchangeRates('EUR', { cacheOnly: warmup }),
      ).resolves.toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    // The fresh-or-outage choice is the warm-up's, never the outage flag the
    // shared table keeps (`fxRetryAfter`), which another request can set or
    // clear between the warm-up and the read inside (#6458 Part 3 review).
    it('given a fresh warm-up and then a failed fetch elsewhere > then the read inside still holds it to its 10 minutes', async () => {
      fetchMock.mockResolvedValueOnce(okResponse({ USD: 0.03 }));
      const warmup = createFxWarmup();
      await fetchExchangeRates('EUR', { warmInto: warmup });
      now += TEN_MINUTES_AND_A_BIT;
      // Another request: the site fails, so the shared table is in an outage.
      fetchMock.mockRejectedValue(new Error('upstream down'));
      await expect(fetchExchangeRates('EUR')).resolves.toEqual({ USD: 0.03 });

      await expect(
        fetchExchangeRates('EUR', { cacheOnly: warmup }),
      ).resolves.toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('given an outage warm-up and then the site back elsewhere > then the read inside still answers the outage table', async () => {
      fetchMock.mockResolvedValueOnce(okResponse({ USD: 0.03 }));
      await fetchExchangeRates('EUR');
      now += TEN_MINUTES_AND_A_BIT;
      fetchMock.mockRejectedValueOnce(new Error('upstream down'));
      const warmup = createFxWarmup();
      await expect(
        fetchExchangeRates('EUR', { warmInto: warmup }),
      ).resolves.toEqual({ USD: 0.03 });
      // Another request, past the minute: the site answers again.
      now += FX_RETRY_AFTER_FAILURE_MS + 1;
      fetchMock.mockResolvedValueOnce(okResponse({ USD: 0.031 }));
      await expect(fetchExchangeRates('EUR')).resolves.toEqual({
        USD: 0.031,
      });

      await expect(
        fetchExchangeRates('EUR', { cacheOnly: warmup }),
      ).resolves.toEqual({ USD: 0.03 });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('given a sealed warm-up > then a read that records after the seal does not reach it', async () => {
      fetchMock.mockResolvedValue(okResponse({ USD: 0.03 }));
      const warmup = createFxWarmup();
      const sealed = sealFxWarmup(warmup);
      await fetchExchangeRates('EUR', { warmInto: warmup });

      await expect(
        fetchExchangeRates('EUR', { cacheOnly: sealed }),
      ).resolves.toBeNull();
      await expect(
        fetchExchangeRates('EUR', { cacheOnly: warmup }),
      ).resolves.toEqual({ USD: 0.03 });
    });

    it('given the shared table changes after the warm-up > then the read inside still answers from what the warm-up read', async () => {
      fetchMock.mockResolvedValueOnce(okResponse({ USD: 0.03 }));
      const warmup = createFxWarmup();
      await fetchExchangeRates('EUR', { warmInto: warmup });
      // Another request empties the table, then another fetches a new one.
      resetFxRatesCacheForTests();
      fetchMock.mockResolvedValueOnce(okResponse({ USD: 0.031 }));
      await expect(fetchExchangeRates('EUR')).resolves.toEqual({
        USD: 0.031,
      });

      await expect(
        fetchExchangeRates('EUR', { cacheOnly: warmup }),
      ).resolves.toEqual({ USD: 0.03 });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  it('rateCurrencyUSD returns the rates map on success', async () => {
    fetchMock.mockResolvedValue(okResponse({ THB: 34.5, EUR: 0.9 }));

    const rates = await rateCurrencyUSD();

    expect((rates as unknown as Record<string, number>)['THB']).toBe(34.5);
  });

  describe('Bank of Thailand first (#3097 D7)', () => {
    const SATURDAY_BANGKOK_NOON = Date.parse('2026-10-03T05:00:00.000Z');
    const TEST_KEY = 'test-bot-fx-key-not-a-secret';
    const BOT_FIXTURE: unknown = JSON.parse(
      readFileSync(
        join(__dirname, '../fx/fixtures/bot-daily-avg-exg-rate.json'),
        'utf8',
      ),
    );
    const previousEnabled = process.env.BOT_FX_ENABLED;
    const previousKey = process.env.BOT_FX_API_KEY;

    function restoreEnv(
      name: 'BOT_FX_ENABLED' | 'BOT_FX_API_KEY',
      value: string | undefined,
    ) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }

    beforeEach(() => {
      delete process.env.BOT_FX_ENABLED;
      delete process.env.BOT_FX_API_KEY;
      jest.spyOn(Date, 'now').mockReturnValue(SATURDAY_BANGKOK_NOON);
      jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      jest.spyOn(console, 'log').mockImplementation(() => undefined);
    });

    afterEach(() => {
      restoreEnv('BOT_FX_ENABLED', previousEnabled);
      restoreEnv('BOT_FX_API_KEY', previousKey);
    });

    /**
     * BOT answers with the recorded payload or fails; exchangerate-api.com
     * answers `freeRates`, or the base's own table from `freeRatesByBase`
     * (#5862 refuses one rate passed off for every base), or fails.
     */
    function routeFetch({
      bot,
      freeRates,
      freeRatesByBase,
    }: {
      bot: 'ok' | 'down';
      freeRates?: Record<string, number>;
      freeRatesByBase?: Record<string, Record<string, number>>;
    }) {
      fetchMock.mockImplementation(async (input: unknown) => {
        const url = String(input);
        if (url.startsWith('https://gateway.api.bot.or.th/')) {
          if (bot === 'down') throw new Error('BOT unreachable');
          return { ok: true, status: 200, json: async () => BOT_FIXTURE };
        }
        const free = freeRatesByBase?.[url.split('/').pop() ?? ''] ?? freeRates;
        if (url.startsWith('https://api.exchangerate-api.com/') && free) {
          return okResponse(free);
        }
        throw new Error(`unexpected fetch ${url}`);
      });
    }

    function askedHosts(): string[] {
      return fetchMock.mock.calls.map(([input]) => new URL(String(input)).host);
    }

    function switchOn(withKey = true) {
      process.env.BOT_FX_ENABLED = '1';
      if (withKey) process.env.BOT_FX_API_KEY = TEST_KEY;
    }

    it('given the switch off > then only exchangerate-api.com is asked, even with a key, and the table is stored under its source', async () => {
      process.env.BOT_FX_API_KEY = TEST_KEY;
      const { sources } = memoryStore();
      routeFetch({ bot: 'ok', freeRates: { USD: 0.22 } });

      await expect(convertToUSD('MYR', 10)).resolves.toEqual({
        usdAmount: 2.2,
        exchangeRate: 0.22,
      });
      await Promise.resolve();

      expect(askedHosts()).toEqual(['api.exchangerate-api.com']);
      expect(sources.get('MYR')).toBe(EXCHANGERATE_API_FX_SOURCE);
    });

    it('given BOT fails > then exchangerate-api.com prices it, the table is stored under that source, and BOT waits a minute', async () => {
      switchOn();
      const { sources } = memoryStore();
      routeFetch({
        bot: 'down',
        freeRatesByBase: { MYR: { USD: 0.22 }, PHP: { USD: 0.0175 } },
      });

      await expect(convertToUSD('MYR', 10)).resolves.toEqual({
        usdAmount: 2.2,
        exchangeRate: 0.22,
      });
      const php = await convertToUSD('PHP', 10);
      expect(php.exchangeRate).toBe(0.0175);
      expect(php.usdAmount).toBeCloseTo(0.175, 10);
      await Promise.resolve();

      expect(askedHosts()).toEqual([
        'gateway.api.bot.or.th',
        'api.exchangerate-api.com',
        'api.exchangerate-api.com',
      ]);
      expect(sources.get('MYR')).toBe(EXCHANGERATE_API_FX_SOURCE);
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          'FX rates for MYR: the Bank of Thailand rate failed (BOT unreachable)',
        ),
      );
    });

    it('given both sources down and then BOT back first > then the recovery log names BOT, not the exchange-rate site', async () => {
      switchOn();
      memoryStore();
      routeFetch({ bot: 'down' });
      await expect(convertToUSD('MYR', 10)).resolves.toEqual({
        usdAmount: null,
        exchangeRate: null,
      });

      jest
        .spyOn(Date, 'now')
        .mockReturnValue(SATURDAY_BANGKOK_NOON + FX_RETRY_AFTER_FAILURE_MS);
      routeFetch({ bot: 'ok' });
      await convertToUSD('MYR', 10);

      expect(console.log).toHaveBeenCalledWith(
        'FX rates for MYR: priced again by bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE',
      );
      expect(console.log).not.toHaveBeenCalledWith(
        'FX rates for MYR: the exchange-rate site answers again',
      );
    });

    it('given the switch on and a key > then MYR is priced from the Bank of Thailand and stored under its source', async () => {
      switchOn();
      const { saved, sources } = memoryStore();
      routeFetch({ bot: 'ok' });

      await expect(convertToUSD('MYR', 10)).resolves.toEqual({
        usdAmount: 2,
        exchangeRate: 0.2,
      });
      await Promise.resolve();

      expect(askedHosts()).toEqual(['gateway.api.bot.or.th']);
      const botInit = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
      expect({
        authorization: (botInit?.headers as Record<string, string> | undefined)
          ?.Authorization,
        signal: botInit?.signal instanceof AbortSignal,
      }).toEqual({ authorization: TEST_KEY, signal: true });
      expect(saved.get('MYR')?.rates).toEqual({ THB: 7, USD: 0.2 });
      expect(sources.get('MYR')).toBe(BOT_FX_SOURCE);
    });

    it('given the switch on > then the USD table the wallet and withdrawals read comes from the BOT USD row', async () => {
      switchOn();
      routeFetch({ bot: 'ok' });

      const rate = await rateCurrencyUSD();

      expect(rate['THB']).toBe(35);
      await expect(convertToTHB('USD', 2)).resolves.toEqual({
        amount: 70,
        exchangeRate: 35,
      });
      expect(askedHosts()).toEqual(['gateway.api.bot.or.th']);
    });

    it('given the switch on and no key > then exchangerate-api.com prices every currency and the missing key is logged once', async () => {
      switchOn(false);
      routeFetch({ bot: 'ok', freeRates: { USD: 0.22 } });

      await convertToUSD('MYR', 10);
      await convertToUSD('PHP', 10);

      expect(askedHosts()).toEqual([
        'api.exchangerate-api.com',
        'api.exchangerate-api.com',
      ]);
      const keyWarnings = (console.warn as jest.Mock).mock.calls.filter(
        ([message]) => String(message).includes('BOT_FX_API_KEY is not set'),
      );
      expect(keyWarnings).toHaveLength(1);
    });

    it('given a currency BOT does not price here > then exchangerate-api.com is asked and BOT is not', async () => {
      switchOn();
      routeFetch({ bot: 'ok', freeRates: { USD: 0.03 } });

      await expect(convertToUSD('TWD', 100)).resolves.toEqual({
        usdAmount: 3,
        exchangeRate: 0.03,
      });
      expect(askedHosts()).toEqual(['api.exchangerate-api.com']);
    });

    it('given BOT and exchangerate-api.com both down > then a stored table under a day old still prices it and no alert fires', async () => {
      switchOn();
      const { saved, onCold } = memoryStore();
      saved.set('MYR', {
        rates: { USD: 0.21 },
        fetchedAt: new Date(SATURDAY_BANGKOK_NOON - 60 * 60 * 1000),
      });
      routeFetch({ bot: 'down' });

      const result = await convertToUSD('MYR', 10);

      expect(result.exchangeRate).toBe(0.21);
      expect(result.usdAmount).toBeCloseTo(2.1, 10);
      expect(onCold).not.toHaveBeenCalled();
    });
  });
});
