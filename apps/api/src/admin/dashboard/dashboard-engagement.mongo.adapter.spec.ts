import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Types } from 'mongoose';

import { MongoDashboardEngagementAdapter } from './dashboard-engagement.mongo.adapter';
import type { DashboardEngagementPort } from './dashboard-engagement.port';
import { dashboardRange } from './dashboard-range';

/**
 * #6402 Part 11b, in CI: the MongoDB adapter sends main's catalogue and
 * engagement commands, byte for byte, key order included. The golden is not
 * written here: each case replays the arguments of a #6402 Part 5 route
 * recording, made on main's code before the move, and compares the command
 * text the adapter's calls become with the `commands` that recording holds
 * (the real-MongoDB replay of every step runs with `npm run test:mongo`).
 *
 * It also pins what no recording sees: each aggregate is the model's own,
 * built at once and sent only when awaited; one that cannot be built throws at
 * once; no read sends an option (a store-neutral contract cannot see one);
 * and the favourites read, the one that maps its rows, sends once.
 */
const RECORDED = path.join(
  __dirname,
  '../../test-support/recorded/admin-dashboard',
);

/** 12:00 on 15/11/2026 in Bangkok: the recordings' frozen clock. */
const NOW = new Date('2026-11-15T05:00:00.000Z');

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
  };
}

function textAdapter(sent: string[]) {
  return new MongoDashboardEngagementAdapter(
    textModel('quests', sent) as never,
    textModel('deeplinks', sent) as never,
    textModel('offers', sent) as never,
    textModel('favoriteoffers', sent) as never,
    textModel('points', sent) as never,
  );
}

const COLLECTIONS = [
  'quests',
  'deeplinks',
  'offers',
  'favoriteoffers',
  'points',
] as const;

/** The catalogue and engagement commands a recording holds, sorted. */
function recordedEngagementCommands(file: string): string[] {
  const recording = JSON.parse(
    readFileSync(path.join(RECORDED, file), 'utf8'),
  ) as { effects: { commands: string[] } };
  return recording.effects.commands
    .filter((text) =>
      COLLECTIONS.some((name) => text.startsWith(`aggregate ${name} `)),
    )
    .sort();
}

describe('MongoDashboardEngagementAdapter sends main recorded commands (#6402 Part 11b)', () => {
  it.each([
    [
      '003-insights-30d-on-an-empty-database-is-all-zero-with-no-alerts.json',
      '30d',
    ],
    ['017-insights-default-is-30-days-with-a-period-before.json', '30d'],
    ['018-insights-7d.json', '7d'],
    ['019-insights-90d.json', '90d'],
    ['020-insights-all-has-no-period-before.json', 'all'],
    [
      '021-insights-custom-range-cuts-bangkok-days-and-reads-the-days-before.json',
      'custom:2026-10-01:2026-10-10',
    ],
    [
      '038-insights-for-a-thailand-admin-reads-thailand-and-legacy-rows.json',
      '30d',
    ],
    ['041-insights-for-a-vietnam-admin-reads-only-vietnam.json', '30d'],
  ])('the catalogue and engagement reads of %s', async (file, rawRange) => {
    const sent: string[] = [];
    const port = textAdapter(sent);
    const window = dashboardRange(rawRange, NOW);
    await Promise.all([
      port.questCounts(NOW, window.current),
      port.clickInsights(window.current),
      port.catalogueHealth(),
      port.topFavourites(window.current),
      port.rewardInsights(window.current),
    ]);
    const recorded = recordedEngagementCommands(file);
    expect(recorded).toHaveLength(5);
    expect(sent.sort()).toEqual(recorded);
  });
});

