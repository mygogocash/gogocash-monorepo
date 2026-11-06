import { classifyMemberRates } from 'src/offer/member-rate-rule';

import {
  CPA_FIXED_BACKFILL_FILTER,
  assertCpaFixedApplyTarget,
  cpaFixedUpdate,
  parseCpaFixedBackfillArgs,
  planCpaFixedRow,
  runCpaFixedBackfill,
  runCpaFixedBackfillCli,
  type CpaFixedBackfillOffers,
  type CpaFixedRow,
} from '../../scripts/backfill-accesstrade-cpa-fixed-amounts';

/**
 * #5541. The one-off backfill gives stored AccessTrade rows the mapper's new
 * CPA_FIXED value: a THB amount on a THB campaign, everything else as it is.
 * Every test runs on an in-memory store; nothing here connects to a database.
 */
type StoredRow = CpaFixedRow & { source?: string };

const ROWS: StoredRow[] = [
  {
    _id: 'a1',
    source: 'accesstrade',
    offer_id: 2201,
    currency: 'THB',
    commissions: [{ CPA_SALES: '5%' }, { CPA_FIXED: '50' }, { CPC: '100' }],
    product_type: [
      { name: 'Plan A', pay_in: 'cash', amount: 40, currency: 'THB' },
    ],
  },
  {
    _id: 'a2',
    source: 'accesstrade',
    offer_id: 2202,
    currency: 'thb',
    commissions: [{ CPA_FIXED: '120.25' }, { CPA_FIXED: 80 }],
  },
  {
    _id: 'a3',
    source: 'accesstrade',
    offer_id: 2203,
    currency: 'USD',
    commissions: [{ CPA_FIXED: '5' }],
    product_type: [
      { name: 'Plan U', pay_in: 'cash', amount: 3, currency: 'USD' },
    ],
  },
  {
    _id: 'a4',
    source: 'accesstrade',
    offer_id: 2204,
    commissions: [{ CPA_FIXED: '50' }],
  },
  {
    _id: 'a5',
    source: 'accesstrade',
    offer_id: 2205,
    currency: 'THB',
    commissions: [{ CPA_FIXED: 'THB 75.00' }],
  },
  {
    _id: 'a6',
    source: 'accesstrade',
    offer_id: 2206,
    currency: 'THB',
    commissions: [{ CPA_FIXED: '50 THB' }],
  },
  {
    _id: 'b1',
    source: 'accesstrade',
    offer_id: 3301,
    currency: 'THB',
    commissions: [{ CPC: '100' }],
  },
  {
    _id: 'c1',
    source: 'involve',
    offer_id: 2201,
    currency: 'THB',
    commissions: [{ CPA_FIXED: '50' }],
  },
];

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** The two filter keys the backfill reads with; anything else fails loudly. */
function matchesSelect(row: StoredRow, filter: Record<string, unknown>) {
  for (const [key, condition] of Object.entries(filter)) {
    if (key === 'source') {
      if (row.source !== condition) return false;
    } else if (key === 'commissions.CPA_FIXED') {
      expect(condition).toEqual({ $exists: true });
      const has =
        Array.isArray(row.commissions) &&
        row.commissions.some(
          (entry) =>
            Boolean(entry) &&
            typeof entry === 'object' &&
            Object.prototype.hasOwnProperty.call(entry, 'CPA_FIXED'),
        );
      if (!has) return false;
    } else {
      throw new Error(`fake store: unexpected filter key ${key}`);
    }
  }
  return true;
}

/** Equality on every guard field, as Mongo matches an exact value. */
function matchesGuard(row: StoredRow, filter: Record<string, unknown>) {
  return Object.entries(filter).every(([key, value]) =>
    key === '_id'
      ? String(row._id) === String(value)
      : JSON.stringify((row as Record<string, unknown>)[key]) ===
        JSON.stringify(value),
  );
}

