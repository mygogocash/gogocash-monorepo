import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { AdminCountrySet } from '../scope/admin-geo-scope';
import { MongoDashboardMembersAdapter } from './dashboard-members.mongo.adapter';
import type { DashboardMembersPort } from './dashboard-members.port';
import { dashboardRange } from './dashboard-range';
import { growthTruthWindows } from './growth-truth';

/**
 * #6402 Part 10, in CI: the MongoDB adapter sends main's member and growth
 * commands, byte for byte, key order included. The golden is not written
 * here: each case replays the arguments of a #6402 Part 5 route recording,
 * made on main's code before the move, and compares the command text the
 * adapter's call becomes with the `commands` that recording holds (the
 * real-MongoDB replay of every step runs with `npm run test:mongo`).
 *
 * It also pins what no recording sees: each read is the model's own query,
 * returned unsent, and a read that cannot be built throws at once.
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
    countDocuments: (...args: unknown[]) => {
      const body = {
        aggregate: collection,
        pipeline: [
          { $match: args[0] ?? {} },
          { $group: { _id: 1, n: { $sum: 1 } } },
        ],
        cursor: {},
      };
      sent.push(`aggregate ${collection} ${JSON.stringify(typed(body))}`);
      return Promise.resolve(0);
    },
    distinct: (key: string, query: Row) => {
      const body = { distinct: collection, key, query };
      sent.push(`distinct ${collection} ${JSON.stringify(typed(body))}`);
      return Promise.resolve([]);
    },
    aggregate: (pipeline: Row[]) => {
      const body = { aggregate: collection, pipeline, cursor: {} };
      sent.push(`aggregate ${collection} ${JSON.stringify(typed(body))}`);
      return Promise.resolve([]);
    },
  };
}

function textAdapter(sent: string[]) {
  return new MongoDashboardMembersAdapter(
    textModel('users', sent) as never,
    textModel('usermycashbacks', sent) as never,
    textModel('deeplinks', sent) as never,
    textModel('conversions', sent) as never,
    textModel('points', sent) as never,
    textModel('withdraws', sent) as never,
  );
}

/** The member and growth commands a recording holds, sorted. */
function recordedMemberCommands(file: string): string[] {
  const recording = JSON.parse(
    readFileSync(path.join(RECORDED, file), 'utf8'),
  ) as { effects: { commands: string[] } };
  return recording.effects.commands
    .filter(
      (text) =>
        text.startsWith('aggregate users ') ||
        text.startsWith('aggregate usermycashbacks ') ||
        text.startsWith('distinct '),
    )
    .sort();
}

/** The insights reads of one request, in the service's own order. */
async function insightsReads(
  port: DashboardMembersPort,
  rawRange: string,
  countrySet: AdminCountrySet,
) {
  const window = dashboardRange(rawRange, NOW);
  await Promise.all([
    port.countMembersForInsights(countrySet),
    port.countMyCashbackAccountsForInsights(),
    window.prior
      ? port.countMembersJoinedBy(window.prior.to, countrySet)
      : null,
    window.prior ? port.countMyCashbackAccountsJoinedBy(window.prior.to) : null,
    port.countMembersJoinedIn(window.current, countrySet),
    port.countMyCashbackAccountsJoinedIn(window.current),
    port.countMembersWithNoJoinDate(countrySet),
    port.countMembersJoinedAfter(NOW, countrySet),
    port.memberMix(window.current, countrySet),
    window.prior
      ? port.countMembersJoinedInPeriodBefore(window.prior, countrySet)
      : null,
  ]);
  await port.growthActivity(growthTruthWindows(NOW));
}

describe('MongoDashboardMembersAdapter sends main recorded commands (#6402 Part 10)', () => {
  it.each([
    ['006-stats-for-head-office-counts-every-member.json', 'all'],
    [
      '007-stats-for-a-thailand-admin-counts-thailand-and-legacy-members.json',
      ['TH'],
    ],
    ['008-stats-for-a-vietnam-admin-counts-only-vietnam-members.json', ['VN']],
  ] as Array<[string, AdminCountrySet]>)(
    'the stats counts of %s',
    async (file, countrySet) => {
      const sent: string[] = [];
      const port = textAdapter(sent);
      await Promise.all([
        port.countMembers(countrySet),
        port.countMyCashbackAccounts(),
      ]);
      expect(sent.sort()).toEqual(recordedMemberCommands(file));
    },
  );

  it.each([
    ['017-insights-default-is-30-days-with-a-period-before.json', '30d', 'all'],
    ['018-insights-7d.json', '7d', 'all'],
    ['020-insights-all-has-no-period-before.json', 'all', 'all'],
    [
      '038-insights-for-a-thailand-admin-reads-thailand-and-legacy-rows.json',
      '30d',
      ['TH'],
    ],
  ] as Array<[string, string, AdminCountrySet]>)(
    'the insights member and growth reads of %s',
    async (file, rawRange, countrySet) => {
      const sent: string[] = [];
      await insightsReads(textAdapter(sent), rawRange, countrySet);
      const recorded = recordedMemberCommands(file);
      expect(recorded.length).toBeGreaterThan(10);
      expect(sent.sort()).toEqual(recorded);
    },
  );
});

