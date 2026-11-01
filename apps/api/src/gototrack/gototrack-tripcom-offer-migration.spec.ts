/**
 * Involve retired Trip.com local offer 4216 / merchant 103062 on 2026-08-22 and
 * the seed catalogue was re-linked to live offer 5103. Editing the seed does not
 * move an existing row: `buildMerchantUpdate` deliberately never `$set`s
 * `offer_id`/`network_merchant_id`/`brand_id` (asserted in
 * gototrack-merchant-seed-script.spec.ts). This migration is what makes the
 * re-link real (#3668 step 3), and these tests pin the parts that must never
 * guess. Modelled on gototrack-shopee-offer-migration.spec.ts.
 */
import {
  TRIPCOM_BRAND_SLUG,
  TRIPCOM_FROM,
  TRIPCOM_TO_OFFER_ID,
  applyTripcomMigrationTo,
  main,
  parseTripcomMigrationOptions,
  planTripcomMigration,
  runTripcomMigration,
  type TripcomMigrationPort,
} from '../../scripts/migrate-gototrack-tripcom-offer';
import { defaultGototrackMerchants } from './seeds/default-gototrack-merchants';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

// main() requires mongoose lazily; the mock proves the target rails refuse
// before any connection is attempted. Nothing in this spec reaches a database.
const mockMongooseConnect = jest.fn(async () => {
  throw new Error('test: connect reached');
});
jest.mock('mongoose', () => ({
  connect: (...args: unknown[]) => mockMongooseConnect(...(args as [])),
  disconnect: jest.fn(async () => undefined),
}));

const liveOffer5103 = {
  offer_id: 5103,
  merchant_id: 103949,
  commission_store: 2.1,
};
const rowAt4216 = {
  brand_slug: TRIPCOM_BRAND_SLUG,
  offer_id: TRIPCOM_FROM.offer_id,
  network_merchant_id: TRIPCOM_FROM.network_merchant_id,
  cashback_rate: '',
};

function fakePort(
  rows: Array<Record<string, unknown>>,
  offer: Record<string, unknown> | null | Error = liveOffer5103,
) {
  const applyMigration = jest.fn(async () => ({
    matchedCount: 1,
    modifiedCount: 1,
  }));
  const findInvolveOffer = jest.fn(async () => {
    if (offer instanceof Error) throw offer;
    return offer;
  });
  const port: TripcomMigrationPort = {
    findTripcomMerchants: jest.fn(async () => rows),
    findInvolveOffer,
    applyMigration,
  };
  return { port, applyMigration, findInvolveOffer };
}

const dryRun = {
  dryRun: true,
  apply: false,
  confirmTarget: null,
  cashbackRate: null,
};
const apply = {
  dryRun: false,
  apply: true,
  confirmTarget: 'mongo.internal:27017/test',
  cashbackRate: null,
};

describe('Trip.com offer migration — identity', () => {
  it('moves FROM the retired pair Involve withdrew on 2026-08-22', () => {
    expect(TRIPCOM_FROM).toEqual({
      offer_id: 4216,
      network_merchant_id: 103062,
    });
  });

  it('targets the offer the seed catalogue declares, not a re-typed literal', () => {
    const seed = defaultGototrackMerchants.find(
      (merchant) => merchant.brand_slug === TRIPCOM_BRAND_SLUG,
    );
    expect(seed?.offer_id).toBe(TRIPCOM_TO_OFFER_ID);
    expect(TRIPCOM_TO_OFFER_ID).toBe(5103);
  });

  it('plans the offer, the live merchant id and the rate in one $set', () => {
    const plan = planTripcomMigration([rowAt4216], liveOffer5103);

    expect(plan).toEqual({
      action: 'migrate',
      set: {
        offer_id: 5103,
        network_merchant_id: 103949,
        cashback_rate: '2.1%',
      },
    });
  });

  it('derives the merchant id and rate from the live offer, not constants', () => {
    const plan = planTripcomMigration([rowAt4216], {
      offer_id: 5103,
      merchant_id: 200001,
      commission_store: 4.5,
    });

    expect(plan).toMatchObject({
      action: 'migrate',
      set: { network_merchant_id: 200001, cashback_rate: '4.5%' },
    });
  });

  it('never touches enabled — switching Trip.com on is a separate step', () => {
    const plan = planTripcomMigration([rowAt4216], liveOffer5103);

    expect(plan.action === 'migrate' && Object.keys(plan.set).sort()).toEqual([
      'cashback_rate',
      'network_merchant_id',
      'offer_id',
    ]);
  });
});

