import { BadRequestException } from '@nestjs/common';

import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import {
  mirrorTopBrandExtraStore,
  syncTopBrandMembership,
} from './top-brand-membership';
import type { TopBrandMembershipPort } from './top-brand-membership.port';

/**
 * The contract every `TopBrandMembershipPort` adapter keeps (#6463 Part 6).
 * The MongoDB adapter runs it now; a Postgres adapter runs the same suite.
 *
 * The first four blocks call the port alone. The last block runs the
 * membership rules of `top-brand-membership.ts` over the port, because that is
 * where the cap of 30 and the "which list takes the offer" decisions live, and
 * they must hold on whichever store sits behind it. The harness stores rows
 * outside the port, so a test can start from a known table, and holds a second
 * row that each filter could confuse with the first.
 */

export type EntrySeed = { offerId: string; brandId?: string; cashback: string };

/** A config document. A key that is left out is a list the document never held. */
export type ConfigSeed = {
  id: string;
  brands?: EntrySeed[];
  brandsDesktop?: EntrySeed[];
  brandsMobile?: EntrySeed[];
};

export type OfferSeed = {
  id: string;
  name: string;
  /** Left out: the offer was never flagged. */
  extraStore?: boolean;
};

export type StoredOffer = { id: string; name: string; extraStore: boolean };

export interface TopBrandMembershipContractHarness {
  port(): TopBrandMembershipPort;
  reset(): Promise<void>;
  /** In this order, so the first one is the one the store returns first. */
  seedConfigs(rows: readonly ConfigSeed[]): Promise<void>;
  /** Every config, in insertion order, with the lists exactly as stored. */
  storedConfigs(): Promise<ConfigSeed[]>;
  seedOffers(rows: readonly OfferSeed[]): Promise<void>;
  /** Every offer, in insertion order. A never-flagged offer reads as false. */
  storedOffers(): Promise<StoredOffer[]>;
  /**
   * Every offer exactly as the store holds it, in insertion order, as a value
   * the contract only compares with an earlier snapshot of the same store and
   * never reads into. `storedOffers` cannot show a write that leaves the flag
   * as the port reads it, because a never-flagged offer and one flagged off
   * both read as false. A snapshot can: it moves when the store writes the
   * offer at all, a stamp on the row included.
   */
  offerSnapshots(): Promise<unknown[]>;
  brokenPort(): TopBrandMembershipPort;
}

const A = '665f0c0ffee0000000000a01';
const B = '665f0c0ffee0000000000a02';
const C = '665f0c0ffee0000000000a03';
const D = '665f0c0ffee0000000000a04';
const E = '665f0c0ffee0000000000a05';
const F = '665f0c0ffee0000000000a06';
const FIRST = '665f0c0ffee0000000000c01';
const SECOND = '665f0c0ffee0000000000c02';

/**
 * The cap, `MAX_TOP_BRANDS` in `top-brand.contract.ts`, written out so a change
 * to that constant fails here too. The Plan said 10; the code says 30.
 * (`MIN_TOP_BRANDS`, 10, is the display floor on the home page, not a cap.)
 */
const CAP = 30;

function list(...offerIds: string[]): EntrySeed[] {
  return offerIds.map((offerId) => ({ offerId, cashback: '' }));
}

/** `n` distinct ids that are not A to E. */
function filler(n: number): EntrySeed[] {
  return list(
    ...Array.from(
      { length: n },
      (_, i) => `665f0c0ffee00000000b${i.toString(16).padStart(4, '0')}`,
    ),
  );
}

