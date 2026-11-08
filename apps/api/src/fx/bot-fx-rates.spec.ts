import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BOT_FX_RETRY_AFTER_FAILURE_MS,
  BOT_FX_TABLE_TTL_MS,
  configureBotFxOutcomeSink,
  fetchBotFxRates,
  isBotFxEnabled,
  resetBotFxStateForTests,
} from './bot-fx-rates';

const FIXTURE: unknown = JSON.parse(
  readFileSync(join(__dirname, 'fixtures/bot-daily-avg-exg-rate.json'), 'utf8'),
);
/** Saturday 12:00 in Bangkok: BOT has no weekend row; Friday 2026-10-02 is the latest day. */
const SATURDAY_BANGKOK_NOON = new Date('2026-10-03T05:00:00.000Z');
const TEST_KEY = 'test-bot-fx-key-not-a-secret';
const ENV: NodeJS.ProcessEnv = {
  BOT_FX_ENABLED: '1',
  BOT_FX_API_KEY: TEST_KEY,
};

const NAMES: Record<string, string> = {
  USD: 'USA : DOLLAR (USD)',
  MYR: 'MALAYSIA : RINGGIT (MYR)',
  SGD: 'SINGAPORE : DOLLAR (SGD)',
};

type BotRowSpec = readonly [
  period: string,
  code: string,
  mid: string,
  name?: string,
];

