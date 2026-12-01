import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionPort } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { OfferCreatePort } from './offer-create.port';

/**
 * The admin offer create port's contract (#6463 Part 16): what every adapter
 * of `OfferCreatePort` keeps, written against the port only. It runs on a
 * real replica set (`offer-create.port.contract.mongo.spec.ts`) and on the
 * in-memory stand-in (`offer-create.port.contract.fake.spec.ts`, which CI
 * runs).
 *
 * - **`create`:** the answer is the offer as stored, compared whole with the
 *   row read back outside the port (types included: the store's id, dates),
 *   with every field given, the fill-ins the offer schema declares, the write
 *   time and `__v` 0. A given `_id` is kept; with none the store gives one.
 *   In a run the offer is stored when the run commits, unseen outside it
 *   before, and not stored when the run fails. A unique key that refuses it
 *   (its `_id`, or `source` and `offer_id`) is the store's own error outside a
 *   run, and `DuplicateKeyError` in one, which ends the run even when the
 *   caller goes on; an offer that matches every unique key but one is stored.
 * - **`committedOffer`:** the offer with the id asked, read whole, with what
 *   the schema declares for a field it does not store; each read
 *   stores a row directly below and directly above the asked id first, so a
 *   store that seeks the nearest row fails, and a miss asks for an id between
 *   two stored ones. It reads what runs committed, not what a run still holds.
 * - **A store failure throws:** every method rejects with the store's error
 *   against the broken store; none answers null.
 *
 * The clock is frozen, so the write time is known on every store. A contract
 * never names a store's error class: the harness says which error is which.
 */

type Row = Record<string, unknown>;

export type OfferCreateHarness = {
  port: () => OfferCreatePort;
  transactions: () => TransactionPort;
  reset: () => Promise<void>;
  /** Stores offers outside the port, in this order (each names its `_id`). */
  insert: (rows: Row[]) => Promise<void>;
  /** Every stored offer, as stored, in `_id` order. */
  stored: () => Promise<Row[]>;
  /** The store's id for 24 hex characters. */
  idOf: (hex: string) => unknown;
  /** The port over a store whose every read fails and every write is refused. */
  brokenPort: () => OfferCreatePort;
  isStoreDownError: (error: unknown) => boolean;
  /** The store's own error for a unique key that refused a write. */
  isStoreDuplicate: (error: unknown) => boolean;
};

/** The frozen clock: every write in the contract happens at this time. */
const WRITTEN_AT = new Date('2026-11-22T03:04:05.006Z');
/** A date a new programme stores as given, distinct from the write time. */
const STAMPED_AT = new Date('2026-11-21T08:09:10.011Z');

/**
 * What the offer schema declares for a field an offer does not store
 * (`schemas/offer.schema.ts`): a create stores each one its fields do not
 * name, and a read of an offer that lacks one answers it (a hydrated read
 * fills it in, as `findById` did before the move). `POST /offer` answers
 * these today (`recorded/offer-create/02-enforced-no-key-no-urls.json`).
 */
const SCHEMA_DEFAULTS: Readonly<Row> = {
  merchant_domains: [],
  is_require_approval: 0,
  tracking_period_mode: 'auto',
  flow_type: 'three_step',
  marketplace_store_offer: false,
  countries_iso: [],
  commissions: [],
  special_commissions: [],
  extra_point: 1,
  product_type: [],
  upsize_start_date: null,
  upsize_end_date: null,
  upsize_start_time: null,
  upsize_end_time: null,
  upsize_special_commission: null,
  upsize_max_cap: null,
  partner_availability: 'unknown',
  partner_last_sync_state: 'never',
  affiliate_network_id: null,
  deeplink_store_id: null,
  status: 'approved',
  is_global: false,
  is_platform: false,
  competitor_rates: [],
};

const ID = {
  below: '646316c0ffee000000000001',
  wanted: '646316c0ffee000000000002',
  above: '646316c0ffee000000000003',
  between: '646316c0ffee000000000005',
  farBelow: '646316c0ffee000000000004',
  farAbove: '646316c0ffee000000000006',
};

