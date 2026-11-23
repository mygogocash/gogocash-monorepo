import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { OfferDeletePort, OfferHistoryKey } from './offer-delete.port';

type Row = Record<string, unknown>;

/** The collections the programme delete reads and writes. */
export type OfferDeleteCollection =
  | 'offers'
  | 'favoriteoffers'
  | 'topbrandconfigs'
  | 'searchboostrules'
  | 'conversions'
  | 'tracking_taps'
  | 'deeplinks'
  | 'missionorders';

export type OfferDeleteHarness = {
  /** The adapter under test, over the harness's store. */
  port: () => OfferDeletePort;
  /** The transaction port on the same store. */
  transactions: () => TransactionPort;
  /** Empties every collection; each still exists afterwards. */
  reset: () => Promise<void>;
  /** Stores rows as given, in this order, outside any run. */
  insert: (
    collection: OfferDeleteCollection,
    rows: readonly Row[],
  ) => Promise<void>;
  /** The committed rows of a collection, in the order they were stored. */
  stored: (collection: OfferDeleteCollection) => Promise<Row[]>;
  /** The store's id for 24 hex characters (an ObjectId on MongoDB). */
  idOf: (hex: string) => unknown;
  /** A port over a store that is down: every read fails, every write is refused. */
  brokenPort: () => OfferDeletePort;
  /** Whether `error` is the down store's own failure. */
  isStoreDownError: (error: unknown) => boolean;
};

const hexAt = (n: number) => n.toString(16).padStart(24, '0');

/** The programme the tests delete, and two others. */
const OFFER = hexAt(0x6463_1701);
const OTHER = hexAt(0x6463_1702);
const MISSING = hexAt(0x6463_17ff);

const INVOLVE: OfferHistoryKey = { source: 'involve', offer_id: 501 };
const NETWORK: OfferHistoryKey = { source: 'accesstrade', offer_id: 501 };
const MANUAL: OfferHistoryKey = { source: 'manual', offer_id: 900001 };

/** A failure thrown inside a run after its writes, so the run is undone. */
class RunAbandoned extends Error {
  constructor() {
    super('the run fails after its writes');
  }
}

/**
 * The behaviour every `OfferDeletePort` adapter keeps (#6463 Part 17). Each
 * filter clause has a row that differs from the wanted one in that clause
 * alone, stored before it, and each branch of a list of accepted values has a
 * row that matches through that branch only. Every method that takes a token
 * is shown to read the run's snapshot or to be undone with the run, and every
 * method fails on a store that is down.
 */
