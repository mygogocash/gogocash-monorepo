import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import {
  FAVORITE_OFFER_CARD_FIELDS,
  type FavoriteWithOfferRow,
  type OfferFavoritePort,
} from './offer-favorite.port';

/**
 * The contract every `OfferFavoritePort` adapter keeps (#6463 Part 11). The
 * MongoDB adapter runs it now; a later store runs the same suite.
 *
 * Each condition of a read or a write is named by a row that matches every
 * other condition and differs in that one alone: another member's row for the
 * same offer, and the same member's row for another offer. Each write is
 * checked for the rows it must leave as they were, and each write that can
 * match nothing is called on a pair with no row. A page is named by one more
 * row than it holds. The port promises no order, so pages are read as sets.
 * A store failure, and an id that is not an id, are thrown errors, never an
 * empty answer.
 */

type Row = Record<string, unknown>;

export interface OfferFavoriteContractHarness {
  port(): OfferFavoritePort;
  /** Empties the favorites and the offers. */
  reset(): Promise<void>;
  /**
   * Stores favorite rows outside the port. `_id`, `user_id` and `offer_id`
   * are 24-hex strings, stored as the store keeps ids. A row may leave
   * `offer_id` out, or give `null`.
   */
  insertFavorites(rows: Row[]): Promise<void>;
  /** Every favorite row as stored, read outside the port, by `_id`. */
  storedFavorites(): Promise<Row[]>;
  /** Stores offer rows outside the port. `_id` and `brand_id` are hex. */
  insertOffers(rows: Row[]): Promise<void>;
  /** 24-hex id, zero-padded, so numeric order and byte order agree. */
  idAt(n: number): string;
  /** A port whose database fails every read and every write. */
  brokenPort(): OfferFavoritePort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
}

const NOT_AN_ID = 'not-an-object-id';

/** What a favorite card reads, with a value of its own for each field. */
const CARD_VALUES: Row = {
  offer_name: 'Alpha Shop',
  offer_id: 501,
  logo_desktop: 'https://cdn.example/alpha-desktop.png',
  logo: 'https://cdn.example/alpha.png',
  logo_mobile: 'https://cdn.example/alpha-mobile.png',
  commission_store: 5,
  product_type: [{ name: 'Phones', amount: 5 }],
  offer_name_display: 'Alpha',
  offer_display_tags: {
    brand_category_enabled: true,
    brand_category_label: 'Fashion',
  },
  categories: 'Fashion',
  countries: ['Thailand'],
  is_global: false,
  status: 'approved',
  disabled: false,
};

/** Stored on every offer below, and never part of a favorite's offer. */
const NEVER_ON_A_CARD = {
  merchant_id: 601,
  source: 'involve',
  tracking_link: 'https://track.example/secret',
  preview_url: 'https://track.example/preview',
  commissions: [{ rate: '9%' }],
  competitor_rates: [{ platform: 'other' }],
  custom_terms: 'Terms',
  partner_availability: 'available',
  cashback_allowed: true,
  countries_iso: ['TH'],
  extra_store: true,
  logo_circle: 'https://cdn.example/alpha-circle.png',
  banner: 'https://cdn.example/alpha-banner.png',
};

/** The five fields of a stored favorite the port answers. */
const ADDED_KEYS = ['_id', 'user_id', 'offer_id', 'createdAt', 'updatedAt'];
const STAMP = new Date('2026-11-10T05:00:00.000Z');

