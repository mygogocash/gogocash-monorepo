import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  ShopLinkCriteria,
  ShopLinkScope,
  ShopLinksPort,
  XtraImportWrite,
} from './shop-links.port';

/**
 * The contract every `ShopLinksPort` adapter keeps (#6402 Part 30). The
 * MongoDB adapter runs it on a real replica set and on in-memory stand-ins for
 * its models (CI); a later store runs the same suite.
 *
 * Every read and write meets decoys: for each condition of a method, a row
 * that differs from the wanted row in that condition alone, stored BEFORE the
 * wanted row, which the call must leave out or leave alone; for each value of
 * a list and each spelling of a market, a row that matches through it alone.
 * The page read and the two counts each meet every decoy on their own, so no
 * one of them can drop a criterion another keeps. Each bound has a row on it
 * and a row just past it; the page's sort is pinned by rows stored in another
 * order (two of them share a name); each projection by the exact keys of its
 * rows. The import runs in a run that commits and in one that fails after it,
 * which must leave the store as it was. A store failure is a rejection from
 * every method, never an empty list, a null, a zero, `false` or a duplicate.
 *
 * Rows keep the store's own values: an id is the store's id (`idOf`).
 */
type Row = Record<string, unknown>;

/** The shop links' unique fences: the link key, and an imported link's feed shop number. */
export type ShopLinkFence = 'link-key' | 'feed-shop';

export interface ShopLinksContractHarness {
  port(): ShopLinksPort;
  /** The transaction port of the same store. */
  transactions(): TransactionPort;
  /** Empties the shop links, programmes, conversions and feed, and removes the shop links' fences. */
  reset(): Promise<void>;
  /** Builds the shop links' unique fences: both, or the one named. */
  buildFences(which: 'both' | ShopLinkFence): Promise<void>;
  /** Stores rows outside the port, as given, in the order given. */
  insert(rows: {
    shopLinks?: Row[];
    offers?: Row[];
    conversions?: Row[];
    feed?: Row[];
  }): Promise<void>;
  /** The shop links as stored, every field, read outside any run, in stored order. */
  storedShopLinks(): Promise<Row[]>;
  /** The store's own id for a 24-hex string. */
  idOf(hex: string): unknown;
  /** The 24 hex characters of a store id. */
  hexOf(id: unknown): string;
  /** A port whose database fails every read and every write. */
  brokenPort(): ShopLinksPort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
  /**
   * A port whose conversions cost `msPerRow` of the store's time for each
   * stored conversion a read passes over (every other read is as usual).
   */
  slowConversionsPort(msPerRow: number): Promise<ShopLinksPort>;
  /** True only for a read the store stopped at its time limit. */
  isTimeLimitError(error: unknown): boolean;
  /** False when relational schema enforces typed columns on `conversions.provider_shop_id`, `conversions.adv_sub1`, and `conversions.provider_same_shop`. */
  supportsBsonMixedConversionTypes?: boolean;
}

/**
 * What a call fails with. It must fail: a call that answers instead returns a
 * marker the caller's `expect` rejects, so a swallowed store error cannot pass.
 */
const ANSWERED = Symbol('answered instead of failing');
async function failureOf(call: () => unknown): Promise<unknown> {
  try {
    await call();
  } catch (error) {
    return error;
  }
  return ANSWERED;
}