describe('Trip.com offer migration — refusals', () => {
  it('is a no-op once the row already sits at the live 5103 pair', () => {
    const plan = planTripcomMigration(
      [{ ...rowAt4216, offer_id: 5103, network_merchant_id: 103949 }],
      liveOffer5103,
    );

    expect(plan).toEqual({ action: 'skip', reason: 'already_migrated' });
  });

  it('refuses a row at 5103 whose merchant id disagrees with the live offer', () => {
    const plan = planTripcomMigration(
      [{ ...rowAt4216, offer_id: 5103, network_merchant_id: 0 }],
      liveOffer5103,
    );

    expect(plan).toEqual({ action: 'refuse', reason: 'unexpected_identity' });
  });

  it.each([
    ['an unknown offer id', { offer_id: 4242, network_merchant_id: 103062 }],
    ['a mismatched merchant id', { offer_id: 4216, network_merchant_id: 99 }],
    ['the unmapped placeholder', { offer_id: 0, network_merchant_id: 0 }],
  ])('refuses a row at %s', (_label, pair) => {
    const plan = planTripcomMigration(
      [{ ...rowAt4216, ...pair }],
      liveOffer5103,
    );

    expect(plan).toEqual({ action: 'refuse', reason: 'unexpected_identity' });
  });

  it('refuses when no trip-com row exists', () => {
    expect(planTripcomMigration([], liveOffer5103)).toEqual({
      action: 'refuse',
      reason: 'row_absent',
    });
  });

  it('refuses when more than one trip-com row exists', () => {
    // A single-row updateOne would pick one arbitrarily; refuse instead.
    expect(
      planTripcomMigration([rowAt4216, { ...rowAt4216 }], liveOffer5103),
    ).toEqual({ action: 'refuse', reason: 'row_ambiguous' });
  });

  it('refuses when the live offer lookup returns nothing', () => {
    expect(planTripcomMigration([rowAt4216], null)).toEqual({
      action: 'refuse',
      reason: 'offer_unresolved',
    });
  });

  it('refuses when the live offer is a different offer id', () => {
    expect(
      planTripcomMigration([rowAt4216], { ...liveOffer5103, offer_id: 4216 }),
    ).toEqual({ action: 'refuse', reason: 'offer_unresolved' });
  });

  it.each([undefined, null, '', 0, -1, 'abc', 103949.5, Infinity])(
    'refuses when the live offer carries merchant id %p',
    (merchantId) => {
      expect(
        planTripcomMigration([rowAt4216], {
          ...liveOffer5103,
          merchant_id: merchantId,
        }),
      ).toEqual({ action: 'refuse', reason: 'merchant_unresolved' });
    },
  );

  it('refuses when the offer carries no derivable rate', () => {
    expect(
      planTripcomMigration([rowAt4216], {
        offer_id: 5103,
        merchant_id: 103949,
      }),
    ).toEqual({ action: 'refuse', reason: 'rate_underivable' });
  });

  it('uses an asserted rate only to fill a void, and refuses a contradiction', () => {
    const bare = { offer_id: 5103, merchant_id: 103949 };
    expect(planTripcomMigration([rowAt4216], bare, '2%')).toMatchObject({
      action: 'migrate',
      set: { cashback_rate: '2%' },
    });
    expect(planTripcomMigration([rowAt4216], liveOffer5103, '9%')).toEqual({
      action: 'refuse',
      reason: 'rate_conflict',
    });
  });
});

describe('Trip.com offer migration — run', () => {
  it('dry run plans exactly one row and writes nothing', async () => {
    const { port, applyMigration, findInvolveOffer } = fakePort([rowAt4216]);

    const report = await runTripcomMigration(port, dryRun);

    expect(findInvolveOffer).toHaveBeenCalledWith(5103);
    expect(report).toMatchObject({
      plan: { action: 'migrate' },
      applied: false,
      modifiedCount: 0,
      exitCode: 0,
    });
    expect(applyMigration).not.toHaveBeenCalled();
  });

  it('apply writes the planned $set once', async () => {
    const { port, applyMigration } = fakePort([rowAt4216]);

    const report = await runTripcomMigration(port, apply);

    expect(applyMigration).toHaveBeenCalledTimes(1);
    expect(applyMigration).toHaveBeenCalledWith({
      offer_id: 5103,
      network_merchant_id: 103949,
      cashback_rate: '2.1%',
    });
    expect(report).toMatchObject({ applied: true, exitCode: 0 });
  });

  it.each([
    [
      'already at 5103',
      [{ ...rowAt4216, offer_id: 5103, network_merchant_id: 103949 }],
      0,
    ],
    ['an unknown id', [{ ...rowAt4216, offer_id: 4242 }], 1],
    ['a mismatched merchant id', [{ ...rowAt4216, network_merchant_id: 1 }], 1],
    ['zero rows', [], 1],
    ['two rows', [rowAt4216, rowAt4216], 1],
  ])('apply moves nothing for %s', async (_label, rows, exitCode) => {
    const { port, applyMigration } = fakePort(rows);

    const report = await runTripcomMigration(port, apply);

    expect(applyMigration).not.toHaveBeenCalled();
    expect(report).toMatchObject({ applied: false, exitCode });
  });

  it('a failed catalogue read refuses and writes nothing', async () => {
    const { port, applyMigration } = fakePort(
      [rowAt4216],
      new Error('involve catalogue timeout'),
    );

    await expect(runTripcomMigration(port, apply)).rejects.toThrow(
      /catalogue timeout/,
    );
    expect(applyMigration).not.toHaveBeenCalled();
  });

  it('reports failure when the guarded update modifies nothing', async () => {
    const { port, applyMigration } = fakePort([rowAt4216]);
    applyMigration.mockResolvedValueOnce({ matchedCount: 0, modifiedCount: 0 });

    const report = await runTripcomMigration(port, apply);

    expect(report).toMatchObject({ applied: true, exitCode: 1 });
  });
});