describe('MongoDashboardEngagementAdapter call shapes (#6402 Part 11b)', () => {
  const WINDOW = dashboardRange('30d', NOW).current;
  type ModelName = 'quest' | 'deeplink' | 'offer' | 'favoriteOffer' | 'point';

  /** Every read the service holds in its list, with the model it aggregates on. */
  const READS: Array<
    [string, (port: DashboardEngagementPort) => unknown, ModelName]
  > = [
    ['questCounts', (port) => port.questCounts(NOW, WINDOW), 'quest'],
    ['clickInsights', (port) => port.clickInsights(WINDOW), 'deeplink'],
    ['catalogueHealth', (port) => port.catalogueHealth(), 'offer'],
    ['topFavourites', (port) => port.topFavourites(WINDOW), 'favoriteOffer'],
    ['rewardInsights', (port) => port.rewardInsights(WINDOW), 'point'],
  ];

  function modelsAnswering(make: () => unknown) {
    const models = {
      quest: { aggregate: jest.fn(make) },
      deeplink: { aggregate: jest.fn(make) },
      offer: { aggregate: jest.fn(make) },
      favoriteOffer: { aggregate: jest.fn(make) },
      point: { aggregate: jest.fn(make) },
    };
    const adapter = new MongoDashboardEngagementAdapter(
      models.quest as never,
      models.deeplink as never,
      models.offer as never,
      models.favoriteOffer as never,
      models.point as never,
    );
    return { models, adapter };
  }

  it.each(READS.filter(([name]) => name !== 'topFavourites'))(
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

  it('topFavourites builds its aggregate at once, sends it only when awaited, and once however often', async () => {
    const stored = new Types.ObjectId('d11b30000000000000000001');
    const sent: string[] = [];
    const query = {
      then: jest.fn((onFulfilled: (rows: Row[]) => unknown) => {
        sent.push('sent');
        return Promise.resolve([
          { offerId: stored, favorites: 2, offerName: 'Display 1' },
        ]).then(onFulfilled);
      }),
      exec: jest.fn(),
    };
    const { adapter, models } = modelsAnswering(() => query);
    const answer = adapter.topFavourites(WINDOW);
    expect(models.favoriteOffer.aggregate).toHaveBeenCalledTimes(1);
    // Not sent while the list is still being built, nor a turn later.
    await new Promise((settled) => setImmediate(settled));
    expect(sent).toEqual([]);
    // Sent when awaited, as `Promise.all` awaits it, and mapped then.
    const [rows] = await Promise.all([answer]);
    expect(rows).toEqual([
      {
        offerId: 'd11b30000000000000000001',
        favorites: 2,
        offerName: 'Display 1',
      },
    ]);
    await expect(answer).resolves.toBe(rows);
    expect(sent).toEqual(['sent']);
    expect(query.exec).not.toHaveBeenCalled();
  });

  it('topFavourites answers every other stored offer id as it is', async () => {
    const { adapter } = modelsAnswering(() =>
      Promise.resolve([
        { offerId: null, favorites: 3, offerName: 'Unknown offer' },
        { offerId: 'as text', favorites: 2, offerName: 'Unknown offer' },
        { offerId: 7, favorites: 1, offerName: 'Unknown offer' },
      ]),
    );
    await expect(adapter.topFavourites(WINDOW)).resolves.toEqual([
      { offerId: null, favorites: 3, offerName: 'Unknown offer' },
      { offerId: 'as text', favorites: 2, offerName: 'Unknown offer' },
      { offerId: 7, favorites: 1, offerName: 'Unknown offer' },
    ]);
  });

  it('topFavourites rejects as its read does', async () => {
    const down = new Error('store down');
    const { adapter } = modelsAnswering(() => Promise.reject(down));
    await expect(adapter.topFavourites(WINDOW)).rejects.toBe(down);
  });

  it.each(READS)(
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

  it('sends each read with no option, as main sent it', async () => {
    const { adapter, models } = modelsAnswering(() => Promise.resolve([]));
    for (const [, read] of READS) await read(adapter);
    for (const model of Object.values(models)) {
      expect(model.aggregate.mock.calls.map((args) => args.length)).toEqual([
        1,
      ]);
    }
  });
});
