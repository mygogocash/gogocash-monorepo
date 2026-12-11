import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionPort } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import { storedMediaAsset } from 'src/test-support/stored-media-asset';

import type { BrandWritePort } from './brand-write.port';

/**
 * The brand write port's contract (#6464 Part 5): what every adapter of
 * `BrandWritePort` keeps, written against the port only. It runs on a real
 * replica set (`brand-write.port.contract.mongo.spec.ts`) and on the
 * in-memory stand-in (`brand-write.port.contract.fake.spec.ts`, which CI
 * runs).
 *
 * - **`createBrand`:** the answer is the brand as stored, compared whole with
 *   the row read back outside the port (types included), with every field
 *   given, the schema's fill-ins, the write time and `__v` 0. A given `_id`
 *   is kept. In a run the brand is stored when the run commits, unseen
 *   outside it before, and not stored when the run fails. A unique key that
 *   refuses it (`_id`, `brand_slug`, `shop_slug`) is the store's own error,
 *   outside a run and in one (never `DuplicateKeyError`); the run's owner
 *   then ends the run, and nothing of it is stored.
 * - **`setBrandMedia`:** sets the given fields on that brand only, keeps the
 *   rest, answers the brand after the write, refuses a value the schema
 *   refuses, answers null for an id no brand has, and writes in the run.
 * - **`setShopFields`** (#6464 Part K5): sets the given fields on that brand
 *   only, keeps the rest, answers the brand after the write as stored (no
 *   fill-ins), stores no undeclared field, answers null for an id no brand
 *   has, and a shop slug another brand holds is the store's own error.
 * - **`committedBrand`:** the brand with that id, whole, with what the schema
 *   declares for a field it does not store; decoys directly below and above
 *   the asked id are stored first, and a miss asks for an id between two
 *   stored ones. It reads what runs committed, not what a run still holds.
 * - **A store failure throws:** every method rejects with the store's error
 *   against the broken store; none answers null.
 *
 * The clock is frozen, so the write time is known on every store. A contract
 * never names a store's error class: the harness says which error is which.
 */

type Row = Record<string, unknown>;

export type BrandWriteHarness = {
  port: () => BrandWritePort;
  transactions: () => TransactionPort;
  reset: () => Promise<void>;
  /** Stores brands outside the port, in this order (each names its `_id`). */
  insert: (rows: Row[]) => Promise<void>;
  /** Every stored brand, as stored, in `_id` order. */
  stored: () => Promise<Row[]>;
  /** The store's id for 24 hex characters. */
  idOf: (hex: string) => unknown;
  /** The port over a store whose every read fails and every write is refused. */
  brokenPort: () => BrandWritePort;
  isStoreDownError: (error: unknown) => boolean;
  /** The store's own error for a unique key that refused a write. */
  isStoreDuplicate: (error: unknown) => boolean;
  /** The error for a value the brand schema refuses. */
  isRefusedValue: (error: unknown) => boolean;
  /**
   * True on PostgreSQL, where `0032_brands.sql` omits Mongoose's `__v`
   * version key (nothing in the port row types reads it).
   */
  omitVersion?: boolean;
};

/** The frozen clock: every write in the contract happens at this time. */
const WRITTEN_AT = new Date('2026-12-05T03:04:05.006Z');
/** The time stored on brands written outside the port. */
const STAMPED_AT = new Date('2026-12-01T08:09:10.011Z');

/**
 * What the brand schema declares for a field a brand does not store
 * (`schemas/brand.schema.ts`; `new Model({}).toObject()` on Mongoose 9).
 * A create stores each one its fields do not name, and a read of a brand
 * that lacks one answers it (a hydrated read fills it in).
 */
const SCHEMA_DEFAULTS: Readonly<Row> = {
  is_global: false,
  categories: [],
  shop_status: 'draft',
  shop_visible: false,
  fulfillment_owner: 'gogocash',
  disabled: false,
  route_mode: 'legacy',
};

const ID = {
  below: '646416c0ffee000000000001',
  wanted: '646416c0ffee000000000002',
  above: '646416c0ffee000000000003',
  farBelow: '646416c0ffee000000000004',
  between: '646416c0ffee000000000005',
  farAbove: '646416c0ffee000000000006',
};

const LOGO = storedMediaAsset(
  'https://media.gogocash.co/brands/contract-logo.webp',
);
const COVER = storedMediaAsset(
  'https://media.gogocash.co/brand-banners/contract-cover.webp',
);

