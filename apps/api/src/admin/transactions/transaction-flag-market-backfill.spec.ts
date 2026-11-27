import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { Types } from 'mongoose';

import { fakeTransactionsStore } from './testing/fake-transactions-store';
import {
  TRANSACTION_FLAG_MARKET_BACKFILL_FILTER,
  parseTransactionFlagMarketBackfillOptions,
  runTransactionFlagMarketBackfill,
  type TransactionFlagMarketBackfillDeps,
} from './transaction-flag-market-backfill';
import { MongoTransactionsAdapter } from './transactions.mongo.adapter';

/**
 * #5305: `transaction.flag` events written before the flag route stamped
 * `metadata.market` are invisible to a country admin in Platform activity.
 * The backfill gives each one its row's market, dry run first. The founder
 * runs it; nothing here touches a real database.
 *
 * #6405 Part 2: the backfill reads and writes through `TransactionsPort`,
 * here the real `MongoTransactionsAdapter` over the in-memory models of
 * `testing/fake-transactions-store.ts`, which answer as MongoDB does and keep
 * every call. The port's own behaviour, on both stores, is in
 * `transactions.port.contract.ts`.
 */

type Doc = Record<string, unknown>;

const oid = (tail: string) =>
  new Types.ObjectId(`665f0c0ffee0000000000${tail}`);

function event(tail: string, fields: Doc): Doc {
  return {
    _id: oid(tail),
    occurred_at: new Date('2026-10-01T00:00:00.000Z'),
    actor_type: 'admin',
    actor_id: 'admin-1',
    action: 'transaction.flag',
    summary: 'Flagged conversion with an admin note',
    metadata: { flagged: true, admin_flag_reason: 'note' },
    ...fields,
  };
}

const ROWS = {
  conversions: [
    { _id: oid('c01'), market: 'TH' },
    { _id: oid('c02'), market: 'VN' },
    // Stored before markets were written.
    { _id: oid('c03') },
  ] as Doc[],
  withdrawals: [{ _id: oid('d01'), market: 'TH' }] as Doc[],
};

function eventsFixture(): Doc[] {
  return [
    event('e01', { entity_type: 'conversion', entity_id: String(oid('c01')) }),
    event('e02', { entity_type: 'conversion', entity_id: String(oid('c02')) }),
    // The same row again: read once.
    event('e03', { entity_type: 'conversion', entity_id: String(oid('c01')) }),
    event('e04', { entity_type: 'withdrawal', entity_id: String(oid('d01')) }),
    // A row with no market: left for head office, as a new event would be.
    event('e05', { entity_type: 'conversion', entity_id: String(oid('c03')) }),
    // A row that is gone, and an id that is not one.
    event('e06', { entity_type: 'conversion', entity_id: String(oid('c99')) }),
    event('e07', { entity_type: 'withdrawal', entity_id: 'not-an-id' }),
    // Already stamped: not selected.
    event('e08', {
      entity_type: 'conversion',
      entity_id: String(oid('c02')),
      metadata: { flagged: false, market: 'VN' },
    }),
    // Another action: not selected.
    event('e09', {
      action: 'conversion.quarantine_release',
      entity_type: 'conversion',
      entity_id: String(oid('c01')),
    }),
  ];
}

function harness() {
  const store = fakeTransactionsStore();
  store.insert({
    conversions: ROWS.conversions,
    withdrawals: ROWS.withdrawals,
    events: eventsFixture(),
  });
  const port = new MongoTransactionsAdapter(
    store.conversionModel as never,
    store.withdrawModel as never,
    store.myCashbackModel as never,
    store.activityModel as never,
  );
  const deps: TransactionFlagMarketBackfillDeps = { port };
  /** The guarded stamps sent, each as its filter and update. */
  const writes = () =>
    store.calls
      .filter((call) => call.method === 'updateOne')
      .map((call) => ({ filter: call.args[0], update: call.args[1] }));
  /** The row reads sent, each as its kind and id. */
  const reads = () =>
    store.calls
      .filter((call) => call.method === 'findById')
      .map(
        (call) =>
          `${call.model === 'Withdraw' ? 'withdrawal' : 'conversion'}:${String(call.args[0])}`,
      );
  const events = () => store.stored('events');
  return { store, port, deps, writes, reads, events };
}

