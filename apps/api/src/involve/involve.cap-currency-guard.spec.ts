import { InvolveService } from './involve.service';
import { MongoInvolveStorageIndexAdapter } from './involve-storage-index.mongo.adapter';
import { MongoInvolveClickWriteAdapter } from './involve-click-write.mongo.adapter';
import { MongoInvolveReadAdapter } from './involve-read.mongo.adapter';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { MongoInvolveMintReservationAdapter } from './involve-mint-reservation.mongo.adapter';
import { MongoInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.mongo.adapter';
import { runOnSession } from './testing/run-on-session';
import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * #5438 (founder decision C, 4 Nov 2026) on the Involve catalogue sync, the
 * partner resync most programs get. While a program has a Max cap or an
 * upsize Max cap, no partner sync may switch its currency between THB and
 * another currency: the sync keeps the old currency, records it, and alerts
 * ops. Behind PROGRAM_CAP_CURRENCY_GUARD_ENABLED: off (as before), `dry-run`
 * (record and alert only), `1` (keep the currency).
 */

const STORED_ID = '6720d0c0ffee000000005438';
const BRAND_ID = '6720d0c0ffee00000000b438';

/** A THB program with caps the admin typed in THB. */
function storedProgram(caps: Record<string, unknown>, currency = 'THB') {
  return {
    _id: STORED_ID,
    brand_id: BRAND_ID,
    source: 'involve',
    offer_id: 5438,
    offer_name: 'Partner campaign',
    currency,
    countries_iso: ['TH'],
    commissions: [{ Commission: '5%' }],
    ...caps,
  };
}

/** The partner now sends the campaign in VND. */
function feedRow(currency: string) {
  return {
    offer_id: 5438,
    merchant_id: 54380,
    offer_name: 'Partner campaign',
    currency,
    commissions: [{ Commission: '5%' }],
  };
}

/** What a Mongo `$gt: 0` sees as a cap: a number above 0. */
function isCap(value: unknown): boolean {
  return typeof value === 'number' && value > 0;
}

function setup(
  stored: Record<string, unknown> | null,
  row: Record<string, unknown>,
  /** Catalogue rows the relink step reads (a relinked card claims its feed id). */
  catalogue: Record<string, unknown>[] = [],
) {
  const offerModel = {
    find: jest.fn(() => {
      let projection = '';
      const query = {
        select: jest.fn((fields: string) => {
          projection = String(fields);
          return query;
        }),
        lean: jest.fn(() =>
          Promise.resolve(
            projection.includes('provider_merchant_id') ? catalogue : [],
          ),
        ),
      };
      return query;
    }),
    findOne: jest.fn(() => {
      const query = {
        select: jest.fn(() => query),
        session: jest.fn(() => query),
        lean: jest.fn(() => ({ exec: () => Promise.resolve(stored) })),
      };
      return query;
    }),
    // The compare-and-set on the program's own row matches only while the
    // stored program has no cap, as Mongo would.
    updateOne: jest.fn(
      (
        filter: Record<string, unknown>,
        _update?: unknown,
        _options?: unknown,
      ) => {
        if ('_id' in filter && 'max_cap' in filter) {
          const matched =
            stored && !isCap(stored.max_cap) && !isCap(stored.upsize_max_cap)
              ? 1
              : 0;
          return Promise.resolve({ matchedCount: matched });
        }
        return Promise.resolve({ upsertedId: null, matchedCount: 1 });
      },
    ),
    updateMany: jest.fn().mockResolvedValue({}),
    exists: jest.fn().mockResolvedValue(null),
  };
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const opsAlerts = {
    dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
  };
  const categoryIntegrity = {
    withNormalWrite: jest.fn(
      ({ legacy }: { legacy: () => unknown; enforced: () => unknown }) =>
        legacy(),
    ),
    withIntegrityMutationWithTx: jest.fn(),
  };
  const service = new InvolveService(
    { get: jest.fn(), set: jest.fn() } as never,
    offerModel as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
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
    new MongoAffiliateCatalogueAdapter(offerModel as never, {} as never),
    new MongoInvolveMintReservationAdapter({} as never),
    new MongoInvolveCatalogueSyncAdapter(offerModel as never, {} as never),
    opsAlerts as never,
    undefined,
    adminActivity as never,
  );
  jest
    .spyOn(service, 'getOfferAll')
    .mockResolvedValue({ data: { data: [row], nextPage: null } } as never);
  return { service, offerModel, adminActivity, opsAlerts, categoryIntegrity };
}

/** The sync's own write for offer 5438: by its id, or through a claimed card's `$or`. */
function syncWrite(offerModel: { updateOne: jest.Mock }) {
  const call = offerModel.updateOne.mock.calls.find(([filter]) => {
    const f = filter as { offer_id?: unknown; $or?: unknown };
    return f.offer_id === 5438 || JSON.stringify(f.$or ?? '').includes('5438');
  });
  return call?.[1] as
    | { $set: Record<string, unknown>; $setOnInsert?: Record<string, unknown> }
    | undefined;
}

/** The compare-and-set writes: by the program's own id, filtered on its caps. */
function guardedWrites(offerModel: { updateOne: jest.Mock }) {
  return offerModel.updateOne.mock.calls.filter(
    ([filter]) =>
      '_id' in (filter as Record<string, unknown>) &&
      'max_cap' in (filter as Record<string, unknown>),
  );
}

function entries(adminActivity: { append: jest.Mock }, action: string) {
  return adminActivity.append.mock.calls
    .map(([entry]) => entry)
    .filter((entry) => entry.action === action);
}

const HELD = 'offer.partner_sync.currency_held';
const HISTORY = 'offer.partner_sync.updated';

/** The ops alerts this guard sends (a short partner list sends its own). */
function heldAlerts(opsAlerts: { dispatch: jest.Mock }) {
  return opsAlerts.dispatch.mock.calls
    .map(([input]) => input)
    .filter((input) => input.event === 'ops.affiliate.partner_currency_held');
}

describe('Involve catalogue sync and a capped program’s currency (#5438)', () => {
  const OLD = { ...process.env };
  beforeEach(() => {
    process.env.TRACKING_LIVENESS_PROBES_ENABLED = 'false';
    delete process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED;
  });
  afterEach(() => {
    process.env = { ...OLD };
    jest.clearAllMocks();
  });

  describe('with PROGRAM_CAP_CURRENCY_GUARD_ENABLED=1', () => {
    beforeEach(() => {
      process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED = '1';
    });

    it('keeps a THB program with a Max cap in THB when the partner sends VND, records it and alerts ops', async () => {
      const { service, offerModel, adminActivity, opsAlerts } = setup(
        storedProgram({ max_cap: 500 }),
        feedRow('VND'),
      );

      await service.findAll();

      const write = syncWrite(offerModel);
      expect(write?.$set).toEqual(
        expect.objectContaining({ commissions: [{ Commission: '5%' }] }),
      );
      expect(write?.$set).not.toHaveProperty('currency');
      // A program deleted since the guard read it is still born with the
      // partner's currency: the upsert seeds it on insert only.
      expect(write?.$setOnInsert).toEqual(
        expect.objectContaining({ currency: 'VND' }),
      );
      // The partner's currency is offered once more, only while no cap is set.
      expect(guardedWrites(offerModel)).toEqual([
        [
          {
            _id: STORED_ID,
            max_cap: { $not: { $gt: 0 } },
            upsize_max_cap: { $not: { $gt: 0 } },
          },
          {
            $set: { currency: 'VND' },
            $unset: { cap_currency: 1, partner_currency_held: 1 },
          },
          {},
        ],
      ]);
      expect(entries(adminActivity, HELD)).toEqual([
        expect.objectContaining({
          actor_type: 'system',
          actor_id: 'catalogue-sync:involve',
          entity_type: 'offer',
          entity_id: STORED_ID,
          summary: expect.stringContaining('kept Partner campaign in THB'),
          metadata: expect.objectContaining({
            dry_run: false,
            source: 'involve',
            offer_id: 5438,
            currency_kept: 'THB',
            partner_currency: 'VND',
            cap_currency: 'THB',
            partner_cap_currency: 'USD',
            max_cap: 500,
            upsize_max_cap: null,
            brand_id: BRAND_ID,
            subject_ids: [BRAND_ID],
            market: 'TH',
          }),
        }),
      ]);
      // No commercial history row claims a currency change that was not made.
      for (const entry of entries(adminActivity, HISTORY)) {
        expect(JSON.stringify(entry.metadata)).not.toContain('"currency"');
      }
      expect(heldAlerts(opsAlerts)).toHaveLength(1);
      expect(heldAlerts(opsAlerts)).toEqual([
        expect.objectContaining({
          event: 'ops.affiliate.partner_currency_held',
          occurrenceId: expect.any(String),
          batchSize: 1,
          vars: expect.objectContaining({
            partner: 'Involve',
            count: '1',
            reason: 'held',
            items: 'Partner campaign: caps in THB while the partner sends VND',
          }),
        }),
      ]);
    });

    it('does the same on a relinked card whose live campaign is the feed row', async () => {
      const { service, offerModel, adminActivity, opsAlerts } = setup(
        storedProgram({ max_cap: 500 }),
        feedRow('VND'),
        [{ _id: STORED_ID, offer_id: 120045, provider_offer_id: 5438 }],
      );

      await service.findAll();

      const claimed = offerModel.updateOne.mock.calls.find(([filter]) =>
        JSON.stringify((filter as { $or?: unknown }).$or ?? '').includes(
          '5438',
        ),
      );
      expect(claimed).toBeDefined();
      const claimedWrite = claimed?.[1] as
        { $set: Record<string, unknown> } | undefined;
      expect(claimedWrite?.$set).toBeDefined();
      expect(claimedWrite?.$set).not.toHaveProperty('currency');
      // Review round 1, L3: the either-id filter can match two rows, so the
      // write takes the row the guard read.
      expect(claimed?.[0]).toEqual(expect.objectContaining({ _id: STORED_ID }));
      expect(guardedWrites(offerModel)).toHaveLength(1);
      expect(entries(adminActivity, HELD)).toEqual([
        expect.objectContaining({ entity_id: STORED_ID }),
      ]);
      // Review round 1, L4: the card's history claims no currency change.
      for (const entry of entries(adminActivity, HISTORY)) {
        expect(JSON.stringify(entry.metadata)).not.toContain('"currency"');
      }
      expect(heldAlerts(opsAlerts)).toHaveLength(1);
    });

    it('on a relinked card inside the transaction, offers the partner currency on the same session', async () => {
      const { service, offerModel, categoryIntegrity } = setup(
        storedProgram({ max_cap: 500 }),
        feedRow('VND'),
        [{ _id: STORED_ID, offer_id: 120045, provider_offer_id: 5438 }],
      );
      const session = { id: 'integrity-session' };
      categoryIntegrity.withNormalWrite.mockImplementation(
        ({ enforced }: { enforced: () => unknown }) => enforced(),
      );
      categoryIntegrity.withIntegrityMutationWithTx.mockImplementation(
        (run: (tx: TransactionToken) => Promise<unknown>) =>
          runOnSession(session, run),
      );

      await service.findAll();

      expect(guardedWrites(offerModel)).toEqual([
        [
          expect.objectContaining({ _id: STORED_ID }),
          expect.anything(),
          { session },
        ],
      ]);
    });

    it('keeps the currency for an upsize Max cap alone', async () => {
      const { service, offerModel, adminActivity } = setup(
        storedProgram({ max_cap: 0, upsize_max_cap: 300 }),
        feedRow('VND'),
      );

      await service.findAll();

      expect(syncWrite(offerModel)?.$set).not.toHaveProperty('currency');
      expect(entries(adminActivity, HELD)).toEqual([
        expect.objectContaining({
          metadata: expect.objectContaining({
            max_cap: 0,
            upsize_max_cap: 300,
          }),
        }),
      ]);
    });

    it('keeps a USD program with a cap in USD when the partner sends THB', async () => {
      const { service, offerModel, adminActivity } = setup(
        storedProgram({ max_cap: 20 }, 'USD'),
        feedRow('THB'),
      );

      await service.findAll();

      expect(syncWrite(offerModel)?.$set).not.toHaveProperty('currency');
      expect(entries(adminActivity, HELD)).toEqual([
        expect.objectContaining({
          metadata: expect.objectContaining({
            currency_kept: 'USD',
            partner_currency: 'THB',
            cap_currency: 'USD',
            partner_cap_currency: 'THB',
          }),
        }),
      ]);
    });

    it('applies the partner currency to a program with no cap, and its history shows the change', async () => {
      const { service, offerModel, adminActivity, opsAlerts } = setup(
        storedProgram({ max_cap: 0, upsize_max_cap: null }),
        feedRow('VND'),
      );

      await service.findAll();

      expect(guardedWrites(offerModel)).toHaveLength(1);
      expect(entries(adminActivity, HELD)).toEqual([]);
      expect(heldAlerts(opsAlerts)).toEqual([]);
      const history = entries(adminActivity, HISTORY);
      expect(history).toHaveLength(1);
      expect(history[0].metadata.changes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field: 'currency',
            from: 'THB',
            to: 'VND',
          }),
        ]),
      );
    });

    it('lets a capped program move between two currencies its caps count the same (VND to USD)', async () => {
      const { service, offerModel, adminActivity } = setup(
        storedProgram({ max_cap: 20 }, 'VND'),
        feedRow('USD'),
      );

      await service.findAll();

      expect(syncWrite(offerModel)?.$set).toHaveProperty('currency', 'USD');
      expect(guardedWrites(offerModel)).toEqual([]);
      expect(entries(adminActivity, HELD)).toEqual([]);
    });

    it('reads a blank stored currency as THB, so blank to THB is no switch', async () => {
      const { service, offerModel, adminActivity } = setup(
        storedProgram({ max_cap: 500 }, ''),
        feedRow('thb'),
      );

      await service.findAll();

      expect(syncWrite(offerModel)?.$set).toHaveProperty('currency', 'thb');
      expect(entries(adminActivity, HELD)).toEqual([]);
    });

    it('records each held program once when the transaction runs its writes again', async () => {
      const { service, adminActivity, opsAlerts, categoryIntegrity } = setup(
        storedProgram({ max_cap: 500 }),
        feedRow('VND'),
      );
      categoryIntegrity.withNormalWrite.mockImplementation(
        ({ enforced }: { enforced: () => unknown }) => enforced(),
      );
      const inside: number[] = [];
      categoryIntegrity.withIntegrityMutationWithTx.mockImplementation(
        async (run: (tx: TransactionToken) => Promise<unknown>) => {
          await runOnSession({ id: 'attempt-1' }, run);
          inside.push(entries(adminActivity, HELD).length);
          return runOnSession({ id: 'attempt-2' }, run);
        },
      );

      await service.findAll();

      // Nothing is recorded inside the transaction, and the retried attempt
      // does not record the program twice.
      expect(inside).toEqual([0]);
      expect(entries(adminActivity, HELD)).toHaveLength(1);
      expect(heldAlerts(opsAlerts)).toHaveLength(1);
    });

    it('records nothing when the transaction aborts', async () => {
      const { service, adminActivity, opsAlerts, categoryIntegrity } = setup(
        storedProgram({ max_cap: 500 }),
        feedRow('VND'),
      );
      categoryIntegrity.withNormalWrite.mockImplementation(
        ({ enforced }: { enforced: () => unknown }) => enforced(),
      );
      categoryIntegrity.withIntegrityMutationWithTx.mockImplementation(
        async (run: (tx: TransactionToken) => Promise<unknown>) => {
          await runOnSession({ id: 'attempt-1' }, run);
          throw new Error('Transaction aborted: nothing was saved');
        },
      );

      await expect(service.findAll()).rejects.toThrow('aborted');

      expect(entries(adminActivity, HELD)).toEqual([]);
      expect(heldAlerts(opsAlerts)).toEqual([]);
    });

    it('also guards the delta sync', async () => {
      const { service, offerModel, adminActivity, opsAlerts } = setup(
        storedProgram({ max_cap: 500 }),
        feedRow('VND'),
      );
      jest.spyOn(service, 'getOffersLastUpdatedRange').mockResolvedValue({
        data: { data: [feedRow('VND')], nextPage: null },
      } as never);

      await service.syncRecentlyUpdatedOffers();

      expect(syncWrite(offerModel)?.$set).not.toHaveProperty('currency');
      expect(entries(adminActivity, HELD)).toHaveLength(1);
      expect(heldAlerts(opsAlerts)).toHaveLength(1);
    });

    it('also reports from the delta sync’s transactional path', async () => {
      const { service, adminActivity, opsAlerts, categoryIntegrity } = setup(
        storedProgram({ max_cap: 500 }),
        feedRow('VND'),
      );
      jest.spyOn(service, 'getOffersLastUpdatedRange').mockResolvedValue({
        data: { data: [feedRow('VND')], nextPage: null },
      } as never);
      categoryIntegrity.withNormalWrite.mockImplementation(
        ({ enforced }: { enforced: () => unknown }) => enforced(),
      );
      categoryIntegrity.withIntegrityMutationWithTx.mockImplementation(
        (run: (tx: TransactionToken) => Promise<unknown>) =>
          runOnSession({ id: 'delta-session' }, run),
      );

      await service.syncRecentlyUpdatedOffers();

      expect(entries(adminActivity, HELD)).toEqual([
        expect.objectContaining({ entity_id: STORED_ID }),
      ]);
      expect(heldAlerts(opsAlerts)).toHaveLength(1);
    });
  });

  describe('with PROGRAM_CAP_CURRENCY_GUARD_ENABLED=dry-run', () => {
    beforeEach(() => {
      process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED = 'dry-run';
    });

    it('saves the partner currency as before, and records and alerts what the guard would keep', async () => {
      const { service, offerModel, adminActivity, opsAlerts } = setup(
        storedProgram({ max_cap: 500 }),
        feedRow('VND'),
      );

      await service.findAll();

      expect(syncWrite(offerModel)?.$set).toHaveProperty('currency', 'VND');
      expect(guardedWrites(offerModel)).toEqual([]);
      expect(entries(adminActivity, HELD)).toEqual([
        expect.objectContaining({
          summary: expect.stringContaining(
            'would keep Partner campaign in THB',
          ),
          metadata: expect.objectContaining({
            dry_run: true,
            currency_kept: 'THB',
            partner_currency: 'VND',
          }),
        }),
      ]);
      expect(heldAlerts(opsAlerts)).toEqual([
        expect.objectContaining({
          event: 'ops.affiliate.partner_currency_held',
          vars: expect.objectContaining({ reason: 'dry_run' }),
        }),
      ]);
    });

    it('records nothing for a program with no cap', async () => {
      const { service, adminActivity, opsAlerts } = setup(
        storedProgram({}),
        feedRow('VND'),
      );

      await service.findAll();

      expect(entries(adminActivity, HELD)).toEqual([]);
      expect(heldAlerts(opsAlerts)).toEqual([]);
    });
  });

  it.each([undefined, '0', 'true', 'TRUE', ' 1', 'dry_run', 'on'])(
    'with the switch %p, writes the partner currency exactly as before',
    async (value) => {
      if (value !== undefined) {
        process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED = value;
      }
      const { service, offerModel, adminActivity, opsAlerts } = setup(
        storedProgram({ max_cap: 500 }),
        feedRow('VND'),
      );

      await service.findAll();

      expect(syncWrite(offerModel)?.$set).toHaveProperty('currency', 'VND');
      expect(guardedWrites(offerModel)).toEqual([]);
      expect(entries(adminActivity, HELD)).toEqual([]);
      expect(heldAlerts(opsAlerts)).toEqual([]);
    },
  );
});
