import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { configureFallbackFxScreenSink } from 'src/fx/fallback-fx-sanity';
import {
  configureFxRatePersistence,
  type FxRateSnapshotValue,
} from 'src/fx/fx-rate-persistence';
import { normalizeConversionCurrency } from 'src/involve/conversion-currency-normalization';
import {
  convertToTHB,
  convertToUSD,
  convertToUSDWithSource,
  FX_LAST_GOOD_MAX_AGE_MS,
  rateCurrencyUSD,
  resetFxRatesCacheForTests,
  settleFxRefreshesForTests,
} from './helper';

/**
 * #5862 (F-M3) — the exchangerate-api.com fallback table is screened before it
 * prices anything: a rate outside its currency's band, or more than 20% from
 * the last good table, is refused. That currency then has no rate, so ingest
 * defers the order (awaiting FX) instead of pinning a wrong rate for good.
 */
describe('fallback FX table sanity (#5862 F-M3)', () => {
  const NOW = Date.parse('2026-11-08T05:00:00.000Z');
  const ELEVEN_MINUTES = 11 * 60 * 1000;
  const INGESTED_AT = new Date('2026-11-08T05:00:00.000Z');
  let fetchMock: jest.Mock;
  let now: number;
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
    resetFxRatesCacheForTests();
    configureFxRatePersistence(null);
    delete process.env.BOT_FX_ENABLED;
    delete process.env.BOT_FX_API_KEY;
    now = NOW;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    fetchMock = jest.fn();
    (globalThis as unknown as { fetch: jest.Mock }).fetch = fetchMock;
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    await settleFxRefreshesForTests();
    jest.restoreAllMocks();
    configureFxRatePersistence(null);
    configureFallbackFxScreenSink(null);
    resetFxRatesCacheForTests();
    restoreEnv('BOT_FX_ENABLED', previousEnabled);
    restoreEnv('BOT_FX_API_KEY', previousKey);
  });

  /** exchangerate-api.com answers each base from `tables`; any other request fails. */
  function freeSite(tables: Record<string, Record<string, number>>) {
    fetchMock.mockImplementation(async (input: unknown) => {
      const url = String(input);
      const prefix = 'https://api.exchangerate-api.com/v4/latest/';
      const rates = url.startsWith(prefix)
        ? tables[url.slice(prefix.length)]
        : undefined;
      if (!rates) throw new Error(`unexpected fetch ${url}`);
      return { ok: true, json: async () => ({ rates }) };
    });
  }

  /** In-memory stand-in for the Mongo last-good store. */
  function memoryStore() {
    const saved = new Map<string, FxRateSnapshotValue>();
    const saves = jest.fn();
    configureFxRatePersistence({
      loadLastGood: async (base) => saved.get(base) ?? null,
      saveLastGood: async (base, rates, fetchedAt, source) => {
        saves(base, rates);
        saved.set(base, { rates, fetchedAt, source });
      },
    });
    return { saved, saves };
  }

  function warnings(): string[] {
    return (console.warn as jest.Mock).mock.calls.map((args: unknown[]) =>
      args.map(String).join(' '),
    );
  }

  const VND_ORDER = {
    conversion_id: 4711,
    currency: 'VND',
    payout: 2_000_000,
    sale_amount: 40_000_000,
  };

  describe('the band', () => {
    it('given a VND unit slip (0.04 USD instead of 0.00004) > then the rate is refused and the order stays awaiting FX', async () => {
      freeSite({ VND: { USD: 0.04, THB: 0.0014 } });

      await expect(convertToUSDWithSource('VND', 2_000_000)).resolves.toEqual({
        usdAmount: null,
        exchangeRate: null,
        fxSource: null,
      });

      const result = await normalizeConversionCurrency(
        VND_ORDER,
        convertToUSDWithSource,
        null,
        INGESTED_AT,
      );
      expect(result.outcome).toBe('deferred');
      if (result.outcome !== 'deferred') return;
      expect(result.conversion).toMatchObject({
        currency: 'VND',
        original_currency: 'VND',
        ingest_fx_pending: true,
        payout: 2_000_000,
        original_payout: 2_000_000,
      });
      expect(result.conversion).not.toHaveProperty('ingest_fx_rate');
      expect(warnings()).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^FX rates for VND: .*refused .*USD.*0\.04/),
        ]),
      );
    });

    it('given a row already awaiting FX and the slip still there > then a re-pull leaves it awaiting FX', async () => {
      freeSite({ VND: { USD: 0.04 } });

      const result = await normalizeConversionCurrency(
        VND_ORDER,
        convertToUSDWithSource,
        { original_currency: 'VND', ingest_fx_pending: true },
        INGESTED_AT,
      );

      expect(result.outcome).toBe('deferred');
    });

    it('given a normal VND rate > then the order is priced and pinned at it', async () => {
      freeSite({ VND: { USD: 0.000039, THB: 0.0014 } });

      const result = await normalizeConversionCurrency(
        VND_ORDER,
        convertToUSDWithSource,
        null,
        INGESTED_AT,
      );

      expect(result.outcome).toBe('converted');
      if (result.outcome !== 'converted') return;
      expect(result.rate).toBe(0.000039);
      expect(result.conversion).toMatchObject({
        currency: 'USD',
        payout: 78,
        ingest_fx_rate: 0.000039,
        ingest_fx_pending: false,
      });
      expect(warnings()).toEqual([]);
    });

    it('given a cold start and a THB unit slip (1 THB = 28.6 USD) > then THB to USD is refused, so 1,000 THB never prices as 28,600 USD (#5869 review probe)', async () => {
      const { saved } = memoryStore();
      freeSite({ THB: { THB: 1, USD: 28.6, MYR: 0.135 } });

      await expect(convertToUSD('THB', 1_000)).resolves.toEqual({
        usdAmount: null,
        exchangeRate: null,
      });
      expect(warnings()).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^FX rates for THB: .*refused .*USD.*28\.6/),
        ]),
      );
      await settleFxRefreshesForTests();
      expect(saved.get('THB')?.rates).toEqual({ THB: 1, MYR: 0.135 });
    });

    it('given a plausible THB table > then THB still prices in US dollars', async () => {
      freeSite({ THB: { THB: 1, USD: 0.0286, MYR: 0.135 } });

      await expect(convertToUSD('THB', 1_000)).resolves.toEqual({
        usdAmount: 28.6,
        exchangeRate: 0.0286,
      });
      expect(warnings()).toEqual([]);
    });

    it('given one refused rate in a table > then the other rates of that table still price', async () => {
      freeSite({
        VND: { USD: 0.04, THB: 0.0014 },
        USD: { THB: 3500, MYR: 4.62, EUR: 0.9 },
      });

      await expect(convertToUSD('VND', 1_000)).resolves.toEqual({
        usdAmount: null,
        exchangeRate: null,
      });
      await expect(convertToTHB('VND', 1_000)).resolves.toEqual({
        amount: 1.4,
        exchangeRate: 0.0014,
      });
      const usdTable = (await rateCurrencyUSD()) as unknown as Record<
        string,
        number
      >;
      expect(usdTable).toEqual({ MYR: 4.62, EUR: 0.9 });
    });

    it('given every currency the fallback serves at its reference > then none is refused', async () => {
      // THB per unit from fx/fixtures/bot-daily-avg-exg-rate.json, TWD from
      // helper-fx.spec.ts: the values the bands are built around.
      freeSite({
        USD: {
          THB: 35,
          MYR: 5,
          SGD: 35 / 27,
          PHP: 35 / 0.6,
          IDR: 17_500,
          VND: 25_000,
          LAK: 35 / 0.0017,
          KHR: 35 / 0.0086,
          TWD: 35 / 1.05,
        },
      });

      const usdTable = (await rateCurrencyUSD()) as unknown as Record<
        string,
        number
      >;

      expect(Object.keys(usdTable).sort()).toEqual(
        ['IDR', 'KHR', 'LAK', 'MYR', 'PHP', 'SGD', 'THB', 'TWD', 'VND'].sort(),
      );
      expect(warnings()).toEqual([]);
    });

    it('given a currency with no band > then its rate is served unchecked, as before', async () => {
      freeSite({ EUR: { USD: 1.08, JPY: 162 } });

      await expect(convertToUSD('EUR', 10)).resolves.toEqual({
        usdAmount: 10.8,
        exchangeRate: 1.08,
      });
    });

    it('given a stored last-good table holding a slip and the site down > then the slip is not served, the rest is', async () => {
      const { saved } = memoryStore();
      saved.set('VND', {
        rates: { USD: 0.04, THB: 0.0014 },
        fetchedAt: new Date(NOW - 60 * 60 * 1000),
      });
      fetchMock.mockRejectedValue(new Error('upstream down'));

      await expect(convertToUSD('VND', 1_000)).resolves.toEqual({
        usdAmount: null,
        exchangeRate: null,
      });
      await expect(convertToTHB('VND', 1_000)).resolves.toEqual({
        amount: 1.4,
        exchangeRate: 0.0014,
      });
    });

    it('given a table whose only refusal is a band refusal > then it is stored as the last good table without the refused rate (#5862 review R4)', async () => {
      const { saved } = memoryStore();
      freeSite({ VND: { USD: 0.04, THB: 0.0014 } });

      await expect(convertToTHB('VND', 1_000)).resolves.toEqual({
        amount: 1.4,
        exchangeRate: 0.0014,
      });
      await Promise.resolve();

      expect(saved.get('VND')?.rates).toEqual({ THB: 0.0014 });
      expect(saved.get('VND')?.fetchedAt).toEqual(new Date(NOW));

      // The next fetch measures THB from that table; USD, which it lacks,
      // gets the band only, so a plausible rate prices.
      now += ELEVEN_MINUTES;
      freeSite({ VND: { USD: 0.00004, THB: 0.0014 } });
      await expect(convertToUSD('VND', 1_000_000)).resolves.toEqual({
        usdAmount: 40,
        exchangeRate: 0.00004,
      });
    });
  });

  /**
   * #5882 review L-1: a table with a band refusal is still stored (#5869
   * review R4), with the last good value of the refused rate carried forward
   * while that value is young enough, so a restart followed by a site outage
   * finds the old good rate instead of none. The carried rate never outlives
   * a day from when it was fetched.
   */
  describe('the last good rate of a band-refused code', () => {
    const GOOD_VND = { USD: 0.00004, THB: 0.0014 };
    const SLIPPED_VND = { USD: 0.04, THB: 0.00141 };

    it('given a young last good table and a slip > then the table is stored with the old good rate, stamped with its fetch time, and a restart with the site down prices from it', async () => {
      const { saved } = memoryStore();
      freeSite({ VND: GOOD_VND });
      await convertToUSD('VND', 1_000_000);
      await Promise.resolve();
      expect(saved.get('VND')?.fetchedAt).toEqual(new Date(NOW));

      now = NOW + ELEVEN_MINUTES;
      freeSite({ VND: SLIPPED_VND });
      // Served without the slip, as before: money waits while the site is up.
      await expect(convertToUSD('VND', 1_000_000)).resolves.toEqual({
        usdAmount: null,
        exchangeRate: null,
      });
      await Promise.resolve();
      expect(saved.get('VND')?.rates).toEqual({ USD: 0.00004, THB: 0.00141 });
      expect(saved.get('VND')?.fetchedAt).toEqual(new Date(NOW + 1));

      // A restart, then the site goes down: the old good rate prices.
      resetFxRatesCacheForTests();
      now = NOW + 2 * ELEVEN_MINUTES;
      fetchMock.mockRejectedValue(new Error('upstream down'));
      await expect(convertToUSD('VND', 1_000_000)).resolves.toEqual({
        usdAmount: 40,
        exchangeRate: 0.00004,
      });
    });

    it('given the slip lasts > then each store keeps the old stamp, so the carried rate stops serving a day after it was fetched and the table is then stored without it', async () => {
      const { saved } = memoryStore();
      freeSite({ VND: GOOD_VND });
      await convertToUSD('VND', 1);
      await Promise.resolve();

      freeSite({ VND: SLIPPED_VND });
      for (let fetch = 1; fetch <= 3; fetch += 1) {
        now = NOW + fetch * ELEVEN_MINUTES;
        await convertToUSD('VND', 1);
        await Promise.resolve();
      }
      expect(saved.get('VND')?.rates.USD).toBe(0.00004);
      expect(saved.get('VND')?.fetchedAt).toEqual(new Date(NOW + 3));

      // Just past a day from the good fetch, after a restart, the site down:
      // the carried rate is too old to serve.
      resetFxRatesCacheForTests();
      now = NOW + FX_LAST_GOOD_MAX_AGE_MS + 60_000;
      fetchMock.mockRejectedValue(new Error('upstream down'));
      await expect(convertToUSD('VND', 1_000_000)).resolves.toEqual({
        usdAmount: null,
        exchangeRate: null,
      });

      // The site back, still slipping: stored without the refused rate, now.
      // Past the helper's one-minute wait after a failed fetch.
      now += 61 * 1000;
      freeSite({ VND: SLIPPED_VND });
      await convertToTHB('VND', 1);
      await Promise.resolve();
      expect(saved.get('VND')?.rates).toEqual({ THB: 0.00141 });
      expect(saved.get('VND')?.fetchedAt).toEqual(new Date(now));
    });

    it('given the last good table is over a day old > then the table is stored without the refused rate, as before', async () => {
      const { saved } = memoryStore();
      saved.set('VND', {
        rates: GOOD_VND,
        fetchedAt: new Date(NOW - FX_LAST_GOOD_MAX_AGE_MS - 60_000),
      });
      freeSite({ VND: SLIPPED_VND });

      await convertToTHB('VND', 1);
      await Promise.resolve();

      expect(saved.get('VND')?.rates).toEqual({ THB: 0.00141 });
      expect(saved.get('VND')?.fetchedAt).toEqual(new Date(NOW));
    });

    it('given a jump refused beside the band refusal > then nothing is stored, as before', async () => {
      const { saved } = memoryStore();
      freeSite({ VND: GOOD_VND });
      await convertToUSD('VND', 1);
      await Promise.resolve();

      now = NOW + ELEVEN_MINUTES;
      freeSite({ VND: { USD: 0.04, THB: 0.002 } });
      await convertToUSD('VND', 1);
      await Promise.resolve();

      expect(saved.get('VND')).toEqual(
        expect.objectContaining({ rates: GOOD_VND, fetchedAt: new Date(NOW) }),
      );
    });
  });

  describe('the jump guard', () => {
    it('given a rate inside the band but 43% from the last good table > then it is refused, and stays refused on the next fetch', async () => {
      const { saved } = memoryStore();
      freeSite({ MYR: { USD: 0.21, THB: 7 } });
      await expect(convertToUSD('MYR', 10)).resolves.toEqual({
        usdAmount: 2.1,
        exchangeRate: 0.21,
      });
      await Promise.resolve();
      const storedAt = saved.get('MYR')?.fetchedAt;

      now += ELEVEN_MINUTES;
      freeSite({ MYR: { USD: 0.3, THB: 7.1 } });
      await expect(convertToUSD('MYR', 10)).resolves.toEqual({
        usdAmount: null,
        exchangeRate: null,
      });
      // The other rate of the table moved 1.4% and still prices.
      await expect(convertToTHB('MYR', 10)).resolves.toEqual({
        amount: 71,
        exchangeRate: 7.1,
      });
      await Promise.resolve();
      // The table that refused a rate is not stored as the last good one.
      expect(saved.get('MYR')?.rates).toEqual({ USD: 0.21, THB: 7 });
      expect(saved.get('MYR')?.fetchedAt).toBe(storedAt);
      expect(warnings()).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^FX rates for MYR: .*refused .*USD.*0\.3/),
        ]),
      );

      // The jump is still measured from the last good table, not from the
      // table that refused it.
      now += ELEVEN_MINUTES;
      await expect(convertToUSD('MYR', 10)).resolves.toEqual({
        usdAmount: null,
        exchangeRate: null,
      });
    });

    it('given a 15% move > then it is accepted and stored', async () => {
      const { saved } = memoryStore();
      freeSite({ MYR: { USD: 0.2 } });
      await convertToUSD('MYR', 10);

      now += ELEVEN_MINUTES;
      freeSite({ MYR: { USD: 0.23 } });
      const moved = await convertToUSD('MYR', 10);
      expect(moved.exchangeRate).toBe(0.23);
      expect(moved.usdAmount).toBeCloseTo(2.3, 10);
      await Promise.resolve();
      expect(saved.get('MYR')?.rates).toEqual({ USD: 0.23 });
    });

    it('given a restart > then the jump is measured from the stored last good table', async () => {
      const { saved } = memoryStore();
      saved.set('MYR', {
        rates: { USD: 0.21 },
        fetchedAt: new Date(NOW - 60 * 60 * 1000),
      });
      freeSite({ MYR: { USD: 0.3 } });

      await expect(convertToUSD('MYR', 10)).resolves.toEqual({
        usdAmount: null,
        exchangeRate: null,
      });
    });

    it('given the last good table is over a day old > then only the band applies, so a real move is priced again', async () => {
      const { saved } = memoryStore();
      saved.set('MYR', {
        rates: { USD: 0.21 },
        fetchedAt: new Date(NOW - FX_LAST_GOOD_MAX_AGE_MS - 60_000),
      });
      freeSite({ MYR: { USD: 0.3 } });

      await expect(convertToUSD('MYR', 10)).resolves.toEqual({
        usdAmount: 3,
        exchangeRate: 0.3,
      });
    });

    it('given a refused jump and no restart > then the table this process stored stops being the reference once it is over a day old, so the move is priced (#5862 review R1)', async () => {
      const { saved } = memoryStore();
      freeSite({ MYR: { USD: 0.21, THB: 7 } });
      await expect(convertToUSD('MYR', 10)).resolves.toEqual({
        usdAmount: 2.1,
        exchangeRate: 0.21,
      });
      await Promise.resolve();

      now += ELEVEN_MINUTES;
      freeSite({ MYR: { USD: 0.3, THB: 7.1 } });
      await expect(convertToUSD('MYR', 10)).resolves.toEqual({
        usdAmount: null,
        exchangeRate: null,
      });

      // No reset: the same process, past the age limit of the table it
      // stored at NOW.
      now = NOW + FX_LAST_GOOD_MAX_AGE_MS + 60_000;
      await expect(convertToUSD('MYR', 10)).resolves.toEqual({
        usdAmount: 3,
        exchangeRate: 0.3,
      });
      await Promise.resolve();
      expect(saved.get('MYR')?.rates).toEqual({ USD: 0.3, THB: 7.1 });
    });

    it('given a stored last good table holding a slip > then the slip is not the jump reference, so a plausible rate prices (#5862 review R4)', async () => {
      const { saved } = memoryStore();
      saved.set('VND', {
        rates: { USD: 0.04, THB: 0.0014 },
        fetchedAt: new Date(NOW - 60 * 60 * 1000),
      });
      freeSite({ VND: { USD: 0.00004, THB: 0.0014 } });

      await expect(convertToUSD('VND', 1_000_000)).resolves.toEqual({
        usdAmount: 40,
        exchangeRate: 0.00004,
      });
      expect(warnings()).toEqual([]);
    });

    it('given a Bank of Thailand answer > then it is not screened here: BOT has its own band', async () => {
      process.env.BOT_FX_ENABLED = '1';
      process.env.BOT_FX_API_KEY = 'test-bot-fx-key-not-a-secret';
      const botFixture: unknown = JSON.parse(
        readFileSync(
          join(__dirname, '../fx/fixtures/bot-daily-avg-exg-rate.json'),
          'utf8',
        ),
      );
      // Saturday noon in Bangkok, the day after the fixture's Friday.
      now = Date.parse('2026-10-03T05:00:00.000Z');
      const { saved } = memoryStore();
      saved.set('MYR', {
        rates: { USD: 0.15 },
        fetchedAt: new Date(now - 60 * 60 * 1000),
      });
      fetchMock.mockImplementation(async () => ({
        ok: true,
        status: 200,
        json: async () => botFixture,
      }));

      await expect(convertToUSD('MYR', 10)).resolves.toEqual({
        usdAmount: 2,
        exchangeRate: 0.2,
      });
    });
  });

  /**
   * #5869 review R7: each live screen reaches the refusal alert, so a refusal
   * that never clears is raised to ops instead of only logged. A stored table
   * is not a new answer from the site and tells it nothing.
   */
  describe('the refusal alert hears each live screen', () => {
    function screenSink() {
      const refused = jest.fn();
      const accepted = jest.fn();
      configureFallbackFxScreenSink({ refused, accepted });
      return { refused, accepted };
    }

    it('given the site slips VND to USD > then the sink hears the refused pair and the kept THB rate, at the fetch time', async () => {
      const { refused, accepted } = screenSink();
      freeSite({ VND: { USD: 0.04, THB: 0.0014 } });

      await convertToUSD('VND', 2_000_000);

      expect(refused.mock.calls).toEqual([
        [
          'VND',
          'VND',
          [expect.objectContaining({ code: 'USD', reason: 'outside_band' })],
          new Date(NOW),
        ],
      ]);
      expect(accepted.mock.calls).toEqual([['VND', ['THB'], new Date(NOW)]]);
    });

    it('given the slip is fixed on the next fetch > then the sink hears VND to USD accepted', async () => {
      const { refused, accepted } = screenSink();
      freeSite({ VND: { USD: 0.04, THB: 0.0014 } });
      await convertToUSD('VND', 1);

      now = NOW + ELEVEN_MINUTES;
      freeSite({ VND: { USD: 0.00004, THB: 0.0014 } });
      await convertToUSD('VND', 1);

      expect(refused).toHaveBeenCalledTimes(1);
      expect(accepted.mock.calls[1]).toEqual([
        'VND',
        ['USD', 'THB'],
        new Date(NOW + ELEVEN_MINUTES),
      ]);
    });

    it('given only a stored table answers (the site is down) > then the sink hears nothing', async () => {
      const { refused, accepted } = screenSink();
      const { saved } = memoryStore();
      // Stored before the bands existed: the slip is screened out on load.
      saved.set('VND', {
        rates: { USD: 0.04, THB: 0.0014 },
        fetchedAt: new Date(NOW - 60 * 60 * 1000),
      });
      fetchMock.mockRejectedValue(new Error('site down'));

      await convertToTHB('VND', 1);

      expect(refused).not.toHaveBeenCalled();
      expect(accepted).not.toHaveBeenCalled();
    });

    it('given the Bank of Thailand prices the base > then the sink hears nothing', async () => {
      const { refused, accepted } = screenSink();
      process.env.BOT_FX_ENABLED = '1';
      process.env.BOT_FX_API_KEY = 'test-bot-fx-key-not-a-secret';
      const botFixture: unknown = JSON.parse(
        readFileSync(
          join(__dirname, '../fx/fixtures/bot-daily-avg-exg-rate.json'),
          'utf8',
        ),
      );
      // Saturday noon in Bangkok, the day after the fixture's Friday.
      now = Date.parse('2026-10-03T05:00:00.000Z');
      fetchMock.mockImplementation(async () => ({
        ok: true,
        status: 200,
        json: async () => botFixture,
      }));

      await expect(convertToUSD('MYR', 10)).resolves.toEqual({
        usdAmount: 2,
        exchangeRate: 0.2,
      });

      expect(refused).not.toHaveBeenCalled();
      expect(accepted).not.toHaveBeenCalled();
    });
  });

  describe('rows already pinned', () => {
    it('given an order pinned at an earlier rate and a slip on the site now > then the pinned rate and amounts are kept and the site is not asked', async () => {
      freeSite({ VND: { USD: 0.04 } });
      const pinned = {
        original_currency: 'VND',
        ingest_fx_rate: 0.00004,
        ingest_fx_pending: false,
        payout: 80,
        sale_amount: 1_600,
      };

      const result = await normalizeConversionCurrency(
        VND_ORDER,
        convertToUSDWithSource,
        pinned,
        INGESTED_AT,
      );

      expect(result.outcome).toBe('converted');
      if (result.outcome !== 'converted') return;
      expect(result.rate).toBe(0.00004);
      expect(result.conversion).toMatchObject({
        payout: 80,
        sale_amount: 1_600,
        ingest_fx_rate: 0.00004,
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
