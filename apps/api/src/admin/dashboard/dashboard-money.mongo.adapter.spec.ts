import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { AdminCountrySet } from '../scope/admin-geo-scope';
import { MongoDashboardMoneyAdapter } from './dashboard-money.mongo.adapter';
import type { DashboardMoneyPort, WalletFee } from './dashboard-money.port';
import { dashboardRange } from './dashboard-range';

/**
 * #6402 Part 11, in CI: the MongoDB adapter sends main's money commands, byte
 * for byte, key order and options included. The golden is not written here:
 * each case replays the arguments of a #6402 Part 5 route recording, made on
 * main's code before the move, and compares the command text the adapter's
 * calls become with the `commands` that recording holds (the real-MongoDB
 * replay of every step runs with `npm run test:mongo`).
 *
 * It also pins what no recording sees: each aggregate is the model's own,
 * returned unsent; one that cannot be built throws at once; the Fee
 * Structure read keeps its call shape; and each read sends exactly main's
 * options (a store-neutral contract cannot see an option).
 */
const RECORDED = path.join(
  __dirname,
  '../../test-support/recorded/admin-dashboard',
);

/** 12:00 on 15/11/2026 in Bangkok: the recordings' frozen clock. */
const NOW = new Date('2026-11-15T05:00:00.000Z');

/** The recordings' Fee Structure (`FEE_RATE` in the recorded spec). */
const RECORDED_FEE: WalletFee = { system: 30, max_cap: 400 };

/** The env the wallet's payout stages read, unset as the recordings had it. */
const PAYOUT_ENV = [
  'CASHBACK_LOCK_ENABLED',
  'MAX_CAP_ENFORCE_FROM',
  'UPSIZE_MAX_CAP_ENFORCE_FROM',
] as const;

type Row = Record<string, unknown>;

/** A command's values as the recordings print them: a date as `$date`. */
function typed(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(typed);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Row).map(([key, inner]) => [key, typed(inner)]),
    );
  }
  return value;
}

/**
 * A model that turns each call into the command text the driver sends for
 * it, as `dashboard/testing/recorded-commands.ts` prints it.
 */
function textModel(collection: string, sent: string[]) {
  return {
    aggregate: (pipeline: Row[], options?: Row) => {
      const body = {
        aggregate: collection,
        pipeline,
        cursor: {},
        ...(options ?? {}),
      };
      sent.push(`aggregate ${collection} ${JSON.stringify(typed(body))}`);
      return Promise.resolve([]);
    },
    findOne: (filter?: Row) => {
      const query = {
        lean: () => query,
        exec: () => {
          const body = {
            find: collection,
            filter: filter ?? {},
            limit: 1,
            singleBatch: true,
          };
          sent.push(`find ${collection} ${JSON.stringify(typed(body))}`);
          return Promise.resolve({ system: 30, max_cap: 400 });
        },
      };
      return query;
    },
  };
}

function textAdapter(sent: string[]) {
  return new MongoDashboardMoneyAdapter(
    textModel('conversions', sent) as never,
    textModel('withdraws', sent) as never,
    textModel('feerates', sent) as never,
  );
}

/** The money commands a recording holds, sorted. */
function recordedMoneyCommands(file: string): string[] {
  const recording = JSON.parse(
    readFileSync(path.join(RECORDED, file), 'utf8'),
  ) as { effects: { commands: string[] } };
  return recording.effects.commands
    .filter(
      (text) =>
        text.startsWith('aggregate conversions ') ||
        text.startsWith('aggregate withdraws ') ||
        text.startsWith('find feerates '),
    )
    .sort();
}