export function describeOfferDeletePortContract(
  name: string,
  harness: () => OfferDeleteHarness,
): void {
  describe(`OfferDeletePort contract (${name})`, () => {
    let h: OfferDeleteHarness;
    let port: OfferDeletePort;

    beforeEach(async () => {
      h = harness();
      await h.reset();
      port = h.port();
    });

    let serial = 0;
    /** A fresh row id, in rising order. */
    const nextId = () => h.idOf(hexAt(0x6463_2000 + ++serial));

    const offerRow = (hex: string, fields: Row = {}): Row => ({
      _id: h.idOf(hex),
      offer_name: `Programme ${hex.slice(-4)}`,
      ...fields,
    });

    /** The hex ids of a collection's committed rows, in stored order. */
    const storedIds = async (collection: OfferDeleteCollection) =>
      (await h.stored(collection)).map((row) => String(row._id));

    /** Runs `work` in a run that then fails, and checks the run rejected. */
    const inAFailedRun = async (
      work: (tx: TransactionToken) => Promise<void>,
    ): Promise<void> => {
      const abandoned = new RunAbandoned();
      await expect(
        h.transactions().run(async (tx) => {
          await work(tx);
          throw abandoned;
        }),
      ).rejects.toBe(abandoned);
    };

    describe('the offer reads', () => {
      const stored = () =>
        offerRow(OFFER, {
          source: 'involve',
          offer_id: 501,
          countries_iso: ['TH'],
          countries: 'Thailand',
          logo_asset: { provider: 'r2', object_key: 'brands/a/logo.png' },
          created_by: h.idOf(OTHER),
        });

      beforeEach(async () => {
        // Another programme first, so a read that ignored the id finds it.
        await h.insert('offers', [offerRow(OTHER, { offer_id: 9 }), stored()]);
      });

      it('findOffer answers the stored offer, every field as stored, and not another', async () => {
        const row = await port.findOffer(OFFER);
        expectPlainRow(row);
        expect(row).toEqual(stored());
      });

      it('findOffer answers null when no offer has the id', async () => {
        await expect(port.findOffer(MISSING)).resolves.toBeNull();
      });

      it('findOfferOnPrimary answers the stored offer, every field as stored, and not another', async () => {
        const row = await port.findOfferOnPrimary(OFFER);
        expectPlainRow(row);
        expect(row).toEqual(stored());
      });

      it('findOfferOnPrimary answers null when no offer has the id', async () => {
        await expect(port.findOfferOnPrimary(MISSING)).resolves.toBeNull();
      });

      it('offerIsStored answers true for a stored offer and false for an id no offer has', async () => {
        await expect(port.offerIsStored(OFFER)).resolves.toBe(true);
        await expect(port.offerIsStored(MISSING)).resolves.toBe(false);
      });

      it("findOffer in a run sees the run's own delete; every read outside the run still sees the offer", async () => {
        await inAFailedRun(async (tx) => {
          await expect(
            port.deleteOfferUnlessProviderBoundInRun(OFFER, tx),
          ).resolves.toBe(true);
          await expect(port.findOffer(OFFER, tx)).resolves.toBeNull();
          await expect(port.findOffer(OFFER)).resolves.toEqual(stored());
          await expect(port.findOfferOnPrimary(OFFER)).resolves.toEqual(
            stored(),
          );
          await expect(port.offerIsStored(OFFER)).resolves.toBe(true);
        });
      });
    });

    /*
     * Both deletes refuse the same programmes: a manual one whose provider
     * identity is bound (#3112). Each conjunct of that rule, false alone,
     * lets the delete through.
     */
    const deletes: Array<[string, (offerId: string) => Promise<boolean>]> = [
      [
        'outside any run (deleteOfferUnlessProviderBound)',
        (offerId) => port.deleteOfferUnlessProviderBound(offerId),
      ],
      [
        'in a run (deleteOfferUnlessProviderBoundInRun)',
        (offerId) =>
          h
            .transactions()
            .run((tx) => port.deleteOfferUnlessProviderBoundInRun(offerId, tx)),
      ],
    ];

    describe.each(deletes)('the offer delete %s', (_label, remove) => {
      const BOUND: Row = {
        source: 'manual',
        provider_offer_id: 4648,
        provider_merchant_id: 103494,
      };

      it('deletes the offer and answers true, and keeps another offer stored before it', async () => {
        await h.insert('offers', [
          offerRow(OTHER, { source: 'involve' }),
          offerRow(OFFER, { source: 'involve' }),
        ]);

        await expect(remove(OFFER)).resolves.toBe(true);

        expect(await storedIds('offers')).toEqual([OTHER]);
      });

      it('answers false and keeps a provider-bound manual programme', async () => {
        await h.insert('offers', [offerRow(OFFER, BOUND)]);

        await expect(remove(OFFER)).resolves.toBe(false);

        expect(await storedIds('offers')).toEqual([OFFER]);
      });

      it.each<[string, Row]>([
        ['its source is not manual', { ...BOUND, source: 'involve' }],
        ['it stores no source', { ...BOUND, source: undefined }],
        [
          'its provider_offer_id is text',
          { ...BOUND, provider_offer_id: '4648' },
        ],
        [
          'it stores no provider_offer_id',
          { ...BOUND, provider_offer_id: undefined },
        ],
        [
          'its provider_merchant_id is text',
          { ...BOUND, provider_merchant_id: '103494' },
        ],
        [
          'it stores no provider_merchant_id',
          { ...BOUND, provider_merchant_id: undefined },
        ],
        [
          'its provider_merchant_id is null',
          { ...BOUND, provider_merchant_id: null },
        ],
      ])('deletes a programme whose %s', async (_case, fields) => {
        const kept = Object.fromEntries(
          Object.entries(fields).filter(([, value]) => value !== undefined),
        );
        await h.insert('offers', [offerRow(OFFER, kept)]);

        await expect(remove(OFFER)).resolves.toBe(true);

        expect(await storedIds('offers')).toEqual([]);
      });

      it('answers false and deletes nothing when no offer has the id', async () => {
        await h.insert('offers', [offerRow(OTHER)]);

        await expect(remove(MISSING)).resolves.toBe(false);

        expect(await storedIds('offers')).toEqual([OTHER]);
      });
    });

    describe('the offer delete in a run', () => {
      it('is undone when the run fails after it', async () => {
        await h.insert('offers', [offerRow(OFFER)]);

        await inAFailedRun(async (tx) => {
          await expect(
            port.deleteOfferUnlessProviderBoundInRun(OFFER, tx),
          ).resolves.toBe(true);
        });

        expect(await storedIds('offers')).toEqual([OFFER]);
      });
    });

    describe('deleteFavorites', () => {
      /** Another offer's favorite and one storing the id as text, then two of the offer's. */
      const seed = async () => {
        const rows = [
          { _id: nextId(), offer_id: h.idOf(OTHER), user_id: 'member-1' },
          { _id: nextId(), offer_id: OFFER, user_id: 'member-2' },
          { _id: nextId(), offer_id: h.idOf(OFFER), user_id: 'member-3' },
          { _id: nextId(), offer_id: h.idOf(OFFER), user_id: 'member-4' },
        ];
        await h.insert('favoriteoffers', rows);
        return rows.map((row) => String(row._id));
      };

      it("deletes every favorite of the offer, and keeps another offer's and one that stores the id as text", async () => {
        const [other, asText] = await seed();

        await port.deleteFavorites(OFFER, null);

        expect(await storedIds('favoriteoffers')).toEqual([other, asText]);
      });

      it('in a run, deletes them when the run commits', async () => {
        const [other, asText] = await seed();

        await h.transactions().run((tx) => port.deleteFavorites(OFFER, tx));

        expect(await storedIds('favoriteoffers')).toEqual([other, asText]);
      });

      it('in a run, keeps them when the run fails after the delete', async () => {
        const all = await seed();

        await inAFailedRun((tx) => port.deleteFavorites(OFFER, tx));

        expect(await storedIds('favoriteoffers')).toEqual(all);
      });
    });

    describe('removeFromTopBrands', () => {
      const card = (offerId: unknown, label: string): Row => ({
        offerId,
        label,
      });
      const lists = (config: Row) => ({
        brands: config.brands,
        brandsDesktop: config.brandsDesktop,
        brandsMobile: config.brandsMobile,
      });
      /** The first config holds the offer's card in each list; a second config stored after it too. */
      const seed = async () => {
        const first: Row = {
          _id: nextId(),
          brands: [
            card(OTHER, 'other'),
            card(OFFER, 'offer'),
            card(h.idOf(OFFER), 'offer id stored as an id'),
          ],
          brandsDesktop: [card(OFFER, 'offer'), card(OTHER, 'other')],
          brandsMobile: [card(OTHER, 'other'), card(OFFER, 'offer')],
        };
        const second: Row = {
          _id: nextId(),
          brands: [card(OFFER, 'offer')],
          brandsDesktop: [card(OFFER, 'offer')],
          brandsMobile: [card(OFFER, 'offer')],
        };
        await h.insert('topbrandconfigs', [first, second]);
        return { first, second };
      };
      /** The first config once the offer's cards are out: a card storing the id as an id stays. */
      const expectRemoved = (config: Row) =>
        expect(lists(config)).toEqual({
          brands: [
            card(OTHER, 'other'),
            card(h.idOf(OFFER), 'offer id stored as an id'),
          ],
          brandsDesktop: [card(OTHER, 'other')],
          brandsMobile: [card(OTHER, 'other')],
        });

      it("takes the offer's cards out of each list of the first config, keeps every other card, and leaves a second config as it was", async () => {
        const { second } = await seed();

        await port.removeFromTopBrands(OFFER, null);

        const [first, after] = await h.stored('topbrandconfigs');
        expectRemoved(first);
        expect(lists(after)).toEqual(lists(second));
      });

      it('leaves a list the config does not store absent', async () => {
        await h.insert('topbrandconfigs', [
          {
            _id: nextId(),
            brands: [card(OFFER, 'offer'), card(OTHER, 'other')],
          },
        ]);

        await port.removeFromTopBrands(OFFER, null);

        const [config] = await h.stored('topbrandconfigs');
        expect(config.brands).toEqual([card(OTHER, 'other')]);
        expect(Object.keys(config)).not.toContain('brandsDesktop');
        expect(Object.keys(config)).not.toContain('brandsMobile');
      });

      it('creates nothing when no config is stored', async () => {
        await port.removeFromTopBrands(OFFER, null);

        expect(await h.stored('topbrandconfigs')).toEqual([]);
      });

      it('in a run, takes the cards out when the run commits', async () => {
        await seed();

        await h.transactions().run((tx) => port.removeFromTopBrands(OFFER, tx));

        expectRemoved((await h.stored('topbrandconfigs'))[0]);
      });

      it('in a run, keeps the cards when the run fails after the write', async () => {
        const { first } = await seed();

        await inAFailedRun((tx) => port.removeFromTopBrands(OFFER, tx));

        expect(lists((await h.stored('topbrandconfigs'))[0])).toEqual(
          lists(first),
        );
      });
    });

    describe('deleteSearchBoosts', () => {
      /** Another offer's rule and one storing the offer's id as an id, then two of the offer's. */
      const seed = async () => {
        const rows = [
          { _id: nextId(), offer_id: OTHER, keywords: ['other'] },
          { _id: nextId(), offer_id: h.idOf(OFFER), keywords: ['as an id'] },
          { _id: nextId(), offer_id: OFFER, keywords: ['offer'] },
          { _id: nextId(), offer_id: OFFER, keywords: ['offer again'] },
        ];
        await h.insert('searchboostrules', rows);
        return rows.map((row) => String(row._id));
      };

      it("deletes every rule of the offer, and keeps another offer's and one that stores the id as an id", async () => {
        const [other, asId] = await seed();

        await port.deleteSearchBoosts(OFFER, null);

        expect(await storedIds('searchboostrules')).toEqual([other, asId]);
      });

      it('in a run, deletes them when the run commits', async () => {
        const [other, asId] = await seed();

        await h.transactions().run((tx) => port.deleteSearchBoosts(OFFER, tx));

        expect(await storedIds('searchboostrules')).toEqual([other, asId]);
      });

      it('in a run, keeps them when the run fails after the delete', async () => {
        const all = await seed();

        await inAFailedRun((tx) => port.deleteSearchBoosts(OFFER, tx));

        expect(await storedIds('searchboostrules')).toEqual(all);
      });
    });

    /*
     * The history guard (#3112). A programme whose `offer_id` is not a finite
     * number can have no orders, taps or saved links; each such case stores a
     * row that a read with that value would find, so an adapter that reads
     * anyway answers true.
     */
    const NO_HISTORY_IDS: Array<[string, unknown]> = [
      ['stores no offer_id', undefined],
      ['stores offer_id null', null],
      ['stores offer_id as text', '501'],
      ['stores offer_id NaN', Number.NaN],
      ['stores offer_id Infinity', Number.POSITIVE_INFINITY],
    ];
    const programmeWith = (offerId: unknown): OfferHistoryKey =>
      offerId === undefined
        ? { source: 'involve' }
        : { source: 'involve', offer_id: offerId };
    const rowWith = (offerId: unknown, fields: Row): Row =>
      offerId === undefined
        ? { _id: nextId(), ...fields }
        : { _id: nextId(), offer_id: offerId, ...fields };

    describe('hasOrders', () => {
      it.each<[string, Row]>([
        ['source involve', { source: 'involve' }],
        ['source null', { source: null }],
        ['no source', {}],
      ])('finds an Involve order with %s', async (_case, fields) => {
        await h.insert('conversions', [
          { _id: nextId(), offer_id: 501, source: 'accesstrade' },
          { _id: nextId(), offer_id: 501, ...fields },
        ]);

        await expect(port.hasOrders(OFFER, INVOLVE, null)).resolves.toBe(true);
      });

      it('finds no Involve order among rows that each miss one clause', async () => {
        await h.insert('conversions', [
          { _id: nextId(), offer_id: 501, source: 'accesstrade' },
          { _id: nextId(), offer_id: 502, source: 'involve' },
          { _id: nextId(), offer_id: '501', source: 'involve' },
          {
            _id: nextId(),
            catalog_offer_source: 'manual',
            catalog_offer_id: 501,
          },
        ]);

        await expect(port.hasOrders(OFFER, INVOLVE, null)).resolves.toBe(false);
      });

      it.each<[string, OfferHistoryKey]>([
        ['stores no source', { offer_id: 501 }],
        ['stores source null', { source: null, offer_id: 501 }],
        ['stores an empty source', { source: '', offer_id: 501 }],
        ['stores a source that is not text', { source: 7, offer_id: 501 }],
      ])('reads a programme that %s as an Involve one', async (_case, key) => {
        await h.insert('conversions', [{ _id: nextId(), offer_id: 501 }]);

        await expect(port.hasOrders(OFFER, key, null)).resolves.toBe(true);
      });

      it('finds an order of another network by its offer_id and source, and not an Involve or sourceless one', async () => {
        await h.insert('conversions', [
          { _id: nextId(), offer_id: 501, source: 'involve' },
          { _id: nextId(), offer_id: 501, source: null },
          { _id: nextId(), offer_id: 501 },
          { _id: nextId(), offer_id: 502, source: 'accesstrade' },
        ]);
        await expect(port.hasOrders(OFFER, NETWORK, null)).resolves.toBe(false);

        await h.insert('conversions', [
          { _id: nextId(), offer_id: 501, source: 'accesstrade' },
        ]);
        await expect(port.hasOrders(OFFER, NETWORK, null)).resolves.toBe(true);
      });

      it('finds a manual programme order by its catalogue identity, and not by offer_id', async () => {
        await h.insert('conversions', [
          { _id: nextId(), offer_id: 900001, source: 'manual' },
          { _id: nextId(), catalog_offer_id: 900001 },
          {
            _id: nextId(),
            catalog_offer_source: 'manual',
            catalog_offer_id: 900002,
          },
          {
            _id: nextId(),
            catalog_offer_source: 'manual',
            catalog_offer_id: '900001',
          },
        ]);
        await expect(port.hasOrders(OFFER, MANUAL, null)).resolves.toBe(false);

        await h.insert('conversions', [
          {
            _id: nextId(),
            catalog_offer_source: 'manual',
            catalog_offer_id: 900001,
          },
        ]);
        await expect(port.hasOrders(OFFER, MANUAL, null)).resolves.toBe(true);
      });

      it.each(NO_HISTORY_IDS)(
        'finds none for a programme that %s',
        async (_case, offerId) => {
          await h.insert('conversions', [
            rowWith(offerId, { source: 'involve' }),
          ]);

          await expect(
            port.hasOrders(OFFER, programmeWith(offerId), null),
          ).resolves.toBe(false);
        },
      );
    });

    describe('hasTrackingTaps', () => {
      it('finds a tap with the offer_id and the source as partner, and none among rows that each miss one clause', async () => {
        await h.insert('tracking_taps', [
          { _id: nextId(), offer_id: 501, partner: 'accesstrade' },
          { _id: nextId(), offer_id: 502, partner: 'involve' },
          { _id: nextId(), offer_id: '501', partner: 'involve' },
          { _id: nextId(), offer_id: 501 },
        ]);
        await expect(port.hasTrackingTaps(OFFER, INVOLVE, null)).resolves.toBe(
          false,
        );

        await h.insert('tracking_taps', [
          { _id: nextId(), offer_id: 501, partner: 'involve' },
        ]);
        await expect(port.hasTrackingTaps(OFFER, INVOLVE, null)).resolves.toBe(
          true,
        );
      });

      it('reads a programme that stores no source as an Involve one', async () => {
        await h.insert('tracking_taps', [
          { _id: nextId(), offer_id: 501, partner: 'involve' },
        ]);

        await expect(
          port.hasTrackingTaps(OFFER, { offer_id: 501 }, null),
        ).resolves.toBe(true);
      });

      it.each<[string, OfferHistoryKey, string, string, number]>([
        ['another network', NETWORK, 'accesstrade', 'involve', 502],
        ['a manual programme', MANUAL, 'manual', 'involve', 900002],
      ])(
        'finds a tap of %s under its own offer_id and partner only',
        async (_case, key, partner, otherPartner, otherOfferId) => {
          // Each row misses one clause alone: the partner, then the offer_id
          // (another programme's tap under the same partner).
          await h.insert('tracking_taps', [
            { _id: nextId(), offer_id: key.offer_id, partner: otherPartner },
            { _id: nextId(), offer_id: otherOfferId, partner },
          ]);
          await expect(port.hasTrackingTaps(OFFER, key, null)).resolves.toBe(
            false,
          );

          await h.insert('tracking_taps', [
            { _id: nextId(), offer_id: key.offer_id, partner },
          ]);
          await expect(port.hasTrackingTaps(OFFER, key, null)).resolves.toBe(
            true,
          );
        },
      );

      it.each(NO_HISTORY_IDS)(
        'finds none for a programme that %s',
        async (_case, offerId) => {
          await h.insert('tracking_taps', [
            rowWith(offerId, { partner: 'involve' }),
          ]);

          await expect(
            port.hasTrackingTaps(OFFER, programmeWith(offerId), null),
          ).resolves.toBe(false);
        },
      );
    });

    describe('hasSavedLinks', () => {
      it.each<[string, Row]>([
        ['source involve', { source: 'involve' }],
        ['source null', { source: null }],
        ['no source', {}],
        ['the Xtra click source', { source: 'involve_xtra_click' }],
      ])('finds an Involve saved link with %s', async (_case, fields) => {
        await h.insert('deeplinks', [
          { _id: nextId(), offer_id: 501, source: 'accesstrade' },
          { _id: nextId(), offer_id: 501, ...fields },
        ]);

        await expect(port.hasSavedLinks(OFFER, INVOLVE, null)).resolves.toBe(
          true,
        );
      });

      it('finds no Involve saved link among rows that each miss one clause', async () => {
        await h.insert('deeplinks', [
          { _id: nextId(), offer_id: 501, source: 'accesstrade' },
          { _id: nextId(), offer_id: 502, source: 'involve' },
          { _id: nextId(), offer_id: '501', source: 'involve' },
        ]);

        await expect(port.hasSavedLinks(OFFER, INVOLVE, null)).resolves.toBe(
          false,
        );
      });

      it('finds a saved link of another network by its own source only', async () => {
        await h.insert('deeplinks', [
          { _id: nextId(), offer_id: 501, source: 'involve' },
          { _id: nextId(), offer_id: 501, source: null },
          { _id: nextId(), offer_id: 501 },
          { _id: nextId(), offer_id: 501, source: 'involve_xtra_click' },
          { _id: nextId(), offer_id: 502, source: 'accesstrade' },
        ]);
        await expect(port.hasSavedLinks(OFFER, NETWORK, null)).resolves.toBe(
          false,
        );

        await h.insert('deeplinks', [
          { _id: nextId(), offer_id: 501, source: 'accesstrade' },
        ]);
        await expect(port.hasSavedLinks(OFFER, NETWORK, null)).resolves.toBe(
          true,
        );
      });

      it('finds none for a manual programme, whatever saved links are stored', async () => {
        await h.insert('deeplinks', [
          { _id: nextId(), offer_id: 900001, source: 'manual' },
          { _id: nextId(), offer_id: 900001, source: 'involve' },
          { _id: nextId(), offer_id: 900001 },
        ]);

        await expect(port.hasSavedLinks(OFFER, MANUAL, null)).resolves.toBe(
          false,
        );
      });

      it.each(NO_HISTORY_IDS)(
        'finds none for a programme that %s',
        async (_case, offerId) => {
          await h.insert('deeplinks', [
            rowWith(offerId, { source: 'involve' }),
          ]);

          await expect(
            port.hasSavedLinks(OFFER, programmeWith(offerId), null),
          ).resolves.toBe(false);
        },
      );
    });

    describe('hasClaims', () => {
      it("finds a claim that stores the offer's id, and none among another offer's and one storing the id as text", async () => {
        await h.insert('missionorders', [
          { _id: nextId(), offer_id: h.idOf(OTHER), orderId: 'ORD-OTHER' },
          { _id: nextId(), offer_id: OFFER, orderId: 'ORD-TEXT' },
        ]);
        await expect(port.hasClaims(OFFER, null)).resolves.toBe(false);

        await h.insert('missionorders', [
          { _id: nextId(), offer_id: h.idOf(OFFER), orderId: 'ORD-1' },
        ]);
        await expect(port.hasClaims(OFFER, null)).resolves.toBe(true);
      });
    });

    /*
     * A guard read in a run reads the run's snapshot, taken at its first
     * read: a row stored outside the run after that read is not seen in the
     * run, and is seen outside it. A read sent without the run's session sees
     * the row.
     */
    const guardReads: Array<
      [
        string,
        OfferDeleteCollection,
        () => Row,
        (tx: TransactionToken | null) => Promise<boolean>,
      ]
    > = [
      [
        'hasOrders',
        'conversions',
        () => ({ offer_id: 501, source: 'involve' }),
        (tx) => port.hasOrders(OFFER, INVOLVE, tx),
      ],
      [
        'hasTrackingTaps',
        'tracking_taps',
        () => ({ offer_id: 501, partner: 'involve' }),
        (tx) => port.hasTrackingTaps(OFFER, INVOLVE, tx),
      ],
      [
        'hasSavedLinks',
        'deeplinks',
        () => ({ offer_id: 501, source: 'involve' }),
        (tx) => port.hasSavedLinks(OFFER, INVOLVE, tx),
      ],
      [
        'hasClaims',
        'missionorders',
        () => ({ offer_id: h.idOf(OFFER) }),
        (tx) => port.hasClaims(OFFER, tx),
      ],
    ];

    describe.each(guardReads)('%s in a run', (_name, collection, row, read) => {
      it("reads the run's snapshot: a row stored outside after the run's first read is seen outside only", async () => {
        await h.insert('offers', [offerRow(OFFER, { ...INVOLVE })]);

        const inRun = await h.transactions().run(async (tx) => {
          await port.findOffer(OFFER, tx);
          await h.insert(collection, [{ _id: nextId(), ...row() }]);
          return read(tx);
        });

        expect(inRun).toBe(false);
        await expect(read(null)).resolves.toBe(true);
      });
    });

    /*
     * A store that is down: every method throws the store's failure, outside
     * a run and in one. None answers null, false or nothing.
     */
    type Call = (broken: OfferDeletePort) => Promise<unknown>;
    type CallInRun = (
      broken: OfferDeletePort,
      tx: TransactionToken,
    ) => Promise<unknown>;
    const outsideARun: Array<[string, Call]> = [
      ['findOffer', (broken) => broken.findOffer(OFFER)],
      ['findOfferOnPrimary', (broken) => broken.findOfferOnPrimary(OFFER)],
      ['offerIsStored', (broken) => broken.offerIsStored(OFFER)],
      [
        'deleteOfferUnlessProviderBound',
        (broken) => broken.deleteOfferUnlessProviderBound(OFFER),
      ],
      ['deleteFavorites', (broken) => broken.deleteFavorites(OFFER, null)],
      [
        'removeFromTopBrands',
        (broken) => broken.removeFromTopBrands(OFFER, null),
      ],
      [
        'deleteSearchBoosts',
        (broken) => broken.deleteSearchBoosts(OFFER, null),
      ],
      ['hasOrders', (broken) => broken.hasOrders(OFFER, INVOLVE, null)],
      [
        'hasTrackingTaps',
        (broken) => broken.hasTrackingTaps(OFFER, INVOLVE, null),
      ],
      ['hasSavedLinks', (broken) => broken.hasSavedLinks(OFFER, INVOLVE, null)],
      ['hasClaims', (broken) => broken.hasClaims(OFFER, null)],
    ];
    const inARun: Array<[string, CallInRun]> = [
      ['findOffer', (broken, tx) => broken.findOffer(OFFER, tx)],
      [
        'deleteOfferUnlessProviderBoundInRun',
        (broken, tx) => broken.deleteOfferUnlessProviderBoundInRun(OFFER, tx),
      ],
      ['deleteFavorites', (broken, tx) => broken.deleteFavorites(OFFER, tx)],
      [
        'removeFromTopBrands',
        (broken, tx) => broken.removeFromTopBrands(OFFER, tx),
      ],
      [
        'deleteSearchBoosts',
        (broken, tx) => broken.deleteSearchBoosts(OFFER, tx),
      ],
      ['hasOrders', (broken, tx) => broken.hasOrders(OFFER, INVOLVE, tx)],
      [
        'hasTrackingTaps',
        (broken, tx) => broken.hasTrackingTaps(OFFER, INVOLVE, tx),
      ],
      [
        'hasSavedLinks',
        (broken, tx) => broken.hasSavedLinks(OFFER, INVOLVE, tx),
      ],
      ['hasClaims', (broken, tx) => broken.hasClaims(OFFER, tx)],
    ];
    const failureOf = async (work: () => Promise<unknown>) => {
      try {
        await work();
      } catch (error) {
        return error;
      }
      return undefined;
    };

    describe('a store that is down', () => {
      it.each(outsideARun)(
        "%s outside a run throws the store's failure",
        async (_method, call) => {
          const failure = await failureOf(() => call(h.brokenPort()));
          expect(h.isStoreDownError(failure)).toBe(true);
        },
      );

      it.each(inARun)(
        "%s in a run throws the store's failure",
        async (_method, call) => {
          const broken = h.brokenPort();
          const failure = await failureOf(() =>
            h.transactions().run((tx) => call(broken, tx)),
          );
          expect(h.isStoreDownError(failure)).toBe(true);
        },
      );
    });
  });
}
