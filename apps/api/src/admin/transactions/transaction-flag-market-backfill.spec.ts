import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import {
  TRANSACTION_FLAG_MARKET_BACKFILL_FILTER,
  parseTransactionFlagMarketBackfillOptions,
  runTransactionFlagMarketBackfill,
} from './transaction-flag-market-backfill';

/**
 * #5305: `transaction.flag` events written before the flag route stamped
 * `metadata.market` are invisible to a country admin in Platform activity.
 * The backfill gives each one its row's market, dry run first. The founder
 * runs it; nothing here touches a real database.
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

function harness(events: Doc[] = eventsFixture()) {
  const writes: { filter: Doc; update: Doc }[] = [];
  const reads: string[] = [];
  const activityModel = {
    find: jest.fn((filter: Doc, projection: Doc) => ({
      lean: () => ({
        cursor: () =>
          (async function* () {
            for (const each of events) {
              if (!mongoFilterMatches(each, filter)) continue;
              const kept: Doc = { _id: each._id };
              for (const key of Object.keys(projection)) kept[key] = each[key];
              yield kept;
            }
          })(),
      }),
    })),
    updateOne: jest.fn(async (filter: Doc, update: Doc) => {
      writes.push({ filter, update });
      const row = events.find((each) => mongoFilterMatches(each, filter));
      if (!row) return { modifiedCount: 0 };
      const set = (update.$set ?? {}) as Doc;
      row.metadata = {
        ...(row.metadata as Doc),
        market: set['metadata.market'],
      };
      return { modifiedCount: 1 };
    }),
  };
  const rowModel = (rows: Doc[], kind: string) => ({
    findById: jest.fn((rowId: unknown, _projection: Doc) => ({
      lean: () => ({
        exec: async () => {
          reads.push(`${kind}:${String(rowId)}`);
          const row = rows.find((each) => String(each._id) === String(rowId));
          return row ? { ...row } : null;
        },
      }),
    })),
  });
  const deps = {
    activityModel,
    conversionModel: rowModel(ROWS.conversions, 'conversion'),
    withdrawModel: rowModel(ROWS.withdrawals, 'withdrawal'),
  };
  return { deps, events, writes, reads };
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
    const { deps, writes } = harness();
    const report = await runTransactionFlagMarketBackfill(deps as never, {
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
    expect(writes).toEqual([]);
    expect(deps.activityModel.updateOne).not.toHaveBeenCalled();
  });

  it("apply: stamps each event with its row's market, guarded on it still being absent", async () => {
    const { deps, events, writes } = harness();
    const report = await runTransactionFlagMarketBackfill(deps as never, {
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
    expect(writes).toEqual([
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
      events.find((each) => String(each._id) === String(oid(tail)));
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
    await runTransactionFlagMarketBackfill(deps as never, { apply: false });
    expect(
      reads.filter((read) => read === `conversion:${String(oid('c01'))}`),
    ).toHaveLength(1);
  });

  it('a second run finds nothing to do', async () => {
    const { deps, events } = harness();
    await runTransactionFlagMarketBackfill(deps as never, { apply: true });
    const again = harness(events);
    const report = await runTransactionFlagMarketBackfill(again.deps as never, {
      apply: true,
    });
    expect(report.stamped).toBe(0);
    expect(again.writes).toEqual([]);
  });

  it('counts an event stamped between the read and the write, and does not overwrite it', async () => {
    const { deps } = harness();
    deps.activityModel.updateOne.mockResolvedValueOnce({ modifiedCount: 0 });
    const report = await runTransactionFlagMarketBackfill(deps as never, {
      apply: true,
    });
    expect(report.skipped_changed).toBe(1);
    expect(report.stamped).toBe(3);
  });

  it('counts a write that fails, and goes on', async () => {
    const { deps } = harness();
    deps.activityModel.updateOne.mockRejectedValueOnce(new Error('mongo down'));
    const report = await runTransactionFlagMarketBackfill(deps as never, {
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
    const { deps } = harness();
    deps.conversionModel.findById.mockImplementationOnce(() => ({
      lean: () => ({
        exec: async () => {
          throw new Error('mongo down');
        },
      }),
    }));
    const report = await runTransactionFlagMarketBackfill(deps as never, {
      apply: false,
    });
    expect(report.errors).toBe(1);
  });
});
