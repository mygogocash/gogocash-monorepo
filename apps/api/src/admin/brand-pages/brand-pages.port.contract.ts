import { inspect } from 'node:util';

import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import {
  BRAND_PAGE_BRAND_FIELDS,
  BRAND_PAGE_OFFER_FIELDS,
} from './brand-page.util';
import type {
  BrandPagesPort,
  MainLinkEntry,
  ProgramOrderEntry,
  SystemPick,
} from './brand-pages.port';
import { LINK_HEALTH_FIELDS } from './link-suggestion.util';

/**
 * The contract every `BrandPagesPort` adapter keeps (#6402 Part 40a). In CI
 * the real MongoDB adapter runs it over in-memory models
 * (`brand-pages.port.contract.fake.spec.ts`); a real replica set runs it with
 * `npm run test:mongo` (`brand-pages.port.contract.mongo.spec.ts`), which also
 * pins the collection names and the unique brand slug. Data is synthetic.
 *
 * - Every clause of every read and write has a decoy: a row that differs
 *   from the wanted row in that clause alone, stored BEFORE it. A by-id call
 *   also has a twin whose id differs in its last character, stored before
 *   the target, and an id stored as text where the store keeps an id never
 *   matches one.
 * - Each value of an id list keeps a row through that value alone, so a list
 *   that loses its first or its last value loses a row.
 * - A read answers the fields it names and no other: rows hold fields the
 *   projections leave out, and the exact keys of every row are asserted. No
 *   BSON value leaves: every id is its text, at any depth.
 * - A write of main links or saved orders keeps the other countries' entries
 *   as stored (a field the port does not name, and a null entry, included),
 *   adds the new ones after them, and stores every id it was given as an id.
 * - The system's pick is saved only while each part of its guard holds, and
 *   each part refuses it alone; it is taken back by all four fields.
 * - The Brand info write with a token runs in the transaction: it is gone
 *   when the run fails after it (the rollback test), and unseen outside the
 *   run until it commits; with `null` it survives the run's failure.
 * - Every method rejects on a store that is down, and none throws at once.
 * - No method logs, on a working store or on one that is down: the six Nest
 *   levels on `Logger.prototype` and on the static `Logger`, and `console`.
 */
export interface BrandPagesContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): BrandPagesPort;
  /** A transaction port over the same stores. */
  transactions(): TransactionPort;
  /** Empties the four stores. */
  reset(): Promise<void>;
  /**
   * Writes rows exactly as given, outside the port, in the order given. A key
   * whose value is `undefined` is dropped first: the driver stores it as null
   * and a fake keeps no value, so a "no such field" row leaves the key out.
   */
  store(kind: BrandPagesStore, ...rows: Row[]): Promise<void>;
  /**
   * Every row of a store, read outside the port in the order stored, with its
   * values as stored: an id is an id (`new Types.ObjectId(...)`), a date a date.
   */
  stored(kind: BrandPagesStore): Promise<Row[]>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): BrandPagesPort;
}

export type BrandPagesStore = 'offers' | 'brands' | 'coupons' | 'feeRates';

type Row = Record<string, unknown>;

const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
const offerId = (n: number) => hexOf('64a0a1', n);
const brandId = (n: number) => hexOf('64a0b2', n);
const couponId = (n: number) => hexOf('64a0c3', n);
const feeRateId = (n: number) => hexOf('64a0d4', n);
const oid = (hex: string) => new Types.ObjectId(hex);
/** The same id with its last character changed: a twin no call may reach. */
const twinOf = (hex: string) =>
  `${hex.slice(0, -1)}${hex.endsWith('f') ? 'e' : 'f'}`;

const SEEDED = new Date('2026-11-01T05:00:00.000Z');
const at = (minute: number) => new Date(Date.UTC(2026, 10, 15, 5, minute));

const LIST_FIELDS = BRAND_PAGE_OFFER_FIELDS.split(' ');
const HEALTH_FIELDS = LINK_HEALTH_FIELDS.split(' ');
const PAGE_FIELDS = BRAND_PAGE_BRAND_FIELDS.split(' ');
const AUTO_PICK_CANDIDATE_FIELDS =
  '_id brand_id source offer_name offer_name_display countries countries_iso is_global disabled status partner_availability cashback_allowed'.split(
    ' ',
  );

/** The keys of a stored row that a projection names (`_id` always). */
const namedKeys = (row: Row, fields: readonly string[]) =>
  Object.keys(row).filter((key) => key === '_id' || fields.includes(key));

/** A stored offer of brand 1: fields the reads name, and fields none names. */
function offer(n: number, overrides: Row = {}): Row {
  return {
    _id: oid(offerId(n)),
    brand_id: oid(brandId(1)),
    offer_name: `Synthetic Offer ${n}`,
    offer_name_display: `Synthetic Display ${n}`,
    source: 'involve',
    status: 'approved',
    countries_iso: ['TH'],
    commission_store: 4,
    extra_store: false,
    is_platform: false,
    createdAt: SEEDED,
    // The list read leaves this out; the brand's links read names it.
    partner_last_synced_at: SEEDED,
    // No read names these. The campaign id keeps the offers' unique
    // `source` and `offer_id` pair apart.
    offer_id: 7000 + n,
    tracking_link: `https://shop.example.invalid/offer/${n}`,
    internal_note: `kept ${n}`,
    updatedAt: SEEDED,
    __v: 0,
    ...overrides,
  };
}

/** A stored brand: fields the page read names, and fields it does not. */
function brand(n: number, overrides: Row = {}): Row {
  return {
    _id: oid(brandId(n)),
    brand_name: `Synthetic Brand ${n}`,
    brand_slug: `synthetic-brand-${n}`,
    is_global: false,
    default_country: 'TH',
    logo: `https://media.example.invalid/brand-${n}.png`,
    // The page read does not name these.
    description: `stored description ${n}`,
    disabled: false,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...overrides,
  };
}

/** A stored coupon of an offer: every field is answered. */
function coupon(n: number, offer: string, overrides: Row = {}): Row {
  return {
    _id: oid(couponId(n)),
    offer_id: oid(offer),
    code: `SYNTH${n}`,
    code_enabled: true,
    start_at: SEEDED,
    expire_at: new Date('2026-12-31T00:00:00.000Z'),
    disabled: false,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...overrides,
  };
}

const mainLink = (
  country: string,
  offer: string,
  minute: number,
): MainLinkEntry => ({
  country,
  offer_id: offer,
  set_by: `synthetic-admin-${minute}@example.invalid`,
  set_at: at(minute),
});
/** The same main link as a store keeps it: its offer id an id. */
const storedMainLink = (entry: MainLinkEntry): Row => ({
  ...entry,
  offer_id: oid(entry.offer_id),
});

const order = (
  country: string,
  offers: string[],
  inUse: string | null,
  minute: number,
): ProgramOrderEntry => ({
  country,
  offer_ids: offers,
  in_use_offer_id: inUse,
  set_by: `synthetic-admin-${minute}@example.invalid`,
  set_at: at(minute),
});
/** The same saved order as a store keeps it: its ids ids. */
const storedOrder = (entry: ProgramOrderEntry): Row => ({
  ...entry,
  offer_ids: (entry.offer_ids ?? []).map(oid),
  in_use_offer_id:
    typeof entry.in_use_offer_id === 'string'
      ? oid(entry.in_use_offer_id)
      : entry.in_use_offer_id,
});

const systemPick = (country: string, offer: string): SystemPick => ({
  country,
  offer_id: offer,
  set_by: 'the system',
  set_at: at(30),
});

const BRAND_WIDE = 'ALL';

/** A row without the keys a write may change. */
const without = (row: Row | undefined, ...keys: string[]) =>
  Object.fromEntries(
    Object.entries(row ?? {}).filter(([key]) => !keys.includes(key)),
  );

const idText = (value: unknown) =>
  value instanceof Types.ObjectId ? value.toHexString() : value;

