import { MongoAccesstradeAdapter } from './accesstrade.mongo.adapter';
import { AccesstradeService } from './accesstrade.service';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';

/**
 * #5438 (founder decision C, 4 Nov 2026) on the AccessTrade catalogue sync:
 * while a program has a Max cap or an upsize Max cap, the sync keeps its
 * currency when the partner switches it between THB and another currency.
 * The stored program is read only while the switch is not off, so an off run
 * makes exactly the reads and writes it made before.
 */

const STORED_ID = '6720d0c0ffee000000005439';

const CAPPED_THB_PROGRAM = {
  _id: STORED_ID,
  brand_id: '6720d0c0ffee00000000b439',
  source: 'accesstrade',
  offer_id: 5439,
  offer_name: 'AccessTrade campaign',
  currency: 'THB',
  max_cap: 500,
};

const CAMPAIGN = {
  id: 5439,
  name: 'AccessTrade campaign',
  status: 'RUNNING',
  currency: 'JPY',
  defaultRewards: [{ type: 'CPA_SALES', reward: '5%' }],
};

function isCap(value: unknown): boolean {
  return typeof value === 'number' && value > 0;
}

function makeService(stored: Record<string, unknown> | null) {
  const selected: unknown[] = [];
  const findOne = jest.fn(() => {
    const query = {
      select: jest.fn((fields: unknown) => {
        selected.push(fields);
        return query;
      }),
      lean: jest.fn(() => ({ exec: () => Promise.resolve(stored) })),
    };
    return query;
  });
  const offerModel = {
    updateOne: jest.fn((filter: Record<string, unknown>) => {
      if ('_id' in filter && 'max_cap' in filter) {
        const matched =
          stored && !isCap(stored.max_cap) && !isCap(stored.upsize_max_cap)
            ? 1
            : 0;
        return Promise.resolve({ matchedCount: matched });
      }
      return Promise.resolve({ matchedCount: 1 });
    }),
    updateMany: jest.fn().mockResolvedValue({}),
    find: jest.fn().mockReturnValue({
      limit: () => ({ lean: () => Promise.resolve([]) }),
      lean: () => Promise.resolve([]),
    }),
    findOne,
  };
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const opsAlerts = {
    dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
  };
  const service = new AccesstradeService(
    new MongoAccesstradeAdapter(
      offerModel as never,
      {} as never,
      new MongoAffiliateCatalogueAdapter(offerModel as never, {} as never),
      undefined,
    ),
    adminActivity as never,
    opsAlerts as never,
  );
  jest
    .spyOn(
      service as never as Record<string, jest.Mock>,
      'fetchAllCampaigns' as never,
    )
    .mockResolvedValue([CAMPAIGN] as never);
  return { service, offerModel, adminActivity, opsAlerts, selected };
}

function syncWrite(offerModel: { updateOne: jest.Mock }) {
  const call = offerModel.updateOne.mock.calls.find(
    ([filter]) => (filter as { offer_id?: unknown }).offer_id === 5439,
  );
  return call?.[1] as
    | { $set: Record<string, unknown>; $setOnInsert?: Record<string, unknown> }
    | undefined;
}

function held(adminActivity: { append: jest.Mock }) {
  return adminActivity.append.mock.calls
    .map(([entry]) => entry)
    .filter((entry) => entry.action === 'offer.partner_sync.currency_held');
}

/** The ops alerts this guard sends (a short partner list sends its own). */
function heldAlerts(opsAlerts: { dispatch: jest.Mock }) {
  return opsAlerts.dispatch.mock.calls
    .map(([input]) => input)
    .filter((input) => input.event === 'ops.affiliate.partner_currency_held');
}