export function describeOfferFavoritePortContract(
  name: string,
  harness: () => OfferFavoriteContractHarness,
): void {
  describe(`OfferFavoritePort contract: ${name}`, () => {
    let h: OfferFavoriteContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const MEMBER = () => h.idAt(1);
    const OTHER = () => h.idAt(2);
    const offerId = (n: number) => h.idAt(10 + n);

    /**
     * A stored favorite. `undefined` leaves `offer_id` out, `null` stores
     * null.
     */
    const favorite = (
      n: number,
      member: string,
      offer: string | null | undefined,
    ): Row => ({
      _id: h.idAt(100 + n),
      user_id: member,
      ...(offer === undefined ? {} : { offer_id: offer }),
      createdAt: STAMP,
      updatedAt: STAMP,
    });

    /** A stored offer with every card field, and fields a card never has. */
    const offer = (n: number, extra: Row = {}): Row => ({
      _id: offerId(n),
      ...NEVER_ON_A_CARD,
      ...CARD_VALUES,
      offer_id: 500 + n,
      offer_name: `Shop ${n}`,
      brand_id: h.idAt(900 + n),
      ...extra,
    });

    /** What the list shows of `offer(n)`: the card fields and `_id`. */
    const shownOffer = (n: number, extra: Row = {}): Row => {
      const stored = offer(n, extra);
      return Object.fromEntries(
        ['_id', ...FAVORITE_OFFER_CARD_FIELDS]
          .filter((field) => field in stored)
          .map((field) => [field, stored[field]]),
      );
    };

    const ids = (rows: readonly Row[]) => rows.map((row) => row._id as string);
    const sorted = (list: readonly string[]) => [...list].sort();

    /** The rows a write left untouched: every stored row but `except`. */
    async function storedExcept(except: readonly string[]): Promise<Row[]> {
      const stored = await h.storedFavorites();
      return stored.filter((row) => !except.includes(row._id as string));
    }

    /** One member's whole list as the port reads it, by ids. */
    async function listIds(member: string): Promise<string[]> {
      const rows = await h.port().findFavoritesWithOffers(member, {
        skip: 0,
        limit: 100,
      });
      return sorted(ids(rows));
    }

    describe('isFavorite', () => {
      it('is true for a pair that has a row and false for a pair that has none', async () => {
        await h.insertFavorites([favorite(1, MEMBER(), offerId(1))]);

        const port = h.port();
        await expect(port.isFavorite(MEMBER(), offerId(1))).resolves.toBe(true);
        await expect(port.isFavorite(MEMBER(), offerId(2))).resolves.toBe(
          false,
        );
      });

      it("names the member: another member's row for the same offer is not this member's favorite", async () => {
        await h.insertFavorites([favorite(1, OTHER(), offerId(1))]);

        await expect(h.port().isFavorite(MEMBER(), offerId(1))).resolves.toBe(
          false,
        );
        await expect(h.port().isFavorite(OTHER(), offerId(1))).resolves.toBe(
          true,
        );
      });

      it("names the offer: the member's row for another offer is not this offer's favorite", async () => {
        await h.insertFavorites([favorite(1, MEMBER(), offerId(2))]);

        await expect(h.port().isFavorite(MEMBER(), offerId(1))).resolves.toBe(
          false,
        );
        await expect(h.port().isFavorite(MEMBER(), offerId(2))).resolves.toBe(
          true,
        );
      });

      it('is true for a pair stored twice', async () => {
        await h.insertFavorites([
          favorite(1, MEMBER(), offerId(1)),
          favorite(2, MEMBER(), offerId(1)),
        ]);

        await expect(h.port().isFavorite(MEMBER(), offerId(1))).resolves.toBe(
          true,
        );
      });

      it('throws for an id that is not an id, where the same call with real ids answers', async () => {
        const port = h.port();
        await expect(port.isFavorite(MEMBER(), offerId(1))).resolves.toBe(
          false,
        );

        await expect(port.isFavorite(NOT_AN_ID, offerId(1))).rejects.toThrow();
        await expect(port.isFavorite(MEMBER(), NOT_AN_ID)).rejects.toThrow();
      });
    });

    describe('addFavoriteOffer', () => {
      it('stores one row for the pair and answers it: the pair as hex ids, an id of its own and equal stamps', async () => {
        const before = Date.now();
        const row = await h.port().addFavoriteOffer(MEMBER(), offerId(1));
        const after = Date.now();

        expectPlainRow(row);
        expect(typeof row._id).toBe('string');
        expect(row._id).toMatch(/^[a-f0-9]{24}$/);
        expect(row.user_id).toBe(MEMBER());
        expect(row.offer_id).toBe(offerId(1));
        expect(row.createdAt).toBeInstanceOf(Date);
        expect(row.updatedAt).toBeInstanceOf(Date);
        expect(row.createdAt!.getTime()).toBe(row.updatedAt!.getTime());
        // The stamp is the time of the write: a Mongoose stamp has the
        // millisecond the write was made in.
        expect(row.createdAt!.getTime()).toBeGreaterThanOrEqual(before - 1_000);
        expect(row.createdAt!.getTime()).toBeLessThanOrEqual(after + 1_000);
        expect(
          Object.keys(row)
            .filter((key) => key !== '__v')
            .sort(),
        ).toEqual([...ADDED_KEYS].sort());
        expectExactPortRow(row, Object.keys(row));

        const stored = await h.storedFavorites();
        expect(stored).toHaveLength(1);
        expect(stored[0]).toMatchObject({
          _id: row._id,
          user_id: MEMBER(),
          offer_id: offerId(1),
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        });
      });

      it('leaves every row that was already stored exactly as it was', async () => {
        await h.insertFavorites([
          favorite(1, OTHER(), offerId(1)),
          favorite(2, MEMBER(), offerId(2)),
          favorite(3, MEMBER(), offerId(1)),
          favorite(4, MEMBER(), undefined),
          favorite(5, MEMBER(), null),
        ]);
        const before = await h.storedFavorites();

        const row = await h.port().addFavoriteOffer(MEMBER(), offerId(1));

        expect(await storedExcept([row._id])).toEqual(before);
        expect(await h.storedFavorites()).toHaveLength(before.length + 1);
      });

      it('stores a second row for a pair that already has one, and answers a row of its own', async () => {
        await h.insertFavorites([favorite(1, MEMBER(), offerId(1))]);

        const row = await h.port().addFavoriteOffer(MEMBER(), offerId(1));

        expect(row._id).not.toBe(h.idAt(101));
        const stored = await h.storedFavorites();
        expect(stored).toHaveLength(2);
        expect(
          stored.filter(
            (stored) =>
              stored.user_id === MEMBER() && stored.offer_id === offerId(1),
          ),
        ).toHaveLength(2);
      });

      it('stores a row for each of two calls at once: the pair is not kept unique', async () => {
        const port = h.port();

        const [first, second] = await Promise.all([
          port.addFavoriteOffer(MEMBER(), offerId(1)),
          port.addFavoriteOffer(MEMBER(), offerId(1)),
        ]);

        expect(first._id).not.toBe(second._id);
        const stored = await h.storedFavorites();
        expect(sorted(ids(stored))).toEqual(sorted([first._id, second._id]));
      });

      it('stores a row for an offer that is not stored: it checks no offer', async () => {
        const row = await h.port().addFavoriteOffer(MEMBER(), offerId(7));

        expect(row.offer_id).toBe(offerId(7));
        expect(await h.storedFavorites()).toHaveLength(1);
      });

      it('throws for an id that is not an id and stores nothing, where the same call with real ids stores a row', async () => {
        const port = h.port();
        const stored = await port.addFavoriteOffer(MEMBER(), offerId(1));
        const before = await h.storedFavorites();
        expect(ids(before)).toEqual([stored._id]);

        await expect(
          port.addFavoriteOffer(NOT_AN_ID, offerId(1)),
        ).rejects.toThrow();
        await expect(
          port.addFavoriteOffer(MEMBER(), NOT_AN_ID),
        ).rejects.toThrow();

        expect(await h.storedFavorites()).toEqual(before);
      });
    });

    describe('removeFavoriteOffer', () => {
      it("removes the member's row for the offer and answers true, and leaves every other row", async () => {
        await h.insertFavorites([
          favorite(1, MEMBER(), offerId(1)),
          // Each condition alone: another member's row for the offer, and the
          // member's row for another offer.
          favorite(2, OTHER(), offerId(1)),
          favorite(3, MEMBER(), offerId(2)),
        ]);
        const before = await h.storedFavorites();

        await expect(
          h.port().removeFavoriteOffer(MEMBER(), offerId(1)),
        ).resolves.toBe(true);

        const stored = await h.storedFavorites();
        expect(ids(stored)).toEqual([h.idAt(102), h.idAt(103)]);
        expect(stored).toEqual(before.filter((row) => row._id !== h.idAt(101)));
      });

      it('answers false for a pair with no row and writes nothing', async () => {
        await h.insertFavorites([
          favorite(1, OTHER(), offerId(1)),
          favorite(2, MEMBER(), offerId(2)),
          favorite(3, MEMBER(), undefined),
          favorite(4, MEMBER(), null),
        ]);
        const before = await h.storedFavorites();

        await expect(
          h.port().removeFavoriteOffer(MEMBER(), offerId(1)),
        ).resolves.toBe(false);

        expect(await h.storedFavorites()).toEqual(before);
      });

      it('removes one row of a pair stored twice and keeps the other', async () => {
        await h.insertFavorites([
          favorite(1, MEMBER(), offerId(1)),
          favorite(2, MEMBER(), offerId(1)),
          favorite(3, OTHER(), offerId(1)),
        ]);
        const port = h.port();

        await expect(
          port.removeFavoriteOffer(MEMBER(), offerId(1)),
        ).resolves.toBe(true);
        const afterOne = await h.storedFavorites();
        expect(afterOne).toHaveLength(2);
        expect(afterOne.filter((row) => row.user_id === MEMBER())).toHaveLength(
          1,
        );
        expect(afterOne.filter((row) => row.user_id === OTHER())).toHaveLength(
          1,
        );

        await expect(
          port.removeFavoriteOffer(MEMBER(), offerId(1)),
        ).resolves.toBe(true);
        await expect(
          port.removeFavoriteOffer(MEMBER(), offerId(1)),
        ).resolves.toBe(false);
        expect(ids(await h.storedFavorites())).toEqual([h.idAt(103)]);
      });

      it('throws for an id that is not an id and writes nothing, where the same call with real ids removes a row', async () => {
        await h.insertFavorites([
          favorite(1, MEMBER(), offerId(1)),
          favorite(2, MEMBER(), offerId(2)),
        ]);
        const port = h.port();
        await expect(
          port.removeFavoriteOffer(MEMBER(), offerId(1)),
        ).resolves.toBe(true);
        const before = await h.storedFavorites();
        expect(ids(before)).toEqual([h.idAt(102)]);

        await expect(
          port.removeFavoriteOffer(NOT_AN_ID, offerId(2)),
        ).rejects.toThrow();
        await expect(
          port.removeFavoriteOffer(MEMBER(), NOT_AN_ID),
        ).rejects.toThrow();

        expect(await h.storedFavorites()).toEqual(before);
      });
    });

    describe('findFavoritesWithOffers', () => {
      it("lists only this member's own favorites", async () => {
        await h.insertFavorites([
          favorite(1, MEMBER(), offerId(1)),
          favorite(2, OTHER(), offerId(1)),
          favorite(3, MEMBER(), offerId(2)),
          favorite(4, OTHER(), offerId(3)),
        ]);
        await h.insertOffers([offer(1), offer(2), offer(3)]);

        expect(await listIds(MEMBER())).toEqual([h.idAt(101), h.idAt(103)]);
        expect(await listIds(OTHER())).toEqual([h.idAt(102), h.idAt(104)]);
        expect(await listIds(h.idAt(3))).toEqual([]);
      });

      it('pages the list by skip and limit: five favorites in pages of two, one more than a page holds', async () => {
        await h.insertFavorites([
          favorite(1, MEMBER(), offerId(1)),
          favorite(2, MEMBER(), offerId(2)),
          favorite(3, MEMBER(), offerId(3)),
          favorite(4, MEMBER(), offerId(4)),
          favorite(5, MEMBER(), offerId(5)),
          favorite(6, OTHER(), offerId(1)),
        ]);
        await h.insertOffers([1, 2, 3, 4, 5].map((n) => offer(n)));
        const port = h.port();
        const page = (skip: number, limit: number) =>
          port.findFavoritesWithOffers(MEMBER(), { skip, limit });

        const first = ids(await page(0, 2));
        const second = ids(await page(2, 2));
        const third = ids(await page(4, 2));

        expect([first.length, second.length, third.length]).toEqual([2, 2, 1]);
        expect(sorted([...first, ...second, ...third])).toEqual(
          [1, 2, 3, 4, 5].map((n) => h.idAt(100 + n)),
        );
        // A page read again is the same page: the order is stable for an
        // unchanged list.
        expect(ids(await page(2, 2))).toEqual(second);
        expect(await page(6, 2)).toEqual([]);
        expect(ids(await page(1, 3))).toEqual(
          [...first, ...second, ...third].slice(1, 4),
        );
        expect(ids(await page(0, 100))).toHaveLength(5);
      });

      it('shows each favorite with its offer: the card fields and the offer id, and no other field', async () => {
        await h.insertFavorites([
          favorite(1, MEMBER(), offerId(1)),
          favorite(2, MEMBER(), offerId(2)),
          favorite(3, MEMBER(), offerId(3)),
        ]);
        await h.insertOffers([
          offer(1),
          offer(2, { disabled: true, status: 'rejected' }),
          offer(3),
        ]);

        const rows = await h.port().findFavoritesWithOffers(MEMBER(), {
          skip: 0,
          limit: 10,
        });

        expect(rows).toHaveLength(3);
        for (const row of rows) {
          expectExactPortRow(row, Object.keys(row));
          expect(sorted(Object.keys(row))).toEqual(
            sorted(['_id', 'user_id', 'offer_id', 'createdAt', 'updatedAt']),
          );
          expect(row.createdAt).toEqual(STAMP);
          expect(row.updatedAt).toEqual(STAMP);
        }
        const byFavorite = new Map(rows.map((row) => [row._id, row]));
        for (const n of [1, 2, 3]) {
          const row = byFavorite.get(h.idAt(100 + n))!;
          expect(row.user_id).toBe(MEMBER());
          expect(row.offer_id).toEqual(
            n === 2
              ? shownOffer(2, { disabled: true, status: 'rejected' })
              : shownOffer(n),
          );
          expectExactPortRow(row.offer_id, [
            '_id',
            ...FAVORITE_OFFER_CARD_FIELDS,
          ]);
        }
      });

      it('leaves out a card field the offer does not have, and never fills it', async () => {
        const bare: Row = {
          _id: offerId(1),
          offer_id: 501,
          source: 'involve',
          offer_name: 'Bare Shop',
          tracking_link: 'https://track.example/secret',
        };
        await h.insertFavorites([favorite(1, MEMBER(), offerId(1))]);
        await h.insertOffers([bare]);

        const [row] = await h.port().findFavoritesWithOffers(MEMBER(), {
          skip: 0,
          limit: 10,
        });

        expectExactPortRow(row.offer_id, ['_id', 'offer_id', 'offer_name']);
        expect(row.offer_id).toEqual({
          _id: offerId(1),
          offer_id: 501,
          offer_name: 'Bare Shop',
        });
      });

      it('answers null for an offer that is not stored, and still shows the offers around it', async () => {
        await h.insertFavorites([
          favorite(1, MEMBER(), offerId(1)),
          favorite(2, MEMBER(), offerId(8)),
          favorite(3, MEMBER(), offerId(3)),
        ]);
        await h.insertOffers([offer(1), offer(3)]);

        const rows = await h.port().findFavoritesWithOffers(MEMBER(), {
          skip: 0,
          limit: 10,
        });

        const offerOf = (favoriteN: number) =>
          rows.find((row) => row._id === h.idAt(100 + favoriteN))!.offer_id;
        expect(offerOf(1)).toEqual(shownOffer(1));
        expect(offerOf(2)).toBeNull();
        expect(offerOf(3)).toEqual(shownOffer(3));
      });

      it('keeps a favorite that stores no offer id without one, and a null one as null', async () => {
        await h.insertFavorites([
          favorite(1, MEMBER(), undefined),
          favorite(2, MEMBER(), null),
          favorite(3, MEMBER(), offerId(1)),
        ]);
        await h.insertOffers([offer(1)]);

        const rows = await h.port().findFavoritesWithOffers(MEMBER(), {
          skip: 0,
          limit: 10,
        });

        const rowOf = (favoriteN: number) =>
          rows.find((row) => row._id === h.idAt(100 + favoriteN))!;
        expect('offer_id' in rowOf(1)).toBe(false);
        expect(rowOf(2).offer_id).toBeNull();
        expect(rowOf(3).offer_id).toEqual(shownOffer(1));
      });

      it('shows a pair stored twice twice, each with the offer', async () => {
        await h.insertFavorites([
          favorite(1, MEMBER(), offerId(1)),
          favorite(2, MEMBER(), offerId(1)),
        ]);
        await h.insertOffers([offer(1)]);

        const rows = await h.port().findFavoritesWithOffers(MEMBER(), {
          skip: 0,
          limit: 10,
        });

        expect(rows).toHaveLength(2);
        expect(rows.map((row) => row.offer_id)).toEqual([
          shownOffer(1),
          shownOffer(1),
        ]);
      });

      it('hands out plain rows: hex ids, dates as dates and no bson value', async () => {
        await h.insertFavorites([favorite(1, MEMBER(), offerId(1))]);
        await h.insertOffers([offer(1)]);

        const rows = await h.port().findFavoritesWithOffers(MEMBER(), {
          skip: 0,
          limit: 10,
        });

        expectPlainRow(rows);
        const [row] = rows as FavoriteWithOfferRow[];
        expectExactPortRow(row, Object.keys(row));
        expect(row._id).toBe(h.idAt(101));
        expect(row.createdAt).toBeInstanceOf(Date);
        expect(row.offer_id!._id).toBe(offerId(1));
      });

      it('throws for an id that is not an id, where the same call with a real id answers', async () => {
        const port = h.port();
        await expect(
          port.findFavoritesWithOffers(MEMBER(), { skip: 0, limit: 10 }),
        ).resolves.toEqual([]);

        await expect(
          port.findFavoritesWithOffers(NOT_AN_ID, { skip: 0, limit: 10 }),
        ).rejects.toThrow();
      });
    });

    describe('countFavorites', () => {
      it("counts this member's own rows only, a pair stored twice twice, and none as 0", async () => {
        await h.insertFavorites([
          favorite(1, MEMBER(), offerId(1)),
          favorite(2, MEMBER(), offerId(1)),
          favorite(3, MEMBER(), offerId(2)),
          favorite(4, OTHER(), offerId(1)),
          favorite(5, OTHER(), offerId(2)),
          favorite(6, OTHER(), offerId(3)),
          favorite(7, MEMBER(), undefined),
        ]);
        const port = h.port();

        await expect(port.countFavorites(MEMBER())).resolves.toBe(4);
        await expect(port.countFavorites(OTHER())).resolves.toBe(3);
        await expect(port.countFavorites(h.idAt(3))).resolves.toBe(0);
      });

      it('throws for an id that is not an id, where the same call with a real id answers', async () => {
        await expect(h.port().countFavorites(MEMBER())).resolves.toBe(0);

        await expect(h.port().countFavorites(NOT_AN_ID)).rejects.toThrow();
      });
    });

    describe('a store that fails', () => {
      it('throws the store failure from every read and every write, never an empty answer', async () => {
        // The healthy port answers each call: the failure below is the store's,
        // not a call that always throws.
        const healthy = h.port();
        await expect(healthy.isFavorite(MEMBER(), offerId(1))).resolves.toBe(
          false,
        );
        const added = await healthy.addFavoriteOffer(MEMBER(), offerId(1));
        expect(added.offer_id).toBe(offerId(1));
        await expect(
          healthy.removeFavoriteOffer(MEMBER(), offerId(1)),
        ).resolves.toBe(true);
        await expect(
          healthy.findFavoritesWithOffers(MEMBER(), { skip: 0, limit: 10 }),
        ).resolves.toEqual([]);
        await expect(healthy.countFavorites(MEMBER())).resolves.toBe(0);

        const port = h.brokenPort();
        const calls: Array<[string, () => Promise<unknown>]> = [
          ['isFavorite', () => port.isFavorite(MEMBER(), offerId(1))],
          [
            'addFavoriteOffer',
            () => port.addFavoriteOffer(MEMBER(), offerId(1)),
          ],
          [
            'removeFavoriteOffer',
            () => port.removeFavoriteOffer(MEMBER(), offerId(1)),
          ],
          [
            'findFavoritesWithOffers',
            () =>
              port.findFavoritesWithOffers(MEMBER(), { skip: 0, limit: 10 }),
          ],
          ['countFavorites', () => port.countFavorites(MEMBER())],
        ];

        for (const [method, call] of calls) {
          const failure = await call().then(
            (answer) => ({ answered: answer }),
            (error: unknown) => ({ error }),
          );
          expect({ method, failed: 'error' in failure }).toEqual({
            method,
            failed: true,
          });
          expect({
            method,
            isStoreDown: h.isStoreDownError(
              (failure as { error: unknown }).error,
            ),
          }).toEqual({ method, isStoreDown: true });
        }
      });
    });
  });
}