export function describeBrandPagesPortContract(
  name: string,
  harness: () => BrandPagesContractHarness,
): void {
  describe(`BrandPagesPort contract: ${name}`, () => {
    let h: BrandPagesContractHarness;
    let port: BrandPagesPort;

    beforeEach(async () => {
      h = harness();
      await h.reset();
      port = h.port();
    });

    const storedById = async (kind: BrandPagesStore, hex: string) =>
      (await h.stored(kind)).find((row) => idText(row._id) === hex);

    /** The stored brand after a write: the fields the write must not touch are as seeded, `updatedAt` moved. */
    async function expectOnlyEntriesChanged(
      seed: Row,
      changed: Array<'main_links' | 'program_orders'>,
    ): Promise<Row> {
      const after = await storedById('brands', idText(seed._id) as string);
      expect(after).toBeDefined();
      expect(without(after, ...changed, 'updatedAt')).toEqual(
        without(seed, ...changed, 'updatedAt'),
      );
      expect(after!.updatedAt).toBeInstanceOf(Date);
      expect((after!.updatedAt as Date).getTime()).toBeGreaterThan(
        SEEDED.getTime(),
      );
      return after!;
    }

    // -----------------------------------------------------------------
    // everyOffer
    // -----------------------------------------------------------------

    describe('everyOffer', () => {
      it('answers every offer in the order stored, cut to the list fields, its ids as text', async () => {
        const rows = [
          offer(3, { brand_id: oid(brandId(2)) }),
          offer(1, { brand_id: null }),
          without(offer(2), 'brand_id'),
        ];
        await h.store('offers', ...rows);

        const answered = await port.everyOffer();

        expect(answered.map((row) => row._id)).toEqual([
          offerId(3),
          offerId(1),
          offerId(2),
        ]);
        answered.forEach((row, i) =>
          expectExactPortRow(row, namedKeys(rows[i], LIST_FIELDS)),
        );
        expect(answered[0].brand_id).toBe(brandId(2));
        expect(answered[1].brand_id).toBeNull();
        expect(answered[2]).not.toHaveProperty('brand_id');
        expect(answered[0].createdAt).toEqual(SEEDED);
        expect(answered[0].countries_iso).toEqual(['TH']);
      });

      it('answers no offer from an empty store', async () => {
        await expect(port.everyOffer()).resolves.toEqual([]);
      });
    });

    // -----------------------------------------------------------------
    // brandsByIds, brandForPage
    // -----------------------------------------------------------------

    describe('brandsByIds', () => {
      it('answers the brands named, in the order stored, cut to the page fields; a brand not named and a twin id are left out', async () => {
        const named = [brand(2), brand(3)];
        await h.store(
          'brands',
          brand(1),
          brand(9, {
            _id: oid(twinOf(brandId(3))),
            brand_slug: 'synthetic-twin',
          }),
          ...named,
        );

        const answered = await port.brandsByIds([brandId(2), brandId(3)]);

        expect(answered.map((row) => row._id)).toEqual([
          brandId(2),
          brandId(3),
        ]);
        answered.forEach((row, i) =>
          expectExactPortRow(row, namedKeys(named[i], PAGE_FIELDS)),
        );
      });

      it('answers no brand for an empty list', async () => {
        await h.store('brands', brand(1));
        await expect(port.brandsByIds([])).resolves.toEqual([]);
      });

      it('answers main links and saved orders with their ids as text, a null order entry as null, and their dates as dates', async () => {
        await h.store(
          'brands',
          brand(2, {
            main_links: [storedMainLink(mainLink('TH', offerId(1), 1))],
            program_orders: [
              null,
              storedOrder(order('TH', [offerId(2), offerId(1)], offerId(2), 2)),
            ],
          }),
        );

        const [row] = await port.brandsByIds([brandId(2)]);

        expect(row.main_links).toEqual([mainLink('TH', offerId(1), 1)]);
        expect(row.program_orders).toEqual([
          null,
          order('TH', [offerId(2), offerId(1)], offerId(2), 2),
        ]);
      });
    });

    describe('brandForPage', () => {
      it('answers one brand by its id, cut to the page fields, its ids as text at any depth; its twin stored before it is not answered', async () => {
        const wanted = brand(1, {
          former_slugs: ['synthetic-old-1'],
          main_links: [storedMainLink(mainLink('ALL', offerId(4), 4))],
          program_orders: [storedOrder(order('TH', [offerId(4)], null, 5))],
        });
        await h.store(
          'brands',
          brand(8, { _id: oid(twinOf(brandId(1))), brand_slug: 'twin' }),
          wanted,
        );

        const row = await port.brandForPage(brandId(1));

        expectExactPortRow(row, namedKeys(wanted, PAGE_FIELDS));
        expect(row!._id).toBe(brandId(1));
        expect(row!.main_links).toEqual([mainLink('ALL', offerId(4), 4)]);
        expect(row!.program_orders).toEqual([
          order('TH', [offerId(4)], null, 5),
        ]);
        expect(row!.former_slugs).toEqual(['synthetic-old-1']);
      });

      it('answers null for an id no brand has, one that sorts below a stored brand', async () => {
        await h.store('brands', brand(5));
        await expect(port.brandForPage(brandId(4))).resolves.toBeNull();
      });
    });

    // -----------------------------------------------------------------
    // offersOfBrand
    // -----------------------------------------------------------------

    describe('offersOfBrand', () => {
      it('answers every link of the brand in the order stored, cut to the list and link-health fields; links of another brand, of a twin, with the id as text or with no brand are left out', async () => {
        const links = [
          offer(5),
          offer(6, {
            partner_last_sync_state: 'ok',
            product_type: 'app',
            mint_circuit_last_failure_at: SEEDED,
          }),
        ];
        await h.store(
          'offers',
          offer(1, { brand_id: oid(brandId(2)) }),
          offer(2, { brand_id: brandId(1) }),
          without(offer(3), 'brand_id'),
          offer(4, { brand_id: oid(twinOf(brandId(1))) }),
          ...links,
        );

        const answered = await port.offersOfBrand(brandId(1));

        expect(answered.map((row) => row._id)).toEqual([
          offerId(5),
          offerId(6),
        ]);
        answered.forEach((row, i) =>
          expectExactPortRow(
            row,
            namedKeys(links[i], [...LIST_FIELDS, ...HEALTH_FIELDS]),
          ),
        );
        expect(answered[0].brand_id).toBe(brandId(1));
        expect(answered[0].partner_last_synced_at).toEqual(SEEDED);
        expect(answered[1].product_type).toBe('app');
      });

      it('answers no link for a brand with none', async () => {
        await h.store('offers', offer(1, { brand_id: oid(brandId(2)) }));
        await expect(port.offersOfBrand(brandId(1))).resolves.toEqual([]);
      });
    });

    // -----------------------------------------------------------------
    // slugTakenByAnotherBrand
    // -----------------------------------------------------------------

    describe('slugTakenByAnotherBrand', () => {
      it("is true when another brand's current slug is the slug", async () => {
        await h.store(
          'brands',
          brand(2, { brand_slug: 'synthetic-other' }),
          brand(3, { brand_slug: 'synthetic-wanted' }),
        );
        await expect(
          port.slugTakenByAnotherBrand('synthetic-wanted', brandId(1)),
        ).resolves.toBe(true);
      });

      it('is true when another brand keeps the slug among its retired slugs', async () => {
        await h.store(
          'brands',
          brand(2, { former_slugs: ['synthetic-older'] }),
          brand(3, {
            brand_slug: 'synthetic-current',
            former_slugs: ['synthetic-old', 'synthetic-wanted'],
          }),
        );
        await expect(
          port.slugTakenByAnotherBrand('synthetic-wanted', brandId(1)),
        ).resolves.toBe(true);
      });

      it('is false when only the brand itself holds the slug, as its slug or a retired one', async () => {
        await h.store(
          'brands',
          brand(1, {
            brand_slug: 'synthetic-wanted',
            former_slugs: ['synthetic-wanted-before'],
          }),
        );
        await expect(
          port.slugTakenByAnotherBrand('synthetic-wanted', brandId(1)),
        ).resolves.toBe(false);
        await expect(
          port.slugTakenByAnotherBrand('synthetic-wanted-before', brandId(1)),
        ).resolves.toBe(false);
      });

      it('is false when no brand holds the slug: a longer slug and a longer retired slug do not count', async () => {
        await h.store(
          'brands',
          brand(2, {
            brand_slug: 'synthetic-wanted-2',
            former_slugs: ['old-synthetic-wanted'],
          }),
        );
        await expect(
          port.slugTakenByAnotherBrand('synthetic-wanted', brandId(1)),
        ).resolves.toBe(false);
      });
    });

    // -----------------------------------------------------------------
    // unarchivedCouponsOf, firstFeeRate
    // -----------------------------------------------------------------

    describe('unarchivedCouponsOf', () => {
      it('answers the coupons of the offers named that are not archived, whole, in the order stored, its ids as text', async () => {
        const kept = [
          coupon(5, offerId(1)),
          coupon(6, offerId(3), { note: 'a field no schema names' }),
        ];
        await h.store(
          'coupons',
          coupon(1, offerId(1), { archived_at: SEEDED }),
          coupon(2, offerId(3), { archived_at: null }),
          coupon(3, offerId(2)),
          coupon(4, offerId(1), { offer_id: offerId(1) }),
          ...kept,
        );

        const answered = await port.unarchivedCouponsOf([
          offerId(1),
          offerId(3),
        ]);

        expect(answered.map((row) => row._id)).toEqual([
          couponId(5),
          couponId(6),
        ]);
        answered.forEach((row, i) =>
          expectExactPortRow(row, Object.keys(kept[i])),
        );
        expect(answered[0].offer_id).toBe(offerId(1));
        expect(answered[1].offer_id).toBe(offerId(3));
        expect(answered[0].expire_at).toEqual(
          new Date('2026-12-31T00:00:00.000Z'),
        );
      });

      it('answers no coupon for an empty list', async () => {
        await h.store('coupons', coupon(1, offerId(1)));
        await expect(port.unarchivedCouponsOf([])).resolves.toEqual([]);
      });
    });

    describe('firstFeeRate', () => {
      it('answers the first fee-rate row stored, whole, its id as text', async () => {
        await h.store(
          'feeRates',
          { _id: oid(feeRateId(1)), system: 25, user: 5, updatedAt: SEEDED },
          { _id: oid(feeRateId(2)), system: 40 },
        );

        const row = await port.firstFeeRate();

        expectExactPortRow(row, ['_id', 'system', 'user', 'updatedAt']);
        expect(row).toEqual({
          _id: feeRateId(1),
          system: 25,
          user: 5,
          updatedAt: SEEDED,
        });
      });

      it('answers null when there is no fee-rate row', async () => {
        await expect(port.firstFeeRate()).resolves.toBeNull();
      });
    });

    // -----------------------------------------------------------------
    // writeBrandSlug
    // -----------------------------------------------------------------

    describe('writeBrandSlug', () => {
      it('sets the slug and the retired slugs of the brand, and nothing else; its twin stored before it is untouched', async () => {
        const twin = brand(7, {
          _id: oid(twinOf(brandId(1))),
          brand_slug: 'synthetic-twin',
        });
        const seed = brand(1, { former_slugs: ['synthetic-oldest'] });
        await h.store('brands', twin, seed);

        await expect(
          port.writeBrandSlug(brandId(1), 'synthetic-new', [
            'synthetic-oldest',
            'synthetic-brand-1',
          ]),
        ).resolves.toBe('written');

        const after = await storedById('brands', brandId(1));
        expect(after!.brand_slug).toBe('synthetic-new');
        expect(after!.former_slugs).toEqual([
          'synthetic-oldest',
          'synthetic-brand-1',
        ]);
        expect(
          without(after, 'brand_slug', 'former_slugs', 'updatedAt'),
        ).toEqual(without(seed, 'brand_slug', 'former_slugs', 'updatedAt'));
        expect((after!.updatedAt as Date).getTime()).toBeGreaterThan(
          SEEDED.getTime(),
        );
        expect(await storedById('brands', twinOf(brandId(1)))).toEqual(twin);
      });

      it("answers 'missing' and writes nothing when no brand has the id", async () => {
        const other = brand(2);
        await h.store('brands', other);

        await expect(
          port.writeBrandSlug(brandId(1), 'synthetic-new', []),
        ).resolves.toBe('missing');

        expect(await h.stored('brands')).toEqual([other]);
      });

      it("rejects, and writes nothing, when another brand's slug is the slug", async () => {
        const holder = brand(2, { brand_slug: 'synthetic-taken' });
        const seed = brand(1);
        await h.store('brands', holder, seed);

        await expect(
          port.writeBrandSlug(brandId(1), 'synthetic-taken', [
            'synthetic-brand-1',
          ]),
        ).rejects.toThrow();

        expect(await h.stored('brands')).toEqual([holder, seed]);
      });
    });

    // -----------------------------------------------------------------
    // writeBrandInfo
    // -----------------------------------------------------------------

    describe('writeBrandInfo', () => {
      it('writes the patch into every offer named, and nothing else; an offer not named and a twin stay as stored', async () => {
        const seeds = [
          offer(9),
          offer(8, { _id: oid(twinOf(offerId(3))) }),
          offer(1),
          offer(2),
          offer(3),
        ];
        await h.store('offers', ...seeds);
        const patch = {
          offer_name_display: 'Synthetic Brand Renamed',
          is_platform: true,
          offer_display_tags: { brand_category_enabled: true },
        };

        await port.writeBrandInfo([offerId(1), offerId(3)], patch, null);

        const after = await h.stored('offers');
        expect(after).toHaveLength(seeds.length);
        for (const [i, row] of after.entries()) {
          const id = idText(row._id);
          if (id === offerId(1) || id === offerId(3)) {
            expect(without(row, 'updatedAt')).toEqual({
              ...without(seeds[i], 'updatedAt'),
              ...patch,
            });
            expect((row.updatedAt as Date).getTime()).toBeGreaterThan(
              SEEDED.getTime(),
            );
          } else {
            expect(row).toEqual(seeds[i]);
          }
        }
      });

      it("writes only the patch's fields: a field it leaves out stays as stored", async () => {
        const seed = offer(1, { offer_name_display: 'Synthetic Kept Name' });
        await h.store('offers', seed);

        await port.writeBrandInfo([offerId(1)], { is_platform: true }, null);

        const [after] = await h.stored('offers');
        expect(after.offer_name_display).toBe('Synthetic Kept Name');
        expect(after.is_platform).toBe(true);
      });

      it('with a token, writes nothing when the run fails after it: no offer carries the patch and every field is as it was (rollback)', async () => {
        await h.store('offers', offer(1), offer(2));
        const before = await h.stored('offers');
        const failure = new Error('the run fails after the write');

        await expect(
          h.transactions().run(async (tx: TransactionToken) => {
            await port.writeBrandInfo(
              [offerId(1), offerId(2)],
              {
                offer_name_display: 'Synthetic Rolled Back',
                is_platform: true,
              },
              tx,
            );
            throw failure;
          }),
        ).rejects.toBe(failure);

        expect(await h.stored('offers')).toEqual(before);
      });

      it('with a token, commits with the run and is not seen outside it before', async () => {
        await h.store('offers', offer(1));
        let seenDuringRun: Row[] = [];

        await h.transactions().run(async (tx: TransactionToken) => {
          await port.writeBrandInfo(
            [offerId(1)],
            { offer_name_display: 'Synthetic Committed' },
            tx,
          );
          seenDuringRun = await h.stored('offers');
        });

        expect(seenDuringRun[0].offer_name_display).toBe('Synthetic Display 1');
        const [after] = await h.stored('offers');
        expect(after.offer_name_display).toBe('Synthetic Committed');
      });

      it('with null, writes on its own: a run that fails after it does not take it back', async () => {
        await h.store('offers', offer(1));
        const failure = new Error('the run fails after the write');

        await expect(
          h.transactions().run(async () => {
            await port.writeBrandInfo(
              [offerId(1)],
              { offer_name_display: 'Synthetic Legacy Name' },
              null,
            );
            throw failure;
          }),
        ).rejects.toBe(failure);

        const [after] = await h.stored('offers');
        expect(after.offer_name_display).toBe('Synthetic Legacy Name');
      });
    });

    // -----------------------------------------------------------------
    // replaceProgramOrder
    // -----------------------------------------------------------------

    describe('replaceProgramOrder', () => {
      it("replaces the country's saved orders, keeps the others as stored in their order, and adds the new one last, its ids as ids", async () => {
        const sg = {
          ...storedOrder(order('SG', [offerId(5)], offerId(5), 1)),
          note: 'a field the port does not name',
        };
        const seed = brand(1, {
          main_links: [storedMainLink(mainLink('TH', offerId(1), 2))],
          program_orders: [
            storedOrder(order('TH', [offerId(1), offerId(2)], offerId(1), 3)),
            sg,
            null,
            storedOrder(order('TH', [offerId(2)], offerId(2), 4)),
          ],
        });
        const twin = brand(6, {
          _id: oid(twinOf(brandId(1))),
          brand_slug: 'synthetic-twin',
          program_orders: [storedOrder(order('TH', [offerId(9)], null, 1))],
        });
        await h.store('brands', twin, seed);
        const next = order('TH', [offerId(2), offerId(1)], offerId(2), 10);

        await port.replaceProgramOrder(brandId(1), next);

        const after = await expectOnlyEntriesChanged(seed, ['program_orders']);
        expect(after.program_orders).toEqual([sg, null, storedOrder(next)]);
        expect(await storedById('brands', twinOf(brandId(1)))).toEqual(twin);
      });

      it('gives a brand with no saved orders, or a null list, only the new one', async () => {
        const absent = brand(1);
        const nullList = brand(2, { program_orders: null });
        await h.store('brands', absent, nullList);
        const next = order('TH', [offerId(1)], null, 10);

        await port.replaceProgramOrder(brandId(1), next);
        await port.replaceProgramOrder(brandId(2), next);

        expect(
          (await expectOnlyEntriesChanged(absent, ['program_orders']))
            .program_orders,
        ).toEqual([storedOrder(next)]);
        expect(
          (await expectOnlyEntriesChanged(nullList, ['program_orders']))
            .program_orders,
        ).toEqual([storedOrder(next)]);
      });

      it('writes nothing when no brand has the id', async () => {
        const other = brand(2);
        await h.store('brands', other);

        await port.replaceProgramOrder(
          brandId(1),
          order('TH', [offerId(1)], offerId(1), 10),
        );

        expect(await h.stored('brands')).toEqual([other]);
      });

      it('stores an order that names no program exactly as given: no ids are added', async () => {
        const seed = brand(1);
        await h.store('brands', seed);
        const bare: ProgramOrderEntry = {
          country: 'TH',
          set_by: 'synthetic-admin-10@example.invalid',
          set_at: at(10),
        };

        await port.replaceProgramOrder(brandId(1), bare);

        const after = await expectOnlyEntriesChanged(seed, ['program_orders']);
        expect(after.program_orders).toEqual([bare]);
        expect(Object.keys((after.program_orders as Row[])[0])).toEqual([
          'country',
          'set_by',
          'set_at',
        ]);
      });
    });

    // -----------------------------------------------------------------
    // replaceMainLinks
    // -----------------------------------------------------------------

    describe('replaceMainLinks', () => {
      const kept = storedMainLink(mainLink('VN', offerId(6), 1));

      it('replaces the main links of each cleared country, keeps the others as stored, adds the new ones in order, and leaves the saved orders as stored when none is given', async () => {
        const orders = [storedOrder(order('TH', [offerId(1)], offerId(1), 2))];
        const seed = brand(1, {
          main_links: [
            storedMainLink(mainLink('ALL', offerId(1), 3)),
            kept,
            storedMainLink(mainLink('TH', offerId(2), 4)),
            null,
          ],
          program_orders: orders,
        });
        const twin = brand(6, {
          _id: oid(twinOf(brandId(1))),
          brand_slug: 'synthetic-twin',
          main_links: [storedMainLink(mainLink('TH', offerId(9), 1))],
        });
        await h.store('brands', twin, seed);
        const mainLinks = [
          mainLink('ALL', offerId(3), 10),
          mainLink('MY', offerId(1), 10),
        ];

        await port.replaceMainLinks(brandId(1), {
          cleared: ['ALL', 'TH'],
          mainLinks,
          orders: [],
        });

        const after = await expectOnlyEntriesChanged(seed, ['main_links']);
        expect(after.main_links).toEqual([
          kept,
          null,
          ...mainLinks.map(storedMainLink),
        ]);
        expect(after.program_orders).toEqual(orders);
        expect(await storedById('brands', twinOf(brandId(1)))).toEqual(twin);
      });

      it("replaces the saved orders of each order's country too, keeping the others", async () => {
        const sgOrder = storedOrder(order('SG', [offerId(5)], offerId(5), 1));
        const seed = brand(1, {
          main_links: [storedMainLink(mainLink('TH', offerId(2), 2))],
          program_orders: [
            storedOrder(order('TH', [offerId(2), offerId(1)], offerId(2), 3)),
            sgOrder,
            storedOrder(order('MY', [offerId(7)], offerId(7), 4)),
          ],
        });
        await h.store('brands', seed);
        const orders = [
          order('TH', [offerId(1), offerId(2)], offerId(1), 10),
          order('MY', [offerId(1), offerId(7)], null, 10),
        ];

        await port.replaceMainLinks(brandId(1), {
          cleared: ['TH'],
          mainLinks: [mainLink('TH', offerId(1), 10)],
          orders,
        });

        const after = await expectOnlyEntriesChanged(seed, [
          'main_links',
          'program_orders',
        ]);
        expect(after.main_links).toEqual([
          storedMainLink(mainLink('TH', offerId(1), 10)),
        ]);
        expect(after.program_orders).toEqual([
          sgOrder,
          ...orders.map(storedOrder),
        ]);
      });

      it('stores a main link kept from a stored brand-wide pick exactly as given, a field the port does not name included, its offer id as an id', async () => {
        const seed = brand(1);
        await h.store('brands', seed);
        const fromStoredPick = {
          ...mainLink('ALL', offerId(4), 2),
          note: 'kept from the stored pick',
          country: 'SG',
        } as MainLinkEntry;

        await port.replaceMainLinks(brandId(1), {
          cleared: ['ALL'],
          mainLinks: [mainLink('ALL', offerId(3), 10), fromStoredPick],
          orders: [],
        });

        const after = await expectOnlyEntriesChanged(seed, ['main_links']);
        expect(after.main_links).toEqual([
          storedMainLink(mainLink('ALL', offerId(3), 10)),
          { ...fromStoredPick, offer_id: oid(offerId(4)) },
        ]);
        expect(Object.keys((after.main_links as Row[])[1])).toEqual([
          'country',
          'offer_id',
          'set_by',
          'set_at',
          'note',
        ]);
      });
    });

    // -----------------------------------------------------------------
    // saveSystemPick, takeBackSystemPick
    // -----------------------------------------------------------------

    describe('saveSystemPick', () => {
      const guard = {
        brandWide: BRAND_WIDE,
        offerIds: [offerId(1), offerId(2)],
      };

      it('saves the pick while nobody chose for the country: the other main links and orders stay, the pick is added last, its offer id as an id', async () => {
        const seed = brand(1, {
          main_links: [
            storedMainLink(mainLink('SG', offerId(1), 1)),
            storedMainLink(mainLink(BRAND_WIDE, offerId(3), 2)),
          ],
          program_orders: [
            storedOrder(order('SG', [offerId(1)], offerId(1), 3)),
          ],
        });
        const twin = brand(6, {
          _id: oid(twinOf(brandId(1))),
          brand_slug: 'synthetic-twin',
        });
        await h.store('brands', twin, seed);
        const pick = systemPick('TH', offerId(2));

        await expect(
          port.saveSystemPick(brandId(1), pick, guard),
        ).resolves.toBe(true);

        const after = await expectOnlyEntriesChanged(seed, ['main_links']);
        expect(after.main_links).toEqual([
          ...(seed.main_links as Row[]),
          { ...pick, offer_id: oid(offerId(2)) },
        ]);
        expect(await storedById('brands', twinOf(brandId(1)))).toEqual(twin);
      });

      it('saves the pick on a brand with no main links', async () => {
        const seed = brand(1);
        await h.store('brands', seed);
        const pick = systemPick('TH', offerId(1));

        await expect(
          port.saveSystemPick(brandId(1), pick, guard),
        ).resolves.toBe(true);

        const after = await expectOnlyEntriesChanged(seed, ['main_links']);
        expect(after.main_links).toEqual([
          { ...pick, offer_id: oid(offerId(1)) },
        ]);
      });

      it.each([
        [
          'a main link of the country',
          { main_links: [storedMainLink(mainLink('TH', offerId(9), 1))] },
        ],
        [
          'a saved order of the country',
          { program_orders: [storedOrder(order('TH', [offerId(9)], null, 1))] },
        ],
        [
          'a brand-wide pick of the first link that works there',
          {
            main_links: [storedMainLink(mainLink(BRAND_WIDE, offerId(1), 1))],
          },
        ],
        [
          'a brand-wide pick of the last link that works there',
          {
            main_links: [storedMainLink(mainLink(BRAND_WIDE, offerId(2), 1))],
          },
        ],
      ])(
        'answers false and writes nothing when the brand holds %s',
        async (_what, fields) => {
          const seed = brand(1, fields);
          await h.store('brands', seed);

          await expect(
            port.saveSystemPick(
              brandId(1),
              systemPick('TH', offerId(1)),
              guard,
            ),
          ).resolves.toBe(false);

          expect(await h.stored('brands')).toEqual([seed]);
        },
      );

      it('is not refused by a brand-wide pick of another link, nor by a main link of another country whose link works here: one entry must hold both', async () => {
        const seed = brand(1, {
          main_links: [
            storedMainLink(mainLink(BRAND_WIDE, offerId(7), 1)),
            storedMainLink(mainLink('SG', offerId(2), 2)),
          ],
          program_orders: [storedOrder(order('SG', [offerId(2)], null, 3))],
        });
        await h.store('brands', seed);

        await expect(
          port.saveSystemPick(brandId(1), systemPick('TH', offerId(1)), guard),
        ).resolves.toBe(true);
      });

      it('answers false when no brand has the id', async () => {
        const other = brand(2);
        await h.store('brands', other);

        await expect(
          port.saveSystemPick(brandId(1), systemPick('TH', offerId(1)), guard),
        ).resolves.toBe(false);
        expect(await h.stored('brands')).toEqual([other]);
      });

      describe('replacing an existing pick (#3883 Option A)', () => {
        const previous: MainLinkEntry = {
          country: 'TH',
          offer_id: offerId(1),
          set_by: 'the system',
          set_at: at(5),
        };
        const replaceGuard = {
          ...guard,
          replacing: [previous],
        };

        it('replaces the matching country entry and keeps other countries, null entries and orders', async () => {
          const sg = storedMainLink(mainLink('SG', offerId(3), 1));
          const seed = brand(1, {
            main_links: [sg, null, storedMainLink(previous)],
            program_orders: [
              storedOrder(order('SG', [offerId(3)], offerId(3), 2)),
            ],
          });
          await h.store('brands', seed);
          const nextPick = systemPick('TH', offerId(2));

          await expect(
            port.saveSystemPick(brandId(1), nextPick, replaceGuard),
          ).resolves.toBe(true);

          const after = await expectOnlyEntriesChanged(seed, ['main_links']);
          expect(after.main_links).toEqual([
            sg,
            null,
            { ...nextPick, offer_id: oid(offerId(2)) },
          ]);
        });

        it('matches a legacy country entry with no set_at or explicit null set_by/set_at, and refuses if it gained a set_at meanwhile', async () => {
          const legacy: MainLinkEntry = {
            country: 'TH',
            offer_id: offerId(1),
            set_by: 'synthetic-admin@example.invalid',
          };
          const seed = brand(1, {
            main_links: [storedMainLink(legacy)],
          });
          await h.store('brands', seed);

          await expect(
            port.saveSystemPick(brandId(1), systemPick('TH', offerId(2)), {
              ...guard,
              replacing: [legacy],
            }),
          ).resolves.toBe(true);

          await h.reset();
          const explicitNulls = {
            country: 'TH',
            offer_id: offerId(1),
            set_by: null as unknown as string,
            set_at: null as unknown as Date,
          };
          const withNulls = brand(1, {
            main_links: [storedMainLink(explicitNulls)],
          });
          await h.store('brands', withNulls);

          await expect(
            port.saveSystemPick(brandId(1), systemPick('TH', offerId(2)), {
              ...guard,
              replacing: [{ country: 'TH', offer_id: offerId(1) }],
            }),
          ).resolves.toBe(true);

          await h.reset();
          const withDate = brand(1, {
            main_links: [storedMainLink({ ...legacy, set_at: at(9) })],
          });
          await h.store('brands', withDate);

          await expect(
            port.saveSystemPick(brandId(1), systemPick('TH', offerId(2)), {
              ...guard,
              replacing: [legacy],
            }),
          ).resolves.toBe(false);
          expect(await h.stored('brands')).toEqual([withDate]);
        });

        it('replaces multiple country entries together and refuses a partial match or absent main_links', async () => {
          const older: MainLinkEntry = {
            country: 'TH',
            offer_id: offerId(1),
            set_by: 'synthetic-admin@example.invalid',
            set_at: at(2),
          };
          const newer: MainLinkEntry = {
            country: 'TH',
            offer_id: offerId(1),
            set_by: 'the system',
            set_at: at(5),
          };
          const seed = brand(1, {
            main_links: [storedMainLink(older), storedMainLink(newer)],
          });
          await h.store('brands', seed);
          const nextPick = systemPick('TH', offerId(2));

          await expect(
            port.saveSystemPick(brandId(1), nextPick, {
              ...guard,
              replacing: [older, newer],
            }),
          ).resolves.toBe(true);
          const after = await expectOnlyEntriesChanged(seed, ['main_links']);
          expect(after.main_links).toEqual([
            { ...nextPick, offer_id: oid(offerId(2)) },
          ]);

          // Partial match (only one of the two expected entries stored): refuse.
          await h.reset();
          const partial = brand(1, { main_links: [storedMainLink(newer)] });
          await h.store('brands', partial);
          await expect(
            port.saveSystemPick(brandId(1), nextPick, {
              ...guard,
              replacing: [older, newer],
            }),
          ).resolves.toBe(false);
          expect(await h.stored('brands')).toEqual([partial]);

          // Absent main_links when expecting a pick to replace: refuse.
          await h.reset();
          const missingLinks = brand(1);
          await h.store('brands', missingLinks);
          await expect(
            port.saveSystemPick(brandId(1), nextPick, replaceGuard),
          ).resolves.toBe(false);
          expect(await h.stored('brands')).toEqual([missingLinks]);
        });

        it('normalizes an uppercase hex offer_id in the saved system pick', async () => {
          const seed = brand(1, { main_links: [storedMainLink(previous)] });
          await h.store('brands', seed);
          const upperPick = systemPick('TH', offerId(2).toUpperCase());

          await expect(
            port.saveSystemPick(brandId(1), upperPick, replaceGuard),
          ).resolves.toBe(true);
          const readBack = await port.brandForPage(brandId(1));
          expect(readBack?.main_links).toEqual([
            { ...systemPick('TH', offerId(2)), offer_id: offerId(2) },
          ]);
        });

        it.each([
          [
            'the country entry was removed',
            { main_links: [storedMainLink(mainLink('SG', offerId(3), 1))] },
          ],
          [
            'the country entry offer_id changed',
            {
              main_links: [
                storedMainLink({ ...previous, offer_id: offerId(2) }),
              ],
            },
          ],
          [
            'the country entry set_by changed',
            {
              main_links: [
                storedMainLink({
                  ...previous,
                  set_by: 'synthetic-admin@example.invalid',
                }),
              ],
            },
          ],
          [
            'the country entry set_at changed',
            {
              main_links: [storedMainLink({ ...previous, set_at: at(6) })],
            },
          ],
          [
            'a second country entry was added alongside the expected one',
            {
              main_links: [
                storedMainLink(previous),
                storedMainLink(mainLink('TH', offerId(2), 7)),
              ],
            },
          ],
          [
            'a saved order was added for the country',
            {
              main_links: [storedMainLink(previous)],
              program_orders: [
                storedOrder(order('TH', [offerId(1), offerId(2)], null, 7)),
              ],
            },
          ],
          [
            'a brand-wide pick of a country link was added',
            {
              main_links: [
                storedMainLink(previous),
                storedMainLink(mainLink(BRAND_WIDE, offerId(2), 7)),
              ],
            },
          ],
        ])(
          'answers false and writes nothing when %s',
          async (_what, fields) => {
            const seed = brand(1, fields);
            await h.store('brands', seed);

            await expect(
              port.saveSystemPick(
                brandId(1),
                systemPick('TH', offerId(2)),
                replaceGuard,
              ),
            ).resolves.toBe(false);
            expect(await h.stored('brands')).toEqual([seed]);
          },
        );

        it('allows an already-seen broken brand-wide pick to remain untouched while refusing a new or updated one', async () => {
          const brokenAll: MainLinkEntry = {
            country: BRAND_WIDE,
            offer_id: offerId(1),
            set_by: 'synthetic-admin@example.invalid',
            set_at: at(4),
          };
          const seed = brand(1, {
            main_links: [storedMainLink(brokenAll)],
          });
          await h.store('brands', seed);
          const nextPick = systemPick('TH', offerId(2));

          await expect(
            port.saveSystemPick(brandId(1), nextPick, {
              ...guard,
              allowedBrandWide: [brokenAll],
            }),
          ).resolves.toBe(true);
          const after = await expectOnlyEntriesChanged(seed, ['main_links']);
          expect(after.main_links).toEqual([
            storedMainLink(brokenAll),
            { ...nextPick, offer_id: oid(offerId(2)) },
          ]);

          await h.reset();
          const refreshedAll = brand(1, {
            main_links: [storedMainLink({ ...brokenAll, set_at: at(10) })],
          });
          await h.store('brands', refreshedAll);
          await expect(
            port.saveSystemPick(brandId(1), nextPick, {
              ...guard,
              allowedBrandWide: [brokenAll],
            }),
          ).resolves.toBe(false);
          expect(await h.stored('brands')).toEqual([refreshedAll]);

          await h.reset();
          const differentAll = brand(1, {
            main_links: [storedMainLink(mainLink(BRAND_WIDE, offerId(2), 10))],
          });
          await h.store('brands', differentAll);
          await expect(
            port.saveSystemPick(brandId(1), nextPick, {
              ...guard,
              allowedBrandWide: [brokenAll],
            }),
          ).resolves.toBe(false);
          expect(await h.stored('brands')).toEqual([differentAll]);
        });

        it('checks replacing and allowedBrandWide together, including multiple brand-wide entries', async () => {
          const olderAll: MainLinkEntry = {
            country: BRAND_WIDE,
            offer_id: offerId(1),
            set_by: 'synthetic-admin@example.invalid',
            set_at: at(2),
          };
          const newerAll: MainLinkEntry = {
            country: BRAND_WIDE,
            offer_id: offerId(1),
            set_by: 'synthetic-admin@example.invalid',
            set_at: at(4),
          };
          const seed = brand(1, {
            main_links: [
              storedMainLink(olderAll),
              storedMainLink(newerAll),
              storedMainLink(previous),
            ],
          });
          await h.store('brands', seed);
          const nextPick = systemPick('TH', offerId(2));

          await expect(
            port.saveSystemPick(brandId(1), nextPick, {
              ...guard,
              replacing: [previous],
              allowedBrandWide: [olderAll, newerAll],
            }),
          ).resolves.toBe(true);
          const after = await expectOnlyEntriesChanged(seed, ['main_links']);
          expect(after.main_links).toEqual([
            storedMainLink(olderAll),
            storedMainLink(newerAll),
            { ...nextPick, offer_id: oid(offerId(2)) },
          ]);

          // Extra unallowed ALL entry alongside the expected country pick: refuse.
          await h.reset();
          const extraAll = brand(1, {
            main_links: [
              storedMainLink(olderAll),
              storedMainLink(newerAll),
              storedMainLink(mainLink(BRAND_WIDE, offerId(2), 11)),
              storedMainLink(previous),
            ],
          });
          await h.store('brands', extraAll);
          await expect(
            port.saveSystemPick(brandId(1), nextPick, {
              ...guard,
              replacing: [previous],
              allowedBrandWide: [olderAll, newerAll],
            }),
          ).resolves.toBe(false);
          expect(await h.stored('brands')).toEqual([extraAll]);
        });
      });
    });

    describe('takeBackSystemPick', () => {
      it('removes the main link equal to the pick, and keeps one that differs in its country, its offer, who or when alone', async () => {
        const pick = systemPick('TH', offerId(1));
        const stored = { ...pick, offer_id: oid(offerId(1)) };
        const decoys = [
          { ...stored, country: 'SG' },
          { ...stored, offer_id: oid(offerId(2)) },
          { ...stored, set_by: 'synthetic-admin@example.invalid' },
          { ...stored, set_at: at(31) },
        ];
        const seed = brand(1, {
          main_links: [decoys[0], decoys[1], stored, decoys[2], decoys[3]],
          program_orders: [storedOrder(order('TH', [offerId(1)], null, 1))],
        });
        const twin = brand(6, {
          _id: oid(twinOf(brandId(1))),
          brand_slug: 'synthetic-twin',
          main_links: [stored],
        });
        await h.store('brands', twin, seed);

        await port.takeBackSystemPick(brandId(1), pick);

        const after = await expectOnlyEntriesChanged(seed, ['main_links']);
        expect(after.main_links).toEqual(decoys);
        expect(await storedById('brands', twinOf(brandId(1)))).toEqual(twin);
      });

      it('leaves a brand with no main links an empty list', async () => {
        const seed = brand(1);
        await h.store('brands', seed);

        await port.takeBackSystemPick(brandId(1), systemPick('TH', offerId(1)));

        const after = await expectOnlyEntriesChanged(seed, ['main_links']);
        expect(after.main_links).toEqual([]);
      });

      it('with restore: puts back the previous entries only while the pick is still stored', async () => {
        const pick = systemPick('TH', offerId(2));
        const previous: MainLinkEntry = {
          country: 'TH',
          offer_id: offerId(1),
          set_by: 'synthetic-admin@example.invalid',
          set_at: at(5),
        };
        const sg = storedMainLink(mainLink('SG', offerId(3), 1));
        const seed = brand(1, {
          main_links: [sg, { ...pick, offer_id: oid(offerId(2)) }],
        });
        await h.store('brands', seed);

        await port.takeBackSystemPick(brandId(1), pick, [previous]);

        const after = await expectOnlyEntriesChanged(seed, ['main_links']);
        expect(after.main_links).toEqual([sg, storedMainLink(previous)]);

        // If an admin already overwrote the pick, restore does nothing.
        await h.reset();
        const adminPick = storedMainLink(mainLink('TH', offerId(3), 40));
        const overwritten = brand(1, { main_links: [sg, adminPick] });
        await h.store('brands', overwritten);

        await port.takeBackSystemPick(brandId(1), pick, [previous]);

        expect(await h.stored('brands')).toEqual([overwritten]);

        // If an admin saved a program order for the country meanwhile, restore refuses to clobber it.
        await h.reset();
        const withSavedOrder = brand(1, {
          main_links: [sg, { ...pick, offer_id: oid(offerId(2)) }],
          program_orders: [
            storedOrder(order('TH', [offerId(2), offerId(1)], offerId(2), 41)),
          ],
        });
        await h.store('brands', withSavedOrder);

        await port.takeBackSystemPick(brandId(1), pick, [previous]);

        expect(await h.stored('brands')).toEqual([withSavedOrder]);

        // If another pick for the same country appeared alongside the system pick, restore refuses.
        await h.reset();
        const withExtraCountryPick = brand(1, {
          main_links: [sg, { ...pick, offer_id: oid(offerId(2)) }, adminPick],
        });
        await h.store('brands', withExtraCountryPick);

        await port.takeBackSystemPick(brandId(1), pick, [previous]);

        expect(await h.stored('brands')).toEqual([withExtraCountryPick]);

        // Absent main_links with restore writes nothing.
        await h.reset();
        const noLinks = brand(1);
        await h.store('brands', noLinks);

        await port.takeBackSystemPick(brandId(1), pick, [previous]);

        expect(await h.stored('brands')).toEqual([noLinks]);
      });

      it('with restore: puts back legacy (no set_at) and multiple previous entries verbatim', async () => {
        const pick = systemPick('TH', offerId(2));
        const legacy: MainLinkEntry = {
          country: 'TH',
          offer_id: offerId(1),
          set_by: 'synthetic-admin@example.invalid',
        };
        const newer: MainLinkEntry = {
          country: 'TH',
          offer_id: offerId(1),
          set_by: 'the system',
          set_at: at(6),
        };
        const seed = brand(1, {
          main_links: [{ ...pick, offer_id: oid(offerId(2)) }],
        });
        await h.store('brands', seed);

        await port.takeBackSystemPick(brandId(1), pick, [legacy, newer]);

        const after = await expectOnlyEntriesChanged(seed, ['main_links']);
        expect(after.main_links).toEqual([
          storedMainLink(legacy),
          storedMainLink(newer),
        ]);
      });
    });

    describe('brandsWithSavedProgramOrders', () => {
      it('answers only brands with a saved order; a brand whose order list is empty or absent is left out', async () => {
        await h.store(
          'brands',
          brand(2, { program_orders: [] }),
          brand(4),
          brand(1, {
            program_orders: [storedOrder(order('TH', [offerId(1)], null, 1))],
          }),
          brand(3, {
            program_orders: [storedOrder(order('SG', [offerId(2)], null, 2))],
          }),
        );

        expect(await port.brandsWithSavedProgramOrders()).toEqual([
          brandId(1),
          brandId(3),
        ]);
      });
    });

    describe('brandForProgramTakeover', () => {
      it('answers the named brand with its orders, cut to the fields the check names; its twin is left out', async () => {
        const twin = brand(2);
        const entry = order('TH', [offerId(1)], offerId(1), 1);
        const target = brand(1, { program_orders: [storedOrder(entry)] });
        await h.store('brands', twin, target);

        expect(await port.brandForProgramTakeover(brandId(1))).toEqual({
          _id: brandId(1),
          brand_name: target.brand_name,
          program_orders: [entry],
        });
        expect(
          await port.brandForProgramTakeover(twinOf(brandId(1))),
        ).toBeNull();
      });

      it('keeps a stored null in_use_offer_id apart from a missing one', async () => {
        const withNull = order('TH', [offerId(1)], null, 1);
        const withMissing = without(
          order('SG', [offerId(2)], null, 2),
          'in_use_offer_id',
        );
        await h.store(
          'brands',
          brand(1, {
            program_orders: [
              storedOrder(withNull),
              {
                country: 'SG',
                offer_ids: [oid(offerId(2))],
                set_by: withMissing.set_by,
                set_at: withMissing.set_at,
              },
            ],
          }),
        );

        const row = await port.brandForProgramTakeover(brandId(1));

        expect(row?.program_orders).toHaveLength(2);
        expect(row?.program_orders?.[0].in_use_offer_id).toBeNull();
        expect(row?.program_orders?.[1].in_use_offer_id).toBeUndefined();
      });
    });

    describe('offersForProgramTakeover', () => {
      it('answers every link of the brand, including partner_hidden_reason; another brand is left out', async () => {
        await h.store(
          'offers',
          offer(1, {
            brand_id: oid(brandId(1)),
            partner_hidden_reason: 'mint_failures',
          }),
          offer(2, { brand_id: oid(brandId(2)) }),
        );

        const rows = await port.offersForProgramTakeover(brandId(1));
        expect(rows).toHaveLength(1);
        expect(rows[0]._id).toBe(offerId(1));
        expect(rows[0].partner_hidden_reason).toBe('mint_failures');
      });
    });

    describe('multiLinkAutoPickCandidates', () => {
      it('answers only live partner links with a brand id across every partner source, cut to the auto-pick fields; decoys are left out', async () => {
        const wanted = [
          offer(10, {
            brand_id: oid(brandId(1)),
            source: 'involve',
            countries_iso: ['TH'],
            disabled: false,
            partner_availability: 'available',
            cashback_allowed: true,
            is_global: false,
          }),
          offer(11, {
            brand_id: oid(brandId(1)),
            source: 'optimise',
            countries_iso: ['SG'],
            disabled: false,
            partner_availability: 'available',
            cashback_allowed: true,
            is_global: false,
          }),
          offer(12, {
            brand_id: oid(brandId(2)),
            source: 'accesstrade',
            countries_iso: ['MY'],
            disabled: false,
            partner_availability: 'available',
            cashback_allowed: true,
            is_global: false,
          }),
        ];
        await h.store(
          'offers',
          // Decoys stored before the targets, one per filter clause:
          offer(1, { brand_id: null, source: 'involve' }),
          without(offer(2, { source: 'involve' }), 'brand_id'),
          offer(3, { brand_id: oid(brandId(1)), source: 'impact' }),
          offer(4, {
            brand_id: oid(brandId(1)),
            source: 'involve',
            disabled: true,
          }),
          offer(5, {
            brand_id: oid(brandId(1)),
            source: 'involve',
            status: 'pending_review',
          }),
          offer(6, {
            brand_id: oid(brandId(1)),
            source: 'involve',
            status: 'rejected',
          }),
          offer(7, {
            brand_id: oid(brandId(1)),
            source: 'involve',
            partner_availability: 'unavailable',
          }),
          offer(8, {
            brand_id: oid(brandId(1)),
            source: 'involve',
            cashback_allowed: false,
          }),
          ...wanted,
        );

        const rows = await port.multiLinkAutoPickCandidates();

        expect(rows.map((row) => row._id)).toEqual([
          offerId(10),
          offerId(11),
          offerId(12),
        ]);
        rows.forEach((row, i) =>
          expectExactPortRow(
            row,
            namedKeys(wanted[i], AUTO_PICK_CANDIDATE_FIELDS),
          ),
        );
        expect(rows.map((row) => row.countries_iso)).toEqual([
          ['TH'],
          ['SG'],
          ['MY'],
        ]);
      });
    });

    describe('brandIdsOfOffers', () => {
      it('answers the brand id of each offer named, as text; an offer not named is left out', async () => {
        await h.store(
          'offers',
          offer(1, { brand_id: oid(brandId(1)) }),
          offer(2, { brand_id: oid(brandId(2)) }),
        );

        expect(await port.brandIdsOfOffers([offerId(1)])).toEqual([brandId(1)]);
      });
    });

    describe('brandIdOfOffer', () => {
      it('answers one offer brand id as text; a twin id stored before it is not answered', async () => {
        await h.store(
          'offers',
          offer(2),
          offer(1, { brand_id: oid(brandId(1)) }),
        );

        expect(await port.brandIdOfOffer(offerId(1))).toBe(brandId(1));
        expect(await port.brandIdOfOffer(twinOf(offerId(1)))).toBeNull();
      });
    });

    describe('brandsWithOfferInProgramOrders', () => {
      it('answers only brands whose saved orders name the offer; another brand is left out', async () => {
        await h.store(
          'brands',
          brand(1, {
            program_orders: [storedOrder(order('TH', [offerId(1)], null, 1))],
          }),
          brand(2, {
            program_orders: [storedOrder(order('SG', [offerId(2)], null, 2))],
          }),
        );

        expect(await port.brandsWithOfferInProgramOrders(offerId(1))).toEqual([
          brandId(1),
        ]);
      });
    });

    describe('moveProgramInUseSnapshot', () => {
      it('moves only the matching brand and country when the snapshot matches, leaving decoys and twins untouched', async () => {
        const th = order('TH', [offerId(1), offerId(2)], offerId(1), 1);
        const sg = order('SG', [offerId(1), offerId(2)], offerId(1), 1);
        const twin = brand(8, {
          _id: oid(twinOf(brandId(1))),
          brand_slug: 'synthetic-twin',
          program_orders: [storedOrder(th)],
        });
        const other = brand(2, { program_orders: [storedOrder(th)] });
        await h.store(
          'brands',
          twin,
          other,
          brand(1, { program_orders: [storedOrder(sg), storedOrder(th)] }),
        );

        expect(
          await port.moveProgramInUseSnapshot(brandId(1), {
            country: 'TH',
            setAt: th.set_at ?? null,
            knownPrevious: true,
            previousInUseOfferId: offerId(1),
            nextInUseOfferId: offerId(2),
          }),
        ).toBe(true);

        const rows = await port.brandForProgramTakeover(brandId(1));
        expect(rows?.program_orders?.[0]?.in_use_offer_id).toBe(offerId(1));
        expect(rows?.program_orders?.[1]?.in_use_offer_id).toBe(offerId(2));
        expect(await storedById('brands', twinOf(brandId(1)))).toEqual(twin);
        expect(await storedById('brands', brandId(2))).toEqual(other);
      });

      it('leaves the snapshot unchanged when set_at or in_use_offer_id no longer matches', async () => {
        const saved = order('TH', [offerId(1), offerId(2)], offerId(1), 1);
        await h.store(
          'brands',
          brand(1, { program_orders: [storedOrder(saved)] }),
        );

        await port.moveProgramInUseSnapshot(brandId(1), {
          country: 'TH',
          setAt: at(2),
          knownPrevious: true,
          previousInUseOfferId: offerId(1),
          nextInUseOfferId: offerId(2),
        });
        await port.moveProgramInUseSnapshot(brandId(1), {
          country: 'TH',
          setAt: saved.set_at ?? null,
          knownPrevious: true,
          previousInUseOfferId: offerId(9),
          nextInUseOfferId: offerId(2),
        });

        const rows = await port.brandForProgramTakeover(brandId(1));
        expect(rows?.program_orders?.[0]?.in_use_offer_id).toBe(offerId(1));
      });

      it('matches missing in_use_offer_id when knownPrevious is false, and leaves a stored null untouched', async () => {
        const missing = {
          country: 'TH',
          offer_ids: [oid(offerId(1)), oid(offerId(2))],
          set_by: 'synthetic-admin-1@example.invalid',
          set_at: at(1),
        };
        const storedNull = storedOrder(
          order('TH', [offerId(1), offerId(2)], null, 1),
        );
        await h.store(
          'brands',
          brand(1, { program_orders: [missing] }),
          brand(2, { program_orders: [storedNull] }),
        );

        await port.moveProgramInUseSnapshot(brandId(1), {
          country: 'TH',
          setAt: at(1),
          knownPrevious: false,
          previousInUseOfferId: null,
          nextInUseOfferId: offerId(2),
        });
        await port.moveProgramInUseSnapshot(brandId(2), {
          country: 'TH',
          setAt: at(1),
          knownPrevious: false,
          previousInUseOfferId: null,
          nextInUseOfferId: offerId(2),
        });

        expect(
          (await port.brandForProgramTakeover(brandId(1)))?.program_orders?.[0]
            ?.in_use_offer_id,
        ).toBe(offerId(2));
        expect(
          (await port.brandForProgramTakeover(brandId(2)))?.program_orders?.[0]
            ?.in_use_offer_id,
        ).toBeNull();
      });

      it('matches a stored null when knownPrevious is true with null previousInUseOfferId', async () => {
        const saved = order('TH', [offerId(1), offerId(2)], null, 1);
        await h.store(
          'brands',
          brand(1, { program_orders: [storedOrder(saved)] }),
        );

        await port.moveProgramInUseSnapshot(brandId(1), {
          country: 'TH',
          setAt: at(1),
          knownPrevious: true,
          previousInUseOfferId: null,
          nextInUseOfferId: offerId(2),
        });

        expect(
          (await port.brandForProgramTakeover(brandId(1)))?.program_orders?.[0]
            ?.in_use_offer_id,
        ).toBe(offerId(2));
      });

      it('stores null (not an ObjectId) when nextInUseOfferId is null', async () => {
        const saved = order('TH', [offerId(1), offerId(2)], offerId(1), 1);
        await h.store(
          'brands',
          brand(1, { program_orders: [storedOrder(saved)] }),
        );

        await port.moveProgramInUseSnapshot(brandId(1), {
          country: 'TH',
          setAt: at(1),
          knownPrevious: true,
          previousInUseOfferId: offerId(1),
          nextInUseOfferId: null,
        });

        const stored = await storedById('brands', brandId(1));
        expect(
          (stored?.program_orders as Array<{ in_use_offer_id?: unknown }>)?.[0]
            ?.in_use_offer_id,
        ).toBeNull();
      });

      it('matches missing or null set_at when setAt is null (step 19 shape)', async () => {
        const missingSetAt = {
          country: 'TH',
          offer_ids: [oid(offerId(1)), oid(offerId(2))],
          in_use_offer_id: oid(offerId(1)),
          set_by: 'synthetic-admin-1@example.invalid',
        };
        const nullSetAt = {
          country: 'SG',
          offer_ids: [oid(offerId(1)), oid(offerId(2))],
          in_use_offer_id: oid(offerId(1)),
          set_by: 'synthetic-admin-1@example.invalid',
          set_at: null,
        };
        const datedSetAt = storedOrder(
          order('MY', [offerId(1), offerId(2)], offerId(1), 1),
        );
        await h.store(
          'brands',
          brand(1, { program_orders: [missingSetAt, nullSetAt, datedSetAt] }),
        );

        await expect(
          port.moveProgramInUseSnapshot(brandId(1), {
            country: 'TH',
            setAt: null,
            knownPrevious: true,
            previousInUseOfferId: offerId(1),
            nextInUseOfferId: offerId(2),
          }),
        ).resolves.toBe(true);
        await expect(
          port.moveProgramInUseSnapshot(brandId(1), {
            country: 'SG',
            setAt: null,
            knownPrevious: true,
            previousInUseOfferId: offerId(1),
            nextInUseOfferId: offerId(2),
          }),
        ).resolves.toBe(true);
        await port.moveProgramInUseSnapshot(brandId(1), {
          country: 'MY',
          setAt: null,
          knownPrevious: true,
          previousInUseOfferId: offerId(1),
          nextInUseOfferId: offerId(2),
        });

        const row = await port.brandForProgramTakeover(brandId(1));
        expect(row?.program_orders?.[0]?.in_use_offer_id).toBe(offerId(2));
        expect(row?.program_orders?.[1]?.in_use_offer_id).toBe(offerId(2));
        expect(row?.program_orders?.[2]?.in_use_offer_id).toBe(offerId(1));
      });

      it('answers false and writes nothing when no brand has the id', async () => {
        const other = brand(2, {
          program_orders: [
            storedOrder(order('TH', [offerId(1), offerId(2)], offerId(1), 1)),
          ],
        });
        await h.store('brands', other);

        await expect(
          port.moveProgramInUseSnapshot(brandId(1), {
            country: 'TH',
            setAt: at(1),
            knownPrevious: true,
            previousInUseOfferId: offerId(1),
            nextInUseOfferId: offerId(2),
          }),
        ).resolves.toBe(false);
        expect(await h.stored('brands')).toEqual([other]);
      });
    });

    // -----------------------------------------------------------------
    // A store that is down
    // -----------------------------------------------------------------

    describe('a store that is down', () => {
      it.each(EVERY_CALL)(
        '%s rejects, and never throws at once',
        async (_name, call) => {
          const broken = h.brokenPort();
          let answer: Promise<unknown> | undefined;
          expect(() => {
            answer = call(broken);
          }).not.toThrow();
          await expect(answer).rejects.toThrow();
        },
      );
    });

    // -----------------------------------------------------------------
    // Logging
    // -----------------------------------------------------------------

    describe('logging', () => {
      it('no method logs: on stored rows, on an empty store (every missing answer) or on a store that is down', async () => {
        const levels = [
          'log',
          'error',
          'warn',
          'debug',
          'verbose',
          'fatal',
        ] as const;
        const spies: jest.SpyInstance[] = [
          ...levels.map((level) =>
            jest
              .spyOn(Logger.prototype, level)
              .mockImplementation(() => undefined),
          ),
          ...levels.map((level) =>
            jest.spyOn(Logger, level).mockImplementation(() => undefined),
          ),
          ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
            jest.spyOn(console, level).mockImplementation(() => undefined),
          ),
        ];
        try {
          await h.store('offers', offer(1));
          await h.store('brands', brand(1));
          const working = h.port();
          const broken = h.brokenPort();
          for (const [, call] of EVERY_CALL) {
            await call(working).catch(() => undefined);
            await call(broken).catch(() => undefined);
          }
          // An empty store: every read misses, the slug write finds no
          // brand, the pick finds nothing to change.
          await h.reset();
          for (const [, call] of EVERY_CALL) {
            await call(working).catch(() => undefined);
          }
          const logged = spies.flatMap((spy) => spy.mock.calls);
          expect(inspect(logged, { depth: 10 })).toBe('[]');
        } finally {
          for (const spy of spies) spy.mockRestore();
        }
      });
    });
  });
}

