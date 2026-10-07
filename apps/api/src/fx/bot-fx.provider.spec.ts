import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  fetchBotFxRates,
  readBotFxApiKey,
  resetBotFxCacheForTests,
} from './bot-fx.provider';
import { exactRateToNumber, invertRate, parsePlainDecimal } from './fx-decimal';
import { BOT_FX_API_BASE, BOT_FX_SOURCE } from './fx-rate-provider.types';

const FIXTURE = JSON.parse(
  readFileSync(join(__dirname, 'fixtures/bot-daily-avg-exg-rate.json'), 'utf8'),
) as unknown;

/** Saturday 12:00 Bangkok — BOT has no weekend row; Friday 2026-10-02 is last published. */
const SATURDAY_BANGKOK_NOON = new Date('2026-10-03T05:00:00.000Z');
const TEST_KEY = 'test-bot-fx-key-not-a-secret';

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
  } as Response;
}

describe('fetchBotFxRates', () => {
  const previousKey = process.env.BOT_FX_API_KEY;

  beforeEach(() => {
    resetBotFxCacheForTests();
    process.env.BOT_FX_API_KEY = TEST_KEY;
  });

  afterEach(() => {
    resetBotFxCacheForTests();
    if (previousKey === undefined) delete process.env.BOT_FX_API_KEY;
    else process.env.BOT_FX_API_KEY = previousKey;
  });

  it('readBotFxApiKey treats blank as missing', () => {
    process.env.BOT_FX_API_KEY = '  ';
    expect(readBotFxApiKey()).toBeNull();
    process.env.BOT_FX_API_KEY = TEST_KEY;
    expect(readBotFxApiKey()).toBe(TEST_KEY);
  });

  it('does not fetch when the key is missing', async () => {
    delete process.env.BOT_FX_API_KEY;
    const fetchImpl = jest.fn();
    await expect(
      fetchBotFxRates('MYR', { now: SATURDAY_BANGKOK_NOON, fetchImpl }),
    ).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('skips non-SEA bases even when they appear in the payload', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse(FIXTURE));
    await expect(
      fetchBotFxRates('EUR', { now: SATURDAY_BANGKOK_NOON, fetchImpl }),
    ).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('calls the daily endpoint with a raw Authorization token and no key in the URL', async () => {
    const fetchImpl = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        expect(url.origin + url.pathname).toBe(
          `${BOT_FX_API_BASE}/DAILY_AVG_EXG_RATE/`,
        );
        expect(url.searchParams.get('start_period')).toBe('2026-09-23');
        expect(url.searchParams.get('end_period')).toBe('2026-10-03');
        expect(url.href).not.toContain(TEST_KEY);
        const headers = init?.headers as Record<string, string> | undefined;
        expect(headers).toEqual(
          expect.objectContaining({ Authorization: TEST_KEY }),
        );
        expect(String(headers?.Authorization ?? '').startsWith('Bearer ')).toBe(
          false,
        );
        return jsonResponse(FIXTURE);
      },
    );

    const table = await fetchBotFxRates('MYR', {
      now: SATURDAY_BANGKOK_NOON,
      fetchImpl,
    });
    expect(table).not.toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('uses Friday mid_rate on Saturday and records that period', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse(FIXTURE));
    const table = await fetchBotFxRates('MYR', {
      now: SATURDAY_BANGKOK_NOON,
      fetchImpl,
    });
    expect(table).toEqual({
      source: BOT_FX_SOURCE,
      period: '2026-10-02',
      rates: {
        THB: 7,
        USD: 0.2,
      },
    });
  });

  it('derives THB/USD directly and IDR per-1000 to USD', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse(FIXTURE));
    const thb = await fetchBotFxRates('THB', {
      now: SATURDAY_BANGKOK_NOON,
      fetchImpl,
    });
    expect(thb?.period).toBe('2026-10-02');
    expect(thb?.rates.USD).toBe(
      exactRateToNumber(invertRate(parsePlainDecimal('35'))),
    );

    const idr = await fetchBotFxRates('IDR', {
      now: SATURDAY_BANGKOK_NOON,
      fetchImpl,
    });
    // mid 2.0 per 1,000 IDR → 0.002 THB per IDR → / 35 USD.
    expect(idr?.rates.THB).toBe(0.002);
    expect(idr?.rates.USD).toBeCloseTo(0.002 / 35, 12);
    expect(idr?.period).toBe('2026-10-02');
  });

  it('fills an USD-base table for SEA currencies only', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse(FIXTURE));
    const usd = await fetchBotFxRates('USD', {
      now: SATURDAY_BANGKOK_NOON,
      fetchImpl,
    });
    expect(usd?.rates.THB).toBe(35);
    expect(usd?.rates.MYR).toBe(5);
    expect(usd?.rates.EUR).toBeUndefined();
    expect(usd?.rates.JPY).toBeUndefined();
  });

  it('reuses one recorded payload for later bases (no second network call)', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse(FIXTURE));
    const ctx = { now: SATURDAY_BANGKOK_NOON, fetchImpl };
    await fetchBotFxRates('MYR', ctx);
    await fetchBotFxRates('PHP', ctx);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('returns null when the lookback window has no USD row', async () => {
    const fetchImpl = jest.fn(async () =>
      jsonResponse({
        result: {
          timestamp: '2026-09-01 16:30:00',
          data: {
            data_header: { last_updated: '2026-09-01' },
            data_detail: [
              {
                period: '2026-09-01',
                currency_id: 'USD',
                currency_name_eng: 'USA : DOLLAR (USD)',
                mid_rate: '35.0000000',
              },
            ],
          },
        },
      }),
    );
    await expect(
      fetchBotFxRates('MYR', { now: SATURDAY_BANGKOK_NOON, fetchImpl }),
    ).resolves.toBeNull();
  });

  it('returns null on HTTP failure without throwing', async () => {
    const fetchImpl = jest.fn(async () =>
      jsonResponse({ error: 'nope' }, false, 401),
    );
    await expect(
      fetchBotFxRates('MYR', { now: SATURDAY_BANGKOK_NOON, fetchImpl }),
    ).resolves.toBeNull();
  });

  it('does not put the API key in a thrown error', async () => {
    const fetchImpl = jest.fn(async () => {
      throw new Error('socket hang up');
    });
    await expect(
      fetchBotFxRates('MYR', { now: SATURDAY_BANGKOK_NOON, fetchImpl }),
    ).resolves.toBeNull();
  });
});