/** A BOT answer with one data_detail row per spec. */
function botPayload(rows: readonly BotRowSpec[]): {
  result: { data: { data_detail: unknown[] } };
} {
  return {
    result: {
      data: {
        data_detail: rows.map(([period, code, mid, name]) => ({
          period,
          currency_id: code,
          currency_name_eng: name ?? NAMES[code],
          mid_rate: mid,
        })),
      },
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function botFetch(answer: () => Promise<Response>) {
  return jest.fn(async (_input: string, _init?: RequestInit) => answer());
}

function ctx(
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response>,
  now: Date = SATURDAY_BANGKOK_NOON,
  env: NodeJS.ProcessEnv = ENV,
) {
  return { now, fetchImpl, env };
}

function later(ms: number): Date {
  return new Date(SATURDAY_BANGKOK_NOON.getTime() + ms);
}

function warnings(): string[] {
  return (console.warn as jest.Mock).mock.calls.map((args: unknown[]) =>
    args.map(String).join(' '),
  );
}

/**
 * One correctly labelled row per currency, at 100 times and at 1/100 of its
 * realistic mid (1,000 times and 1/1,000 for IDR, whose mid is per 1,000). The
 * sanity band must refuse each one: a unit error that size is what it stops.
 */
const UNIT_ERROR_ROWS: readonly {
  readonly code: string;
  readonly name: string;
  readonly tooHigh: string;
  readonly tooLow: string;
}[] = [
  {
    code: 'USD',
    name: 'USA : DOLLAR (USD)',
    tooHigh: '3500.0000000',
    tooLow: '0.3500000',
  },
  {
    code: 'MYR',
    name: 'MALAYSIA : RINGGIT (MYR)',
    tooHigh: '700.0000000',
    tooLow: '0.0700000',
  },
  {
    code: 'SGD',
    name: 'SINGAPORE : DOLLAR (SGD)',
    tooHigh: '2700.0000000',
    tooLow: '0.2700000',
  },
  {
    code: 'PHP',
    name: 'PHILIPPINES : PESO (PHP)',
    tooHigh: '60.0000000',
    tooLow: '0.0060000',
  },
  {
    code: 'IDR',
    name: 'INDONESIA : RUPIAH (1,000 RUPIAH) (IDR)',
    tooHigh: '2000.0000000',
    tooLow: '0.0020000',
  },
];
const UNIT_ERROR_CASES = UNIT_ERROR_ROWS.flatMap(
  ({ code, name, tooHigh, tooLow }) => [
    { code, name, mid: tooHigh },
    { code, name, mid: tooLow },
  ],
);

/**
 * Per-1 rows whose names state a count, at a mid the band accepts as a per-1
 * figure: only the quote-unit label can refuse them.
 */
const COUNTED_NAME_CASES: readonly {
  readonly code: string;
  readonly name: string;
  readonly mid: string;
}[] = [
  { code: 'USD', name: 'USA : DOLLAR (100 DOLLAR) (USD)', mid: '35.0000000' },
  {
    code: 'MYR',
    name: 'MALAYSIA : RINGGIT (100 RINGGIT) (MYR)',
    mid: '7.0000000',
  },
  {
    code: 'SGD',
    name: 'SINGAPORE : DOLLAR (100 DOLLAR) (SGD)',
    mid: '27.0000000',
  },
  {
    code: 'PHP',
    name: 'PHILIPPINES : PESO (100 PESO) (PHP)',
    mid: '0.6000000',
  },
];

/** One day's BOT rows: `code` plus the USD row every cross needs (none when `code` is USD). */
function dayRows(code: string, name: string, mid: string): BotRowSpec[] {
  const day = '2026-10-02';
  const row: BotRowSpec = [day, code, mid, name];
  return code === 'USD' ? [row] : [row, [day, 'USD', '35.0000000']];
}

describe('Bank of Thailand daily rate (#3097 D7)', () => {
  beforeEach(() => {
    resetBotFxStateForTests();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    resetBotFxStateForTests();
  });

  it('is switched on only by the literal 1', () => {
    for (const value of [undefined, '', '0', 'true', ' 1 ', '1 ', 'yes']) {
      expect({ value, on: isBotFxEnabled({ BOT_FX_ENABLED: value }) }).toEqual({
        value,
        on: false,
      });
    }
    expect(isBotFxEnabled({ BOT_FX_ENABLED: '1' })).toBe(true);
  });

  it('without a key it never asks BOT and says so once per process', async () => {
    const fetchImpl = botFetch(async () => jsonResponse(FIXTURE));

    await expect(
      fetchBotFxRates(
        'MYR',
        ctx(fetchImpl, SATURDAY_BANGKOK_NOON, {
          BOT_FX_ENABLED: '1',
          BOT_FX_API_KEY: '   ',
        }),
      ),
    ).resolves.toBeNull();
    await expect(
      fetchBotFxRates(
        'PHP',
        ctx(fetchImpl, SATURDAY_BANGKOK_NOON, { BOT_FX_ENABLED: '1' }),
      ),
    ).resolves.toBeNull();

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(
      warnings().filter((line) => line.includes('BOT_FX_API_KEY is not set')),
    ).toHaveLength(1);
  });

  it('asks the daily average endpoint once, with the raw key in the Authorization header and never in the URL', async () => {
    const fetchImpl = botFetch(async () => jsonResponse(FIXTURE));

    await fetchBotFxRates('MYR', ctx(fetchImpl));

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [input, init] = fetchImpl.mock.calls[0];
    const url = new URL(input);
    expect(`${url.origin}${url.pathname}`).toBe(
      'https://gateway.api.bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE/',
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      start_period: '2026-09-23',
      end_period: '2026-10-03',
    });
    expect(input).not.toContain(TEST_KEY);
    expect(init?.method).toBe('GET');
    expect(init?.headers).toEqual({
      Authorization: TEST_KEY,
      Accept: 'application/json',
    });
  });

  it('on a Saturday it prices MYR from Friday, the latest day with both MYR and USD', async () => {
    const fetchImpl = botFetch(async () => jsonResponse(FIXTURE));

    await expect(fetchBotFxRates('MYR', ctx(fetchImpl))).resolves.toEqual({
      period: '2026-10-02',
      rates: { THB: 7, USD: 0.2 },
    });
  });

  it('prices USD and THB from the USD row of that day', async () => {
    const fetchImpl = botFetch(async () => jsonResponse(FIXTURE));

    await expect(fetchBotFxRates('USD', ctx(fetchImpl))).resolves.toEqual({
      period: '2026-10-02',
      rates: { THB: 35 },
    });
    // 1 / 35 cut at 18 fraction digits; lower-case input is accepted.
    await expect(fetchBotFxRates('thb', ctx(fetchImpl))).resolves.toEqual({
      period: '2026-10-02',
      rates: { USD: Number('0.028571428571428571') },
    });
  });

  it('reads IDR per 1,000, and cuts every cross it derives', async () => {
    const fetchImpl = botFetch(async () => jsonResponse(FIXTURE));
    const priced = async (code: string) =>
      (await fetchBotFxRates(code, ctx(fetchImpl)))?.rates;

    // 2.0 THB per 1,000 IDR is 0.002 THB per IDR; / 35 cut at 18 digits.
    await expect(priced('IDR')).resolves.toEqual({
      THB: 0.002,
      USD: Number('0.000057142857142857'),
    });
    await expect(priced('PHP')).resolves.toEqual({
      THB: 0.6,
      USD: Number('0.017142857142857142'),
    });
    await expect(priced('SGD')).resolves.toEqual({
      THB: 27,
      USD: Number('0.771428571428571428'),
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('cuts a cross whose next digit would round it up, such as IDR at 1.7 per 1,000', async () => {
    const fetchImpl = botFetch(async () =>
      jsonResponse(
        botPayload([
          ['2026-10-02', 'USD', '35.0000000'],
          [
            '2026-10-02',
            'IDR',
            '1.7000000',
            'INDONESIA : RUPIAH (1,000 RUPIAH) (IDR)',
          ],
        ]),
      ),
    );

    // 0.0017 / 35 = 0.00004857142857142857...: cut at 18 digits, never rounded up to ...429.
    await expect(fetchBotFxRates('IDR', ctx(fetchImpl))).resolves.toEqual({
      period: '2026-10-02',
      rates: { THB: 0.0017, USD: Number('0.000048571428571428') },
    });
  });

  it('leaves currencies it does not price to exchangerate-api.com without asking BOT', async () => {
    const fetchImpl = botFetch(async () => jsonResponse(FIXTURE));

    for (const code of ['EUR', 'JPY', 'TWD', 'MMK', '']) {
      await expect(fetchBotFxRates(code, ctx(fetchImpl))).resolves.toBeNull();
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('never asks BOT for TWD, VND, LAK or KHR, which its daily average does not publish, even when an answer would carry their rows', async () => {
    const fetchImpl = botFetch(async () => jsonResponse(FIXTURE));

    for (const code of ['TWD', 'VND', 'LAK', 'KHR', ' vnd ']) {
      expect({
        code,
        table: await fetchBotFxRates(code, ctx(fetchImpl)),
      }).toEqual({ code, table: null });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(warnings()).toEqual([]);
  });

  it('never mixes two days in one cross', async () => {
    const fetchImpl = botFetch(async () =>
      jsonResponse(
        botPayload([
          ['2026-10-01', 'USD', '34.5000000'],
          ['2026-10-01', 'MYR', '6.9000000'],
          ['2026-10-02', 'MYR', '7.0000000'],
        ]),
      ),
    );

    await expect(fetchBotFxRates('MYR', ctx(fetchImpl))).resolves.toEqual({
      period: '2026-10-01',
      rates: { THB: 6.9, USD: 0.2 },
    });
  });

  it('prices from the latest day even when BOT lists the newest day first', async () => {
    const fetchImpl = botFetch(async () =>
      jsonResponse(
        botPayload([
          ['2026-10-02', 'USD', '35.0000000'],
          ['2026-10-02', 'MYR', '7.0000000'],
          ['2026-10-01', 'USD', '34.5000000'],
          ['2026-10-01', 'MYR', '6.9000000'],
        ]),
      ),
    );

    await expect(fetchBotFxRates('MYR', ctx(fetchImpl))).resolves.toEqual({
      period: '2026-10-02',
      rates: { THB: 7, USD: 0.2 },
    });
  });

  it('includes today in Bangkok, and reads the first day of the lookback window but never prices from it, since it is more than 6 days old (#5862 R-L5)', async () => {
    const fetchImpl = botFetch(async () =>
      jsonResponse(
        botPayload([
          ['2026-09-22', 'USD', '30.0000000'],
          ['2026-09-22', 'SGD', '25.0000000'],
          ['2026-09-26', 'USD', '33.0000000'],
          ['2026-09-26', 'PHP', '0.5500000', 'PHILIPPINES : PESO (PHP)'],
          ['2026-10-01', 'USD', '34.5000000'],
          ['2026-10-01', 'MYR', '6.9000000'],
          ['2026-10-02', 'USD', '35.0000000'],
          ['2026-10-02', 'MYR', '7.0000000'],
        ]),
      ),
    );
    // Friday 19:00 in Bangkok: today is 2026-10-02 and the lookback starts on 2026-09-22.
    const friday = ctx(fetchImpl, new Date('2026-10-02T12:00:00.000Z'));

    await expect(fetchBotFxRates('MYR', friday)).resolves.toEqual({
      period: '2026-10-02',
      rates: { THB: 7, USD: 0.2 },
    });
    // Ten days old: inside the lookback, so the request covers it, but stale.
    await expect(fetchBotFxRates('SGD', friday)).resolves.toBeNull();
    // Exactly six days old: still priced.
    await expect(fetchBotFxRates('PHP', friday)).resolves.toEqual({
      period: '2026-09-26',
      rates: { THB: 0.55, USD: Number('0.016666666666666666') },
    });
    expect(
      new URL(fetchImpl.mock.calls[0][0]).searchParams.get('start_period'),
    ).toBe('2026-09-22');
    expect(warnings()).toEqual([
      expect.stringContaining(
        'FX rates for SGD: the Bank of Thailand rate failed (the newest SGD rate is from 2026-09-22, more than 6 days before 2026-10-02 in Bangkok)',
      ),
    ]);
  });

  it('keeps the first row when BOT lists one currency twice on a day', async () => {
    const fetchImpl = botFetch(async () =>
      jsonResponse(
        botPayload([
          ['2026-10-02', 'MYR', '7.0000000'],
          ['2026-10-02', 'MYR', '7.7000000'],
          ['2026-10-02', 'USD', '35.0000000'],
        ]),
      ),
    );

    await expect(fetchBotFxRates('MYR', ctx(fetchImpl))).resolves.toEqual({
      period: '2026-10-02',
      rates: { THB: 7, USD: 0.2 },
    });
  });

  it('ignores junk rows, rows after today in Bangkok, rows before the lookback and malformed days', async () => {
    const answer = botPayload([
      ['2026-09-20', 'USD', '30.0000000'],
      ['2026-09-20', 'SGD', '25.0000000'],
      ['2026-10-02', 'USD', '35.0000000'],
      ['2026-10-02', 'MYR', '7.0000000'],
      ['2026-10-02x', 'USD', '30.0000000'],
      ['2026-10-02x', 'MYR', '9.0000000'],
      ['2026-10-04', 'USD', '36.0000000'],
      ['2026-10-04', 'MYR', '7.2000000'],
    ]);
    answer.result.data.data_detail.unshift(null, 'junk', 42);
    const fetchImpl = botFetch(async () => jsonResponse(answer));

    await expect(fetchBotFxRates('MYR', ctx(fetchImpl))).resolves.toEqual({
      period: '2026-10-02',
      rates: { THB: 7, USD: 0.2 },
    });
    await expect(fetchBotFxRates('SGD', ctx(fetchImpl))).resolves.toBeNull();
  });

  it('reads a base, a currency code and a day with stray spaces or in lower case', async () => {
    const fetchImpl = botFetch(async () =>
      jsonResponse(
        botPayload([
          [' 2026-10-02 ', ' usd ', '35.0000000', 'USA : DOLLAR (USD)'],
          ['2026-10-02', 'myr', '7.0000000', 'MALAYSIA : RINGGIT (MYR)'],
        ]),
      ),
    );

    await expect(fetchBotFxRates(' MYR ', ctx(fetchImpl))).resolves.toEqual({
      period: '2026-10-02',
      rates: { THB: 7, USD: 0.2 },
    });
  });

  it('refuses an IDR row whose name no longer states 1,000, instead of pricing it 1,000 times off', async () => {
    const fetchImpl = botFetch(async () =>
      jsonResponse(
        botPayload([
          ['2026-10-02', 'USD', '35.0000000'],
          ['2026-10-02', 'IDR', '2.0000000', 'INDONESIA : RUPIAH (IDR)'],
        ]),
      ),
    );

    await expect(fetchBotFxRates('IDR', ctx(fetchImpl))).resolves.toBeNull();
    // A second refusal of the same currency is not logged again.
    await expect(fetchBotFxRates('IDR', ctx(fetchImpl))).resolves.toBeNull();
    expect(warnings()).toEqual([
      expect.stringContaining(
        'FX rates for IDR: the Bank of Thailand rate failed (no usable IDR rate on a day that also has the USD rate in the last 10 days)',
      ),
    ]);
    await expect(fetchBotFxRates('USD', ctx(fetchImpl))).resolves.toEqual({
      period: '2026-10-02',
      rates: { THB: 35 },
    });
  });

  it('refuses a rate outside the sanity band, such as a per-100 PHP figure labelled per 1', async () => {
    const fetchImpl = botFetch(async () =>
      jsonResponse(
        botPayload([
          ['2026-10-02', 'USD', '35.0000000'],
          ['2026-10-02', 'PHP', '60.0000000', 'PHILIPPINES : PESO (PHP)'],
        ]),
      ),
    );

    await expect(fetchBotFxRates('PHP', ctx(fetchImpl))).resolves.toBeNull();
  });

  it('refuses a rate below the sanity band, such as a per-1 IDR figure still labelled per 1,000', async () => {
    const fetchImpl = botFetch(async () =>
      jsonResponse(
        botPayload([
          ['2026-10-02', 'USD', '35.0000000'],
          [
            '2026-10-02',
            'IDR',
            '0.0020000',
            'INDONESIA : RUPIAH (1,000 RUPIAH) (IDR)',
          ],
        ]),
      ),
    );

    await expect(fetchBotFxRates('IDR', ctx(fetchImpl))).resolves.toBeNull();
    await expect(fetchBotFxRates('USD', ctx(fetchImpl))).resolves.toEqual({
      period: '2026-10-02',
      rates: { THB: 35 },
    });
  });

  it.each(UNIT_ERROR_CASES)(
    'refuses a correctly labelled $code row at $mid, a unit error the band must stop',
    async ({ code, name, mid }) => {
      const fetchImpl = botFetch(async () =>
        jsonResponse(botPayload(dayRows(code, name, mid))),
      );

      await expect({
        code,
        mid,
        table: await fetchBotFxRates(code, ctx(fetchImpl)),
      }).toEqual({ code, mid, table: null });
    },
  );

  it.each(COUNTED_NAME_CASES)(
    'refuses a per-1 $code row whose name states a count, even when its value sits inside the band',
    async ({ code, name, mid }) => {
      const fetchImpl = botFetch(async () =>
        jsonResponse(botPayload(dayRows(code, name, mid))),
      );

      await expect({
        code,
        table: await fetchBotFxRates(code, ctx(fetchImpl)),
      }).toEqual({ code, table: null });
    },
  );

  it('a USD row outside the band gives MYR no table either, since every cross divides by USD', async () => {
    const fetchImpl = botFetch(async () =>
      jsonResponse(
        botPayload([
          ['2026-10-02', 'USD', '3500.0000000'],
          ['2026-10-02', 'MYR', '7.0000000'],
        ]),
      ),
    );

    const usd = await fetchBotFxRates('USD', ctx(fetchImpl));
    // A failed answer backs off for a minute; reset so MYR is priced on its own.
    resetBotFxStateForTests();
    const myr = await fetchBotFxRates('MYR', ctx(fetchImpl));
    expect({ USD: usd, MYR: myr }).toEqual({ USD: null, MYR: null });
  });

  it('treats an answer with no usable USD row as a failure', async () => {
    const fetchImpl = botFetch(async () =>
      jsonResponse(
        botPayload([
          ['2026-10-02', 'MYR', '7.0000000'],
          ['2026-10-02', 'USD', ''],
        ]),
      ),
    );

    await expect(fetchBotFxRates('MYR', ctx(fetchImpl))).resolves.toBeNull();
    expect(warnings()).toEqual([
      expect.stringContaining(
        'FX rates for MYR: the Bank of Thailand rate failed (no usable USD rate in the last 10 days)',
      ),
    ]);
  });

  it('treats an answer without data_detail as a failure with the usual reason', async () => {
    const fetchImpl = botFetch(async () =>
      jsonResponse({ result: { data: {} } }),
    );

    await expect(fetchBotFxRates('MYR', ctx(fetchImpl))).resolves.toBeNull();
    expect(warnings()).toEqual([
      expect.stringContaining(
        'FX rates for MYR: the Bank of Thailand rate failed (no usable USD rate in the last 10 days)',
      ),
    ]);
  });

  it('shares one request between concurrent currencies and reuses the answer for an hour', async () => {
    const fetchImpl = botFetch(async () => jsonResponse(FIXTURE));

    const [myr, php] = await Promise.all([
      fetchBotFxRates('MYR', ctx(fetchImpl, later(0))),
      fetchBotFxRates('PHP', ctx(fetchImpl, later(0))),
    ]);
    expect([myr?.rates.USD, php?.rates.THB]).toEqual([0.2, 0.6]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    await fetchBotFxRates(
      'USD',
      ctx(fetchImpl, later(BOT_FX_TABLE_TTL_MS - 1)),
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    await fetchBotFxRates('USD', ctx(fetchImpl, later(BOT_FX_TABLE_TTL_MS)));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('asks again on a new Bangkok day', async () => {
    const fetchImpl = botFetch(async () => jsonResponse(FIXTURE));

    await fetchBotFxRates(
      'MYR',
      ctx(fetchImpl, new Date('2026-10-03T16:59:00.000Z')),
    );
    await fetchBotFxRates(
      'MYR',
      ctx(fetchImpl, new Date('2026-10-03T17:01:00.000Z')),
    );

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(
      new URL(fetchImpl.mock.calls[1][0]).searchParams.get('end_period'),
    ).toBe('2026-10-04');
  });

  it('after a failure it does not ask BOT for a minute, warns once per currency, and says when BOT answers again', async () => {
    const fetchImpl = botFetch(async () =>
      jsonResponse({ error: 'unavailable' }, 503),
    );

    await expect(
      fetchBotFxRates('MYR', ctx(fetchImpl, later(0))),
    ).resolves.toBeNull();
    await expect(
      fetchBotFxRates(
        'MYR',
        ctx(fetchImpl, later(BOT_FX_RETRY_AFTER_FAILURE_MS - 1)),
      ),
    ).resolves.toBeNull();
    await expect(
      fetchBotFxRates(
        'PHP',
        ctx(fetchImpl, later(BOT_FX_RETRY_AFTER_FAILURE_MS - 1)),
      ),
    ).resolves.toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    await expect(
      fetchBotFxRates(
        'MYR',
        ctx(fetchImpl, later(BOT_FX_RETRY_AFTER_FAILURE_MS)),
      ),
    ).resolves.toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(warnings()).toEqual([
      expect.stringContaining(
        'FX rates for MYR: the Bank of Thailand rate failed (HTTP 503)',
      ),
    ]);

    fetchImpl.mockImplementation(async () => jsonResponse(FIXTURE));
    await expect(
      fetchBotFxRates(
        'MYR',
        ctx(fetchImpl, later(2 * BOT_FX_RETRY_AFTER_FAILURE_MS)),
      ),
    ).resolves.toEqual({ period: '2026-10-02', rates: { THB: 7, USD: 0.2 } });
    expect(console.log).toHaveBeenCalledWith(
      'FX rates for MYR: the Bank of Thailand rate answers again',
    );
  });

  it('never logs the key, and names a timeout plainly', async () => {
    const leaky = botFetch(async () => {
      throw new Error(
        `Headers.append: "${TEST_KEY}" is an invalid header value.`,
      );
    });
    await expect(fetchBotFxRates('MYR', ctx(leaky))).resolves.toBeNull();

    resetBotFxStateForTests();
    const slow = botFetch(async () => {
      throw Object.assign(new Error('This operation was aborted'), {
        name: 'AbortError',
      });
    });
    await expect(fetchBotFxRates('PHP', ctx(slow))).resolves.toBeNull();

    const logged = warnings();
    expect(logged).toHaveLength(2);
    expect(logged.join('\n')).not.toContain(TEST_KEY);
    expect(logged[0]).toContain('[redacted]');
    expect(logged[1]).toContain(
      'FX rates for PHP: the Bank of Thailand rate failed (no answer within 5000 ms)',
    );
  });

  it('gives up on a BOT request after 5 s, so a hung gateway never holds pricing', async () => {
    jest.useFakeTimers();
    try {
      const hanging = jest.fn(
        (_input: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(
                Object.assign(new Error('This operation was aborted'), {
                  name: 'AbortError',
                }),
              ),
            );
          }),
      );
      let settled = false;
      const pending = fetchBotFxRates('MYR', ctx(hanging)).finally(() => {
        settled = true;
      });

      await jest.advanceTimersByTimeAsync(4999);
      expect({ settledAt4999ms: settled }).toEqual({ settledAt4999ms: false });
      await jest.advanceTimersByTimeAsync(1);
      expect({ settledAt5000ms: settled }).toEqual({ settledAt5000ms: true });
      await expect(pending).resolves.toBeNull();
      expect(warnings()).toEqual([
        expect.stringContaining(
          'FX rates for MYR: the Bank of Thailand rate failed (no answer within 5000 ms)',
        ),
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  describe('outcome sink (#3097 BOT outage alert)', () => {
    afterEach(() => {
      configureBotFxOutcomeSink(null);
    });

    function recordingSink() {
      const sink = { failed: jest.fn(), answered: jest.fn() };
      configureBotFxOutcomeSink(sink);
      return sink;
    }

    it('reports each BOT request once: request_failed on a failure, answered on an answer, nothing while backing off or answering from the cached table', async () => {
      const sink = recordingSink();
      const fetchImpl = botFetch(async () =>
        jsonResponse({ error: 'unavailable' }, 503),
      );

      await fetchBotFxRates('MYR', ctx(fetchImpl, later(0)));
      await fetchBotFxRates('PHP', ctx(fetchImpl, later(1_000)));
      fetchImpl.mockImplementation(async () => jsonResponse(FIXTURE));
      await fetchBotFxRates(
        'MYR',
        ctx(fetchImpl, later(BOT_FX_RETRY_AFTER_FAILURE_MS)),
      );
      // Same currency again, answered from the cached table: no new request.
      await fetchBotFxRates(
        'MYR',
        ctx(fetchImpl, later(BOT_FX_RETRY_AFTER_FAILURE_MS + 1_000)),
      );

      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(sink.failed.mock.calls).toEqual([['request_failed', later(0)]]);
      expect(sink.answered.mock.calls).toEqual([
        [later(BOT_FX_RETRY_AFTER_FAILURE_MS)],
      ]);
    });

    it('reports key_missing on every call while switched on without a key, and never for a currency BOT does not price', async () => {
      const sink = recordingSink();
      const fetchImpl = botFetch(async () => jsonResponse(FIXTURE));
      const noKey = { BOT_FX_ENABLED: '1', BOT_FX_API_KEY: '   ' };

      await fetchBotFxRates('MYR', ctx(fetchImpl, later(0), noKey));
      await fetchBotFxRates('PHP', ctx(fetchImpl, later(1_000), noKey));
      await fetchBotFxRates('TWD', ctx(fetchImpl, later(2_000), noKey));
      await fetchBotFxRates('VND', ctx(fetchImpl, later(3_000), noKey));

      expect(fetchImpl).not.toHaveBeenCalled();
      expect(sink.failed.mock.calls).toEqual([
        ['key_missing', later(0)],
        ['key_missing', later(1_000)],
      ]);
      expect(sink.answered).not.toHaveBeenCalled();
    });

    it('does not report a currency BOT answers without a usable row as a failure', async () => {
      const sink = recordingSink();
      const fetchImpl = botFetch(async () =>
        jsonResponse(
          botPayload([
            ['2026-10-02', 'USD', '35.0000000', 'USA : DOLLAR (USD)'],
          ]),
        ),
      );

      await expect(fetchBotFxRates('MYR', ctx(fetchImpl))).resolves.toBeNull();

      expect(sink.failed).not.toHaveBeenCalled();
      expect(sink.answered.mock.calls).toEqual([[SATURDAY_BANGKOK_NOON]]);
    });

    it('reports a whole answer more than 6 Bangkok days old as stale_rate, never as answered, and prices nothing from it (#5862 R-L5)', async () => {
      const sink = recordingSink();
      const fetchImpl = botFetch(async () => jsonResponse(FIXTURE));
      // Friday 12:00 in Bangkok: the fixture's newest day, Friday 2026-10-02, is 7 days back.
      const friday = new Date('2026-10-09T05:00:00.000Z');

      await expect(
        fetchBotFxRates('MYR', ctx(fetchImpl, friday)),
      ).resolves.toBeNull();
      await expect(
        fetchBotFxRates('USD', ctx(fetchImpl, friday)),
      ).resolves.toBeNull();
      await expect(
        fetchBotFxRates('THB', ctx(fetchImpl, friday)),
      ).resolves.toBeNull();

      // One request, reported once; the cached answer is not reported again.
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(sink.failed.mock.calls).toEqual([['stale_rate', friday]]);
      expect(sink.answered).not.toHaveBeenCalled();
      expect(warnings()).toEqual(
        expect.arrayContaining([
          expect.stringContaining(
            'FX rates for MYR: the Bank of Thailand rate failed (the newest MYR rate is from 2026-10-02, more than 6 days before 2026-10-09 in Bangkok)',
          ),
        ]),
      );
    });

    it('given an answer exactly 6 Bangkok days old > then it prices and reports answered, as before (#5862 R-L5)', async () => {
      const sink = recordingSink();
      const fetchImpl = botFetch(async () => jsonResponse(FIXTURE));
      // Thursday 12:00 in Bangkok, 6 days after Friday 2026-10-02: the day
      // after a Monday-to-Wednesday holiday run such as Songkran 2026, before
      // BOT publishes that Thursday.
      const thursday = new Date('2026-10-08T05:00:00.000Z');

      await expect(
        fetchBotFxRates('MYR', ctx(fetchImpl, thursday)),
      ).resolves.toEqual({ period: '2026-10-02', rates: { THB: 7, USD: 0.2 } });

      expect(sink.answered.mock.calls).toEqual([[thursday]]);
      expect(sink.failed).not.toHaveBeenCalled();
    });

    it('turns stale at Bangkok midnight, not at the server clock midnight (#5862 R-L5)', async () => {
      const sink = recordingSink();
      const fetchImpl = botFetch(async () => jsonResponse(FIXTURE));
      // 23:59:59.999 on Thursday 2026-10-08 in Bangkok: 6 days after 2026-10-02.
      const lastMoment = new Date('2026-10-08T16:59:59.999Z');
      // 00:00 on Friday 2026-10-09 in Bangkok: 7 days after.
      const midnight = new Date('2026-10-08T17:00:00.000Z');

      await expect(
        fetchBotFxRates('MYR', ctx(fetchImpl, lastMoment)),
      ).resolves.toEqual({ period: '2026-10-02', rates: { THB: 7, USD: 0.2 } });
      await expect(
        fetchBotFxRates('MYR', ctx(fetchImpl, midnight)),
      ).resolves.toBeNull();

      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(
        fetchImpl.mock.calls.map(([url]) =>
          new URL(url).searchParams.get('end_period'),
        ),
      ).toEqual(['2026-10-08', '2026-10-09']);
      expect(sink.answered.mock.calls).toEqual([[lastMoment]]);
      expect(sink.failed.mock.calls).toEqual([['stale_rate', midnight]]);
    });

    it('given a fresh USD row and a currency whose newest row is stale > then that currency falls back, unreported, and the answer still counts (#5862 R-L5)', async () => {
      const sink = recordingSink();
      const fetchImpl = botFetch(async () =>
        jsonResponse(
          botPayload([
            // 7 days before today, Saturday 2026-10-03 in Bangkok.
            ['2026-09-26', 'USD', '34.0000000'],
            ['2026-09-26', 'SGD', '26.0000000'],
            ['2026-10-02', 'USD', '35.0000000'],
            ['2026-10-02', 'MYR', '7.0000000'],
          ]),
        ),
      );

      await expect(fetchBotFxRates('SGD', ctx(fetchImpl))).resolves.toBeNull();
      await expect(fetchBotFxRates('MYR', ctx(fetchImpl))).resolves.toEqual({
        period: '2026-10-02',
        rates: { THB: 7, USD: 0.2 },
      });

      expect(sink.answered.mock.calls).toEqual([[SATURDAY_BANGKOK_NOON]]);
      expect(sink.failed).not.toHaveBeenCalled();
    });

    it('never lets a throwing sink change a rate or a fallback', async () => {
      configureBotFxOutcomeSink({
        failed: () => {
          throw new Error('sink down');
        },
        answered: () => {
          throw new Error('sink down');
        },
      });
      const fetchImpl = botFetch(async () =>
        jsonResponse({ error: 'unavailable' }, 503),
      );

      await expect(
        fetchBotFxRates('MYR', ctx(fetchImpl, later(0))),
      ).resolves.toBeNull();
      fetchImpl.mockImplementation(async () => jsonResponse(FIXTURE));
      await expect(
        fetchBotFxRates(
          'MYR',
          ctx(fetchImpl, later(BOT_FX_RETRY_AFTER_FAILURE_MS)),
        ),
      ).resolves.toEqual({ period: '2026-10-02', rates: { THB: 7, USD: 0.2 } });
      await expect(
        fetchBotFxRates(
          'MYR',
          ctx(fetchImpl, later(0), { BOT_FX_ENABLED: '1' }),
        ),
      ).resolves.toBeNull();
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });
  });
});
