import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetBotFxCacheForTests } from './bot-fx.provider';
import {
  BOT_FX_SOURCE,
  EXCHANGERATE_API_SOURCE,
} from './fx-rate-provider.types';
import { fetchLiveFxRates, parseFxProviderOrder } from './fx-rate-providers';

const FIXTURE = JSON.parse(
  readFileSync(join(__dirname, 'fixtures/bot-daily-avg-exg-rate.json'), 'utf8'),
) as unknown;

const SATURDAY_BANGKOK_NOON = new Date('2026-10-03T05:00:00.000Z');
const TEST_KEY = 'test-bot-fx-key-not-a-secret';

describe('fx rate provider chain', () => {
  const previousKey = process.env.BOT_FX_API_KEY;
  const previousOrder = process.env.FX_RATE_PROVIDERS;

  beforeEach(() => {
    resetBotFxCacheForTests();
    delete process.env.FX_RATE_PROVIDERS;
    delete process.env.BOT_FX_API_KEY;
  });

  afterEach(() => {
    resetBotFxCacheForTests();
    if (previousKey === undefined) delete process.env.BOT_FX_API_KEY;
    else process.env.BOT_FX_API_KEY = previousKey;
    if (previousOrder === undefined) delete process.env.FX_RATE_PROVIDERS;
    else process.env.FX_RATE_PROVIDERS = previousOrder;
  });

  it('defaults to bot then exchangerate-api, ignoring unknown ids', () => {
    expect(parseFxProviderOrder(undefined)).toEqual([
      'bot',
      'exchangerate-api',
    ]);
    expect(parseFxProviderOrder('')).toEqual(['bot', 'exchangerate-api']);
    expect(parseFxProviderOrder('exchangerate-api,bot,nope,bot')).toEqual([
      'exchangerate-api',
      'bot',
    ]);
  });

  it('uses BOT when the key is set and records that source', async () => {
    process.env.BOT_FX_API_KEY = TEST_KEY;
    const fetchImpl = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      expect(url).toContain('gateway.api.bot.or.th');
      expect(url).not.toContain('exchangerate-api.com');
      return {
        ok: true,
        json: async () => FIXTURE,
      } as Response;
    });

    const table = await fetchLiveFxRates('MYR', {
      now: SATURDAY_BANGKOK_NOON,
      fetchImpl,
    });
    expect(table?.source).toBe(BOT_FX_SOURCE);
    expect(table?.period).toBe('2026-10-02');
    expect(table?.rates.USD).toBe(0.2);
  });

  it('falls through to the free source when BOT fails or the key is missing', async () => {
    const fetchImpl = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('gateway.api.bot.or.th')) {
        throw new Error('BOT unreachable');
      }
      if (url.includes('exchangerate-api.com')) {
        return {
          ok: true,
          json: async () => ({ rates: { USD: 0.22, THB: 7.7 } }),
        } as Response;
      }
      throw new Error(`unexpected fetch ${url}`);
    });

    const withoutKey = await fetchLiveFxRates('MYR', {
      now: SATURDAY_BANGKOK_NOON,
      fetchImpl,
    });
    expect(withoutKey).toEqual({
      source: EXCHANGERATE_API_SOURCE,
      rates: { USD: 0.22, THB: 7.7 },
    });
    expect(withoutKey).not.toHaveProperty('period');

    process.env.BOT_FX_API_KEY = TEST_KEY;
    resetBotFxCacheForTests();
    const withFailedBot = await fetchLiveFxRates('MYR', {
      now: SATURDAY_BANGKOK_NOON,
      fetchImpl,
    });
    expect(withFailedBot?.source).toBe(EXCHANGERATE_API_SOURCE);
  });

  it('honours FX_RATE_PROVIDERS=exchangerate-api,bot (free source first)', async () => {
    process.env.BOT_FX_API_KEY = TEST_KEY;
    process.env.FX_RATE_PROVIDERS = 'exchangerate-api,bot';
    const fetchImpl = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('exchangerate-api.com')) {
        return {
          ok: true,
          json: async () => ({ rates: { USD: 0.19 } }),
        } as Response;
      }
      throw new Error(`BOT must not run when the free source succeeds: ${url}`);
    });

    const table = await fetchLiveFxRates('MYR', {
      now: SATURDAY_BANGKOK_NOON,
      fetchImpl,
    });
    expect(table?.source).toBe(EXCHANGERATE_API_SOURCE);
    expect(table?.rates.USD).toBe(0.19);
  });
});