function memoryOffers(rows: StoredRow[] = ROWS) {
  const store = clone(rows);
  const updates: Array<{
    filter: Record<string, unknown>;
    update: Record<string, unknown>;
  }> = [];
  let beforeWrite: (filter: Record<string, unknown>) => void = () => {};
  const offers: CpaFixedBackfillOffers = {
    find: jest.fn((filter: Record<string, unknown>) => ({
      toArray: () =>
        Promise.resolve(
          clone(store.filter((row) => matchesSelect(row, filter))),
        ),
    })),
    updateOne: jest.fn(
      (filter: Record<string, unknown>, update: Record<string, unknown>) => {
        beforeWrite(filter);
        updates.push({ filter, update });
        const row = store.find((candidate) => matchesGuard(candidate, filter));
        if (!row) return Promise.resolve({ modifiedCount: 0 });
        Object.assign(row, clone((update as { $set: object }).$set));
        return Promise.resolve({ modifiedCount: 1 });
      },
    ),
  };
  return {
    store,
    updates,
    offers,
    raceOn(fn: (filter: Record<string, unknown>) => void) {
      beforeWrite = fn;
    },
  };
}

const byId = (store: StoredRow[], id: string) =>
  store.find((row) => String(row._id) === id);

const URI = 'mongodb://ops:hunter2@db-1.example.net:27017/gogocash_preview';
const TARGET = 'db-1.example.net:27017/gogocash_preview';