/** A new programme's fields, as `OfferService.createAdminOffer` sends them. */
function newOffer(extra: Row = {}): Row {
  return {
    offer_id: 4646161,
    merchant_id: 4646161,
    offer_name: 'Contract Shop - CPS',
    offer_name_display: 'Contract Shop',
    description: '',
    preview_url: 'https://track.example/contract',
    currency: 'THB',
    logo: 'https://media.example/brands/contract-logo.png',
    lookup_value: 'contract_shop',
    validation_terms: 30,
    payment_terms: 60,
    datetime_updated: STAMPED_AT,
    datetime_created: STAMPED_AT,
    marketplace_store_offer: true,
    categories: 'Shopping',
    countries: 'Thailand',
    countries_iso: ['TH'],
    commissions: [],
    special_commissions: [],
    tracking_link: 'https://track.example/contract',
    commission_tracking: 'CPS',
    tracking_type: 'link',
    directory_page: 'https://track.example/contract',
    banner: '',
    disabled: true,
    commission_store: 7.5,
    max_cap: null,
    extra_store: false,
    extra_point: 1,
    product_type: [],
    source: 'manual',
    status: 'approved',
    is_global: false,
    is_platform: false,
    categories_normalized: 'shopping',
    custom_terms: 'Contract terms',
    ...extra,
  };
}

/** A stored offer, written outside the port. */
function storedOffer(id: unknown, offerId: number, extra: Row = {}): Row {
  return {
    _id: id,
    offer_id: offerId,
    merchant_id: offerId,
    offer_name: `Stored ${offerId}`,
    source: 'manual',
    status: 'approved',
    disabled: false,
    countries_iso: ['TH'],
    createdAt: STAMPED_AT,
    updatedAt: STAMPED_AT,
    __v: 0,
    ...extra,
  };
}

/** The offer as stored after `create(fields)`: what every store answers. */
function asStored(fields: Row, id: unknown): Row {
  return {
    ...SCHEMA_DEFAULTS,
    ...fields,
    _id: id,
    createdAt: WRITTEN_AT,
    updatedAt: WRITTEN_AT,
    __v: 0,
  };
}

/**
 * Settles `promise` and returns what it rejected with. A promise that
 * fulfils fails here, so an adapter that swallows the error cannot pass.
 */
async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    (value) => {
      throw new Error(
        `expected a rejection, got ${String(JSON.stringify(value)).slice(0, 200)}`,
      );
    },
    (error: unknown) => error,
  );
}