describe('AccessTrade catalogue sync and a capped program’s currency (#5438)', () => {
  const OLD = { ...process.env };
  beforeEach(() => {
    delete process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED;
    delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
  });
  afterEach(() => {
    process.env = { ...OLD };
  });

  it('with the switch on, keeps a capped THB program in THB, records it and alerts ops', async () => {
    process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED = '1';
    const { service, offerModel, adminActivity, opsAlerts, selected } =
      makeService(CAPPED_THB_PROGRAM);

    await service.syncOffers();

    expect(offerModel.findOne).toHaveBeenCalledWith({
      source: 'accesstrade',
      offer_id: 5439,
    });
    expect(String(selected[0]).split(' ')).toEqual(
      expect.arrayContaining([
        '_id',
        'currency',
        'max_cap',
        'upsize_max_cap',
        'brand_id',
        'offer_name',
      ]),
    );
    expect(syncWrite(offerModel)?.$set).not.toHaveProperty('currency');
    // A program deleted since the guard read it is still born with the
    // partner's currency: the upsert seeds it on insert only.
    expect(syncWrite(offerModel)?.$setOnInsert).toEqual(
      expect.objectContaining({ currency: 'JPY', status: 'pending_review' }),
    );
    expect(offerModel.updateOne).toHaveBeenCalledWith(
      {
        _id: STORED_ID,
        max_cap: { $not: { $gt: 0 } },
        upsize_max_cap: { $not: { $gt: 0 } },
      },
      {
        $set: { currency: 'JPY' },
        $unset: { cap_currency: 1, partner_currency_held: 1 },
      },
      {},
    );
    expect(held(adminActivity)).toEqual([
      expect.objectContaining({
        actor_id: 'catalogue-sync:accesstrade',
        entity_id: STORED_ID,
        summary: expect.stringContaining('AccessTrade'),
        metadata: expect.objectContaining({
          dry_run: false,
          source: 'accesstrade',
          currency_kept: 'THB',
          partner_currency: 'JPY',
        }),
      }),
    ]);
    expect(heldAlerts(opsAlerts)).toEqual([
      expect.objectContaining({
        event: 'ops.affiliate.partner_currency_held',
        vars: expect.objectContaining({
          partner: 'AccessTrade',
          count: '1',
          reason: 'held',
        }),
      }),
    ]);
  });

  it('with the switch on, applies the partner currency to a program with no cap', async () => {
    process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED = '1';
    const { service, offerModel, adminActivity, opsAlerts } = makeService({
      ...CAPPED_THB_PROGRAM,
      max_cap: null,
    });

    await service.syncOffers();

    expect(syncWrite(offerModel)?.$set).not.toHaveProperty('currency');
    expect(offerModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: STORED_ID }),
      {
        $set: { currency: 'JPY' },
        $unset: { cap_currency: 1, partner_currency_held: 1 },
      },
      {},
    );
    expect(held(adminActivity)).toEqual([]);
    expect(heldAlerts(opsAlerts)).toEqual([]);
  });

  it('with the switch on, settles nothing when the upsert inserted the program again', async () => {
    // Review round 1, L2: the program was deleted after the guard read it, so
    // the upsert inserts it again with the partner currency ($setOnInsert).
    process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED = '1';
    const { service, offerModel, adminActivity, opsAlerts } =
      makeService(CAPPED_THB_PROGRAM);
    offerModel.updateOne.mockImplementation(() =>
      Promise.resolve({ upsertedId: 'reinserted', matchedCount: 0 }),
    );

    await service.syncOffers();

    expect(syncWrite(offerModel)?.$setOnInsert).toEqual(
      expect.objectContaining({ currency: 'JPY' }),
    );
    expect(offerModel.updateOne).toHaveBeenCalledTimes(1);
    expect(held(adminActivity)).toEqual([]);
    expect(heldAlerts(opsAlerts)).toEqual([]);
  });

  it('with the switch on, guards nothing on a campaign it inserts', async () => {
    process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED = '1';
    const { service, offerModel, adminActivity } = makeService(null);

    await service.syncOffers();

    expect(syncWrite(offerModel)?.$set).toHaveProperty('currency', 'JPY');
    expect(held(adminActivity)).toEqual([]);
  });

  it('with dry-run, writes as before and records what the guard would keep', async () => {
    process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED = 'dry-run';
    const { service, offerModel, adminActivity, opsAlerts } =
      makeService(CAPPED_THB_PROGRAM);

    await service.syncOffers();

    expect(syncWrite(offerModel)?.$set).toHaveProperty('currency', 'JPY');
    expect(held(adminActivity)).toEqual([
      expect.objectContaining({
        metadata: expect.objectContaining({ dry_run: true }),
      }),
    ]);
    expect(heldAlerts(opsAlerts)).toHaveLength(1);
  });

  it('with the switch off, reads no stored program and writes the partner currency as before', async () => {
    const { service, offerModel, adminActivity, opsAlerts } =
      makeService(CAPPED_THB_PROGRAM);

    await service.syncOffers();

    expect(offerModel.findOne).not.toHaveBeenCalled();
    expect(syncWrite(offerModel)?.$set).toHaveProperty('currency', 'JPY');
    expect(syncWrite(offerModel)?.$setOnInsert).not.toHaveProperty('currency');
    expect(offerModel.updateOne).toHaveBeenCalledTimes(1);
    expect(held(adminActivity)).toEqual([]);
    expect(heldAlerts(opsAlerts)).toEqual([]);
  });
});
