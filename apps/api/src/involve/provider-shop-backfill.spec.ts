import {
  assertProviderShopApplyTarget,
  parseProviderShopBackfillOptions,
  runProviderShopBackfill,
} from './provider-shop-backfill';
import { createMongoProviderShopBackfillStore } from './provider-shop-backfill.mongo.adapter';

type Row = Record<string, unknown> & { _id: unknown };

const SAME = '123456789 | PREFERRED_CB | ORDERED_IN_SAME_SHOP';
const DIFFERENT = '45678 | C2C_NON_CB | ORDERED_IN_DIFFERENT_SHOP';

function shopeeRow(
  _id: string,
  adv_sub5: unknown,
  over: Record<string, unknown> = {},
): Row {
  return {
    _id,
    source: 'involve',
    offer_id: 5031,
    merchant_id: 103877,
    adv_sub5,
    ...over,
  };
}

function makeDeps(
  rows: Row[],
  bulkWrite: jest.Mock = jest.fn(async (operations: unknown[]) => ({
    modifiedCount: operations.length,
  })),
) {
  const find = jest.fn(() => ({
    lean: () => ({
      cursor: () =>
        (async function* () {
          for (const row of rows) yield row;
        })(),
    }),
  }));
  return {
    find,
    bulkWrite,
    deps: {
      store: createMongoProviderShopBackfillStore({ find, bulkWrite } as never),
    },
  };
}

describe('provider shop backfill (#2835)', () => {
  it('is a dry run unless --apply is passed, and --dry-run wins', () => {
    expect(parseProviderShopBackfillOptions([])).toEqual({ apply: false });
    expect(parseProviderShopBackfillOptions(['--apply'])).toEqual({
      apply: true,
    });
    expect(parseProviderShopBackfillOptions(['--apply', '--dry-run'])).toEqual({
      apply: false,
    });
  });

  it('reads only Involve Shopee TH rows with an adv_sub5 and no shop yet, and only the fields it needs', async () => {
    const { find, deps } = makeDeps([]);
    await runProviderShopBackfill(deps, { apply: false });
    expect(find).toHaveBeenCalledWith(
      {
        $or: [{ offer_id: 5031 }, { merchant_id: 103877 }],
        source: { $in: ['involve', null] },
        provider_shop_id: null,
        adv_sub5: { $type: 'string', $ne: '' },
      },
      { _id: 1, source: 1, offer_id: 1, merchant_id: 1, adv_sub5: 1 },
    );
  });

  it('given a dry run > counts what it would fill and writes nothing', async () => {
    const { bulkWrite, deps } = makeDeps([
      shopeeRow('a', SAME),
      shopeeRow('b', DIFFERENT),
      shopeeRow('c', 'mobile'),
    ]);
    await expect(
      runProviderShopBackfill(deps, { apply: false }),
    ).resolves.toEqual({
      mode: 'dry_run',
      scanned: 3,
      filled: 2,
      same_shop: 1,
      different_shop: 1,
      unreadable: 1,
      skipped_changed: 0,
      errors: 0,
    });
    expect(bulkWrite).not.toHaveBeenCalled();
  });

  it('given apply > fills each readable row once, guarded on the shop being absent', async () => {
    const { bulkWrite, deps } = makeDeps([
      shopeeRow('a', SAME),
      shopeeRow('b', DIFFERENT),
      shopeeRow('c', ''),
    ]);
    const report = await runProviderShopBackfill(deps, { apply: true });

    expect(bulkWrite).toHaveBeenCalledTimes(1);
    expect(bulkWrite).toHaveBeenCalledWith(
      [
        {
          updateOne: {
            filter: { _id: 'a', provider_shop_id: null },
            update: {
              $set: {
                provider_shop_id: '123456789',
                provider_shop_type: 'PREFERRED_CB',
                provider_same_shop: true,
              },
            },
          },
        },
        {
          updateOne: {
            filter: { _id: 'b', provider_shop_id: null },
            update: {
              $set: {
                provider_shop_id: '45678',
                provider_shop_type: 'C2C_NON_CB',
                provider_same_shop: false,
              },
            },
          },
        },
      ],
      { ordered: false, timestamps: false },
    );
    expect(report).toEqual({
      mode: 'apply',
      scanned: 3,
      filled: 2,
      same_shop: 1,
      different_shop: 1,
      unreadable: 1,
      skipped_changed: 0,
      errors: 0,
    });
  });

  it('given apply > writes with Mongoose timestamps off, so updatedAt never moves on a settled order (the #3110 re-read windows read it)', async () => {
    const { bulkWrite, deps } = makeDeps([shopeeRow('a', SAME)]);
    await runProviderShopBackfill(deps, { apply: true });

    expect(bulkWrite).toHaveBeenCalledWith(expect.any(Array), {
      ordered: false,
      timestamps: false,
    });
  });

  it('given apply over 501 rows > writes in batches of 500', async () => {
    const rows = Array.from({ length: 501 }, (_, i) =>
      shopeeRow(`r${i}`, SAME),
    );
    const { bulkWrite, deps } = makeDeps(rows);
    const report = await runProviderShopBackfill(deps, { apply: true });

    expect(
      bulkWrite.mock.calls.map(
        ([operations]) => (operations as unknown[]).length,
      ),
    ).toEqual([500, 1]);
    expect(report.filled).toBe(501);
  });

  it('given a row that gained a shop since the read > counts it as skipped, not filled', async () => {
    const bulkWrite = jest.fn(async () => ({ modifiedCount: 1 }));
    const { deps } = makeDeps(
      [shopeeRow('a', SAME), shopeeRow('b', DIFFERENT)],
      bulkWrite,
    );
    const report = await runProviderShopBackfill(deps, { apply: true });
    expect(report).toMatchObject({ filled: 1, skipped_changed: 1, errors: 0 });
  });

  it('given a batch that fails > counts its rows as errors and finishes the run', async () => {
    const bulkWrite = jest
      .fn()
      .mockRejectedValueOnce(new Error('write failed'))
      .mockResolvedValue({ modifiedCount: 1 });
    const rows = Array.from({ length: 501 }, (_, i) =>
      shopeeRow(`r${i}`, SAME),
    );
    const { deps } = makeDeps(rows, bulkWrite);
    const report = await runProviderShopBackfill(deps, { apply: true });
    expect(report).toMatchObject({ scanned: 501, filled: 1, errors: 500 });
  });

  it('leaves a row from another network or programme alone, even if the read returns it', async () => {
    const { bulkWrite, deps } = makeDeps([
      shopeeRow('o', SAME, { source: 'optimise' }),
      shopeeRow('p', SAME, { offer_id: 10, merchant_id: 77 }),
    ]);
    const report = await runProviderShopBackfill(deps, { apply: true });
    expect(bulkWrite).not.toHaveBeenCalled();
    expect(report).toMatchObject({ scanned: 2, filled: 0, unreadable: 2 });
  });
});

