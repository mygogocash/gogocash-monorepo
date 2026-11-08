import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BOT_FX_SOURCE } from 'src/fx/bot-fx-rates';
import {
  configureFxRatePersistence,
  EXCHANGERATE_API_FX_SOURCE,
} from 'src/fx/fx-rate-persistence';
import {
  convertToUSDWithSource,
  resetFxRatesCacheForTests,
  settleFxRefreshesForTests,
} from './helper';

/**
 * #3097 — which table priced each rate, as ingest stores it on a non-THB
 * order: the provider, the Bank of Thailand day, and whether a stored
 * last-good table answered.
 */
describe('convertToUSDWithSource (#3097)', () => {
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
  let fetchMock: jest.Mock;
  let clock: jest.SpyInstance<number, []>;

  function restoreEnv(
    name: 'BOT_FX_ENABLED' | 'BOT_FX_API_KEY',
    value: string | undefined,
  ) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }

  beforeEach(() => {
    resetFxRatesCacheForTests();
    configureFxRatePersistence(null);
    delete process.env.BOT_FX_ENABLED;
    delete process.env.BOT_FX_API_KEY;
    fetchMock = jest.fn();
    (globalThis as unknown as { fetch: jest.Mock }).fetch = fetchMock;
    clock = jest.spyOn(Date, 'now').mockReturnValue(SATURDAY_BANGKOK_NOON);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    await settleFxRefreshesForTests();
    jest.restoreAllMocks();
    configureFxRatePersistence(null);
    resetFxRatesCacheForTests();
    restoreEnv('BOT_FX_ENABLED', previousEnabled);
    restoreEnv('BOT_FX_API_KEY', previousKey);
  });

  /**
   * BOT answers the recorded payload or fails; exchangerate-api.com answers
   * `freeRates`, or the base's own table from `freeRatesByBase` (#5862
   * refuses one rate passed off for every base), or fails.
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
        return { ok: true, json: async () => ({ rates: free }) };
      }
      throw new Error(`unexpected fetch ${url}`);
    });
  }

  function switchOn() {
    process.env.BOT_FX_ENABLED = '1';
    process.env.BOT_FX_API_KEY = TEST_KEY;
  }

  it('given the switch on and a key > then it names the Bank of Thailand and its day', async () => {
    switchOn();
    routeFetch({ bot: 'ok' });

    await expect(convertToUSDWithSource('MYR', 10)).resolves.toEqual({
      usdAmount: 2,
      exchangeRate: 0.2,
      fxSource: {
        provider: BOT_FX_SOURCE,
        botDay: '2026-10-02',
        lastGood: false,
      },
    });
  });

  it('given the switch on and a key > then TWD and VND, which BOT does not publish, are priced by exchangerate-api.com without asking BOT', async () => {
    switchOn();
    routeFetch({
      bot: 'ok',
      freeRatesByBase: { VND: { USD: 0.000039 }, TWD: { USD: 0.03 } },
    });

    const vnd = await convertToUSDWithSource('VND', 50000);
    const twd = await convertToUSDWithSource('TWD', 100);
    const botCalls = fetchMock.mock.calls.filter(([input]) =>
      String(input).startsWith('https://gateway.api.bot.or.th/'),
    ).length;

    const exchangerateApi = {
      provider: EXCHANGERATE_API_FX_SOURCE,
      botDay: null,
      lastGood: false,
    };
    expect({ vnd: vnd.fxSource, twd: twd.fxSource, botCalls }).toEqual({
      vnd: exchangerateApi,
      twd: exchangerateApi,
      botCalls: 0,
    });
  });

  it('given the switch off > then it names exchangerate-api.com and no BOT day', async () => {
    routeFetch({ bot: 'ok', freeRates: { USD: 0.22 } });

    await expect(convertToUSDWithSource('MYR', 10)).resolves.toEqual({
      usdAmount: 2.2,
      exchangeRate: 0.22,
      fxSource: {
        provider: EXCHANGERATE_API_FX_SOURCE,
        botDay: null,
        lastGood: false,
      },
    });
  });

  it('given a second conversion inside the ten-minute window > then the cached table answers with its source and the site is asked once', async () => {
    routeFetch({ bot: 'ok', freeRates: { USD: 0.22 } });

    await convertToUSDWithSource('MYR', 10);
    const again = await convertToUSDWithSource('MYR', 20);

    expect({
      fxSource: again.fxSource,
      asked: fetchMock.mock.calls.length,
    }).toEqual({
      fxSource: {
        provider: EXCHANGERATE_API_FX_SOURCE,
        botDay: null,
        lastGood: false,
      },
      asked: 1,
    });
  });

  it('given both sources fail an hour after a BOT table > then the table in memory answers as last-good with its BOT day', async () => {
    switchOn();
    routeFetch({ bot: 'ok' });
    await convertToUSDWithSource('MYR', 10);

    // 61 minutes: past the helper's 10 minutes and BOT's own 60 minute cache,
    // and under 24 h. exchangerate-api.com has no `freeRates` here, so it throws.
    clock.mockReturnValue(SATURDAY_BANGKOK_NOON + 61 * 60 * 1000);
    routeFetch({ bot: 'down' });

    await expect(convertToUSDWithSource('MYR', 10)).resolves.toEqual({
      usdAmount: 2,
      exchangeRate: 0.2,
      fxSource: {
        provider: BOT_FX_SOURCE,
        botDay: '2026-10-02',
        lastGood: true,
      },
    });
  });

  it('given a restart while both sources are down > then the stored BOT table answers as last-good with the day stored beside it', async () => {
    switchOn();
    configureFxRatePersistence({
      loadLastGood: async () => ({
        rates: { USD: 0.21 },
        fetchedAt: new Date(SATURDAY_BANGKOK_NOON - 60 * 60 * 1000),
        source: BOT_FX_SOURCE,
        botDay: '2026-10-02',
      }),
      saveLastGood: async () => undefined,
    });
    routeFetch({ bot: 'down' });

    const result = await convertToUSDWithSource('MYR', 10);

    expect({ rate: result.exchangeRate, fxSource: result.fxSource }).toEqual({
      rate: 0.21,
      fxSource: {
        provider: BOT_FX_SOURCE,
        botDay: '2026-10-02',
        lastGood: true,
      },
    });
  });

  it('given a stored table saved before its source and day were kept > then it answers as last-good with no provider and no day', async () => {
    configureFxRatePersistence({
      loadLastGood: async () => ({
        rates: { USD: 0.21 },
        fetchedAt: new Date(SATURDAY_BANGKOK_NOON - 60 * 60 * 1000),
      }),
      saveLastGood: async () => undefined,
    });
    routeFetch({ bot: 'down' });

    const result = await convertToUSDWithSource('MYR', 10);

    expect(result.fxSource).toEqual({
      provider: null,
      botDay: null,
      lastGood: true,
    });
  });

  it('given USD itself or no usable rate > then fxSource is null', async () => {
    await expect(convertToUSDWithSource('USD', 5)).resolves.toEqual({
      usdAmount: 5,
      exchangeRate: 1,
      fxSource: null,
    });

    // The switch is off (beforeEach), and both sources fail.
    routeFetch({ bot: 'down' });
    await expect(convertToUSDWithSource('MYR', 10)).resolves.toEqual({
      usdAmount: null,
      exchangeRate: null,
      fxSource: null,
    });
  });

  it('given a live table > then the stored snapshot gets the BOT day, or null for exchangerate-api.com', async () => {
    const saveLastGood: jest.Mock = jest.fn().mockResolvedValue(undefined);
    configureFxRatePersistence({
      loadLastGood: async () => null,
      saveLastGood,
    });
    switchOn();
    routeFetch({ bot: 'ok' });

    await convertToUSDWithSource('MYR', 10);

    expect(saveLastGood).toHaveBeenCalledWith(
      'MYR',
      { THB: 7, USD: 0.2 },
      new Date(SATURDAY_BANGKOK_NOON),
      BOT_FX_SOURCE,
      '2026-10-02',
    );

    delete process.env.BOT_FX_ENABLED;
    routeFetch({ bot: 'ok', freeRates: { USD: 0.03 } });
    await convertToUSDWithSource('TWD', 10);

    expect(saveLastGood).toHaveBeenCalledWith(
      'TWD',
      { USD: 0.03 },
      new Date(SATURDAY_BANGKOK_NOON),
      EXCHANGERATE_API_FX_SOURCE,
      null,
    );
  });

  it('given a stored exchangerate-api.com table that still carries a BOT day > then it answers with no BOT day', async () => {
    configureFxRatePersistence({
      loadLastGood: async () => ({
        rates: { USD: 0.21 },
        fetchedAt: new Date(SATURDAY_BANGKOK_NOON - 60 * 60 * 1000),
        source: EXCHANGERATE_API_FX_SOURCE,
        botDay: '2026-10-02',
      }),
      saveLastGood: async () => undefined,
    });
    routeFetch({ bot: 'down' });

    const result = await convertToUSDWithSource('MYR', 10);

    expect(result.fxSource).toEqual({
      provider: EXCHANGERATE_API_FX_SOURCE,
      botDay: null,
      lastGood: true,
    });
  });

  it('given a restart while both sources are down > then a second conversion inside ten minutes still answers as last-good from the stored table held in memory', async () => {
    switchOn();
    // The stored table is held in memory after the restart, so the second
    // conversion reads the memory copy and must keep its last-good mark.
    const loadLastGood = jest.fn().mockResolvedValue({
      rates: { USD: 0.21 },
      fetchedAt: new Date(SATURDAY_BANGKOK_NOON - 60 * 60 * 1000),
      source: BOT_FX_SOURCE,
      botDay: '2026-10-02',
    });
    configureFxRatePersistence({
      loadLastGood,
      saveLastGood: async () => undefined,
    });
    routeFetch({ bot: 'down' });

    await convertToUSDWithSource('MYR', 10);
    clock.mockReturnValue(SATURDAY_BANGKOK_NOON + 5 * 60 * 1000);
    const again = await convertToUSDWithSource('MYR', 20);

    expect({
      fxSource: again.fxSource,
      storeReads: loadLastGood.mock.calls.length,
    }).toEqual({
      fxSource: {
        provider: BOT_FX_SOURCE,
        botDay: '2026-10-02',
        lastGood: true,
      },
      storeReads: 1,
    });
  });
});