/** A new brand's fields, as `BrandService` sends them. */
function newBrand(extra: Row = {}): Row {
  return {
    brand_name: 'Contract Brand',
    brand_slug: 'contract-brand',
    shop_slug: 'contract-shop',
    default_country: 'TH',
    is_global: true,
    description: 'Contract copy',
    categories: ['Shopping'],
    ...extra,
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

export function describeBrandWritePortContract(
  name: string,
  harness: () => BrandWriteHarness,
): void {
  describe(`BrandWritePort contract: ${name}`, () => {
    let h: BrandWriteHarness;

    /** A stored brand, written outside the port. */
    const storedBrand = (id: unknown, slug: string, extra: Row = {}): Row => ({
      _id: id,
      brand_name: `Stored ${slug}`,
      brand_slug: slug,
      default_country: 'TH',
      is_global: false,
      categories: [],
      shop_status: 'draft',
      shop_visible: false,
      fulfillment_owner: 'gogocash',
      disabled: false,
      route_mode: 'legacy',
      createdAt: STAMPED_AT,
      updatedAt: STAMPED_AT,
      ...(h.omitVersion ? {} : { __v: 0 }),
      ...extra,
    });

    /** The brand as stored after `createBrand(fields)`: what every store answers. */
    const asStored = (fields: Row, id: unknown): Row => ({
      ...SCHEMA_DEFAULTS,
      ...fields,
      _id: id,
      createdAt: WRITTEN_AT,
      updatedAt: WRITTEN_AT,
      ...(h.omitVersion ? {} : { __v: 0 }),
    });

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

    describe('createBrand, outside a run', () => {
      it('stores the brand and answers it as stored: every field given, the schema fill-ins, the write time and __v 0', async () => {
        await h.insert([storedBrand(h.idOf(ID.below), 'stored-below')]);
        const fields = newBrand();

        const answer = await h.port().createBrand(fields, null);

        expectPlainRow(answer);
        expect(String(answer._id)).toMatch(/^[0-9a-f]{24}$/);
        const stored = await byId(answer._id);
        expect(answer).toStrictEqual(stored);
        expect(answer).toStrictEqual(asStored(fields, stored?._id));
        expect(answer.createdAt).toBeInstanceOf(Date);
        expect(await h.stored()).toHaveLength(2);
      });

      it('keeps the _id it is given, as the store id', async () => {
        const id = h.idOf(ID.wanted);

        const answer = await h.port().createBrand(newBrand({ _id: id }), null);

        expect(answer._id).toStrictEqual(id);
        expect(await h.stored()).toStrictEqual([
          asStored(newBrand({ _id: id }), id),
        ]);
      });

      it('stores a field the schema does not declare as nothing', async () => {
        const id = h.idOf(ID.wanted);

        const answer = await h
          .port()
          .createBrand(newBrand({ _id: id, not_declared: 'dropped' }), null);

        expect(answer).not.toHaveProperty('not_declared');
        expect(await byId(id)).not.toHaveProperty('not_declared');
      });

      it('stores the media assets it is given, whole', async () => {
        const id = h.idOf(ID.wanted);
        const fields = newBrand({
          _id: id,
          logo: LOGO.url,
          logo_asset: LOGO,
          banner: COVER.url,
          banner_asset: COVER,
        });

        const answer = await h.port().createBrand(fields, null);

        expect(answer).toStrictEqual(asStored(fields, id));
        expect(await byId(id)).toStrictEqual(asStored(fields, id));
      });

      it("a stored brand_slug refuses the brand with the store's own error, and nothing changes", async () => {
        await h.insert([storedBrand(h.idOf(ID.below), 'contract-brand')]);
        const before = await h.stored();

        const error = await rejectionOf(
          h.port().createBrand(newBrand({ _id: h.idOf(ID.wanted) }), null),
        );

        expect(h.isStoreDuplicate(error)).toBe(true);
        expect(error).not.toBeInstanceOf(DuplicateKeyError);
        expect(await h.stored()).toStrictEqual(before);
      });

      it("a stored shop_slug refuses the brand with the store's own error, and nothing changes", async () => {
        await h.insert([
          storedBrand(h.idOf(ID.below), 'other-brand', {
            shop_slug: 'contract-shop',
          }),
        ]);
        const before = await h.stored();

        const error = await rejectionOf(
          h.port().createBrand(newBrand({ _id: h.idOf(ID.wanted) }), null),
        );

        expect(h.isStoreDuplicate(error)).toBe(true);
        expect(error).not.toBeInstanceOf(DuplicateKeyError);
        expect(await h.stored()).toStrictEqual(before);
      });

      it('a brand with no shop slug is stored beside another with none', async () => {
        await h.insert([storedBrand(h.idOf(ID.below), 'other-brand')]);
        const fields = newBrand({ _id: h.idOf(ID.wanted) });
        delete (fields as { shop_slug?: unknown }).shop_slug;

        const answer = await h.port().createBrand(fields, null);

        expect(answer).not.toHaveProperty('shop_slug');
        expect(await h.stored()).toHaveLength(2);
      });
    });

    describe('createBrand, in a run', () => {
      it('is stored when the run commits, and answered as stored', async () => {
        const id = h.idOf(ID.wanted);
        await h.insert([storedBrand(h.idOf(ID.below), 'stored-below')]);

        const answer = await h
          .transactions()
          .run((tx) => h.port().createBrand(newBrand({ _id: id }), tx));

        expectPlainRow(answer);
        expect(answer).toStrictEqual(asStored(newBrand({ _id: id }), id));
        expect(await byId(id)).toStrictEqual(answer);
        expect(await h.stored()).toHaveLength(2);
      });

      it('is not seen outside the run before the run commits', async () => {
        const id = h.idOf(ID.wanted);
        let seenOutside: Row[] | undefined;

        await h.transactions().run(async (tx) => {
          await h.port().createBrand(newBrand({ _id: id }), tx);
          seenOutside = await h.stored();
        });

        expect(seenOutside).toEqual([]);
        expect(await h.stored()).toHaveLength(1);
      });

      it('is not stored when the run fails after it', async () => {
        await h.insert([storedBrand(h.idOf(ID.below), 'stored-below')]);
        const before = await h.stored();
        const failure = new Error('the run fails after the create');

        const error = await rejectionOf(
          h.transactions().run(async (tx) => {
            await h
              .port()
              .createBrand(newBrand({ _id: h.idOf(ID.wanted) }), tx);
            throw failure;
          }),
        );

        expect(error).toBe(failure);
        expect(await h.stored()).toStrictEqual(before);
      });

      it("a unique key that refuses it rejects with the store's own error, the run ends after one attempt, and nothing of the run is stored", async () => {
        await h.insert([storedBrand(h.idOf(ID.above), 'contract-brand')]);
        const before = await h.stored();
        let attempts = 0;
        let refusal: unknown;

        const error = await rejectionOf(
          h.transactions().run(async (tx) => {
            attempts += 1;
            await h.port().createBrand(
              newBrand({
                _id: h.idOf(ID.below),
                brand_slug: 'first-in-run',
                shop_slug: 'first-in-run-shop',
              }),
              tx,
            );
            try {
              await h
                .port()
                .createBrand(newBrand({ _id: h.idOf(ID.wanted) }), tx);
            } catch (thrown) {
              refusal = thrown;
              throw thrown;
            }
          }),
        );

        expect(h.isStoreDuplicate(refusal)).toBe(true);
        expect(refusal).not.toBeInstanceOf(DuplicateKeyError);
        expect(error).toBeInstanceOf(DuplicateKeyError);
        expect((error as DuplicateKeyError).cause).toBe(refusal);
        expect(attempts).toBe(1);
        expect(await h.stored()).toStrictEqual(before);
      });
    });

    describe('setBrandMedia', () => {
      const seed = async () => {
        await h.insert([
          storedBrand(h.idOf(ID.below), 'stored-below', { logo: 'below' }),
          storedBrand(h.idOf(ID.wanted), 'stored-wanted', {
            logo: 'https://media.gogocash.co/brands/old.webp',
            banner: 'https://media.gogocash.co/brand-banners/old.webp',
          }),
          storedBrand(h.idOf(ID.above), 'stored-above', { logo: 'above' }),
        ]);
      };

      it('sets the given fields on that brand only, keeps its other fields, and answers it after the write', async () => {
        await seed();
        const before = await h.stored();

        const answer = await h
          .transactions()
          .run((tx) =>
            h
              .port()
              .setBrandMedia(
                h.idOf(ID.wanted) as never,
                { logo: LOGO.url, logo_asset: LOGO },
                tx,
              ),
          );

        const expected = {
          ...before[1],
          logo: LOGO.url,
          logo_asset: LOGO,
          updatedAt: WRITTEN_AT,
        };
        expectPlainRow(answer);
        expect(answer).toStrictEqual(expected);
        expect(await h.stored()).toStrictEqual([
          before[0],
          expected,
          before[2],
        ]);
      });

      it('answers what the schema declares for a field the brand does not store, and stores none of it', async () => {
        const legacy = {
          _id: h.idOf(ID.wanted),
          brand_name: 'Legacy',
          brand_slug: 'legacy',
        };
        await h.insert([legacy]);

        const answer = await h
          .transactions()
          .run((tx) =>
            h
              .port()
              .setBrandMedia(
                h.idOf(ID.wanted) as never,
                { banner: COVER.url, banner_asset: COVER },
                tx,
              ),
          );

        expect(answer).toStrictEqual({
          ...SCHEMA_DEFAULTS,
          ...legacy,
          banner: COVER.url,
          banner_asset: COVER,
          updatedAt: WRITTEN_AT,
        });
        expect(await h.stored()).toStrictEqual([
          {
            ...legacy,
            banner: COVER.url,
            banner_asset: COVER,
            updatedAt: WRITTEN_AT,
          },
        ]);
      });

      it('answers null and writes nothing when no brand has the id', async () => {
        await h.insert([
          storedBrand(h.idOf(ID.farBelow), 'far-below'),
          storedBrand(h.idOf(ID.farAbove), 'far-above'),
        ]);
        const before = await h.stored();

        const answer = await h
          .transactions()
          .run((tx) =>
            h
              .port()
              .setBrandMedia(
                h.idOf(ID.between) as never,
                { logo: LOGO.url, logo_asset: LOGO },
                tx,
              ),
          );

        expect(answer).toBeNull();
        expect(await h.stored()).toStrictEqual(before);
      });

      it('refuses a value the brand schema refuses, and nothing changes', async () => {
        await seed();
        const before = await h.stored();
        const { url: _url, ...withoutUrl } = LOGO;

        const error = await rejectionOf(
          h
            .transactions()
            .run((tx) =>
              h
                .port()
                .setBrandMedia(
                  h.idOf(ID.wanted) as never,
                  { logo: LOGO.url, logo_asset: withoutUrl },
                  tx,
                ),
            ),
        );

        expect(h.isRefusedValue(error)).toBe(true);
        expect(await h.stored()).toStrictEqual(before);
      });

      it('writes inside the run it is given: unseen outside before the commit, and gone when the run fails', async () => {
        await seed();
        const before = await h.stored();
        let seenOutside: Row[] | undefined;
        const failure = new Error('the run fails after the media write');

        const error = await rejectionOf(
          h.transactions().run(async (tx) => {
            await h
              .port()
              .setBrandMedia(
                h.idOf(ID.wanted) as never,
                { logo: LOGO.url, logo_asset: LOGO },
                tx,
              );
            seenOutside = await h.stored();
            throw failure;
          }),
        );

        expect(error).toBe(failure);
        expect(seenOutside).toStrictEqual(before);
        expect(await h.stored()).toStrictEqual(before);
      });
    });

    describe('setShopFields (#6464 Part K5)', () => {
      const seed = async () => {
        await h.insert([
          storedBrand(h.idOf(ID.below), 'stored-below', {
            shop_slug: 'below-shop',
          }),
          storedBrand(h.idOf(ID.wanted), 'stored-wanted', {
            shop_slug: 'old-shop',
            shop_status: 'published',
            shop_visible: true,
            support_url: 'https://help.example.invalid/old',
          }),
          storedBrand(h.idOf(ID.above), 'stored-above', {
            shop_slug: 'above-shop',
          }),
        ]);
      };
      const shopFields = {
        shop_slug: 'new-shop',
        shop_visible: false,
        fulfillment_owner: 'gogocash',
        support_email: 'help@example.invalid',
      };

      it('sets the given fields on that brand only, keeps its other fields, and answers it as stored after the write', async () => {
        await seed();
        const before = await h.stored();

        const answer = await h
          .port()
          .setShopFields(h.idOf(ID.wanted) as never, shopFields);

        const expected = {
          ...before[1],
          ...shopFields,
          updatedAt: WRITTEN_AT,
        };
        expectPlainRow(answer);
        expect(answer).toStrictEqual(expected);
        expect(await h.stored()).toStrictEqual([
          before[0],
          expected,
          before[2],
        ]);
      });

      it('answers the row as stored, with nothing filled in for a field the brand does not store, and stores no field the schema does not declare', async () => {
        const legacy = {
          _id: h.idOf(ID.wanted),
          brand_name: 'Legacy',
          brand_slug: 'legacy',
        };
        await h.insert([legacy]);

        const answer = await h
          .port()
          .setShopFields(h.idOf(ID.wanted) as never, {
            updated_by: 'ops@example.invalid',
            shop_visible: true,
          });

        const expected = {
          ...legacy,
          shop_visible: true,
          updatedAt: WRITTEN_AT,
        };
        expect(answer).toStrictEqual(expected);
        expect(await h.stored()).toStrictEqual([expected]);
      });

      it('answers null and writes nothing when no brand has the id', async () => {
        await h.insert([
          storedBrand(h.idOf(ID.farBelow), 'far-below'),
          storedBrand(h.idOf(ID.farAbove), 'far-above'),
        ]);
        const before = await h.stored();

        const answer = await h
          .port()
          .setShopFields(h.idOf(ID.between) as never, shopFields);

        expect(answer).toBeNull();
        expect(await h.stored()).toStrictEqual(before);
      });

      it("a shop slug another brand holds refuses the write with the store's own error, and nothing changes", async () => {
        await seed();
        const before = await h.stored();

        const error = await rejectionOf(
          h.port().setShopFields(h.idOf(ID.wanted) as never, {
            ...shopFields,
            shop_slug: 'above-shop',
          }),
        );

        expect(h.isStoreDuplicate(error)).toBe(true);
        expect(error).not.toBeInstanceOf(DuplicateKeyError);
        expect(await h.stored()).toStrictEqual(before);
      });
    });

    describe('committedBrand', () => {
      it('answers the brand with that id, every stored field as stored', async () => {
        const wanted = storedBrand(h.idOf(ID.wanted), 'stored-wanted', {
          logo: LOGO.url,
          logo_asset: LOGO,
          shop_slug: 'wanted-shop',
        });
        // The rows directly below and above the asked id are stored first.
        await h.insert([
          storedBrand(h.idOf(ID.below), 'stored-below'),
          storedBrand(h.idOf(ID.above), 'stored-above'),
          wanted,
        ]);

        const answer = await h
          .port()
          .committedBrand(h.idOf(ID.wanted) as never);

        expectPlainRow(answer);
        expect(answer).toStrictEqual(wanted);
      });

      it('fills in what the schema declares for each field the brand does not store', async () => {
        const legacy = {
          _id: h.idOf(ID.wanted),
          brand_name: 'Legacy',
          brand_slug: 'legacy',
        };
        await h.insert([
          storedBrand(h.idOf(ID.below), 'stored-below'),
          storedBrand(h.idOf(ID.above), 'stored-above'),
          legacy,
        ]);

        const answer = await h
          .port()
          .committedBrand(h.idOf(ID.wanted) as never);

        expect(answer).toStrictEqual({ ...SCHEMA_DEFAULTS, ...legacy });
        expect(await byId(ID.wanted)).toStrictEqual(legacy);
      });

      it('answers null for an id no brand has, between two stored ids', async () => {
        await h.insert([
          storedBrand(h.idOf(ID.farBelow), 'far-below'),
          storedBrand(h.idOf(ID.farAbove), 'far-above'),
        ]);

        expect(
          await h.port().committedBrand(h.idOf(ID.between) as never),
        ).toBeNull();
      });

      it('reads what a run committed, and not what a run still holds', async () => {
        const id = h.idOf(ID.wanted);
        let readInside: unknown = 'not read';

        await h.transactions().run(async (tx) => {
          await h.port().createBrand(newBrand({ _id: id }), tx);
          readInside = await h.port().committedBrand(id as never);
        });

        expect(readInside).toBeNull();
        expect(await h.port().committedBrand(id as never)).toStrictEqual(
          asStored(newBrand({ _id: id }), id),
        );
      });
    });

    describe('a store failure throws', () => {
      it('createBrand outside a run rejects with the store error', async () => {
        const error = await rejectionOf(
          h
            .brokenPort()
            .createBrand(newBrand({ _id: h.idOf(ID.wanted) }), null),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });

      it('createBrand in a run rejects with the store error, and the run with it', async () => {
        const error = await rejectionOf(
          h
            .transactions()
            .run((tx) =>
              h
                .brokenPort()
                .createBrand(newBrand({ _id: h.idOf(ID.wanted) }), tx),
            ),
        );
        expect(h.isStoreDownError(error)).toBe(true);
        expect(await h.stored()).toEqual([]);
      });

      it('setBrandMedia rejects with the store error, and the run with it, never null', async () => {
        const error = await rejectionOf(
          h
            .transactions()
            .run((tx) =>
              h
                .brokenPort()
                .setBrandMedia(
                  h.idOf(ID.wanted) as never,
                  { logo: LOGO.url, logo_asset: LOGO },
                  tx,
                ),
            ),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });

      it('setShopFields rejects with the store error, never null', async () => {
        const error = await rejectionOf(
          h.brokenPort().setShopFields(h.idOf(ID.wanted) as never, {
            shop_visible: true,
          }),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });

      it('committedBrand rejects with the store error, never null', async () => {
        const error = await rejectionOf(
          h.brokenPort().committedBrand(h.idOf(ID.wanted) as never),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });
  });
}