describe('assertProviderShopApplyTarget (#2835)', () => {
  const URI =
    'mongodb://user:pass@Host-A.example:27017,host-b.example:27017/gogocash?authSource=admin';
  const LABEL = 'host-a.example:27017,host-b.example:27017/gogocash';

  it('given a dry run > then it needs no confirmation and names the database it reads, test when the URI names none', () => {
    expect(assertProviderShopApplyTarget(URI, [])).toBe(LABEL);
    expect(assertProviderShopApplyTarget('mongodb://host-a:27017', [])).toBe(
      'host-a:27017/test',
    );
    expect(assertProviderShopApplyTarget(URI, ['--apply', '--dry-run'])).toBe(
      LABEL,
    );
  });

  it('given --apply and no --confirm-target > then it throws and names the target to confirm', () => {
    expect(() => assertProviderShopApplyTarget(URI, ['--apply'])).toThrow(
      `Apply requires --confirm-target=${LABEL}.`,
    );
  });

  it('given --apply and another target > then it throws and names the target to confirm', () => {
    expect(() =>
      assertProviderShopApplyTarget(URI, [
        '--apply',
        '--confirm-target=host-a.example:27017/gogocash',
      ]),
    ).toThrow(`Apply requires --confirm-target=${LABEL}.`);
  });

  it('given --apply and a --confirm-target that is only the start of the label, longer than it, or empty > then it throws', () => {
    for (const confirmed of [LABEL.slice(0, -1), `${LABEL}x`, '']) {
      expect(() =>
        assertProviderShopApplyTarget(URI, [
          '--apply',
          `--confirm-target=${confirmed}`,
        ]),
      ).toThrow(`Apply requires --confirm-target=${LABEL}.`);
    }
  });

  it('given --apply and a URI that names no database > then it throws, even when the confirmed label is the implicit test database', () => {
    expect(() =>
      assertProviderShopApplyTarget('mongodb://host-a:27017', [
        '--apply',
        '--confirm-target=host-a:27017/test',
      ]),
    ).toThrow('Apply requires MONGO_URI to include an explicit database name');
  });

  it('given --apply and the matching hosts and database > then it passes, and the label carries no credentials', () => {
    expect(
      assertProviderShopApplyTarget(URI, [
        '--apply',
        `--confirm-target=${LABEL}`,
      ]),
    ).toBe(LABEL);
  });
});