/** Every method of the port once, with arguments a store can answer. */
const EVERY_CALL: Array<[string, (p: BrandPagesPort) => Promise<unknown>]> = [
  ['everyOffer', (p) => p.everyOffer()],
  ['brandsByIds', (p) => p.brandsByIds([brandId(1)])],
  ['brandForPage', (p) => p.brandForPage(brandId(1))],
  ['offersOfBrand', (p) => p.offersOfBrand(brandId(1))],
  [
    'slugTakenByAnotherBrand',
    (p) => p.slugTakenByAnotherBrand('synthetic-slug', brandId(1)),
  ],
  ['unarchivedCouponsOf', (p) => p.unarchivedCouponsOf([offerId(1)])],
  ['firstFeeRate', (p) => p.firstFeeRate()],
  ['writeBrandSlug', (p) => p.writeBrandSlug(brandId(1), 'synthetic-slug', [])],
  [
    'writeBrandInfo',
    (p) =>
      p.writeBrandInfo([offerId(1)], { offer_name_display: 'Synthetic' }, null),
  ],
  [
    'replaceProgramOrder',
    (p) =>
      p.replaceProgramOrder(brandId(1), order('TH', [offerId(1)], null, 1)),
  ],
  [
    'replaceMainLinks',
    (p) =>
      p.replaceMainLinks(brandId(1), {
        cleared: ['TH'],
        mainLinks: [mainLink('TH', offerId(1), 1)],
        orders: [],
      }),
  ],
  [
    'saveSystemPick',
    (p) =>
      p.saveSystemPick(brandId(1), systemPick('TH', offerId(1)), {
        brandWide: BRAND_WIDE,
        offerIds: [offerId(1)],
      }),
  ],
  [
    'takeBackSystemPick',
    (p) => p.takeBackSystemPick(brandId(1), systemPick('TH', offerId(1))),
  ],
  ['brandsWithSavedProgramOrders', (p) => p.brandsWithSavedProgramOrders()],
  ['brandForProgramTakeover', (p) => p.brandForProgramTakeover(brandId(1))],
  ['offersForProgramTakeover', (p) => p.offersForProgramTakeover(brandId(1))],
  ['multiLinkAutoPickCandidates', (p) => p.multiLinkAutoPickCandidates()],
  ['brandIdsOfOffers', (p) => p.brandIdsOfOffers([offerId(1)])],
  ['brandIdOfOffer', (p) => p.brandIdOfOffer(offerId(1))],
  [
    'brandsWithOfferInProgramOrders',
    (p) => p.brandsWithOfferInProgramOrders(offerId(1)),
  ],
  [
    'moveProgramInUseSnapshot',
    (p) =>
      p.moveProgramInUseSnapshot(brandId(1), {
        country: 'TH',
        setAt: at(1),
        knownPrevious: true,
        previousInUseOfferId: offerId(1),
        nextInUseOfferId: offerId(2),
      }),
  ],
];
