import { InvolveService } from './involve.service';
import { MongoInvolveStorageIndexAdapter } from './involve-storage-index.mongo.adapter';
import { MongoInvolveClickWriteAdapter } from './involve-click-write.mongo.adapter';
import { MongoInvolveReadAdapter } from './involve-read.mongo.adapter';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { MongoInvolveMintReservationAdapter } from './involve-mint-reservation.mongo.adapter';
import { MongoInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.mongo.adapter';
import { runOnSession } from './testing/run-on-session';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { offerHopPersistPort } from './involve-tracking-liveness.mongo.adapter';

type Row = Record<string, unknown>;

function feedPage(rows: Row[], nextPage: number | null = null) {
  return { data: { data: rows, nextPage } };
}

function setup(input: {
  baseline?: number | null;
  transitions?: Row[];
  feed?: Row[];
  nextPage?: number | null;
}) {
  const transitions = input.transitions ?? [];
  const offerModel = {
    // Catalogue query and pause-check query use `.select().lean()`; the
    // sweep's "not hidden yet" lookup passes a projection string.
    find: jest.fn((_filter: unknown, projection?: unknown) => {
      const rows = typeof projection === 'string' ? transitions : [];
      const query = {
        select: jest.fn(() => query),
        lean: jest.fn().mockResolvedValue(rows),
      };
      return query;
    }),
    // #3982: commercial before-read on each upsert (select → lean → exec).
    findOne: jest.fn(() => {
      const query = {
        select: jest.fn(() => query),
        session: jest.fn(() => query),
        lean: jest.fn(() => ({ exec: () => Promise.resolve(null) })),
      };
      return query;
    }),
    updateOne: jest.fn().mockResolvedValue({}),
    updateMany: jest.fn().mockResolvedValue({}),
  };
  const feedBaselines = {
    findOne: jest.fn(() => ({
      lean: () => ({
        exec: () =>
          Promise.resolve(
            input.baseline == null
              ? null
              : { _id: 'involve', last_good_count: input.baseline },
          ),
      }),
    })),
    updateOne: jest.fn(() => ({ exec: () => Promise.resolve({}) })),
  };
  const recordedSessions: unknown[] = [];
  const adminActivity = {
    append: jest.fn().mockResolvedValue(undefined),
    appendRequiredInTx: jest.fn(
      async (_entry: unknown, tx: TransactionToken | null) => {
        recordedSessions.push(tx ? mongoSessionOf(tx) : null);
      },
    ),
  };
  const opsAlerts = {
    dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
  };
  const categoryIntegrity = {
    withNormalWrite: jest.fn(({ legacy }: { legacy: () => unknown }) =>
      legacy(),
    ),
    withIntegrityMutationWithTx: jest.fn(),
  };
  const service = new InvolveService(
    { get: jest.fn(), set: jest.fn() } as never,
    categoryIntegrity as never,
    new MongoInvolveStorageIndexAdapter(offerModel as never, {} as never),
    new MongoInvolveReadAdapter(
      offerModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    ),
    new MongoUserReadAdapter({} as never),
    new MongoInvolveClickWriteAdapter(
      offerModel as never,
      {} as never,
      {} as never,
    ),
    new MongoAffiliateCatalogueAdapter(
      offerModel as never,
      feedBaselines as never,
    ),
    new MongoInvolveMintReservationAdapter({} as never),
    new MongoInvolveCatalogueSyncAdapter(offerModel as never, {} as never),
    offerHopPersistPort(offerModel as never),
    opsAlerts as never,
    undefined,
    adminActivity as never,
  );
  jest.spyOn(service, 'getOfferAll').mockResolvedValue(
    feedPage(
      input.feed ?? [
        { offer_id: 1, merchant_id: 11, offer_name: 'A', max_cap: 500 },
        { offer_id: 2, merchant_id: 22, offer_name: 'B' },
      ],
      input.nextPage ?? null,
    ) as never,
  );
  return {
    service,
    offerModel,
    feedBaselines,
    adminActivity,
    recordedSessions,
    opsAlerts,
    categoryIntegrity,
  };
}

/**
 * #3884: a NEW Involve programme enters by its partner's own terms when
 * PROGRAMME_INTAKE_RULES_ENABLED is `1`. Off, every listed programme is brought
 * in unanswered, as before. A stored programme is only ever refreshed.
 */

const FEED: Row[] = [
  {
    offer_id: 1,
    merchant_id: 11,
    offer_name: 'Allowed Shop',
    description: 'Allowed Promotion Methods: Cashback, Social Media',
  },
  {
    offer_id: 2,
    merchant_id: 22,
    offer_name: 'Prohibited Shop',
    description: 'Prohibited Promotion Methods: Cashback',
  },
  {
    offer_id: 3,
    merchant_id: 33,
    offer_name: 'Quiet Shop',
    description: 'Earn on every order.',
  },
];

type OfferWrite = [Row, { $set: Row; $setOnInsert: Row }, Row];

/** The one per-row upsert the sync made for this partner offer id. */
function writeFor(offerModel: { updateOne: jest.Mock }, offerId: number) {
  const call = offerModel.updateOne.mock.calls.find(
    ([filter]) => (filter as { offer_id?: number }).offer_id === offerId,
  );
  expect(call).toBeDefined();
  return call as unknown as OfferWrite;
}

describe('InvolveService.findAll: #3884 programme intake', () => {
  const OLD = { ...process.env };
  beforeEach(() => {
    process.env.TRACKING_LIVENESS_PROBES_ENABLED = 'false';
  });
  afterEach(() => {
    process.env = { ...OLD };
    jest.clearAllMocks();
  });

  it('#3884 > with the rules on, a new programme enters by its terms', async () => {
    process.env.PROGRAMME_INTAKE_RULES_ENABLED = '1';
    const { service, offerModel } = setup({ baseline: null, feed: FEED });

    await service.findAll();

    const [, allowed, allowedOptions] = writeFor(offerModel, 1);
    expect(allowed.$setOnInsert.cashback_allowed).toBe(true);
    expect(allowedOptions).toEqual({ upsert: true });

    const [, prohibited, prohibitedOptions] = writeFor(offerModel, 2);
    expect(prohibited.$setOnInsert.cashback_allowed).toBe(false);
    expect(prohibitedOptions).toEqual({ upsert: true });

    // Unreadable terms: not inserted, but still refreshed if the row exists.
    const [, quiet, quietOptions] = writeFor(offerModel, 3);
    expect(quietOptions).toEqual({ upsert: false });
    expect(quiet.$set.source).toBe('involve');
    expect(quiet.$setOnInsert.cashback_allowed).toBe(null);

    for (const [, update] of offerModel.updateOne.mock.calls as OfferWrite[]) {
      expect(update.$set).not.toHaveProperty('cashback_allowed');
      expect(update.$set).not.toHaveProperty('status');
      expect(update.$set).not.toHaveProperty('disabled');
    }
  });

  it('#3884 > with the rules off, every listed programme is brought in unanswered, as before', async () => {
    delete process.env.PROGRAMME_INTAKE_RULES_ENABLED;
    const { service, offerModel } = setup({ baseline: null, feed: FEED });

    await service.findAll();

    for (const offerId of [1, 2, 3]) {
      const [, update, options] = writeFor(offerModel, offerId);
      expect(options).toEqual({ upsert: true });
      expect(update.$setOnInsert.cashback_allowed).toBe(null);
    }
  });

  it('#3884 > the switch is read on every run, not once when the service is built', async () => {
    delete process.env.PROGRAMME_INTAKE_RULES_ENABLED;
    const { service, offerModel } = setup({ baseline: null, feed: FEED });

    await service.findAll();
    expect(writeFor(offerModel, 3)[2]).toEqual({ upsert: true });

    offerModel.updateOne.mockClear();
    process.env.PROGRAMME_INTAKE_RULES_ENABLED = '1';
    await service.findAll();
    expect(writeFor(offerModel, 3)[2]).toEqual({ upsert: false });
  });

  it('#3884 > a programme born with an answer writes one system activity row; a refresh writes none', async () => {
    process.env.PROGRAMME_INTAKE_RULES_ENABLED = '1';
    // Pinned so the seeded market is TH whatever the shell's INVOLVE_MARKET is.
    process.env.INVOLVE_MARKET = 'TH';
    const { service, offerModel, adminActivity } = setup({
      baseline: null,
      feed: FEED,
    });
    // Mongo reports an upsertedId only when the upsert inserts a new document.
    const stored = new Set<number>();
    offerModel.updateOne.mockImplementation(
      async (filter: Row, _update: unknown, options?: { upsert?: boolean }) => {
        const offerId = (filter as { offer_id: number }).offer_id;
        if (!options?.upsert || stored.has(offerId)) return {};
        stored.add(offerId);
        return { upsertedId: `oid-${offerId}` };
      },
    );

    await service.findAll();

    const written = adminActivity.appendRequiredInTx.mock.calls.map(
      ([row]) => row as Row,
    );
    expect(written).toEqual([
      expect.objectContaining({
        actor_type: 'system',
        actor_id: 'catalogue-sync:involve',
        action: 'offer.cashback_allowed.updated',
        entity_id: 'oid-1',
        metadata: expect.objectContaining({
          cashback_allowed: true,
          market: ['TH'],
        }),
      }),
      expect.objectContaining({
        entity_id: 'oid-2',
        metadata: expect.objectContaining({
          cashback_allowed: false,
          market: ['TH'],
        }),
      }),
    ]);

    adminActivity.appendRequiredInTx.mockClear();
    await service.findAll();
    expect(adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
  });

  it('#4419 > a programme seeded with no countries writes its activity row with no market key', async () => {
    process.env.PROGRAMME_INTAKE_RULES_ENABLED = '1';
    const { service, offerModel, adminActivity } = setup({
      baseline: null,
      feed: [
        {
          offer_id: 4,
          merchant_id: 44,
          offer_name: 'Untagged Shop',
          description: 'Allowed Promotion Methods: Cashback',
          // Non-empty, but no country token: seedInsertCountries seeds nothing.
          countries: ',,,',
        },
      ],
    });
    offerModel.updateOne.mockImplementation(
      async (_filter: Row, _update: unknown, options?: { upsert?: boolean }) =>
        options?.upsert ? { upsertedId: 'oid-4' } : {},
    );

    await service.findAll();

    const [row] = adminActivity.appendRequiredInTx.mock.calls.map(
      ([activity]) => activity as Row,
    );
    expect(row.entity_id).toBe('oid-4');
    expect(row.metadata).toEqual({
      cashback_allowed_before: null,
      cashback_allowed: true,
    });
    expect(row.metadata).not.toHaveProperty('market');
  });

  it('#3884 > on the transactional path the insert and its activity row share one session', async () => {
    process.env.PROGRAMME_INTAKE_RULES_ENABLED = '1';
    const {
      service,
      offerModel,
      adminActivity,
      recordedSessions,
      categoryIntegrity,
    } = setup({
      baseline: null,
      feed: FEED,
    });
    const SESSION = { id: 'txn-1' };
    const integrity = categoryIntegrity as unknown as {
      withNormalWrite: jest.Mock;
      withIntegrityMutationWithTx: jest.Mock;
    };
    integrity.withNormalWrite.mockImplementation(
      ({ enforced }: { enforced: () => unknown }) => enforced(),
    );
    integrity.withIntegrityMutationWithTx.mockImplementation(
      (run: (tx: TransactionToken) => Promise<unknown>) =>
        runOnSession(SESSION, run),
    );
    offerModel.updateOne.mockImplementation(
      async (_filter: Row, _update: unknown, options?: { upsert?: boolean }) =>
        options?.upsert ? { upsertedId: 'oid' } : {},
    );

    await service.findAll();

    expect(writeFor(offerModel, 1)[2]).toEqual({
      upsert: true,
      session: SESSION,
    });
    expect(adminActivity.appendRequiredInTx).toHaveBeenCalledTimes(2);
    expect(recordedSessions).toEqual([SESSION, SESSION]);
  });

  it('#3884 > a programme left out by its terms still counts as listed', async () => {
    process.env.PROGRAMME_INTAKE_RULES_ENABLED = '1';
    const { service, opsAlerts } = setup({ baseline: 100, feed: FEED });

    await service.findAll();

    expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
    expect(opsAlerts.dispatch.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        event: 'ops.affiliate.catalogue_short_list',
        vars: expect.objectContaining({ count: '3' }),
      }),
    );
  });
});