export function describeOfferCreatePortContract(
  name: string,
  harness: () => OfferCreateHarness,
): void {
  describe(`OfferCreatePort contract: ${name}`, () => {
    let h: OfferCreateHarness;

    beforeEach(async () => {
      h = harness();
      jest.useFakeTimers({
        now: WRITTEN_AT,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      await h.reset();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    const byId = async (id: unknown) =>
      (await h.stored()).find((row) => String(row._id) === String(id));

    describe('create, outside a run', () => {
      it('stores the offer and answers it as stored: every field given, the schema fill-ins, the write time and __v 0', async () => {
        await h.insert([storedOffer(h.idOf(ID.below), 11)]);
        const fields = newOffer();

        const answer = await h.port().create(fields, null);

        expectPlainRow(answer);
        expect(answer._id).toBeDefined();
        expect(String(answer._id)).toMatch(/^[0-9a-f]{24}$/);
        const stored = await byId(answer._id);
        expect(answer).toStrictEqual(stored);
        expect(answer).toStrictEqual(asStored(fields, stored?._id));
        expect(answer.datetime_created).toBeInstanceOf(Date);
        expect(answer.createdAt).toBeInstanceOf(Date);
        expect(await h.stored()).toHaveLength(2);
      });

      it('keeps the _id it is given, as the store id', async () => {
        const id = h.idOf(ID.wanted);

        const answer = await h.port().create(newOffer({ _id: id }), null);

        expect(answer._id).toStrictEqual(id);
        expect(await h.stored()).toStrictEqual([
          asStored(newOffer({ _id: id }), id),
        ]);
      });

      it('stores a field the schema does not declare as nothing', async () => {
        const id = h.idOf(ID.wanted);

        const answer = await h
          .port()
          .create(newOffer({ _id: id, not_declared: 'dropped' }), null);

        expect(answer).not.toHaveProperty('not_declared');
        expect(await byId(id)).not.toHaveProperty('not_declared');
      });

      it("a stored _id refuses the offer with the store's own error, and nothing changes", async () => {
        const id = h.idOf(ID.wanted);
        const existing = storedOffer(id, 12);
        await h.insert([existing]);
        const before = await h.stored();

        const error = await rejectionOf(
          h.port().create(newOffer({ _id: id, offer_id: 999 }), null),
        );

        expect(h.isStoreDuplicate(error)).toBe(true);
        expect(error).not.toBeInstanceOf(DuplicateKeyError);
        expect(await h.stored()).toStrictEqual(before);
      });

      it("a stored source and offer_id refuse the offer with the store's own error, and nothing changes", async () => {
        await h.insert([storedOffer(h.idOf(ID.below), 4646161)]);
        const before = await h.stored();

        const error = await rejectionOf(
          h.port().create(newOffer({ _id: h.idOf(ID.wanted) }), null),
        );

        expect(h.isStoreDuplicate(error)).toBe(true);
        expect(error).not.toBeInstanceOf(DuplicateKeyError);
        expect(await h.stored()).toStrictEqual(before);
      });

      it('an offer that matches a stored one on every unique key but one is stored', async () => {
        // Same offer_id, another source; same source, another offer_id.
        await h.insert([
          storedOffer(h.idOf(ID.below), 4646161, { source: 'involve' }),
          storedOffer(h.idOf(ID.above), 4646162),
        ]);

        const answer = await h
          .port()
          .create(newOffer({ _id: h.idOf(ID.wanted) }), null);

        expect(await h.stored()).toHaveLength(3);
        expect(await byId(ID.wanted)).toStrictEqual(answer);
      });
    });

    describe('create, in a run', () => {
      it('is stored when the run commits, and answered as stored', async () => {
        const id = h.idOf(ID.wanted);
        await h.insert([storedOffer(h.idOf(ID.below), 11)]);

        const answer = await h
          .transactions()
          .run((tx) => h.port().create(newOffer({ _id: id }), tx));

        expectPlainRow(answer);
        expect(answer).toStrictEqual(asStored(newOffer({ _id: id }), id));
        expect(await byId(id)).toStrictEqual(answer);
        expect(await h.stored()).toHaveLength(2);
      });

      it('is not seen outside the run before the run commits', async () => {
        const id = h.idOf(ID.wanted);
        let seenOutside: Row[] | undefined;

        await h.transactions().run(async (tx) => {
          await h.port().create(newOffer({ _id: id }), tx);
          seenOutside = await h.stored();
        });

        expect(seenOutside).toEqual([]);
        expect(await h.stored()).toHaveLength(1);
      });

      it('is not stored when the run fails after it', async () => {
        await h.insert([storedOffer(h.idOf(ID.below), 11)]);
        const before = await h.stored();
        const failure = new Error('the run fails after the create');

        const error = await rejectionOf(
          h.transactions().run(async (tx) => {
            await h.port().create(newOffer({ _id: h.idOf(ID.wanted) }), tx);
            throw failure;
          }),
        );

        expect(error).toBe(failure);
        expect(await h.stored()).toStrictEqual(before);
      });

      it('a unique key that refuses it ends the run with DuplicateKeyError after one attempt, and nothing of the run is stored', async () => {
        await h.insert([storedOffer(h.idOf(ID.above), 4646161)]);
        const before = await h.stored();
        let attempts = 0;

        const error = await rejectionOf(
          h.transactions().run(async (tx) => {
            attempts += 1;
            await h
              .port()
              .create(
                newOffer({ _id: h.idOf(ID.below), offer_id: 4646100 }),
                tx,
              );
            await h.port().create(newOffer({ _id: h.idOf(ID.wanted) }), tx);
          }),
        );

        expect(error).toBeInstanceOf(DuplicateKeyError);
        expect(h.isStoreDuplicate((error as DuplicateKeyError).cause)).toBe(
          true,
        );
        expect(attempts).toBe(1);
        expect(await h.stored()).toStrictEqual(before);
      });

      it('a duplicate the caller swallows still ends the run with DuplicateKeyError, and nothing is stored', async () => {
        const id = h.idOf(ID.wanted);
        await h.insert([storedOffer(id, 12)]);
        const before = await h.stored();

        const error = await rejectionOf(
          h.transactions().run(async (tx) => {
            await h
              .port()
              .create(
                newOffer({ _id: h.idOf(ID.below), offer_id: 4646100 }),
                tx,
              );
            await h
              .port()
              .create(newOffer({ _id: id }), tx)
              .catch(() => undefined);
          }),
        );

        expect(error).toBeInstanceOf(DuplicateKeyError);
        expect(await h.stored()).toStrictEqual(before);
      });
    });

    describe('committedOffer', () => {
      it('answers the offer with that id, every stored field as stored', async () => {
        const wanted = asStored(
          newOffer({ _id: h.idOf(ID.wanted), offer_id: 22 }),
          h.idOf(ID.wanted),
        );
        // The rows directly below and above the asked id are stored first.
        await h.insert([
          asStored(
            newOffer({ _id: h.idOf(ID.below), offer_id: 21 }),
            h.idOf(ID.below),
          ),
          asStored(
            newOffer({ _id: h.idOf(ID.above), offer_id: 23 }),
            h.idOf(ID.above),
          ),
          wanted,
        ]);

        const answer = await h.port().committedOffer(ID.wanted);

        expectPlainRow(answer);
        expect(answer).toStrictEqual(wanted);
      });

      it('fills in what the schema declares for each field the offer does not store', async () => {
        const wanted = storedOffer(h.idOf(ID.wanted), 22);
        await h.insert([
          storedOffer(h.idOf(ID.below), 21),
          storedOffer(h.idOf(ID.above), 23),
          wanted,
        ]);

        const answer = await h.port().committedOffer(ID.wanted);

        expect(answer).toStrictEqual({ ...SCHEMA_DEFAULTS, ...wanted });
        expect(await byId(ID.wanted)).toStrictEqual(wanted);
      });

      it('answers null for an id no offer has, between two stored ids', async () => {
        await h.insert([
          storedOffer(h.idOf(ID.farBelow), 21),
          storedOffer(h.idOf(ID.farAbove), 23),
        ]);

        expect(await h.port().committedOffer(ID.between)).toBeNull();
      });

      it('reads what a run committed, and not what a run still holds', async () => {
        const id = h.idOf(ID.wanted);
        let readInside: unknown = 'not read';

        await h.transactions().run(async (tx) => {
          await h.port().create(newOffer({ _id: id }), tx);
          readInside = await h.port().committedOffer(ID.wanted);
        });

        expect(readInside).toBeNull();
        expect(await h.port().committedOffer(ID.wanted)).toStrictEqual(
          asStored(newOffer({ _id: id }), id),
        );
      });

      it('reads an offer the port created as the create answered it', async () => {
        const created = await h
          .port()
          .create(newOffer({ _id: h.idOf(ID.wanted) }), null);

        expect(await h.port().committedOffer(ID.wanted)).toStrictEqual(created);
      });
    });

    describe('a store failure throws', () => {
      it('create outside a run rejects with the store error', async () => {
        const error = await rejectionOf(
          h.brokenPort().create(newOffer({ _id: h.idOf(ID.wanted) }), null),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });

      it('create in a run rejects with the store error, and the run with it', async () => {
        const error = await rejectionOf(
          h
            .transactions()
            .run((tx) =>
              h.brokenPort().create(newOffer({ _id: h.idOf(ID.wanted) }), tx),
            ),
        );
        expect(h.isStoreDownError(error)).toBe(true);
        expect(await h.stored()).toEqual([]);
      });

      it('committedOffer rejects with the store error, never null', async () => {
        const error = await rejectionOf(
          h.brokenPort().committedOffer(ID.wanted),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });
  });
}