describe('Trip.com offer migration — option and target rails', () => {
  it('requires --confirm-target for --apply', () => {
    expect(() => parseTripcomMigrationOptions(['--apply'])).toThrow(
      /--confirm-target/,
    );
  });

  it('rejects --dry-run and --apply together', () => {
    expect(() =>
      parseTripcomMigrationOptions(['--dry-run', '--apply']),
    ).toThrow(/mutually exclusive/i);
  });

  it('does not require a confirmed target for --dry-run', () => {
    expect(parseTripcomMigrationOptions(['--dry-run'])).toMatchObject({
      dryRun: true,
      apply: false,
    });
  });

  describe('main', () => {
    const original = process.env.MONGO_URI;
    afterEach(() => {
      if (original === undefined) delete process.env.MONGO_URI;
      else process.env.MONGO_URI = original;
    });

    beforeEach(() => mockMongooseConnect.mockClear());

    it('refuses an apply whose confirm target names another database, before connecting', async () => {
      process.env.MONGO_URI = 'mongodb://user:pw@mongo.internal:27017/test';

      await expect(
        main(['--apply', '--confirm-target=mongo.internal:27017/prod']),
      ).rejects.toThrow(
        'Apply requires --confirm-target=mongo.internal:27017/test.',
      );
      expect(mockMongooseConnect).not.toHaveBeenCalled();
    });

    it('reaches the connection only when the confirm target matches the parsed URI', async () => {
      process.env.MONGO_URI =
        'mongodb://user:pw@Mongo.Internal:27017/test?authSource=admin';

      await expect(
        main(['--apply', '--confirm-target=mongo.internal:27017/test']),
      ).rejects.toThrow('test: connect reached');
      expect(mockMongooseConnect).toHaveBeenCalledTimes(1);
    });

    it('refuses an apply against a URI with no explicit database', async () => {
      process.env.MONGO_URI = 'mongodb://mongo.internal:27017';

      await expect(
        main(['--apply', '--confirm-target=mongo.internal:27017/test']),
      ).rejects.toThrow(/explicit database name/);
      expect(mockMongooseConnect).not.toHaveBeenCalled();
    });
  });
});

describe('Trip.com offer migration — guarded write', () => {
  it('updates one row matched on the full retired pair, $set only, no options', async () => {
    const updateOne = jest.fn(async () => ({
      matchedCount: 1,
      modifiedCount: 1,
    }));
    const set = {
      offer_id: 5103,
      network_merchant_id: 103949,
      cashback_rate: '2.1%',
    };

    const result = await applyTripcomMigrationTo({ updateOne }, set);

    expect(updateOne).toHaveBeenCalledTimes(1);
    const call = updateOne.mock.calls[0] as unknown[];
    expect(call).toHaveLength(2); // no options object: never upsert
    expect(call[0]).toStrictEqual({
      brand_slug: 'trip-com',
      offer_id: 4216,
      network_merchant_id: 103062,
    });
    expect(call[1]).toStrictEqual({ $set: set });
    expect(result).toEqual({ matchedCount: 1, modifiedCount: 1 });
  });

  it('passes only the planned fields even if the set carries extras', async () => {
    const updateOne = jest.fn(async () => ({}));

    const result = await applyTripcomMigrationTo({ updateOne }, {
      offer_id: 5103,
      network_merchant_id: 103949,
      cashback_rate: '2.1%',
      enabled: true,
    } as never);

    const call = updateOne.mock.calls[0] as unknown[];
    expect(Object.keys((call[1] as { $set: object }).$set).sort()).toEqual([
      'cashback_rate',
      'network_merchant_id',
      'offer_id',
    ]);
    expect(result).toEqual({ matchedCount: 0, modifiedCount: 0 });
  });
});

describe('Trip.com offer migration — entrypoint', () => {
  it('runs only its own main(); importing the Shopee helpers runs nothing', () => {
    const apiRoot = path.resolve(__dirname, '../..');
    const env = { ...process.env };
    delete env.MONGO_URI;
    const run = spawnSync(
      process.execPath,
      [
        '-r',
        './scripts/register-swc-runtime.cjs',
        'scripts/migrate-gototrack-tripcom-offer.ts',
        '--dry-run',
      ],
      { cwd: apiRoot, env, encoding: 'utf8', timeout: 60_000 },
    );

    // Both mains abort identically without MONGO_URI; one line means one main.
    expect(run.stderr.match(/MONGO_URI is not set/g)).toHaveLength(1);
    expect(run.status).toBe(1);
  }, 70_000);
});