describe('AccessTrade CPA_FIXED backfill (#5541)', () => {
  describe('parseCpaFixedBackfillArgs', () => {
    it('given no flags > then it is a dry run with no target', () => {
      expect(parseCpaFixedBackfillArgs([])).toEqual({
        apply: false,
        confirmTarget: null,
      });
    });

    it('given --apply > then it applies, and reads --confirm-target', () => {
      expect(
        parseCpaFixedBackfillArgs(['--apply', `--confirm-target=${TARGET}`]),
      ).toEqual({ apply: true, confirmTarget: TARGET });
    });

    it('given --apply and --dry-run > then the dry run wins', () => {
      expect(parseCpaFixedBackfillArgs(['--apply', '--dry-run']).apply).toBe(
        false,
      );
      expect(parseCpaFixedBackfillArgs(['--dry-run', '--apply']).apply).toBe(
        false,
      );
    });

    it('given a look-alike flag > then it is still a dry run', () => {
      expect(parseCpaFixedBackfillArgs(['--apply=1']).apply).toBe(false);
      expect(parseCpaFixedBackfillArgs(['apply']).apply).toBe(false);
    });
  });

  describe('assertCpaFixedApplyTarget', () => {
    it('refuses a URI it cannot read safely', () => {
      expect(() => assertCpaFixedApplyTarget('not-a-uri', TARGET)).toThrow(
        'MONGO_URI could not be read safely; refusing to apply.',
      );
    });

    it('refuses a URI that names no database', () => {
      expect(() =>
        assertCpaFixedApplyTarget('mongodb://db-1.example.net:27017', TARGET),
      ).toThrow('Apply requires MONGO_URI to name its database explicitly.');
    });

    it('refuses a missing or different target, naming the right one without credentials', () => {
      for (const given of [null, '', 'db-1.example.net:27017/gogocash']) {
        let message = '';
        try {
          assertCpaFixedApplyTarget(URI, given);
        } catch (error) {
          message = (error as Error).message;
        }
        expect(message).toBe(`Apply requires --confirm-target=${TARGET}.`);
        expect(message).not.toContain('hunter2');
      }
    });

    it('accepts the exact target', () => {
      expect(assertCpaFixedApplyTarget(URI, TARGET)).toBe(TARGET);
    });
  });

  it('reads only AccessTrade rows that have a CPA_FIXED partner row', () => {
    expect(CPA_FIXED_BACKFILL_FILTER).toEqual({
      source: 'accesstrade',
      'commissions.CPA_FIXED': { $exists: true },
    });
  });

  describe('planCpaFixedRow', () => {
    const row = (currency: unknown, commissions: unknown): CpaFixedRow => ({
      _id: 'x',
      ...(currency === undefined ? {} : { currency }),
      commissions,
    });

    it('rewrites a plain CPA_FIXED number on a THB row as a THB amount, and nothing else', () => {
      expect(
        planCpaFixedRow(
          row('THB', [
            { CPA_SALES: '5%' },
            { CPA_FIXED: '50' },
            { CPC: '100' },
          ]),
        ),
      ).toMatchObject({
        kind: 'rewrite',
        values: 1,
        commissions: [
          { CPA_SALES: '5%' },
          { CPA_FIXED: 'THB 50.00' },
          { CPC: '100' },
        ],
      });
    });

    it('rewrites every CPA_FIXED value on the row, a stored number and a lower-case currency included, cut to 2 decimals', () => {
      expect(
        planCpaFixedRow(
          row('thb', [{ CPA_FIXED: '120.259' }, { CPA_FIXED: 80 }]),
        ),
      ).toMatchObject({
        kind: 'rewrite',
        values: 2,
        commissions: [{ CPA_FIXED: 'THB 120.25' }, { CPA_FIXED: 'THB 80.00' }],
      });
    });

    it.each([
      ['no currency', undefined, [{ CPA_FIXED: '50' }], 'no_currency'],
      ['a blank currency', '  ', [{ CPA_FIXED: '50' }], 'no_currency'],
      ['a USD row', 'USD', [{ CPA_FIXED: '5' }], 'not_thb'],
      [
        'a THB amount already',
        'THB',
        [{ CPA_FIXED: 'THB 50.00' }],
        'already_amount',
      ],
      [
        'words around the number',
        'THB',
        [{ CPA_FIXED: '50 THB' }],
        'not_a_plain_amount',
      ],
      ['a CPA_FIXED of 0', 'THB', [{ CPA_FIXED: '0' }], 'not_a_plain_amount'],
      [
        'a CPA_FIXED percent',
        'THB',
        [{ CPA_FIXED: '5%' }],
        'not_a_plain_amount',
      ],
    ])('leaves %s and says why', (_label, currency, commissions, why) => {
      expect(planCpaFixedRow(row(currency, commissions))).toMatchObject({
        kind: 'skip',
        why,
      });
    });

    it('the guarded write lands only on the row as it was read', () => {
      const decision = planCpaFixedRow({
        _id: 'a1',
        currency: 'THB',
        commissions: [{ CPA_FIXED: '50' }],
      });
      if (decision.kind !== 'rewrite') throw new Error('expected a rewrite');
      expect(cpaFixedUpdate(decision)).toEqual({
        filter: {
          _id: 'a1',
          source: 'accesstrade',
          currency: 'THB',
          commissions: [{ CPA_FIXED: '50' }],
        },
        update: { $set: { commissions: [{ CPA_FIXED: 'THB 50.00' }] } },
      });
    });
  });

  describe('runCpaFixedBackfill', () => {
    it('dry run > counts what would change, writes nothing and logs counts only', async () => {
      const memory = memoryOffers();
      const lines: string[] = [];

      const report = await runCpaFixedBackfill({
        offers: memory.offers,
        apply: false,
        log: (line) => lines.push(line),
      });

      expect(report).toEqual({
        apply: false,
        scanned: 6,
        would_rewrite: 2,
        values: 3,
        with_member_cash_plan: 1,
        written: 0,
        changed_since_read: 0,
        skipped: {
          no_currency: 1,
          not_thb: 1,
          already_amount: 1,
          not_a_plain_amount: 1,
        },
        other_currencies: { USD: 1 },
      });
      expect(memory.offers.updateOne).not.toHaveBeenCalled();
      expect(memory.store).toEqual(ROWS);
      expect(lines).toEqual([
        'scanned=6 would_rewrite=2 values=3 with_member_cash_plan=1',
        'skipped no_currency=1 not_thb=1 already_amount=1 not_a_plain_amount=1',
        'not_thb by currency: USD=1',
      ]);
    });

    it('apply > rewrites the THB CPA_FIXED values only, and the limit then checks the cash plan against THB 35.00', async () => {
      const memory = memoryOffers();
      const lines: string[] = [];

      const report = await runCpaFixedBackfill({
        offers: memory.offers,
        apply: true,
        log: (line) => lines.push(line),
      });

      expect(report).toMatchObject({
        apply: true,
        would_rewrite: 2,
        values: 3,
        written: 2,
        changed_since_read: 0,
      });
      expect(byId(memory.store, 'a1')?.commissions).toEqual([
        { CPA_SALES: '5%' },
        { CPA_FIXED: 'THB 50.00' },
        { CPC: '100' },
      ]);
      expect(byId(memory.store, 'a2')?.commissions).toEqual([
        { CPA_FIXED: 'THB 120.25' },
        { CPA_FIXED: 'THB 80.00' },
      ]);
      // Every other row, and every other field, is as it was.
      for (const id of ['a3', 'a4', 'a5', 'a6', 'b1', 'c1']) {
        expect(byId(memory.store, id)).toEqual(byId(ROWS, id));
      }
      expect(byId(memory.store, 'a1')?.product_type).toEqual(
        byId(ROWS, 'a1')?.product_type,
      );
      expect(byId(memory.store, 'a1')?.currency).toBe('THB');

      const limit = classifyMemberRates(
        { ...byId(memory.store, 'a1'), source: 'accesstrade' },
        30,
      );
      expect(limit.amount_ceilings).toEqual({ THB: 35 });
      expect(limit.status).toBe('over_ceiling');
      expect(limit.findings).toEqual([
        {
          field: 'product_type:Plan A',
          member: 'THB 40.00',
          ceiling: 'THB 35.00',
          fix: 'Enter the member amount: at most THB 35.00.',
        },
      ]);

      expect(lines.filter((line) => line.startsWith('APPLIED'))).toEqual([
        'APPLIED _id=a1 offer_id=2201 before=[{"CPA_SALES":"5%"},{"CPA_FIXED":"50"},{"CPC":"100"}] after=[{"CPA_SALES":"5%"},{"CPA_FIXED":"THB 50.00"},{"CPC":"100"}]',
        'APPLIED _id=a2 offer_id=2202 before=[{"CPA_FIXED":"120.25"},{"CPA_FIXED":80}] after=[{"CPA_FIXED":"THB 120.25"},{"CPA_FIXED":"THB 80.00"}]',
      ]);
    });

    // Review round 1 (L2): a programme whose only member cash plan is an
    // upsize plan is checked by the limit too, so it is counted.
    it('with_member_cash_plan counts a cash plan in the product rows or in the upsize rows, and nothing else', async () => {
      const rewritten = (id: string, extra: Partial<StoredRow>): StoredRow => ({
        _id: id,
        source: 'accesstrade',
        offer_id: 4400,
        currency: 'THB',
        commissions: [{ CPA_FIXED: '50' }],
        ...extra,
      });
      const memory = memoryOffers([
        rewritten('p1', {
          product_type: [{ name: 'Plan A', pay_in: 'cash', amount: 30 }],
        }),
        rewritten('u1', {
          product_type: [{ name: 'All', commission_info: '3%' }],
          upsize_product_types: [
            { name: 'Plan B', pay_in: 'cash', amount: 30 },
          ],
        }),
        rewritten('n1', {
          product_type: [{ name: 'All', commission_info: '3%' }],
          upsize_product_types: [{ name: 'All', commission_info: '4%' }],
        }),
        rewritten('n2', {}),
      ]);

      const report = await runCpaFixedBackfill({
        offers: memory.offers,
        apply: false,
        log: () => {},
      });

      expect(report).toMatchObject({
        scanned: 4,
        would_rewrite: 4,
        with_member_cash_plan: 2,
      });
    });

    it('a second apply changes nothing: the rewritten rows now count as already an amount', async () => {
      const memory = memoryOffers();
      await runCpaFixedBackfill({
        offers: memory.offers,
        apply: true,
        log: () => {},
      });
      const afterFirst = clone(memory.store);
      (memory.offers.updateOne as jest.Mock).mockClear();

      const second = await runCpaFixedBackfill({
        offers: memory.offers,
        apply: true,
        log: () => {},
      });

      expect(second).toMatchObject({
        scanned: 6,
        would_rewrite: 0,
        values: 0,
        written: 0,
      });
      expect(second.skipped.already_amount).toBe(3);
      expect(memory.offers.updateOne).not.toHaveBeenCalled();
      expect(memory.store).toEqual(afterFirst);
    });

    it('a row a sync changed since the read is left as the sync wrote it, and counted', async () => {
      const memory = memoryOffers();
      memory.raceOn((filter) => {
        if (filter._id !== 'a1') return;
        const row = byId(memory.store, 'a1');
        if (row) row.commissions = [{ CPA_SALES: '6%' }, { CPA_FIXED: '55' }];
      });

      const report = await runCpaFixedBackfill({
        offers: memory.offers,
        apply: true,
        log: () => {},
      });

      expect(report).toMatchObject({ written: 1, changed_since_read: 1 });
      expect(byId(memory.store, 'a1')?.commissions).toEqual([
        { CPA_SALES: '6%' },
        { CPA_FIXED: '55' },
      ]);
    });
  });

  describe('runCpaFixedBackfillCli', () => {
    const connection = (memory: ReturnType<typeof memoryOffers>) => {
      const close = jest.fn(() => Promise.resolve());
      const connect = jest.fn(() =>
        Promise.resolve({
          offers: memory.offers,
          databaseName: 'gogocash_preview',
          close,
        }),
      );
      return { connect, close };
    };

    it('refuses to start without MONGO_URI', async () => {
      const memory = memoryOffers();
      const { connect } = connection(memory);
      await expect(
        runCpaFixedBackfillCli({
          argv: [],
          uri: undefined,
          connect,
          log: () => {},
        }),
      ).rejects.toThrow('MONGO_URI is not set. Aborting.');
      expect(connect).not.toHaveBeenCalled();
    });

    it('with no flags > it is a dry run: it connects, writes nothing and closes', async () => {
      const memory = memoryOffers();
      const { connect, close } = connection(memory);
      const lines: string[] = [];

      const report = await runCpaFixedBackfillCli({
        argv: [],
        uri: URI,
        connect,
        log: (line) => lines.push(line),
      });

      expect(report.apply).toBe(false);
      expect(report.would_rewrite).toBe(2);
      expect(memory.offers.updateOne).not.toHaveBeenCalled();
      expect(memory.store).toEqual(ROWS);
      expect(close).toHaveBeenCalledTimes(1);
      expect(lines[0]).toBe(`target: ${TARGET}`);
      expect(lines[1]).toBe('mode: dry run (writes nothing)');
      expect(lines).toContain('dry run complete: nothing was written.');
      expect(lines.join('\n')).not.toContain('hunter2');
    });

    it('--apply without the exact target > refused before anything connects', async () => {
      for (const argv of [
        ['--apply'],
        ['--apply', '--confirm-target=db-1.example.net:27017/gogocash'],
      ]) {
        const memory = memoryOffers();
        const { connect } = connection(memory);
        await expect(
          runCpaFixedBackfillCli({ argv, uri: URI, connect, log: () => {} }),
        ).rejects.toThrow(`Apply requires --confirm-target=${TARGET}.`);
        expect(connect).not.toHaveBeenCalled();
        expect(memory.offers.updateOne).not.toHaveBeenCalled();
      }
    });

    it('--apply with the exact target > writes, then closes', async () => {
      const memory = memoryOffers();
      const { connect, close } = connection(memory);

      const report = await runCpaFixedBackfillCli({
        argv: ['--apply', `--confirm-target=${TARGET}`],
        uri: URI,
        connect,
        log: () => {},
      });

      expect(report).toMatchObject({ apply: true, written: 2 });
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('a connection to another database than MONGO_URI names > refused, nothing written, still closed', async () => {
      const memory = memoryOffers();
      const close = jest.fn(() => Promise.resolve());
      const connect = jest.fn(() =>
        Promise.resolve({
          offers: memory.offers,
          databaseName: 'gogocash_production',
          close,
        }),
      );

      await expect(
        runCpaFixedBackfillCli({
          argv: ['--apply', `--confirm-target=${TARGET}`],
          uri: URI,
          connect,
          log: () => {},
        }),
      ).rejects.toThrow('Connected database does not match MONGO_URI.');
      expect(memory.offers.updateOne).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledTimes(1);
    });
  });
});