describe('transaction.flag market backfill (#5305)', () => {
  it('is a dry run unless --apply is passed, and --dry-run wins over --apply', () => {
    expect(parseTransactionFlagMarketBackfillOptions([])).toEqual({
      apply: false,
    });
    expect(parseTransactionFlagMarketBackfillOptions(['--apply'])).toEqual({
      apply: true,
    });
    expect(
      parseTransactionFlagMarketBackfillOptions(['--apply', '--dry-run']),
    ).toEqual({ apply: false });
  });

  it('selects only transaction.flag events on a transaction that name no market', () => {
    expect(TRANSACTION_FLAG_MARKET_BACKFILL_FILTER).toEqual({
      action: 'transaction.flag',
      entity_type: { $in: ['conversion', 'withdrawal'] },
      'metadata.market': { $exists: false },
    });
  });

  it('dry run: counts what it would stamp and writes nothing', async () => {
    const { deps, writes, events } = harness();
    const before = events();
    const report = await runTransactionFlagMarketBackfill(deps, {
      apply: false,
    });
    expect(report).toEqual({
      mode: 'dry_run',
      scanned: 7,
      stamped: 4,
      no_market: 1,
      row_missing: 2,
      skipped_changed: 0,
      errors: 0,
    });
    expect(writes()).toEqual([]);
    expect(events()).toEqual(before);
  });

  it("apply: stamps each event with its row's market, guarded on it still being absent", async () => {
    const { deps, events, writes } = harness();
    const report = await runTransactionFlagMarketBackfill(deps, {
      apply: true,
    });
    expect(report).toEqual({
      mode: 'apply',
      scanned: 7,
      stamped: 4,
      no_market: 1,
      row_missing: 2,
      skipped_changed: 0,
      errors: 0,
    });
    expect(writes()).toEqual([
      {
        filter: { _id: oid('e01'), 'metadata.market': { $exists: false } },
        update: { $set: { 'metadata.market': 'TH' } },
      },
      {
        filter: { _id: oid('e02'), 'metadata.market': { $exists: false } },
        update: { $set: { 'metadata.market': 'VN' } },
      },
      {
        filter: { _id: oid('e03'), 'metadata.market': { $exists: false } },
        update: { $set: { 'metadata.market': 'TH' } },
      },
      {
        filter: { _id: oid('e04'), 'metadata.market': { $exists: false } },
        update: { $set: { 'metadata.market': 'TH' } },
      },
    ]);
    const byId = (tail: string) =>
      events().find((each) => String(each._id) === String(oid(tail)));
    // The rest of the event is untouched.
    expect(byId('e01')?.metadata).toEqual({
      flagged: true,
      admin_flag_reason: 'note',
      market: 'TH',
    });
    expect(byId('e05')?.metadata).toEqual({
      flagged: true,
      admin_flag_reason: 'note',
    });
  });

  it('reads each row once, however many events name it', async () => {
    const { deps, reads } = harness();
    await runTransactionFlagMarketBackfill(deps, { apply: false });
    expect(
      reads().filter((read) => read === `conversion:${String(oid('c01'))}`),
    ).toHaveLength(1);
    // The withdrawal is read from the withdrawals, never the conversions.
    expect(reads()).toContain(`withdrawal:${String(oid('d01'))}`);
  });

  it('a second run finds nothing to do', async () => {
    const { deps, store, writes } = harness();
    await runTransactionFlagMarketBackfill(deps, { apply: true });
    store.calls.splice(0);
    const report = await runTransactionFlagMarketBackfill(deps, {
      apply: true,
    });
    expect(report.stamped).toBe(0);
    expect(writes()).toEqual([]);
  });

  it('counts an event stamped between the read and the write, and does not overwrite it', async () => {
    const { port, store, events } = harness();
    let raced = false;
    const report = await runTransactionFlagMarketBackfill(
      {
        port: {
          findRowMarket: (kind, id) => port.findRowMarket(kind, id),
          flagEventsWithoutMarket: () => port.flagEventsWithoutMarket(),
          stampFlagEventMarket: (eventId, market) => {
            if (!raced) {
              raced = true;
              // Another writer stamps the first event after it was read.
              store.set('events', eventId, { 'metadata.market': 'LA' });
            }
            return port.stampFlagEventMarket(eventId, market);
          },
        },
      },
      { apply: true },
    );
    expect(report.skipped_changed).toBe(1);
    expect(report.stamped).toBe(3);
    const first = events().find(
      (each) => String(each._id) === String(oid('e01')),
    );
    expect(first?.metadata).toMatchObject({ market: 'LA' });
  });

  it('counts a write that fails, and goes on', async () => {
    const { deps, store } = harness();
    store.failNext('AdminActivityEvent', 'updateOne');
    const report = await runTransactionFlagMarketBackfill(deps, {
      apply: true,
    });
    expect(report.errors).toBe(1);
    expect(report.stamped).toBe(3);
  });

  it('is exposed as a dry-run-default CLI that needs --confirm-target to write', () => {
    const packageJson = JSON.parse(
      readFileSync(resolve(__dirname, '../../../package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    const command = packageJson.scripts['backfill:transaction-flag-market'];
    expect(command).toContain('scripts/backfill-transaction-flag-market.ts');
    expect(command).not.toContain('--apply');
    const script = resolve(
      __dirname,
      '../../../scripts/backfill-transaction-flag-market.ts',
    );
    expect(existsSync(script)).toBe(true);
    const source = readFileSync(script, 'utf8');
    expect(source).toContain('parseTransactionFlagMarketBackfillOptions');
    expect(source).toContain("argument('confirm-target')");
  });

  it('counts a row read that fails as an error, and goes on', async () => {
    const { deps, store } = harness();
    store.failNext('Conversion', 'findById');
    const report = await runTransactionFlagMarketBackfill(deps, {
      apply: false,
    });
    expect(report.errors).toBe(1);
    // The failed read is not kept: the next event on that row (e03) reads
    // it again and is counted, beside e02 and e04.
    expect(report.stamped).toBe(3);
  });

  it('rejects when the event stream fails, and writes nothing', async () => {
    const { deps, store, writes } = harness();
    store.failNext('AdminActivityEvent', 'find');
    await expect(
      runTransactionFlagMarketBackfill(deps, { apply: true }),
    ).rejects.toThrow('the transactions store is down');
    expect(writes()).toEqual([]);
  });
});