describe('MongoDashboardMembersAdapter call shapes (#6402 Part 10)', () => {
  const WINDOW = {
    from: new Date('2026-11-10T05:00:00.000Z'),
    to: new Date('2026-11-20T05:00:00.000Z'),
  };

  /** Every read but the growth block's, which is one read of its own. */
  const LIST_READS: Array<[string, (port: DashboardMembersPort) => unknown]> = [
    ['countMembers', (port) => port.countMembers(['TH'])],
    ['countMyCashbackAccounts', (port) => port.countMyCashbackAccounts()],
    ['countMembersForInsights', (port) => port.countMembersForInsights('all')],
    [
      'countMyCashbackAccountsForInsights',
      (port) => port.countMyCashbackAccountsForInsights(),
    ],
    [
      'countMembersJoinedBy',
      (port) => port.countMembersJoinedBy(WINDOW.to, 'all'),
    ],
    [
      'countMyCashbackAccountsJoinedBy',
      (port) => port.countMyCashbackAccountsJoinedBy(WINDOW.to),
    ],
    [
      'countMembersJoinedIn',
      (port) => port.countMembersJoinedIn(WINDOW, 'all'),
    ],
    [
      'countMyCashbackAccountsJoinedIn',
      (port) => port.countMyCashbackAccountsJoinedIn(WINDOW),
    ],
    [
      'countMembersWithNoJoinDate',
      (port) => port.countMembersWithNoJoinDate('all'),
    ],
    [
      'countMembersJoinedAfter',
      (port) => port.countMembersJoinedAfter(WINDOW.to, 'all'),
    ],
    ['memberMix', (port) => port.memberMix(WINDOW, ['TH'])],
    [
      'countMembersJoinedInPeriodBefore',
      (port) => port.countMembersJoinedInPeriodBefore(WINDOW, 'all'),
    ],
  ];

  function modelsAnswering(make: () => unknown) {
    const model = {
      countDocuments: jest.fn(make),
      distinct: jest.fn(make),
      aggregate: jest.fn(make),
    };
    const adapter = new MongoDashboardMembersAdapter(
      model as never,
      model as never,
      model as never,
      model as never,
      model as never,
      model as never,
    );
    return { model, adapter };
  }

  it.each(LIST_READS)(
    '%s returns the model query unsent, as the service list held it',
    (_name, read) => {
      const query = { then: jest.fn(), exec: jest.fn() };
      const { adapter } = modelsAnswering(() => query);
      expect(read(adapter)).toBe(query);
      expect(query.then).not.toHaveBeenCalled();
      expect(query.exec).not.toHaveBeenCalled();
    },
  );

  it.each(LIST_READS)(
    '%s throws at once when its query cannot be built',
    (_name, read) => {
      const cannotBuild = new Error('cannot build the query');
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

  it('growthActivity rejects, and never throws at once, when a query cannot be built', async () => {
    const cannotBuild = new Error('cannot build the query');
    const { adapter } = modelsAnswering(() => {
      throw cannotBuild;
    });
    let pending: Promise<unknown> | undefined;
    expect(() => {
      pending = adapter.growthActivity({
        trailing30d: WINDOW,
        last7d: WINDOW,
        d30Cohort: WINDOW,
      });
    }).not.toThrow();
    await expect(pending).rejects.toBe(cannotBuild);
  });

  it('counts every MyCashback account with no filter for the stats, and an empty one for the insights', async () => {
    const { model, adapter } = modelsAnswering(() => Promise.resolve(0));
    await adapter.countMyCashbackAccounts();
    await adapter.countMyCashbackAccountsForInsights();
    expect(model.countDocuments.mock.calls).toEqual([[], [{}]]);
  });

  it('sends no option with any read', async () => {
    const { model, adapter } = modelsAnswering(() => Promise.resolve([]));
    for (const [, read] of LIST_READS) await read(adapter);
    await adapter.growthActivity({
      trailing30d: WINDOW,
      last7d: WINDOW,
      d30Cohort: WINDOW,
    });
    expect(
      model.countDocuments.mock.calls.every((args) => args.length <= 1),
    ).toBe(true);
    expect(
      model.distinct.mock.calls.map((args: unknown[]) => args.length),
    ).toEqual(Array(model.distinct.mock.calls.length).fill(2));
    expect(
      model.aggregate.mock.calls.map((args: unknown[]) => args.length),
    ).toEqual([1]);
  });
});
