import type { ReadOnlyAuditDb } from '../../scripts/read-only-audit-cli';
import {
  formatNegativeMaxCapReport,
  runNegativeMaxCapAudit,
} from '../../scripts/audit-negative-max-cap';

type Row = Record<string, unknown>;
type Condition = Record<string, unknown>;

/** Only the operators the audit is allowed to send; anything else throws. */
function fieldMatches(value: unknown, condition: Condition): boolean {
  return Object.entries(condition).every(([op, operand]) => {
    if (op === '$type' && operand === 'number') {
      return typeof value === 'number';
    }
    if (op === '$lt') {
      return typeof value === 'number' && value < (operand as number);
    }
    if (op === '$lte') {
      return typeof value === 'number' && value <= (operand as number);
    }
    throw new Error(`fieldMatches: unsupported operator ${op}`);
  });
}

function rowMatches(row: Row, filter: Condition): boolean {
  return Object.entries(filter).every(([key, expected]) =>
    key === '$or'
      ? (expected as Condition[]).some((clause) => rowMatches(row, clause))
      : fieldMatches(row[key], expected as Condition),
  );
}

type Call = {
  name: string;
  op: 'find' | 'countDocuments';
  filter: Condition;
  projection?: Record<string, 1 | 0>;
};

function fakeDb(offers: Row[], stamped: number) {
  const calls: Call[] = [];
  const db: ReadOnlyAuditDb = {
    collection: (name) => ({
      find: (filter, projection) => {
        calls.push({ name, op: 'find', filter, projection });
        // Returns whole rows, names included, so a leak in the audit would show.
        const matched = offers.filter((row) => rowMatches(row, filter));
        return {
          toArray: () => Promise.resolve(matched),
          [Symbol.asyncIterator]: async function* () {
            yield* matched;
          },
        };
      },
      countDocuments: (filter) => {
        calls.push({ name, op: 'countDocuments', filter });
        return Promise.resolve(name === 'conversions' ? stamped : 0);
      },
    }),
  };
  return { db, calls };
}

const ROWS: Row[] = [
  {
    _id: 'a1',
    source: 'involve',
    offer_id: 1,
    max_cap: -5,
    offer_name: 'Secret Shop',
  },
  {
    _id: 'a2',
    source: 'impact',
    offer_id: 2,
    max_cap: 50,
    upsize_max_cap: -10,
  },
  { _id: 'a3', offer_id: 3, max_cap: -1, upsize_max_cap: -2 },
  { _id: 'a4', source: 'involve', offer_id: 4, max_cap: 0 },
  { _id: 'a5', source: 'involve', offer_id: 5, max_cap: null },
  { _id: 'a6', source: 'involve', offer_id: 6, upsize_max_cap: 0 },
  { _id: 'a7', source: 'involve', offer_id: 7, max_cap: '-3' },
  { _id: 'a8', source: 'involve', offer_id: 8, max_cap: 0, upsize_max_cap: -4 },
];

describe('runNegativeMaxCapAudit (#2837)', () => {
  it('lists the offers below 0 by id and counts the stamped purchases', async () => {
    const { db } = fakeDb(ROWS, 3);

    const summary = await runNegativeMaxCapAudit(db);

    expect(summary.negative_max_cap).toEqual([
      { id: 'a1', offer: 'involve:1' },
      { id: 'a3', offer: 'involve:3' },
    ]);
    expect(summary.negative_upsize_max_cap).toEqual([
      { id: 'a2', offer: 'impact:2' },
      { id: 'a3', offer: 'involve:3' },
      { id: 'a8', offer: 'involve:8' },
    ]);
    expect(summary.stamped_negative_purchases).toBe(3);
  });

  it('makes one offers find and one conversions count, and reads nothing else', async () => {
    const { db, calls } = fakeDb(ROWS, 3);

    await runNegativeMaxCapAudit(db);

    expect(calls).toEqual([
      {
        name: 'offers',
        op: 'find',
        filter: {
          $or: [
            { max_cap: { $type: 'number', $lt: 0 } },
            { upsize_max_cap: { $type: 'number', $lt: 0 } },
          ],
        },
        projection: {
          _id: 1,
          source: 1,
          offer_id: 1,
          max_cap: 1,
          upsize_max_cap: 1,
        },
      },
      {
        name: 'conversions',
        op: 'countDocuments',
        filter: { terms_max_cap: { $type: 'number', $lt: 0 } },
      },
    ]);
  });

  it('prints counts and ids, says it wrote nothing, and never prints a name', async () => {
    const { db } = fakeDb(ROWS, 3);

    const report = formatNegativeMaxCapReport(await runNegativeMaxCapAudit(db));

    expect(report).toContain('max_cap below 0: 2');
    expect(report).toContain('involve:1 (a1)');
    expect(report).toContain('involve:3 (a3)');
    expect(report).toContain('upsize_max_cap below 0: 3');
    expect(report).toContain('impact:2 (a2)');
    expect(report).toContain('involve:8 (a8)');
    expect(report).toContain(
      'purchases stamped with a Max cap below 0 (terms_max_cap): 3',
    );
    expect(report).toContain('This script is read-only and wrote nothing.');
    expect(report).not.toContain('Secret Shop');
  });

  it('prints zero counts for an empty run', async () => {
    const { db } = fakeDb([], 0);

    const report = formatNegativeMaxCapReport(await runNegativeMaxCapAudit(db));

    expect(report).toContain('max_cap below 0: 0');
    expect(report).toContain('upsize_max_cap below 0: 0');
    expect(report).toContain(
      'purchases stamped with a Max cap below 0 (terms_max_cap): 0',
    );
  });
});
