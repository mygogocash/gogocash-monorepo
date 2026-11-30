import { MongoOptimiseAdapter } from './optimise.mongo.adapter';
import { OptimiseService } from './optimise.service';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';

/**
 * #5438 (founder decision C, 4 Nov 2026) on the Optimise catalogue sync
 * (latent: no Optimise API access today, #5525). While a program has a Max cap
 * or an upsize Max cap, the sync keeps its currency when the partner switches
 * it between THB and another currency.
 */

const STORED_ID = '6720d0c0ffee000000005440';

const CAPPED_THB_PROGRAM = {
  _id: STORED_ID,
  brand_id: '6720d0c0ffee00000000b440',
  source: 'optimise',
  offer_id: 5440,
  offer_name: 'Optimise campaign',
  currency: 'THB',
  upsize_max_cap: 250,
};

const CAMPAIGN = {
  productId: 5440,
  name: 'Optimise campaign',
  status: 'live',
  advertiserId: '779',
  currencyCode: 'SGD',
  commission: { value: '4%', type: 'CPS' },
};

function isCap(value: unknown): boolean {
  return typeof value === 'number' && value > 0;
}

function makeService(stored: Record<string, unknown> | null) {
  const offerModel = {
    updateOne: jest.fn((filter: Record<string, unknown>) => {
      if ('_id' in filter && 'max_cap' in filter) {
        const matched =
          stored && !isCap(stored.max_cap) && !isCap(stored.upsize_max_cap)
            ? 1
            : 0;
        return Promise.resolve({ matchedCount: matched });
      }
      return Promise.resolve({ upsertedId: null, matchedCount: 1 });
    }),
    updateMany: jest.fn().mockResolvedValue({}),
    find: jest.fn(() => ({ lean: () => Promise.resolve([]) })),
    findOne: jest.fn(() => {
      const query = {
        select: jest.fn(() => query),
        lean: jest.fn(() => ({ exec: () => Promise.resolve(stored) })),
      };
      return query;
    }),
  };
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const opsAlerts = {
    dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
  };
  const service = new OptimiseService(
    new MongoOptimiseAdapter(
      offerModel as never,
      {} as never,
      new MongoAffiliateCatalogueAdapter(offerModel as never, {} as never),
      undefined,
    ),
    adminActivity as never,
    opsAlerts as never,
  );
  jest
    .spyOn(service, 'fetchCampaignFeed')
    .mockResolvedValue({ campaigns: [CAMPAIGN], complete: false } as never);
  return { service, offerModel, adminActivity, opsAlerts };
}

function syncWrite(offerModel: { updateOne: jest.Mock }) {
  const call = offerModel.updateOne.mock.calls.find(
    ([filter]) => (filter as { offer_id?: unknown }).offer_id === 5440,
  );
  return call?.[1] as
    | { $set: Record<string, unknown>; $setOnInsert?: Record<string, unknown> }
    | undefined;
}

function entries(adminActivity: { append: jest.Mock }, action: string) {
  return adminActivity.append.mock.calls
    .map(([entry]) => entry)
    .filter((entry) => entry.action === action);
}

/** The ops alerts this guard sends (a short partner list sends its own). */
function heldAlerts(opsAlerts: { dispatch: jest.Mock }) {
  return opsAlerts.dispatch.mock.calls
    .map(([input]) => input)
    .filter((input) => input.event === 'ops.affiliate.partner_currency_held');
}

describe('Optimise catalogue sync and a capped program’s currency (#5438)', () => {
  const OLD = { ...process.env };
  beforeEach(() => {
    delete process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED;
  });
  afterEach(() => {
    process.env = { ...OLD };
  });

  it('with the switch on, keeps a THB program with an upsize Max cap in THB, records it and alerts ops', async () => {
    process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED = '1';
    const { service, offerModel, adminActivity, opsAlerts } =
      makeService(CAPPED_THB_PROGRAM);

    await service.syncOffers();

    expect(syncWrite(offerModel)?.$set).not.toHaveProperty('currency');
    expect(syncWrite(offerModel)?.$setOnInsert).toEqual(
      expect.objectContaining({ currency: 'SGD' }),
    );
    expect(offerModel.updateOne).toHaveBeenCalledWith(
      {
        _id: STORED_ID,
        max_cap: { $not: { $gt: 0 } },
        upsize_max_cap: { $not: { $gt: 0 } },
      },
      {
        $set: { currency: 'SGD' },
        $unset: { cap_currency: 1, partner_currency_held: 1 },
      },
      {},
    );
    expect(entries(adminActivity, 'offer.partner_sync.currency_held')).toEqual([
      expect.objectContaining({
        actor_id: 'catalogue-sync:optimise',
        entity_id: STORED_ID,
        metadata: expect.objectContaining({
          source: 'optimise',
          currency_kept: 'THB',
          partner_currency: 'SGD',
          upsize_max_cap: 250,
        }),
      }),
    ]);
    for (const entry of entries(adminActivity, 'offer.partner_sync.updated')) {
      expect(JSON.stringify(entry.metadata)).not.toContain('"currency"');
    }
    expect(heldAlerts(opsAlerts)).toEqual([
      expect.objectContaining({
        event: 'ops.affiliate.partner_currency_held',
        vars: expect.objectContaining({ partner: 'Optimise', reason: 'held' }),
      }),
    ]);
  });

  it('with the switch on, applies the partner currency to a program with no cap, and its history shows it', async () => {
    process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED = '1';
    const { service, adminActivity, opsAlerts } = makeService({
      ...CAPPED_THB_PROGRAM,
      upsize_max_cap: 0,
    });

    await service.syncOffers();

    expect(entries(adminActivity, 'offer.partner_sync.currency_held')).toEqual(
      [],
    );
    expect(heldAlerts(opsAlerts)).toEqual([]);
    const history = entries(adminActivity, 'offer.partner_sync.updated');
    expect(history).toHaveLength(1);
    expect(history[0].metadata.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'currency', from: 'THB', to: 'SGD' }),
      ]),
    );
  });

  it('with the switch off, writes the partner currency as before', async () => {
    const { service, offerModel, adminActivity, opsAlerts } =
      makeService(CAPPED_THB_PROGRAM);

    await service.syncOffers();

    expect(syncWrite(offerModel)?.$set).toHaveProperty('currency', 'SGD');
    expect(offerModel.updateOne).toHaveBeenCalledTimes(1);
    expect(entries(adminActivity, 'offer.partner_sync.currency_held')).toEqual(
      [],
    );
    expect(heldAlerts(opsAlerts)).toEqual([]);
  });
});