const STAMP = new Date('2026-11-01T00:00:00.000Z');
const SINCE = new Date('2026-10-16T05:00:00.000Z');
const IMPORTED_AT = new Date('2026-11-15T05:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const ms = (date: Date, offset: number) => new Date(date.getTime() + offset);
const AFTER_THE_WORK = new Error('the run fails after its work is done');
const RAN_AGAIN = 'the run ran again after a duplicate key';

/** A 24-hex id, zero-padded, so numeric order and byte order agree. */
const hexAt = (kind: number, n: number) =>
  `${kind.toString(16)}${n.toString(16).padStart(23, '0')}`;
const shopHex = (n: number) => hexAt(0xa, n);
const offerHex = (n: number) => hexAt(0xb, n);
const conversionHex = (n: number) => hexAt(0xc, n);
const feedHex = (n: number) => hexAt(0xd, n);

/** The programme fields every programme read answers, with `_id`. */
const PROGRAMME_KEYS = [
  '_id',
  'offer_name',
  'offer_name_display',
  'source',
  'countries',
  'countries_iso',
  'is_global',
  'merchant_domains',
  'disabled',
  'status',
  'partner_availability',
  'cashback_allowed',
];

/** The feed fields the import reads, with `_id`. */
const FEED_KEYS = [
  '_id',
  'shopId',
  'shopName',
  'shopLink',
  'shopImage',
  'cashbackRate',
  'periodStart',
  'periodEnd',
  'offerId',
];

/** The stored link fields the import compares, with `_id`. */
const EXISTING_KEYS = [
  '_id',
  'source',
  'involve_shop_id',
  'shop_key',
  'shop_name',
  'shop_url',
  'offer_id',
  'cashback_rate',
  'logo_url',
  'xtra_valid_from',
  'xtra_valid_until',
  'admin_edited_at',
];

const sortedKeys = (row: unknown) =>
  Object.keys(row as Record<string, unknown>).sort();

export function describeShopLinksPortContract(
  name: string,
  harness: () => ShopLinksContractHarness,
): void {
  describe(`ShopLinksPort contract: ${name}`, () => {
    let h: ShopLinksContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    /** A stored admin shop on Shopee TH, switched on. Two built from the same fields differ in their id alone. */
    const shop = (n: number, fields: Row = {}): Row => ({
      _id: h.idOf(shopHex(n)),
      shop_name: `Shop ${n}`,
      marketplace: 'shopee',
      country: 'TH',
      shop_url: `https://shopee.co.th/synthetic-${n}`,
      shop_key: `shopee.co.th/synthetic-${n}`,
      offer_id: h.idOf(offerHex(1)),
      cashback_rate: 1.5,
      logo_url: null,
      source: 'admin',
      involve_shop_id: null,
      xtra_valid_from: null,
      xtra_valid_until: null,
      enabled: true,
      admin_edited_at: null,
      imported_at: null,
      created_by: 'seed-admin',
      updated_by: 'seed-admin',
      createdAt: STAMP,
      updatedAt: STAMP,
      __v: 0,
      ...fields,
    });
    /** A stored link from the Xtra import, not edited by an admin. */
    const imported = (n: number, fields: Row = {}): Row =>
      shop(n, {
        source: 'involve_xtra',
        involve_shop_id: 8000 + n,
        enabled: false,
        imported_at: STAMP,
        ...fields,
      });
    /** A stored programme with every programme field, and fields no read answers. */
    const programme = (n: number, fields: Row = {}): Row => ({
      _id: h.idOf(offerHex(n)),
      offer_name: `Programme ${n}`,
      offer_name_display: `Programme ${n} display`,
      source: 'involve',
      countries: ['Thailand'],
      countries_iso: ['TH'],
      is_global: false,
      merchant_domains: ['shopee.co.th'],
      disabled: false,
      status: 'active',
      partner_availability: 'available',
      cashback_allowed: true,
      offer_id: 6100 + n,
      commission: 7,
      createdAt: STAMP,
      ...fields,
    });
    /** A stored conversion of Shopee shop 1001, inside the window, its own order. */
    const conversion = (n: number, fields: Row = {}): Row => ({
      _id: h.idOf(conversionHex(n)),
      conversion_id: `conversion-${n}`,
      provider_shop_id: '1001',
      datetime_conversion: ms(SINCE, DAY_MS),
      adv_sub1: `order-${n}`,
      provider_same_shop: false,
      payout: 12.5,
      ...fields,
    });
    /** A stored active Shopee Xtra feed row of Thailand, with fields the import does not read. */
    const feedRow = (n: number, fields: Row = {}): Row => ({
      _id: h.idOf(feedHex(n)),
      source: 'involve_shopeextra',
      marketplace: 'shopee',
      active: true,
      country: 'TH',
      shopId: 8000 + n,
      shopName: `Feed shop ${n}`,
      shopLink: `https://shopee.co.th/feed-${n}`,
      shopImage: `https://example.invalid/feed-${n}.png`,
      cashbackRate: 2,
      periodStart: STAMP,
      periodEnd: ms(STAMP, 60 * DAY_MS),
      offerId: h.idOf(offerHex(1)),
      commission: 9,
      syncedAt: STAMP,
      ...fields,
    });

    const hexes = (rows: readonly unknown[]) =>
      rows.map((row) => h.hexOf((row as { _id: unknown })._id));
    const sortedHexes = (rows: readonly unknown[]) => hexes(rows).sort();
    /** Every row a page holds, no limit in the way. */
    const everyPage = { skip: 0, limit: 50 } as const;

    describe('uniqueIndexesReady', () => {
      it('is false with no fence', async () => {
        await h.insert({ shopLinks: [shop(1)] });
        await expect(h.port().uniqueIndexesReady()).resolves.toBe(false);
      });

      it('is true once both fences exist', async () => {
        await h.insert({ shopLinks: [shop(1)] });
        await h.buildFences('both');
        await expect(h.port().uniqueIndexesReady()).resolves.toBe(true);
      });

      it('is false with the link-key fence alone', async () => {
        await h.buildFences('link-key');
        await expect(h.port().uniqueIndexesReady()).resolves.toBe(false);
      });

      it('is false with the feed-shop fence alone', async () => {
        await h.buildFences('feed-shop');
        await expect(h.port().uniqueIndexesReady()).resolves.toBe(false);
      });

      it('rejects, and answers no false, when the store fails', async () => {
        const error = await failureOf(() =>
          h.brokenPort().uniqueIndexesReady(),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    /**
     * The page read and its count, each against every decoy of one
     * criterion. `wanted` lists the shops the criterion keeps, by number.
     */
    const criteriaCases: ReadonlyArray<{
      name: string;
      criteria: ShopLinkCriteria;
      stored: () => Row[];
      wanted: number[];
    }> = [
      {
        name: 'no criterion: every shop',
        criteria: {},
        stored: () => [
          shop(1, { marketplace: 'lazada', shop_name: 'A' }),
          shop(2, { country: 'SG', shop_name: 'B' }),
          shop(3, { enabled: false, shop_name: 'C' }),
        ],
        wanted: [1, 2, 3],
      },
      {
        name: 'the marketplace',
        criteria: { marketplace: 'shopee' },
        stored: () => [shop(1, { marketplace: 'lazada' }), shop(2)],
        wanted: [2],
      },
      {
        name: 'one market',
        criteria: { country: 'TH' },
        stored: () => [shop(1, { country: 'SG' }), shop(2)],
        wanted: [2],
      },
      {
        name: 'a list of markets, each matching through its own value',
        criteria: { countries: ['TH', 'VN'] },
        stored: () => [
          shop(1, { country: 'SG' }),
          shop(2, { country: 'TH' }),
          shop(3, { country: 'VN' }),
        ],
        wanted: [2, 3],
      },
      {
        name: 'an empty list of markets matches none',
        criteria: { countries: [] },
        stored: () => [shop(1, { country: 'TH' }), shop(2, { country: 'VN' })],
        wanted: [],
      },
      {
        name: 'switched on',
        criteria: { enabled: true },
        stored: () => [shop(1, { enabled: false }), shop(2)],
        wanted: [2],
      },
      {
        name: 'switched off',
        criteria: { enabled: false },
        stored: () => [shop(1), shop(2, { enabled: false })],
        wanted: [2],
      },
      {
        name: 'a name holding the text, in any case',
        criteria: { nameContains: 'alp' },
        stored: () => [
          shop(1, { shop_name: 'Beta Store' }),
          shop(2, { shop_name: 'Alpha Store' }),
          shop(3, { shop_name: 'THE ALPS' }),
        ],
        wanted: [2, 3],
      },
      {
        name: 'a name holding the text as a literal',
        criteria: { nameContains: 'C.1' },
        stored: () => [
          shop(1, { shop_name: 'Shop C21' }),
          shop(2, { shop_name: 'Shop C.1' }),
        ],
        wanted: [2],
      },
      {
        name: 'every criterion at once, each decoy failing one alone',
        criteria: {
          marketplace: 'shopee',
          country: 'TH',
          enabled: true,
          nameContains: 'alpha',
        },
        stored: () => [
          shop(1, { shop_name: 'Alpha 1', marketplace: 'lazada' }),
          shop(2, { shop_name: 'Alpha 2', country: 'SG' }),
          shop(3, { shop_name: 'Alpha 3', enabled: false }),
          shop(4, { shop_name: 'Beta 4' }),
          shop(5, { shop_name: 'Alpha 5' }),
        ],
        wanted: [5],
      },
      {
        name: 'a list of markets with the other criteria',
        criteria: {
          marketplace: 'lazada',
          countries: ['SG'],
          enabled: false,
          nameContains: 'x',
        },
        stored: () => [
          shop(1, {
            shop_name: 'X1',
            marketplace: 'lazada',
            country: 'TH',
            enabled: false,
          }),
          shop(2, {
            shop_name: 'X2',
            marketplace: 'shopee',
            country: 'SG',
            enabled: false,
          }),
          shop(3, {
            shop_name: 'X3',
            marketplace: 'lazada',
            country: 'SG',
            enabled: true,
          }),
          shop(4, {
            shop_name: 'Y4',
            marketplace: 'lazada',
            country: 'SG',
            enabled: false,
          }),
          shop(5, {
            shop_name: 'x5',
            marketplace: 'lazada',
            country: 'SG',
            enabled: false,
          }),
        ],
        wanted: [5],
      },
    ];

    describe('listShopLinks', () => {
      it.each(criteriaCases)(
        'keeps only the shops of $name',
        async ({ criteria, stored, wanted }) => {
          await h.insert({ shopLinks: stored() });
          const rows = await h.port().listShopLinks(criteria, everyPage);
          expect(sortedHexes(rows)).toEqual(wanted.map(shopHex).sort());
        },
      );

      it('answers every stored field of each shop, as stored, as plain rows', async () => {
        await h.insert({
          shopLinks: [
            shop(1, {
              logo_url: 'https://example.invalid/logo.png',
              xtra_valid_from: STAMP,
              xtra_valid_until: ms(STAMP, DAY_MS),
              extra_field: 'kept',
            }),
          ],
        });
        const rows = await h.port().listShopLinks({}, everyPage);
        expectPlainRow(rows);
        expect(rows).toEqual(await h.storedShopLinks());
      });

      it('orders switched-on shops first, then by name, then by id, whatever order they were stored in', async () => {
        await h.insert({
          shopLinks: [
            shop(5, { shop_name: 'Alpha', enabled: false }),
            shop(1, { shop_name: 'Charlie' }),
            shop(4, { shop_name: 'Bravo' }),
            shop(2, { shop_name: 'Bravo' }),
            shop(3, { shop_name: 'Able', enabled: false }),
          ],
        });
        const rows = await h.port().listShopLinks({}, everyPage);
        expect(hexes(rows)).toEqual([2, 4, 1, 3, 5].map(shopHex));
      });

      it('passes over `skip` rows and answers at most `limit`', async () => {
        await h.insert({
          shopLinks: [
            shop(5, { shop_name: 'Alpha', enabled: false }),
            shop(1, { shop_name: 'Charlie' }),
            shop(4, { shop_name: 'Bravo' }),
            shop(2, { shop_name: 'Bravo' }),
            shop(3, { shop_name: 'Able', enabled: false }),
          ],
        });
        const first = await h.port().listShopLinks({}, { skip: 0, limit: 2 });
        expect(hexes(first)).toEqual([2, 4].map(shopHex));
        const second = await h.port().listShopLinks({}, { skip: 2, limit: 2 });
        expect(hexes(second)).toEqual([1, 3].map(shopHex));
        const last = await h.port().listShopLinks({}, { skip: 4, limit: 2 });
        expect(hexes(last)).toEqual([5].map(shopHex));
      });

      it('rejects when the store fails', async () => {
        const error = await failureOf(() =>
          h.brokenPort().listShopLinks({}, everyPage),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('countShopLinks', () => {
      it.each(criteriaCases)(
        'counts only the shops of $name',
        async ({ criteria, stored, wanted }) => {
          await h.insert({ shopLinks: stored() });
          await expect(h.port().countShopLinks(criteria)).resolves.toBe(
            wanted.length,
          );
        },
      );

      it('rejects when the store fails', async () => {
        const error = await failureOf(() => h.brokenPort().countShopLinks({}));
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('countEnabledShopLinks', () => {
      const scopeCases: ReadonlyArray<{
        name: string;
        scope: ShopLinkScope;
        stored: () => Row[];
        counted: number;
      }> = [
        {
          name: 'every market and marketplace, switched-on shops only',
          scope: {},
          stored: () => [
            shop(1, { enabled: false }),
            shop(2),
            shop(3, { marketplace: 'lazada', country: 'SG' }),
          ],
          counted: 2,
        },
        {
          name: 'the marketplace',
          scope: { marketplace: 'shopee' },
          stored: () => [shop(1, { marketplace: 'lazada' }), shop(2)],
          counted: 1,
        },
        {
          name: 'one market',
          scope: { country: 'TH' },
          stored: () => [
            shop(1, { country: 'SG' }),
            shop(2, { enabled: false }),
            shop(3),
          ],
          counted: 1,
        },
        {
          name: 'a list of markets, each counted through its own value',
          scope: { countries: ['TH', 'VN'] },
          stored: () => [
            shop(1, { country: 'SG' }),
            shop(2, { country: 'TH' }),
            shop(3, { country: 'VN' }),
            shop(4, { country: 'VN', enabled: false }),
          ],
          counted: 2,
        },
        {
          name: 'an empty list of markets counts none',
          scope: { countries: [] },
          stored: () => [shop(1)],
          counted: 0,
        },
        {
          name: 'the marketplace and one market at once',
          scope: { marketplace: 'lazada', country: 'SG' },
          stored: () => [
            shop(1, { marketplace: 'lazada', country: 'TH' }),
            shop(2, { marketplace: 'shopee', country: 'SG' }),
            shop(3, {
              marketplace: 'lazada',
              country: 'SG',
              enabled: false,
            }),
            shop(4, { marketplace: 'lazada', country: 'SG' }),
          ],
          counted: 1,
        },
      ];

      it.each(scopeCases)(
        'counts the switched-on shops of $name',
        async ({ scope, stored, counted }) => {
          await h.insert({ shopLinks: stored() });
          await expect(h.port().countEnabledShopLinks(scope)).resolves.toBe(
            counted,
          );
        },
      );

      it('rejects when the store fails', async () => {
        const error = await failureOf(() =>
          h.brokenPort().countEnabledShopLinks({}),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('findShopLink', () => {
      it('answers the shop with that id, every stored field as stored', async () => {
        await h.insert({
          shopLinks: [
            shop(1),
            shop(2, { logo_url: 'https://example.invalid/2.png' }),
          ],
        });
        const row = await h.port().findShopLink(shopHex(2));
        expectPlainRow(row);
        const stored = await h.storedShopLinks();
        expect(row).toEqual(stored[1]);
      });

      it('answers null when no shop has that id', async () => {
        await h.insert({ shopLinks: [shop(1)] });
        await expect(h.port().findShopLink(shopHex(9))).resolves.toBeNull();
      });

      it('rejects when the store fails', async () => {
        const error = await failureOf(() =>
          h.brokenPort().findShopLink(shopHex(1)),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('createShopLink', () => {
      const newShop = () => ({
        shop_name: 'Synthetic New Shop',
        marketplace: 'shopee' as const,
        country: 'TH',
        shop_url: 'https://shopee.co.th/synthetic-new',
        shop_key: 'shopee.co.th/synthetic-new',
        offer_id: h.idOf(offerHex(3)),
        cashback_rate: 2.25,
        logo_url: 'https://example.invalid/new.png',
        source: 'admin' as const,
        xtra_valid_from: STAMP,
        xtra_valid_until: ms(STAMP, DAY_MS),
        enabled: true,
        created_by: 'admin-1',
        updated_by: 'admin-1',
      });

      it('stores the shop with every given field, stamped, and answers it as stored', async () => {
        await h.buildFences('both');
        await h.insert({ shopLinks: [shop(1)] });
        const created = await h.port().createShopLink(newShop());
        expect(created.outcome).toBe('created');
        const row = (created as { row: Row }).row;
        expectPlainRow(row);
        expect(row).toMatchObject(newShop());
        expect(row.createdAt).toBeInstanceOf(Date);
        expect(row.updatedAt).toBeInstanceOf(Date);
        const stored = await h.storedShopLinks();
        expect(stored).toHaveLength(2);
        expect(stored[1]).toEqual(row);
        expect(stored[0]).toEqual(shop(1));
      });

      it('answers duplicate, and stores nothing, when another shop has the link key', async () => {
        await h.buildFences('both');
        const taken = shop(1, { shop_key: newShop().shop_key });
        await h.insert({ shopLinks: [taken] });
        await expect(h.port().createShopLink(newShop())).resolves.toEqual({
          outcome: 'duplicate',
        });
        expect(await h.storedShopLinks()).toEqual([taken]);
      });

      it('rejects, and answers no duplicate, when the store fails', async () => {
        const error = await failureOf(() =>
          h.brokenPort().createShopLink(newShop()),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('updateShopLink', () => {
      it('sets the changes on that shop alone and answers it as it is after the edit', async () => {
        await h.buildFences('both');
        await h.insert({ shopLinks: [shop(1), shop(2)] });
        const updated = await h.port().updateShopLink(h.idOf(shopHex(2)), {
          updated_by: 'admin-2',
          shop_name: 'Renamed Shop',
          cashback_rate: 3.5,
          offer_id: h.idOf(offerHex(4)),
          logo_url: 'https://example.invalid/renamed.png',
          xtra_valid_until: ms(STAMP, 2 * DAY_MS),
        });
        expect(updated.outcome).toBe('updated');
        const row = (updated as { row: Row }).row;
        expectPlainRow(row);
        expect(row).toMatchObject({
          shop_name: 'Renamed Shop',
          cashback_rate: 3.5,
          offer_id: h.idOf(offerHex(4)),
          logo_url: 'https://example.invalid/renamed.png',
          xtra_valid_until: ms(STAMP, 2 * DAY_MS),
          updated_by: 'admin-2',
          shop_url: shop(2).shop_url,
          createdAt: STAMP,
        });
        expect((row.updatedAt as Date).getTime()).toBeGreaterThan(
          STAMP.getTime(),
        );
        const stored = await h.storedShopLinks();
        expect(stored).toEqual([shop(1), row]);
      });

      it('sets a field to null when asked', async () => {
        await h.insert({
          shopLinks: [shop(1, { logo_url: 'https://example.invalid/1.png' })],
        });
        const updated = await h.port().updateShopLink(h.idOf(shopHex(1)), {
          updated_by: 'admin-2',
          logo_url: null,
        });
        expect((updated as { row: Row }).row.logo_url).toBeNull();
        expect((await h.storedShopLinks())[0].logo_url).toBeNull();
      });

      it('answers missing, and changes nothing, when no shop has that id', async () => {
        await h.insert({ shopLinks: [shop(1)] });
        await expect(
          h.port().updateShopLink(h.idOf(shopHex(9)), {
            updated_by: 'admin-2',
            shop_name: 'Nobody',
          }),
        ).resolves.toEqual({ outcome: 'missing' });
        expect(await h.storedShopLinks()).toEqual([shop(1)]);
      });

      it("answers duplicate, and changes nothing, when the edit takes another shop's link key", async () => {
        await h.buildFences('both');
        await h.insert({ shopLinks: [shop(1), shop(2)] });
        await expect(
          h.port().updateShopLink(h.idOf(shopHex(2)), {
            updated_by: 'admin-2',
            shop_url: shop(1).shop_url,
            shop_key: shop(1).shop_key,
          }),
        ).resolves.toEqual({ outcome: 'duplicate' });
        expect(await h.storedShopLinks()).toEqual([shop(1), shop(2)]);
      });

      it('surfaces a previously absent field once set after createShopLink', async () => {
        await h.buildFences('both');
        const created = await h.port().createShopLink({
          shop_name: 'Created Shop',
          marketplace: 'shopee',
          country: 'TH',
          shop_url: 'https://shopee.co.th/created-shop',
          shop_key: 'shopee.co.th/created-shop',
          offer_id: h.idOf(offerHex(3)),
          cashback_rate: 2.25,
          logo_url: null,
          source: 'admin',
          xtra_valid_from: STAMP,
          xtra_valid_until: null,
          enabled: true,
          created_by: 'admin-1',
          updated_by: 'admin-1',
        });
        expect(created.outcome).toBe('created');
        const createdRow = (created as { row: Row }).row;
        const editedAt = ms(STAMP, 3 * DAY_MS);

        const updated = await h.port().updateShopLink(createdRow._id, {
          updated_by: 'admin-2',
          logo_url: 'https://example.invalid/updated.png',
          admin_edited_at: editedAt,
        });
        expect(updated.outcome).toBe('updated');
        const row = (updated as { row: Row }).row;
        expect(row.logo_url).toBe('https://example.invalid/updated.png');
        expect(row.admin_edited_at).toEqual(editedAt);

        const found = (await h
          .port()
          .findShopLink(h.hexOf(createdRow._id))) as Row | null;
        expect(found?.admin_edited_at).toEqual(editedAt);
        expect(found?.logo_url).toBe('https://example.invalid/updated.png');

        const listed = (await h
          .port()
          .listShopLinks({}, everyPage)) as readonly Row[];
        expect(listed).toHaveLength(1);
        expect(listed[0]?.admin_edited_at).toEqual(editedAt);
      });

      it('rejects, and answers no duplicate, when the store fails', async () => {
        const error = await failureOf(() =>
          h.brokenPort().updateShopLink(h.idOf(shopHex(1)), {
            updated_by: 'admin-2',
          }),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('listProgrammesWithMerchantDomains', () => {
      it('keeps the programmes whose merchant domains are stored and not an empty list, a stored null included', async () => {
        await h.insert({
          offers: [
            programme(1, { merchant_domains: undefined }),
            programme(2, { merchant_domains: [] }),
            programme(3),
            programme(4, { merchant_domains: null }),
          ].map((row) => {
            const copy = { ...row };
            if (copy.merchant_domains === undefined) {
              delete copy.merchant_domains;
            }
            return copy;
          }),
        });
        const rows = await h.port().listProgrammesWithMerchantDomains();
        expect(sortedHexes(rows)).toEqual([3, 4].map(offerHex).sort());
      });

      it('answers the programme fields alone, as plain rows', async () => {
        await h.insert({ offers: [programme(1)] });
        const rows = await h.port().listProgrammesWithMerchantDomains();
        expectPlainRow(rows);
        expect(rows.map(sortedKeys)).toEqual([[...PROGRAMME_KEYS].sort()]);
        expect(rows[0]).toEqual(
          Object.fromEntries(
            PROGRAMME_KEYS.map((key) => [key, programme(1)[key]]),
          ),
        );
      });

      it('rejects when the store fails', async () => {
        const error = await failureOf(() =>
          h.brokenPort().listProgrammesWithMerchantDomains(),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('findProgramme', () => {
      it('answers the programme with that id, with the programme fields alone', async () => {
        await h.insert({ offers: [programme(1), programme(2)] });
        const row = await h.port().findProgramme(offerHex(2));
        expectPlainRow(row);
        expect(sortedKeys(row)).toEqual([...PROGRAMME_KEYS].sort());
        expect(row).toEqual(
          Object.fromEntries(
            PROGRAMME_KEYS.map((key) => [key, programme(2)[key]]),
          ),
        );
      });

      it('answers null when no programme has that id', async () => {
        await h.insert({ offers: [programme(1)] });
        await expect(h.port().findProgramme(offerHex(9))).resolves.toBeNull();
      });

      it('rejects when the store fails', async () => {
        const error = await failureOf(() =>
          h.brokenPort().findProgramme(offerHex(1)),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('findProgrammes', () => {
      it('answers the programmes with these ids, each found through its own id, with the programme fields alone', async () => {
        await h.insert({
          offers: [programme(1), programme(2), programme(3)],
        });
        const rows = await h
          .port()
          .findProgrammes([offerHex(3), offerHex(2), offerHex(9)]);
        expectPlainRow(rows);
        expect(sortedHexes(rows)).toEqual([2, 3].map(offerHex).sort());
        for (const row of rows) {
          expect(sortedKeys(row)).toEqual([...PROGRAMME_KEYS].sort());
        }
      });

      it('answers none for an empty list', async () => {
        await h.insert({ offers: [programme(1)] });
        await expect(h.port().findProgrammes([])).resolves.toEqual([]);
      });

      it('rejects when the store fails', async () => {
        const error = await failureOf(() =>
          h.brokenPort().findProgrammes([offerHex(1)]),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('countShopOrders', () => {
      const byShop = (rows: readonly Row[]) =>
        [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));

      it("counts each listed shop's distinct orders, each shop through its own number, nothing for another shop", async () => {
        await h.insert({
          conversions: [
            conversion(1, { provider_shop_id: '9999', adv_sub1: 'other' }),
            ...(h.supportsBsonMixedConversionTypes === false
              ? []
              : [
                  conversion(2, {
                    provider_shop_id: 1001,
                    adv_sub1: 'a number',
                  }),
                ]),
            conversion(3, { adv_sub1: 'A' }),
            conversion(4, { adv_sub1: 'A' }),
            conversion(5, { adv_sub1: 'B' }),
            conversion(6, { provider_shop_id: '1002', adv_sub1: 'C' }),
          ],
        });
        const rows = await h.port().countShopOrders(['1001', '1002'], SINCE);
        expectPlainRow(rows);
        expect(byShop(rows)).toEqual([
          { _id: '1001', orders: 2, same_shop_orders: 0 },
          { _id: '1002', orders: 1, same_shop_orders: 0 },
        ]);
      });

      it('counts the conversions at `since` and after, not one a millisecond before', async () => {
        await h.insert({
          conversions: [
            conversion(1, { datetime_conversion: ms(SINCE, -1) }),
            conversion(2, { datetime_conversion: SINCE }),
            conversion(3, { datetime_conversion: ms(SINCE, 1) }),
          ],
        });
        await expect(
          h.port().countShopOrders(['1001'], SINCE),
        ).resolves.toEqual([{ _id: '1001', orders: 2, same_shop_orders: 0 }]);
      });

      it('answers no row for a shop with no conversion in the window', async () => {
        await h.insert({
          conversions: [
            conversion(1, { datetime_conversion: ms(SINCE, -DAY_MS) }),
          ],
        });
        await expect(
          h.port().countShopOrders(['1001'], SINCE),
        ).resolves.toEqual([]);
      });

      it('counts an order by its conversion id when adv_sub1 is empty text, not text, or absent', async () => {
        const expectedOrders =
          h.supportsBsonMixedConversionTypes === false ? 5 : 7;
        await h.insert({
          conversions: [
            conversion(1, { adv_sub1: '' }),
            conversion(2, { adv_sub1: '' }),
            ...(h.supportsBsonMixedConversionTypes === false
              ? []
              : [
                  conversion(3, { adv_sub1: 5 }),
                  conversion(4, { adv_sub1: 5 }),
                ]),
            conversion(5, { adv_sub1: undefined }),
            conversion(6, { adv_sub1: undefined }),
            conversion(7, { adv_sub1: 'shared', conversion_id: 'shared-1' }),
            conversion(8, { adv_sub1: 'shared', conversion_id: 'shared-2' }),
          ].map((row) => {
            const copy = { ...row };
            if (copy.adv_sub1 === undefined) delete copy.adv_sub1;
            return copy;
          }),
        });
        await expect(
          h.port().countShopOrders(['1001'], SINCE),
        ).resolves.toEqual([
          { _id: '1001', orders: expectedOrders, same_shop_orders: 0 },
        ]);
      });

      it('counts an order as same-shop when any of its conversions has provider_same_shop true, and only true', async () => {
        const expectedOrders =
          h.supportsBsonMixedConversionTypes === false ? 3 : 5;
        await h.insert({
          conversions: [
            conversion(1, { adv_sub1: 'X', provider_same_shop: true }),
            conversion(2, { adv_sub1: 'X', provider_same_shop: false }),
            conversion(3, { adv_sub1: 'Y', provider_same_shop: false }),
            conversion(4, { adv_sub1: 'Y', provider_same_shop: true }),
            ...(h.supportsBsonMixedConversionTypes === false
              ? []
              : [
                  conversion(5, { adv_sub1: 'Z', provider_same_shop: 'true' }),
                  conversion(6, { adv_sub1: 'W', provider_same_shop: 1 }),
                ]),
            conversion(7, { adv_sub1: 'V', provider_same_shop: undefined }),
          ].map((row) => {
            const copy = { ...row };
            if (copy.provider_same_shop === undefined) {
              delete copy.provider_same_shop;
            }
            return copy;
          }),
        });
        await expect(
          h.port().countShopOrders(['1001'], SINCE),
        ).resolves.toEqual([
          { _id: '1001', orders: expectedOrders, same_shop_orders: 2 },
        ]);
      });

      it('answers within its time limit when the read takes about 2 seconds', async () => {
        await h.insert({ conversions: [conversion(1), conversion(2)] });
        const slow = await h.slowConversionsPort(900);
        await expect(slow.countShopOrders(['1001'], SINCE)).resolves.toEqual([
          { _id: '1001', orders: 2, same_shop_orders: 0 },
        ]);
      });

      it('rejects, and answers nothing, when the read would take about 4.5 seconds', async () => {
        await h.insert({
          conversions: [1, 2, 3, 4, 5].map((n) => conversion(n)),
        });
        const slow = await h.slowConversionsPort(900);
        const error = await failureOf(() =>
          slow.countShopOrders(['1001'], SINCE),
        );
        expect(h.isTimeLimitError(error)).toBe(true);
      });

      it('rejects when the store fails', async () => {
        const error = await failureOf(() =>
          h.brokenPort().countShopOrders(['1001'], SINCE),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('listActiveXtraShops', () => {
      it('keeps the active Shopee Xtra rows of the market, each spelling of it in any case, and no decoy', async () => {
        await h.insert({
          feed: [
            feedRow(1, { source: 'involve' }),
            feedRow(2, { marketplace: 'lazada' }),
            feedRow(3, { active: false }),
            feedRow(4, { active: undefined }),
            feedRow(5, { country: 'SG' }),
            feedRow(6, { country: 'Thailand East' }),
            feedRow(7, { country: 'XTH' }),
            feedRow(8, { country: 'TH' }),
            feedRow(9, { country: 'th' }),
            feedRow(10, { country: 'Thailand' }),
            feedRow(11, { country: 'THAILAND' }),
          ].map((row) => {
            const copy = { ...row };
            if (copy.active === undefined) delete copy.active;
            return copy;
          }),
        });
        const rows = await h.port().listActiveXtraShops('TH');
        expect(sortedHexes(rows)).toEqual([8, 9, 10, 11].map(feedHex).sort());
      });

      it('answers none for a blank market, whatever the feed stores', async () => {
        await h.insert({
          feed: [feedRow(1, { country: '' }), feedRow(2, { country: ' ' })],
        });
        await expect(h.port().listActiveXtraShops(' ')).resolves.toEqual([]);
      });

      it('answers the fields the import reads alone, as plain rows', async () => {
        await h.insert({ feed: [feedRow(1)] });
        const rows = await h.port().listActiveXtraShops('TH');
        expectPlainRow(rows);
        expect(rows.map(sortedKeys)).toEqual([[...FEED_KEYS].sort()]);
        expect(rows[0]).toEqual(
          Object.fromEntries(FEED_KEYS.map((key) => [key, feedRow(1)[key]])),
        );
      });

      it('rejects when the store fails', async () => {
        const error = await failureOf(() =>
          h.brokenPort().listActiveXtraShops('TH'),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('listShopeeShopLinks', () => {
      it("keeps every Shopee link of the market, the admin's and the import's, and no decoy", async () => {
        await h.insert({
          shopLinks: [
            shop(1, { marketplace: 'lazada' }),
            shop(2, { country: 'SG' }),
            shop(3),
            imported(4),
            shop(5, { enabled: false }),
          ],
        });
        const rows = await h.port().listShopeeShopLinks('TH');
        expect(sortedHexes(rows)).toEqual([3, 4, 5].map(shopHex).sort());
      });

      it('answers the fields the import compares alone, as plain rows', async () => {
        await h.insert({ shopLinks: [imported(1)] });
        const rows = await h.port().listShopeeShopLinks('TH');
        expectPlainRow(rows);
        expect(rows.map(sortedKeys)).toEqual([[...EXISTING_KEYS].sort()]);
        expect(rows[0]).toEqual(
          Object.fromEntries(
            EXISTING_KEYS.map((key) => [key, imported(1)[key]]),
          ),
        );
      });

      it('rejects when the store fails', async () => {
        const error = await failureOf(() =>
          h.brokenPort().listShopeeShopLinks('TH'),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('importXtraShops', () => {
      const created = (n: number) => ({
        shop_name: `Feed shop ${n}`,
        shop_url: `https://shopee.co.th/feed-${n}`,
        shop_key: `shopee.co.th/feed-${n}`,
        offer_id: h.idOf(offerHex(2)),
        cashback_rate: 2,
        logo_url: `https://example.invalid/feed-${n}.png`,
        xtra_valid_from: STAMP,
        xtra_valid_until: ms(STAMP, 60 * DAY_MS),
        involve_shop_id: 8000 + n,
      });
      const write = (
        fields: Partial<XtraImportWrite> = {},
      ): XtraImportWrite => ({
        country: 'TH',
        create: [],
        update: [],
        importedAt: IMPORTED_AT,
        by: 'admin-7',
        ...fields,
      });
      /** Runs `work` in a run of the same store, failing if it runs twice. */
      const inRun = <T>(work: (tx: TransactionToken) => Promise<T>) => {
        let runs = 0;
        return h.transactions().run(async (tx) => {
          runs += 1;
          if (runs > 1) throw new Error(RAN_AGAIN);
          return work(tx);
        });
      };

      it('stores each new link from the import, switched off, and answers how many', async () => {
        await h.buildFences('both');
        await h.insert({ shopLinks: [shop(1)] });
        const written = await inRun((tx) =>
          h
            .port()
            .importXtraShops(write({ create: [created(11), created(12)] }), tx),
        );
        expect(written).toEqual({ inserted: 2, matched: 0 });
        const stored = await h.storedShopLinks();
        expect(stored).toHaveLength(3);
        expect(stored[0]).toEqual(shop(1));
        for (const [row, n] of [
          [stored[1], 11],
          [stored[2], 12],
        ] as const) {
          expect(row).toMatchObject({
            ...created(n),
            marketplace: 'shopee',
            country: 'TH',
            source: 'involve_xtra',
            enabled: false,
            admin_edited_at: null,
            imported_at: IMPORTED_AT,
            created_by: 'admin-7',
            updated_by: 'admin-7',
          });
        }
      });

      it('changes an imported link that no admin edited, and no other link', async () => {
        await h.insert({
          shopLinks: [imported(1), imported(2, { enabled: true })],
        });
        const written = await inRun((tx) =>
          h.port().importXtraShops(
            write({
              update: [
                {
                  id: h.idOf(shopHex(2)),
                  set: { shop_name: 'Feed renamed', cashback_rate: 3 },
                },
              ],
            }),
            tx,
          ),
        );
        expect(written).toEqual({ inserted: 0, matched: 1 });
        const stored = await h.storedShopLinks();
        expect(stored[0]).toEqual(imported(1));
        expect(stored[1]).toMatchObject({
          ...imported(2, { enabled: true }),
          shop_name: 'Feed renamed',
          cashback_rate: 3,
          imported_at: IMPORTED_AT,
          updated_by: 'admin-7',
          updatedAt: expect.any(Date),
        });
      });

      it("leaves an admin's own link alone, and does not count it", async () => {
        await h.insert({ shopLinks: [shop(1)] });
        const written = await inRun((tx) =>
          h.port().importXtraShops(
            write({
              update: [{ id: h.idOf(shopHex(1)), set: { cashback_rate: 9 } }],
            }),
            tx,
          ),
        );
        expect(written).toEqual({ inserted: 0, matched: 0 });
        expect(await h.storedShopLinks()).toEqual([shop(1)]);
      });

      it('leaves an imported link an admin edited alone, and does not count it', async () => {
        const edited = imported(1, { admin_edited_at: STAMP });
        await h.insert({ shopLinks: [edited] });
        const written = await inRun((tx) =>
          h.port().importXtraShops(
            write({
              update: [{ id: h.idOf(shopHex(1)), set: { cashback_rate: 9 } }],
            }),
            tx,
          ),
        );
        expect(written).toEqual({ inserted: 0, matched: 0 });
        expect(await h.storedShopLinks()).toEqual([edited]);
      });

      it('changes an imported link that has no admin edit field at all', async () => {
        const bare = imported(1);
        delete bare.admin_edited_at;
        delete bare.imported_at;
        delete bare.logo_url;
        delete bare.xtra_valid_from;
        delete bare.xtra_valid_until;
        await h.insert({ shopLinks: [bare] });
        const nextFrom = ms(STAMP, DAY_MS);
        const nextUntil = ms(STAMP, 90 * DAY_MS);
        const written = await inRun((tx) =>
          h.port().importXtraShops(
            write({
              update: [
                {
                  id: h.idOf(shopHex(1)),
                  set: {
                    cashback_rate: 9,
                    logo_url: 'https://example.invalid/imported.png',
                    xtra_valid_from: nextFrom,
                    xtra_valid_until: nextUntil,
                  },
                },
              ],
            }),
            tx,
          ),
        );
        expect(written).toEqual({ inserted: 0, matched: 1 });
        const found = await h.port().findShopLink(shopHex(1));
        expect(found).toMatchObject({
          cashback_rate: 9,
          imported_at: IMPORTED_AT,
          logo_url: 'https://example.invalid/imported.png',
          xtra_valid_from: nextFrom,
          xtra_valid_until: nextUntil,
        });
      });

      it('answers zero and zero, and changes nothing, with nothing to write', async () => {
        await h.insert({ shopLinks: [imported(1)] });
        const written = await inRun((tx) =>
          h.port().importXtraShops(write(), tx),
        );
        expect(written).toEqual({ inserted: 0, matched: 0 });
        expect(await h.storedShopLinks()).toEqual([imported(1)]);
      });

      it('leaves the store as it was when the run fails after the import', async () => {
        await h.buildFences('both');
        await h.insert({ shopLinks: [imported(1)] });
        const error = await failureOf(() =>
          inRun(async (tx) => {
            await h.port().importXtraShops(
              write({
                create: [created(11)],
                update: [{ id: h.idOf(shopHex(1)), set: { cashback_rate: 9 } }],
              }),
              tx,
            );
            throw AFTER_THE_WORK;
          }),
        );
        expect(error).toBe(AFTER_THE_WORK);
        expect(await h.storedShopLinks()).toEqual([imported(1)]);
      });

      const duplicates: ReadonlyArray<{
        name: string;
        fence: 'both' | ShopLinkFence;
        write: () => XtraImportWrite;
      }> = [
        {
          name: 'a new link takes a stored link key',
          fence: 'link-key',
          write: () =>
            write({
              create: [
                created(11),
                { ...created(12), shop_key: shop(1).shop_key as string },
              ],
            }),
        },
        {
          name: "a new link takes a stored link's feed shop number",
          fence: 'feed-shop',
          write: () =>
            write({
              create: [created(11), { ...created(12), involve_shop_id: 8002 }],
            }),
        },
        {
          name: "a change takes another link's key",
          fence: 'link-key',
          write: () =>
            write({
              create: [created(11)],
              update: [
                {
                  id: h.idOf(shopHex(2)),
                  set: { shop_key: shop(1).shop_key as string },
                },
              ],
            }),
        },
      ];

      it.each(duplicates)(
        'ends the run with DuplicateKeyError after one attempt, nothing stored, when $name',
        async ({ fence, write: duplicateWrite }) => {
          await h.buildFences(fence);
          await h.insert({ shopLinks: [shop(1), imported(2)] });
          const before = await h.storedShopLinks();
          const error = await failureOf(() =>
            inRun((tx) => h.port().importXtraShops(duplicateWrite(), tx)),
          );
          expect(error).toBeInstanceOf(DuplicateKeyError);
          expect(await h.storedShopLinks()).toEqual(before);
        },
      );

      it('ends the run with the duplicate even when the callback swallows it', async () => {
        await h.buildFences('both');
        await h.insert({ shopLinks: [shop(1), imported(2)] });
        const before = await h.storedShopLinks();
        const error = await failureOf(() =>
          inRun(async (tx) => {
            await h
              .port()
              .importXtraShops(duplicates[0].write(), tx)
              .catch(() => undefined);
            return 'swallowed';
          }),
        );
        expect(error).toBeInstanceOf(DuplicateKeyError);
        expect(await h.storedShopLinks()).toEqual(before);
      });

      it("rejects with the store's own failure, not a duplicate, when the store fails", async () => {
        const error = await failureOf(() =>
          inRun((tx) =>
            h
              .brokenPort()
              .importXtraShops(write({ create: [created(11)] }), tx),
          ),
        );
        expect(error).not.toBeInstanceOf(DuplicateKeyError);
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });
  });
}