describe('MongoDashboardMoneyAdapter sends main recorded commands (#6402 Part 11)', () => {
  const saved: Partial<Record<(typeof PAYOUT_ENV)[number], string>> = {};
  beforeAll(() => {
    for (const key of PAYOUT_ENV) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });
  afterAll(() => {
    for (const key of PAYOUT_ENV) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it.each([
    ['002-summary-on-an-empty-database-is-all-zero.json', 'all'],
    ['013-summary-for-head-office-totals-every-market.json', 'all'],
    [
      '014-summary-for-a-thailand-admin-totals-thailand-and-legacy-rows.json',
      ['TH'],
    ],
    ['015-summary-for-a-vietnam-admin-totals-only-vietnam.json', ['VN']],
  ] as Array<[string, AdminCountrySet]>)(
    'the summary reads of %s',
    async (file, countrySet) => {
      const sent: string[] = [];
      const port = textAdapter(sent);
      await Promise.all([
        port.conversionTotals(countrySet),
        port.withdrawalsByStatus(NOW, countrySet),
      ]);
      const recorded = recordedMoneyCommands(file);
      expect(recorded).toHaveLength(2);
      expect(sent.sort()).toEqual(recorded);
    },
  );

  it.each([
    ['017-insights-default-is-30-days-with-a-period-before.json', '30d', 'all'],
    ['018-insights-7d.json', '7d', 'all'],
    ['019-insights-90d.json', '90d', 'all'],
    ['020-insights-all-has-no-period-before.json', 'all', 'all'],
    [
      '021-insights-custom-range-cuts-bangkok-days-and-reads-the-days-before.json',
      'custom:2026-10-01:2026-10-10',
      'all',
    ],
    [
      '038-insights-for-a-thailand-admin-reads-thailand-and-legacy-rows.json',
      '30d',
      ['TH'],
    ],
    ['041-insights-for-a-vietnam-admin-reads-only-vietnam.json', '30d', ['VN']],
  ] as Array<[string, string, AdminCountrySet]>)(
    'the insights money reads of %s',
    async (file, rawRange, countrySet) => {
      const sent: string[] = [];
      const port = textAdapter(sent);
      await Promise.all([
        port.conversionInsights(dashboardRange(rawRange, NOW), countrySet),
        port.withdrawalsByStatus(NOW, countrySet),
        port.awaitingPayoutDetails(countrySet),
      ]);
      const recorded = recordedMoneyCommands(file);
      expect(recorded).toHaveLength(3);
      expect(sent.sort()).toEqual(recorded);
    },
  );

  it.each([
    [
      '046-insights-share-with-a-fee-structure-adds-member-cashback-and-share.json',
      '30d',
      'all',
    ],
    [
      '047-insights-share-for-the-all-range-has-no-lines-for-a-period-before.json',
      'all',
      'all',
    ],
    [
      '048-insights-share-for-a-thailand-admin-prices-only-their-orders.json',
      '30d',
      ['TH'],
    ],
  ] as Array<[string, string, AdminCountrySet]>)(
    'the insights money and share reads of %s',
    async (file, rawRange, countrySet) => {
      const sent: string[] = [];
      const port = textAdapter(sent);
      const window = dashboardRange(rawRange, NOW);
      await Promise.all([
        port.conversionInsights(window, countrySet),
        port.withdrawalsByStatus(NOW, countrySet),
        port.walletFee(),
        port.currencyShare(window, countrySet, RECORDED_FEE),
        port.awaitingPayoutDetails(countrySet),
      ]);
      const recorded = recordedMoneyCommands(file);
      expect(recorded).toHaveLength(5);
      expect(sent.sort()).toEqual(recorded);
    },
  );
});

describe('MongoDashboardMoneyAdapter call shapes (#6402 Part 11)', () => {
  const WINDOW = dashboardRange('30d', NOW);
  const FEE: WalletFee = { system: 30, max_cap: 1000 };

  /** Every read the service holds unsent, with the model it aggregates on. */
  const AGGREGATES: Array<
    [string, (port: DashboardMoneyPort) => unknown, 'conversion' | 'withdraw']
  > = [
    ['conversionTotals', (port) => port.conversionTotals(['TH']), 'conversion'],
    [
      'conversionInsights',
      (port) => port.conversionInsights(WINDOW, 'all'),
      'conversion',
    ],
    [
      'withdrawalsByStatus',
      (port) => port.withdrawalsByStatus(NOW, 'all'),
      'withdraw',
    ],
    [
      'awaitingPayoutDetails',
      (port) => port.awaitingPayoutDetails(['VN', 'TH']),
      'withdraw',
    ],
    [
      'currencyShare',
      (port) => port.currencyShare(WINDOW, 'all', FEE),
      'conversion',
    ],
  ];

  function modelsAnswering(make: () => unknown) {
    const conversion = { aggregate: jest.fn(make) };
    const withdraw = { aggregate: jest.fn(make) };
    const feeRate = { findOne: jest.fn() };
    const adapter = new MongoDashboardMoneyAdapter(
      conversion as never,
      withdraw as never,
      feeRate as never,
    );
    return { models: { conversion, withdraw, feeRate }, adapter };
  }

  it.each(AGGREGATES)(
    '%s returns the model aggregate unsent, as the service list held it',
    (_name, read, model) => {
      const query = { then: jest.fn(), exec: jest.fn() };
      const { adapter, models } = modelsAnswering(() => query);
      expect(read(adapter)).toBe(query);
      expect(models[model].aggregate).toHaveBeenCalledTimes(1);
      expect(query.then).not.toHaveBeenCalled();
      expect(query.exec).not.toHaveBeenCalled();
    },
  );

  it.each(AGGREGATES)(
    '%s throws at once when its aggregate cannot be built',
    (_name, read) => {
      const cannotBuild = new Error('cannot build the aggregate');
      const { adapter } = modelsAnswering(() => {
        throw cannotBuild;
      });
      // An async method would answer a rejected promise instead: caught here,
      // so it fails this test by name and leaves no unhandled rejection.
      let outcome: unknown = 'answered';
      try {
        const answer = read(adapter);
        if (answer instanceof Promise) {
          answer.catch(() => undefined);
          outcome = 'a promise';
        }
      } catch (error) {
        outcome = error;
      }
      expect(outcome).toBe(cannotBuild);
    },
  );

  it('sends the two bounded reads with main options, and the others with none', async () => {
    const { adapter, models } = modelsAnswering(() => Promise.resolve([]));
    for (const [, read] of AGGREGATES) await read(adapter);
    expect(
      models.conversion.aggregate.mock.calls.map((args) => args.slice(1)),
    ).toEqual([[], [], [{ maxTimeMS: 3_000 }]]);
    expect(
      models.withdraw.aggregate.mock.calls.map((args) => args.slice(1)),
    ).toEqual([[], [{ maxTimeMS: 3_000 }]]);
  });

  it('reads the Fee Structure with no filter or projection, lean, and only its fee and Max cap cross', async () => {
    const chain: string[] = [];
    const feeRate = {
      findOne: jest.fn((...args: unknown[]) => {
        chain.push(`findOne(${args.length})`);
        const query = {
          lean: () => {
            chain.push('lean');
            return query;
          },
          exec: () => {
            chain.push('exec');
            return Promise.resolve({
              _id: 'stored id',
              system: 30,
              max_cap: 1000,
              store: 5,
            });
          },
        };
        return query;
      }),
    };
    const adapter = new MongoDashboardMoneyAdapter(
      {} as never,
      {} as never,
      feeRate as never,
    );
    const pending = adapter.walletFee();
    // Sent when it is called, as main's `exec()` sent it.
    expect(chain).toEqual(['findOne(0)', 'lean', 'exec']);
    await expect(pending).resolves.toEqual({ system: 30, max_cap: 1000 });
  });

  it('walletFee rejects, and never throws at once, when the read cannot be built', async () => {
    const cannotBuild = new Error('cannot build the read');
    const adapter = new MongoDashboardMoneyAdapter(
      {} as never,
      {} as never,
      {
        findOne: () => {
          throw cannotBuild;
        },
      } as never,
    );
    let pending: Promise<unknown> | undefined;
    expect(() => {
      pending = adapter.walletFee();
    }).not.toThrow();
    await expect(pending).rejects.toBe(cannotBuild);
  });

  it('walletFee reads nothing and answers undefined when built without the Fee Structure model', async () => {
    const conversion = { aggregate: jest.fn(), findOne: jest.fn() };
    const withdraw = { aggregate: jest.fn(), findOne: jest.fn() };
    const adapter = new MongoDashboardMoneyAdapter(
      conversion as never,
      withdraw as never,
    );
    await expect(adapter.walletFee()).resolves.toBeUndefined();
    for (const model of [conversion, withdraw]) {
      expect(model.findOne).not.toHaveBeenCalled();
      expect(model.aggregate).not.toHaveBeenCalled();
    }
  });
});