/** A port whose one method fails and whose others are the real ones. */
function failingOn(
  port: TopBrandMembershipPort,
  method: keyof TopBrandMembershipPort,
): TopBrandMembershipPort {
  return new Proxy(port, {
    get(target, property, receiver) {
      if (property === method) {
        return () => Promise.reject(new Error('store down'));
      }
      const value = Reflect.get(target, property, receiver) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * A port whose `findLists` answers only once `parties` callers have read, so
 * every caller works from the same stored lists, as two overlapping requests
 * do. A plain `Promise.all` of calls rarely overlaps inside the read and the
 * write.
 */
export function holdingReads(
  port: TopBrandMembershipPort,
  parties: number,
): TopBrandMembershipPort {
  let arrived = 0;
  let release!: () => void;
  const everyoneRead = new Promise<void>((resolve) => {
    release = resolve;
  });
  return new Proxy(port, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (property !== 'findLists') {
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return async () => {
        const lists = await (value as () => Promise<unknown>).call(target);
        arrived += 1;
        if (arrived >= parties) release();
        await everyoneRead;
        return lists;
      };
    },
  });
}

export const LIMIT_MESSAGE =
  'Top brands is limited to 30 offers. Remove one from Top brands setup before enabling Top Brand.';

export function describeTopBrandMembershipPortContract(
  name: string,
  harness: () => TopBrandMembershipContractHarness,
): void {
  describe(`TopBrandMembershipPort contract: ${name}`, () => {
    let h: TopBrandMembershipContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('findLists', () => {
      it('answers null when the store holds no config', async () => {
        await expect(h.port().findLists()).resolves.toBeNull();
      });

      it('answers the three lists as stored, entry for entry, as a plain row with no other key', async () => {
        await h.seedConfigs([
          {
            id: FIRST,
            brands: [
              ...list(A),
              { offerId: B, brandId: 'brand-b', cashback: '' },
            ],
            brandsDesktop: list(B, A, C),
            brandsMobile: list(C),
          },
        ]);

        const row = await h.port().findLists();

        expectExactPortRow(row, ['brands', 'brandsDesktop', 'brandsMobile']);
        expectPlainRow(row?.brandsDesktop);
        expect(row).toEqual({
          brands: [
            { offerId: A, cashback: '' },
            { offerId: B, brandId: 'brand-b', cashback: '' },
          ],
          brandsDesktop: list(B, A, C),
          brandsMobile: list(C),
        });
      });

      it('leaves out a list the document never held', async () => {
        await h.seedConfigs([{ id: FIRST, brands: list(A) }]);

        const row = await h.port().findLists();

        expectExactPortRow(row, ['brands']);
        expect(row).not.toHaveProperty('brandsDesktop');
        expect(row).not.toHaveProperty('brandsMobile');
      });

      it('keeps a list stored empty as an empty list, not an absent one', async () => {
        await h.seedConfigs([
          { id: FIRST, brands: list(A), brandsDesktop: [], brandsMobile: [] },
        ]);

        await expect(h.port().findLists()).resolves.toEqual({
          brands: list(A),
          brandsDesktop: [],
          brandsMobile: [],
        });
      });

      it('answers the first of two documents and never merges them', async () => {
        await h.seedConfigs([
          { id: FIRST, brands: list(A), brandsDesktop: list(A) },
          { id: SECOND, brands: list(B), brandsMobile: list(B) },
        ]);

        await expect(h.port().findLists()).resolves.toEqual({
          brands: list(A),
          brandsDesktop: list(A),
        });
      });

      it('does not cap, trim or reorder what it reads', async () => {
        const over = [
          ...filler(CAP + 3),
          { offerId: ` ${A} `, cashback: '3%' },
        ];
        await h.seedConfigs([{ id: FIRST, brandsDesktop: over }]);

        const row = await h.port().findLists();

        expect(row?.brandsDesktop).toEqual(over);
      });

      it('throws when the store cannot be read, and does not answer null', async () => {
        await expect(h.brokenPort().findLists()).rejects.toThrow();
      });
    });

    describe('removeOffer', () => {
      it('removes the offer from all three lists and keeps the other entries in order', async () => {
        await h.seedConfigs([
          {
            id: FIRST,
            brands: list(A, B, C),
            brandsDesktop: list(C, B, A),
            brandsMobile: list(B, D),
          },
        ]);

        await h.port().removeOffer(B);

        expect(await h.storedConfigs()).toEqual([
          {
            id: FIRST,
            brands: list(A, C),
            brandsDesktop: list(C, A),
            brandsMobile: list(D),
          },
        ]);
      });

      it('removes every copy of the offer in a list', async () => {
        await h.seedConfigs([
          { id: FIRST, brands: list(B, A, B), brandsDesktop: list(B, B) },
        ]);

        await h.port().removeOffer(B);

        expect(await h.storedConfigs()).toEqual([
          { id: FIRST, brands: list(A), brandsDesktop: [] },
        ]);
      });

      it('acts on the first document only', async () => {
        await h.seedConfigs([
          { id: FIRST, brands: list(A, B), brandsDesktop: list(A, B) },
          { id: SECOND, brands: list(A, B), brandsDesktop: list(A, B) },
        ]);

        await h.port().removeOffer(A);

        expect(await h.storedConfigs()).toEqual([
          { id: FIRST, brands: list(B), brandsDesktop: list(B) },
          { id: SECOND, brands: list(A, B), brandsDesktop: list(A, B) },
        ]);
      });

      it('matches an entry by its offerId, never by its brandId', async () => {
        await h.seedConfigs([
          {
            id: FIRST,
            brands: [
              { offerId: C, brandId: A, cashback: '' },
              { offerId: A, brandId: C, cashback: '' },
            ],
          },
        ]);

        await h.port().removeOffer(A);

        expect(await h.storedConfigs()).toEqual([
          { id: FIRST, brands: [{ offerId: C, brandId: A, cashback: '' }] },
        ]);
      });

      it('leaves a list the document never held absent', async () => {
        await h.seedConfigs([
          { id: FIRST, brands: list(A), brandsDesktop: list(C) },
        ]);

        await h.port().removeOffer(A);

        expect(await h.storedConfigs()).toEqual([
          { id: FIRST, brands: [], brandsDesktop: list(C) },
        ]);
      });

      it('changes nothing when no list holds the offer', async () => {
        const seed: ConfigSeed = {
          id: FIRST,
          brands: list(A),
          brandsDesktop: list(A),
          brandsMobile: list(A),
        };
        await h.seedConfigs([seed]);

        await h.port().removeOffer(D);

        expect(await h.storedConfigs()).toEqual([seed]);
      });

      it('writes nothing and creates no config when the store holds none', async () => {
        await h.port().removeOffer(A);

        expect(await h.storedConfigs()).toEqual([]);
      });

      it('leaves every offer and its flag alone', async () => {
        await h.seedConfigs([{ id: FIRST, brands: list(A) }]);
        const offers: OfferSeed[] = [
          { id: A, name: 'Offer A', extraStore: true },
          { id: B, name: 'Offer B' },
        ];
        await h.seedOffers(offers);

        await h.port().removeOffer(A);

        expect(await h.storedOffers()).toEqual([
          { id: A, name: 'Offer A', extraStore: true },
          { id: B, name: 'Offer B', extraStore: false },
        ]);
      });

      it('throws when the store refuses the write', async () => {
        await expect(h.brokenPort().removeOffer(A)).rejects.toThrow();
      });
    });

    describe('replaceLists', () => {
      it('creates the config, with these three lists, when the store holds none', async () => {
        await h.port().replaceLists({
          brands: list(A, B),
          brandsDesktop: list(A, B),
          brandsMobile: list(B),
        });

        const stored = await h.storedConfigs();
        expect(stored).toHaveLength(1);
        expect(stored[0]).toEqual(
          expect.objectContaining({
            brands: list(A, B),
            brandsDesktop: list(A, B),
            brandsMobile: list(B),
          }),
        );
      });

      it('replaces all three lists and does not append to them', async () => {
        await h.seedConfigs([
          {
            id: FIRST,
            brands: list(A, B),
            brandsDesktop: list(A, B),
            brandsMobile: list(A),
          },
        ]);

        await h.port().replaceLists({
          brands: list(C),
          brandsDesktop: list(D, C),
          brandsMobile: list(E),
        });

        expect(await h.storedConfigs()).toEqual([
          {
            id: FIRST,
            brands: list(C),
            brandsDesktop: list(D, C),
            brandsMobile: list(E),
          },
        ]);
      });

      it('stores a list that is written empty as empty, not absent', async () => {
        await h.seedConfigs([
          { id: FIRST, brands: list(A), brandsDesktop: list(A) },
        ]);

        await h.port().replaceLists({
          brands: [],
          brandsDesktop: [],
          brandsMobile: [],
        });

        expect(await h.storedConfigs()).toEqual([
          { id: FIRST, brands: [], brandsDesktop: [], brandsMobile: [] },
        ]);
      });

      it('stores up to 30 entries per list whole, in order, with an empty cashback', async () => {
        const thirty = filler(CAP);

        await h.port().replaceLists({
          brands: thirty,
          brandsDesktop: thirty,
          brandsMobile: thirty,
        });

        const [stored] = await h.storedConfigs();
        expect(stored.brands).toEqual(thirty);
        expect(stored.brandsDesktop).toEqual(thirty);
        expect(stored.brandsMobile).toEqual(thirty);
      });

      it('replaces the first document only', async () => {
        await h.seedConfigs([
          { id: FIRST, brands: list(A), brandsDesktop: list(A) },
          { id: SECOND, brands: list(B), brandsMobile: list(B) },
        ]);

        await h.port().replaceLists({
          brands: list(C),
          brandsDesktop: list(C),
          brandsMobile: list(C),
        });

        expect(await h.storedConfigs()).toEqual([
          {
            id: FIRST,
            brands: list(C),
            brandsDesktop: list(C),
            brandsMobile: list(C),
          },
          { id: SECOND, brands: list(B), brandsMobile: list(B) },
        ]);
      });

      it('leaves every offer and its flag alone', async () => {
        await h.seedOffers([
          { id: A, name: 'Offer A', extraStore: true },
          { id: B, name: 'Offer B', extraStore: false },
        ]);

        await h.port().replaceLists({
          brands: list(B),
          brandsDesktop: list(B),
          brandsMobile: list(B),
        });

        expect(await h.storedOffers()).toEqual([
          { id: A, name: 'Offer A', extraStore: true },
          { id: B, name: 'Offer B', extraStore: false },
        ]);
      });

      it('throws when the store refuses the write', async () => {
        await expect(
          h.brokenPort().replaceLists({
            brands: list(A),
            brandsDesktop: list(A),
            brandsMobile: list(A),
          }),
        ).rejects.toThrow();
      });
    });

    describe('setExtraStoreMembers', () => {
      const offers: OfferSeed[] = [
        { id: A, name: 'Offer A', extraStore: false },
        { id: B, name: 'Offer B', extraStore: true },
        { id: C, name: 'Offer C', extraStore: true },
        { id: D, name: 'Offer D' },
      ];

      it('flags the named offers on and every other flagged offer off', async () => {
        await h.seedOffers(offers);

        await h.port().setExtraStoreMembers([A, C]);

        expect(await h.storedOffers()).toEqual([
          { id: A, name: 'Offer A', extraStore: true },
          { id: B, name: 'Offer B', extraStore: false },
          { id: C, name: 'Offer C', extraStore: true },
          { id: D, name: 'Offer D', extraStore: false },
        ]);
      });

      it('flags every offer off when no offer is named', async () => {
        await h.seedOffers(offers);

        await h.port().setExtraStoreMembers([]);

        expect((await h.storedOffers()).map((o) => o.extraStore)).toEqual([
          false,
          false,
          false,
          false,
        ]);
      });

      // Naming no valid offer can take a path of its own in an adapter (on
      // MongoDB it is one write with its own filter), so a decoy that only the
      // calls of the other path can reach proves nothing about it.
      const nothingNamed: [string, string[]][] = [
        ['no offer is named', []],
        ['it names only ids that are not ids', ['not-an-id', '', '   ']],
      ];

      it.each(nothingNamed)(
        'writes only the flagged offers when %s: an offer flagged off and one never flagged are left as stored',
        async (_when, named) => {
          await h.seedOffers(offers);
          const before = await h.offerSnapshots();

          await h.port().setExtraStoreMembers(named);

          const after = await h.offerSnapshots();
          expect(await h.storedOffers()).toEqual([
            { id: A, name: 'Offer A', extraStore: false },
            { id: B, name: 'Offer B', extraStore: false },
            { id: C, name: 'Offer C', extraStore: false },
            { id: D, name: 'Offer D', extraStore: false },
          ]);
          // B and C were flagged, so the write reached them and their snapshot
          // moves: that is what shows a snapshot can see a write at all.
          expect(after[1]).not.toEqual(before[1]);
          expect(after[2]).not.toEqual(before[2]);
          // A was flagged off and D never flagged: each differs from "flagged"
          // in the one way it can, and each must be exactly as it was.
          expect(after[0]).toEqual(before[0]);
          expect(after[3]).toEqual(before[3]);
        },
      );

      it('writes no offer that is neither named nor flagged, whether it was never flagged or flagged off', async () => {
        await h.seedOffers([
          { id: A, name: 'Offer A', extraStore: false },
          { id: B, name: 'Offer B', extraStore: true },
          { id: C, name: 'Offer C', extraStore: true },
          { id: D, name: 'Offer D' },
          { id: F, name: 'Offer F', extraStore: false },
        ]);
        const before = await h.offerSnapshots();

        await h.port().setExtraStoreMembers([A, C]);

        const after = await h.offerSnapshots();
        expect(await h.storedOffers()).toEqual([
          { id: A, name: 'Offer A', extraStore: true },
          { id: B, name: 'Offer B', extraStore: false },
          { id: C, name: 'Offer C', extraStore: true },
          { id: D, name: 'Offer D', extraStore: false },
          { id: F, name: 'Offer F', extraStore: false },
        ]);
        // A is named and was flagged off, B was flagged and is not named.
        expect(after[0]).not.toEqual(before[0]);
        expect(after[1]).not.toEqual(before[1]);
        // D was never flagged and F was flagged off, and neither is named.
        // Each is the other way round from "flagged", and neither is written.
        expect(after[3]).toEqual(before[3]);
        expect(after[4]).toEqual(before[4]);
      });

      it('ignores an id that names no offer or is not an id, and creates no row', async () => {
        await h.seedOffers(offers);

        await h.port().setExtraStoreMembers([E, 'not-an-id', A]);

        expect(await h.storedOffers()).toEqual([
          { id: A, name: 'Offer A', extraStore: true },
          { id: B, name: 'Offer B', extraStore: false },
          { id: C, name: 'Offer C', extraStore: false },
          { id: D, name: 'Offer D', extraStore: false },
        ]);
      });

      it('flags every offer off when it names only ids that match no offer', async () => {
        await h.seedOffers(offers);

        await h.port().setExtraStoreMembers(['not-an-id', '', E]);

        expect((await h.storedOffers()).every((o) => !o.extraStore)).toBe(true);
      });

      it('answers the same state when it is called again with a repeated id', async () => {
        await h.seedOffers(offers);

        await h.port().setExtraStoreMembers([A, A, C]);
        const once = await h.storedOffers();
        await h.port().setExtraStoreMembers([A, A, C]);

        expect(await h.storedOffers()).toEqual(once);
        expect(once.filter((o) => o.extraStore).map((o) => o.id)).toEqual([
          A,
          C,
        ]);
      });

      it('leaves every config document alone', async () => {
        await h.seedOffers(offers);
        const config: ConfigSeed = {
          id: FIRST,
          brands: list(B),
          brandsDesktop: list(B),
          brandsMobile: list(B),
        };
        await h.seedConfigs([config]);

        await h.port().setExtraStoreMembers([A]);

        expect(await h.storedConfigs()).toEqual([config]);
      });

      it('throws when the store refuses the write', async () => {
        await expect(
          h.brokenPort().setExtraStoreMembers([A]),
        ).rejects.toThrow();
        await expect(h.brokenPort().setExtraStoreMembers([])).rejects.toThrow();
      });
    });

    describe('the membership rules over the port', () => {
      const both = (...ids: string[]): ConfigSeed => ({
        id: FIRST,
        brands: list(...ids),
        brandsDesktop: list(...ids),
        brandsMobile: list(...ids),
      });

      describe('enabling', () => {
        it('creates the config with the offer in both device lists when the store holds none', async () => {
          await syncTopBrandMembership(h.port(), A, true);

          const stored = await h.storedConfigs();
          expect(stored).toHaveLength(1);
          expect(stored[0]).toEqual(
            expect.objectContaining({
              brands: list(A),
              brandsDesktop: list(A),
              brandsMobile: list(A),
            }),
          );
        });

        it('appends the offer to both device lists and rewrites brands from desktop', async () => {
          await h.seedConfigs([
            {
              id: FIRST,
              brands: list(A),
              brandsDesktop: list(A, C),
              brandsMobile: list(A),
            },
          ]);

          await syncTopBrandMembership(h.port(), B, true);

          expect(await h.storedConfigs()).toEqual([
            {
              id: FIRST,
              brands: list(A, C, B),
              brandsDesktop: list(A, C, B),
              brandsMobile: list(A, B),
            },
          ]);
        });

        it('writes nothing when both device lists already hold the offer', async () => {
          // brands differs from desktop, so a rewrite would show.
          const seed: ConfigSeed = {
            id: FIRST,
            brands: list(D),
            brandsDesktop: list(A, B),
            brandsMobile: list(B, A),
          };
          await h.seedConfigs([seed]);

          await syncTopBrandMembership(h.port(), B, true);

          expect(await h.storedConfigs()).toEqual([seed]);
        });

        it('adds the offer to mobile only when desktop already holds it', async () => {
          await h.seedConfigs([
            {
              id: FIRST,
              brands: list(A),
              brandsDesktop: list(A, B),
              brandsMobile: list(A),
            },
          ]);

          await syncTopBrandMembership(h.port(), B, true);

          expect(await h.storedConfigs()).toEqual([
            {
              id: FIRST,
              brands: list(A, B),
              brandsDesktop: list(A, B),
              brandsMobile: list(A, B),
            },
          ]);
        });

        it('reads a device list the document never held from brands', async () => {
          await h.seedConfigs([{ id: FIRST, brands: list(A) }]);

          await syncTopBrandMembership(h.port(), B, true);

          expect(await h.storedConfigs()).toEqual([
            {
              id: FIRST,
              brands: list(A, B),
              brandsDesktop: list(A, B),
              brandsMobile: list(A, B),
            },
          ]);
        });

        it('keeps a device list stored empty empty instead of reading brands', async () => {
          await h.seedConfigs([
            {
              id: FIRST,
              brands: list(A, C),
              brandsDesktop: [],
              brandsMobile: list(A),
            },
          ]);

          await syncTopBrandMembership(h.port(), B, true);

          expect(await h.storedConfigs()).toEqual([
            {
              id: FIRST,
              brands: list(B),
              brandsDesktop: list(B),
              brandsMobile: list(A, B),
            },
          ]);
        });

        it('trims the id, and a blank id does nothing', async () => {
          await h.seedConfigs([both(A)]);

          await syncTopBrandMembership(h.port(), ` ${B} `, true);
          await syncTopBrandMembership(h.port(), '   ', true);

          expect(await h.storedConfigs()).toEqual([both(A, B)]);
        });

        it('creates no config for a blank id', async () => {
          await syncTopBrandMembership(h.port(), '  ', true);

          expect(await h.storedConfigs()).toEqual([]);
        });

        it('rewrites the stored entries as an id and an empty cashback, dropping repeats, blanks and brandId', async () => {
          await h.seedConfigs([
            {
              id: FIRST,
              brands: [{ offerId: A, brandId: 'brand-a', cashback: '9%' }],
              brandsDesktop: [
                { offerId: A, brandId: 'brand-a', cashback: '9%' },
                { offerId: A, cashback: '' },
                { offerId: '  ', cashback: '' },
                { offerId: ` ${C} `, cashback: '3%' },
              ],
              brandsMobile: [{ offerId: C, brandId: 'brand-c', cashback: '' }],
            },
          ]);

          await syncTopBrandMembership(h.port(), B, true);

          expect(await h.storedConfigs()).toEqual([
            {
              id: FIRST,
              brands: list(A, C, B),
              brandsDesktop: list(A, C, B),
              brandsMobile: list(C, B),
            },
          ]);
        });

        it('acts on the first of two documents only', async () => {
          await h.seedConfigs([both(A), { ...both(C), id: SECOND }]);

          await syncTopBrandMembership(h.port(), B, true);

          expect(await h.storedConfigs()).toEqual([
            both(A, B),
            { ...both(C), id: SECOND },
          ]);
        });
      });

      describe('the cap of 30', () => {
        const refused = async (): Promise<unknown> => {
          let error: unknown;
          await syncTopBrandMembership(h.port(), D, true).catch((e) => {
            error = e;
          });
          return error;
        };

        it('refuses the 31st offer when the desktop list holds 30 and mobile has room', async () => {
          const seed: ConfigSeed = {
            id: FIRST,
            brands: filler(CAP),
            brandsDesktop: filler(CAP),
            brandsMobile: filler(2),
          };
          await h.seedConfigs([seed]);

          const error = await refused();

          expect(error).toBeInstanceOf(BadRequestException);
          expect((error as BadRequestException).message).toBe(LIMIT_MESSAGE);
          expect(await h.storedConfigs()).toEqual([seed]);
        });

        it('refuses the 31st offer when the mobile list holds 30 and desktop has room', async () => {
          const seed: ConfigSeed = {
            id: FIRST,
            brands: filler(2),
            brandsDesktop: filler(2),
            brandsMobile: filler(CAP),
          };
          await h.seedConfigs([seed]);

          const error = await refused();

          expect(error).toBeInstanceOf(BadRequestException);
          expect((error as BadRequestException).message).toBe(LIMIT_MESSAGE);
          expect(await h.storedConfigs()).toEqual([seed]);
        });

        it('refuses when both lists hold 30', async () => {
          const seed: ConfigSeed = {
            id: FIRST,
            brands: filler(CAP),
            brandsDesktop: filler(CAP),
            brandsMobile: filler(CAP),
          };
          await h.seedConfigs([seed]);

          expect(await refused()).toBeInstanceOf(BadRequestException);
          expect(await h.storedConfigs()).toEqual([seed]);
        });

        it('accepts the 30th offer when both lists hold 29', async () => {
          await h.seedConfigs([
            {
              id: FIRST,
              brands: filler(CAP - 1),
              brandsDesktop: filler(CAP - 1),
              brandsMobile: filler(CAP - 1),
            },
          ]);

          await syncTopBrandMembership(h.port(), D, true);

          const [stored] = await h.storedConfigs();
          expect(stored.brandsDesktop).toEqual([
            ...filler(CAP - 1),
            ...list(D),
          ]);
          expect(stored.brandsMobile).toEqual([...filler(CAP - 1), ...list(D)]);
          expect(stored.brands).toHaveLength(CAP);
        });

        it('lets mobile take an offer that a full desktop list already holds', async () => {
          const desktop = [...filler(CAP - 1), ...list(D)];
          await h.seedConfigs([
            {
              id: FIRST,
              brands: desktop,
              brandsDesktop: desktop,
              brandsMobile: filler(3),
            },
          ]);

          await syncTopBrandMembership(h.port(), D, true);

          const [stored] = await h.storedConfigs();
          expect(stored.brandsDesktop).toEqual(desktop);
          expect(stored.brandsMobile).toEqual([...filler(3), ...list(D)]);
        });

        it('refuses when a list was stored over the cap, which reads as 30', async () => {
          const seed: ConfigSeed = {
            id: FIRST,
            brands: filler(CAP + 3),
            brandsDesktop: filler(CAP + 3),
            brandsMobile: filler(CAP + 3),
          };
          await h.seedConfigs([seed]);

          expect(await refused()).toBeInstanceOf(BadRequestException);
          expect(await h.storedConfigs()).toEqual([seed]);
        });

        it('lets neither of two callers push a list past 30, whichever of them reads first', async () => {
          await h.seedConfigs([
            {
              id: FIRST,
              brands: filler(CAP - 1),
              brandsDesktop: filler(CAP - 1),
              brandsMobile: filler(CAP - 1),
            },
          ]);
          const port = holdingReads(h.port(), 2);

          const results = await Promise.allSettled([
            syncTopBrandMembership(port, D, true),
            syncTopBrandMembership(port, E, true),
          ]);

          expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
          const [stored] = await h.storedConfigs();
          for (const lists of [stored.brandsDesktop, stored.brandsMobile]) {
            expect(lists).toHaveLength(CAP);
            const ids = (lists ?? []).map((entry) => entry.offerId);
            expect(ids.filter((id) => id === D || id === E)).toHaveLength(1);
          }
        });
      });

      describe('disabling', () => {
        it('removes the offer from the legacy list and both device lists', async () => {
          await h.seedConfigs([
            {
              id: FIRST,
              brands: list(A, B, C),
              brandsDesktop: list(C, B, A),
              brandsMobile: list(B),
            },
          ]);

          await syncTopBrandMembership(h.port(), B, false);

          expect(await h.storedConfigs()).toEqual([
            {
              id: FIRST,
              brands: list(A, C),
              brandsDesktop: list(C, A),
              brandsMobile: [],
            },
          ]);
        });

        it('trims the id, and a blank id changes nothing', async () => {
          await h.seedConfigs([both(A, B)]);

          await syncTopBrandMembership(h.port(), '  ', false);
          await syncTopBrandMembership(h.port(), ` ${A} `, false);

          expect(await h.storedConfigs()).toEqual([both(B)]);
        });

        it('creates no config when the store holds none', async () => {
          await syncTopBrandMembership(h.port(), A, false);

          expect(await h.storedConfigs()).toEqual([]);
        });
      });

      describe('a store failure', () => {
        it('stops enabling at a failed read and writes nothing', async () => {
          const seed = both(A);
          await h.seedConfigs([seed]);

          await expect(
            syncTopBrandMembership(failingOn(h.port(), 'findLists'), B, true),
          ).rejects.toThrow('store down');

          expect(await h.storedConfigs()).toEqual([seed]);
        });

        it('surfaces a failed write when enabling, after the read', async () => {
          const seed = both(A);
          await h.seedConfigs([seed]);

          await expect(
            syncTopBrandMembership(
              failingOn(h.port(), 'replaceLists'),
              B,
              true,
            ),
          ).rejects.toThrow('store down');

          expect(await h.storedConfigs()).toEqual([seed]);
        });

        it('surfaces a failed pull when disabling', async () => {
          const seed = both(A);
          await h.seedConfigs([seed]);

          await expect(
            syncTopBrandMembership(
              failingOn(h.port(), 'removeOffer'),
              A,
              false,
            ),
          ).rejects.toThrow('store down');

          expect(await h.storedConfigs()).toEqual([seed]);
        });

        it('surfaces a failed flag write when mirroring', async () => {
          const seed: OfferSeed = { id: A, name: 'Offer A', extraStore: true };
          await h.seedOffers([seed]);

          await expect(
            mirrorTopBrandExtraStore(
              failingOn(h.port(), 'setExtraStoreMembers'),
              [B],
            ),
          ).rejects.toThrow('store down');

          expect(await h.storedOffers()).toEqual([
            { id: A, name: 'Offer A', extraStore: true },
          ]);
        });
      });

      describe('mirroring the flags', () => {
        it('flags the offers the lists name, trimmed and counted once, and clears the rest', async () => {
          await h.seedOffers([
            { id: A, name: 'Offer A', extraStore: false },
            { id: B, name: 'Offer B', extraStore: false },
            { id: C, name: 'Offer C', extraStore: true },
          ]);

          await mirrorTopBrandExtraStore(h.port(), [` ${A} `, A, B]);

          expect(await h.storedOffers()).toEqual([
            { id: A, name: 'Offer A', extraStore: true },
            { id: B, name: 'Offer B', extraStore: true },
            { id: C, name: 'Offer C', extraStore: false },
          ]);
        });
      });
    });
  });
}
