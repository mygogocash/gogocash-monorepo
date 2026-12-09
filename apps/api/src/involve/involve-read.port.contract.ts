import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import {
  assertInvolveCardAllowsCashback,
  assertInvolveWrappedProgrammeAllowsCashback,
  involveProgrammeForbidsCashback,
} from '../offer/cashback-allowed';
import { OfferCashbackAllowedPort } from '../offer/offer-cashback-allowed.port';
import { BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD } from './brand-mint-circuit';
import type {
  ExactDestinationRead,
  InvolveReadPort,
  LegacyGeneralDestinationRead,
  MemberConversionRead,
  MemberConversionRow,
} from './involve-read.port';

/**
 * The contract every `InvolveReadPort` adapter keeps (#6465 Parts 4, 5a and
 * 5b). The MongoDB adapter runs it now. A later store runs the same suite.
 *
 * `describeInvolveReadPortContract` covers the three reads a fake store can
 * host: the category list, the duplicate check and the fee rate.
 * `describeMemberConversionContract` covers the member's conversion list. Its
 * read is one aggregation of nine stages, which a store has to run for real,
 * so only a real store runs it.
 *
 * `describeClickPreflightContract` covers the seven reads the click preflight
 * makes (Part 5a): the legacy mint offer, the Xtra offer and shop, the manual
 * offer, the fee rate's Max cap, and the two reads of a mint attempt. A fake
 * store hosts them all, because each is one `findOne`.
 *
 * `describeCachedDestinationContract` covers Part 5b: a member's exact and
 * legacy general tracking links, read as documents (the schema's defaults
 * in, every stored field kept, ids as hex), and the reader the shared
 * cashback guard reads through. The reader's own reads run the offer
 * module's `describeOfferCashbackAllowedPortContract` in each spec file.
 *
 * Every `source` decoy of the Involve offer reads has a row of the sibling
 * `manual` network too (#6799 G4), so a store, and not only the command
 * spec, refuses a filter that lets another network in.
 *
 * Each filter predicate has its own decoy: a row that matches every other
 * condition and differs in that one alone. Each `$in` and `$or` branch has a
 * row that matches through that branch alone.
 *
 * - Duplicate check: the count must be above one (a count of exactly one is
 *   the decoy, and a count of exactly two the boundary that must be listed),
 *   the key is `offer_id` alone (two networks with one `offer_id` are a
 *   duplicate), and the list is most-held first.
 * - Member's conversions: the scope is an `$or` of `user_id` and the legacy
 *   tag, and each branch has a row that matches through it alone and a decoy
 *   of another member through it alone. The offer join has one decoy per
 *   predicate (another network, another `offer_id`) and one for its limit of
 *   one (two offers that both match).
 */

/** A row to store: `id` is 24 hex digits; every other field is stored as given. */
export type SeedRow = { id: string } & Record<string, unknown>;

export interface InvolveReadContractHarness {
  port(): InvolveReadPort;
  /** A port on a store that refuses every command. */
  brokenPort(): InvolveReadPort;
  /** Empties the offers, the fee rates and the conversions. */
  reset(): Promise<void>;
  seedOffers(rows: readonly SeedRow[]): Promise<void>;
  seedFeeRates(rows: readonly SeedRow[]): Promise<void>;
  /**
   * False when `offers.(source, offer_id)` enforces a unique index (Postgres `offers.source_1_offer_id_1`).
   */
  supportsDuplicateSameSourceOfferId?: boolean;
}

export interface ClickPreflightContractHarness extends InvolveReadContractHarness {
  /**
   * `offerId` holds the parent offer's id as 24 hex digits; the store keeps it
   * as the id type the shops use.
   */
  seedInvolveShops(rows: readonly SeedRow[]): Promise<void>;
}

export interface CachedDestinationContractHarness extends InvolveReadContractHarness {
  /**
   * `user_id` holds a member's id as 24 hex digits; the store keeps it as the
   * id type the links use. A date is stored as a date.
   */
  seedDeeplinks(rows: readonly SeedRow[]): Promise<void>;
}

export interface MemberConversionContractHarness extends InvolveReadContractHarness {
  /**
   * `user_id` holds a member's id as 24 hex digits; the store keeps it as the
   * id type the conversions use.
   */
  seedConversions(rows: readonly SeedRow[]): Promise<void>;
}

/** 24 hex digits: `0f`, a two-character group, then the number. */
const id = (group: string, n: number): string =>
  `0f${group}${n.toString(16).padStart(20, '0')}`;

/** A row with no `undefined` value: a store keeps that as null. */
function row(fields: SeedRow): SeedRow {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as SeedRow;
}

const byJson = (a: unknown, b: unknown): number =>
  JSON.stringify(a) < JSON.stringify(b) ? -1 : 1;

const offer = (n: number, fields: Record<string, unknown> = {}): SeedRow =>
  row({
    id: id('b1', n),
    source: 'involve',
    offer_id: n,
    offer_name: `Programme ${n}`,
    ...fields,
  });

export function describeInvolveReadPortContract(
  name: string,
  harness: () => InvolveReadContractHarness,
): void {
  describe(`InvolveReadPort (${name})`, () => {
    let h: InvolveReadContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('listOfferCategories', () => {
      it('answers no row when no offer is stored', async () => {
        await expect(h.port().listOfferCategories()).resolves.toEqual([]);
      });

      it('answers one row per offer with its category and nothing else', async () => {
        await h.seedOffers([
          offer(1, { categories: 'Fashion', countries: 'TH' }),
          offer(2, { categories: 'Travel', status: 'approved' }),
          offer(3, { categories: 'Fashion' }),
          offer(4, { categories: 'Beauty' }),
        ]);

        const rows = await h.port().listOfferCategories();

        for (const entry of rows) expectExactPortRow(entry, ['categories']);
        expect([...rows].sort(byJson)).toEqual(
          [
            { categories: 'Fashion' },
            { categories: 'Travel' },
            { categories: 'Fashion' },
            { categories: 'Beauty' },
          ].sort(byJson),
        );
      });

      it('answers a row with no categories key for an offer that has none, and keeps an empty text', async () => {
        await h.seedOffers([offer(1), offer(2, { categories: '' })]);

        const rows = await h.port().listOfferCategories();

        for (const entry of rows) {
          expectExactPortRow(
            entry,
            'categories' in entry ? ['categories'] : [],
          );
        }
        expect([...rows].sort(byJson)).toStrictEqual(
          [{}, { categories: '' }].sort(byJson),
        );
      });

      it('throws when the store refuses the read, and answers no empty list', async () => {
        await expect(h.brokenPort().listOfferCategories()).rejects.toThrow();
      });
    });

    describe('findDuplicateOfferIds', () => {
      it('answers no row when no offer is stored', async () => {
        await expect(h.port().findDuplicateOfferIds()).resolves.toEqual([]);
      });

      it('lists no offer_id that one row alone holds', async () => {
        await h.seedOffers([offer(5116), offer(6000), offer(7001)]);

        await expect(h.port().findDuplicateOfferIds()).resolves.toEqual([]);
      });

      it('lists an offer_id that exactly two rows hold, with its count, and not the id one row holds', async () => {
        if (h.supportsDuplicateSameSourceOfferId === false) return;
        await h.seedOffers([
          offer(1, { offer_id: 5116 }),
          offer(2, { offer_id: 5116 }),
          offer(3, { offer_id: 6000 }),
        ]);

        const rows = await h.port().findDuplicateOfferIds();

        expect(rows).toEqual([{ _id: 5116, count: 2 }]);
        for (const entry of rows) expectExactPortRow(entry, ['_id', 'count']);
      });

      it('lists the most held offer_id first', async () => {
        if (h.supportsDuplicateSameSourceOfferId === false) return;
        // Seeded so that neither the order the groups first appear in nor the
        // reverse of it is the order the list must have.
        await h.seedOffers([
          ...[1, 2, 3].map((n) => offer(n, { offer_id: 100 })),
          ...[4, 5, 6, 7, 8].map((n) => offer(n, { offer_id: 200 })),
          ...[9, 10].map((n) => offer(n, { offer_id: 300 })),
          ...[11, 12, 13, 14].map((n) => offer(n, { offer_id: 400 })),
        ]);

        await expect(h.port().findDuplicateOfferIds()).resolves.toEqual([
          { _id: 200, count: 5 },
          { _id: 400, count: 4 },
          { _id: 100, count: 3 },
          { _id: 300, count: 2 },
        ]);
      });

      it('counts rows of two networks that share an offer_id as one duplicate', async () => {
        await h.seedOffers([
          offer(1, { offer_id: 7001, source: 'involve' }),
          offer(2, { offer_id: 7001, source: 'optimise' }),
        ]);

        await expect(h.port().findDuplicateOfferIds()).resolves.toEqual([
          { _id: 7001, count: 2 },
        ]);
      });

      it('does not pair rows that differ in offer_id alone', async () => {
        await h.seedOffers([
          offer(1, { offer_id: 7001, merchant_id: 5 }),
          offer(2, { offer_id: 7002, merchant_id: 5 }),
        ]);

        await expect(h.port().findDuplicateOfferIds()).resolves.toEqual([]);
      });

      it('counts offer rows that have no offer_id together under null', async () => {
        if (h.supportsDuplicateSameSourceOfferId === false) return;
        await h.seedOffers([
          offer(1, { offer_id: undefined }),
          offer(2, { offer_id: undefined }),
          offer(3, { offer_id: 8000 }),
        ]);

        await expect(h.port().findDuplicateOfferIds()).resolves.toEqual([
          { _id: null, count: 2 },
        ]);
      });

      it('throws when the store refuses the read, and answers no empty list', async () => {
        await expect(h.brokenPort().findDuplicateOfferIds()).rejects.toThrow();
      });
    });

    describe('findFeeRate', () => {
      it('answers null when no fee rate is stored', async () => {
        await expect(h.port().findFeeRate()).resolves.toBeNull();
      });

      it('answers the two fee fields and no other field of the stored row', async () => {
        await h.seedFeeRates([
          row({
            id: id('d1', 1),
            system: 30,
            max_cap: 1000,
            store: 10,
            minimum_withdraw: 50,
            referral_bonus_percent: 10,
          }),
        ]);

        const fee = await h.port().findFeeRate();

        expectExactPortRow(fee, ['system', 'max_cap']);
        expect(fee).toEqual({ system: 30, max_cap: 1000 });
      });

      it('passes a field the stored row lacks on as missing', async () => {
        await h.seedFeeRates([row({ id: id('d1', 1), system: 30 })]);

        const fee = await h.port().findFeeRate();

        expect(fee?.system).toBe(30);
        expect(fee?.max_cap).toBeUndefined();
      });

      it('throws when the store refuses the read, and answers no null', async () => {
        await expect(h.brokenPort().findFeeRate()).rejects.toThrow();
      });
    });
  });
}

/**
 * The catalogue's liveness rule, one clause at a time: a row that passes every
 * other clause and fails this one alone. The partner-availability clause is
 * left out where a read has its own rule for it.
 */
const NOT_LIVE: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ['is switched off', { disabled: true }],
  ['is pending review', { status: 'pending_review' }],
  ['is rejected', { status: 'rejected' }],
  ['forbids cashback', { cashback_allowed: false }],
];
const UNAVAILABLE = [
  'is unavailable at the partner',
  { partner_availability: 'unavailable' },
] as const;

/** Every clause met by a stored value, and by the value a new partner row is born with. */
const LIVE_BY_STORED_VALUE: ReadonlyArray<
  readonly [string, Record<string, unknown>]
> = [
  ['a stored disabled: false', { disabled: false }],
  ['a stored status: approved', { status: 'approved' }],
  [
    'a stored partner_availability: available',
    { partner_availability: 'available' },
  ],
  ['a stored cashback_allowed: true', { cashback_allowed: true }],
  ['a cashback_allowed that is null', { cashback_allowed: null }],
];

const OFFER = 7001;
const MERCHANT = 8001;
const PARENT = id('b1', 1);
const NOW = new Date('2026-11-18T05:00:00.000Z');
const TICK = 1;

/** A live Involve offer with the fields the click preflight reads, and a few it does not. */
const live = (n: number, fields: Record<string, unknown> = {}): SeedRow =>
  offer(n, {
    offer_id: OFFER,
    merchant_id: MERCHANT,
    offer_name: 'Recorded Shop',
    offer_name_display: 'Recorded Shop Display',
    preview_url: 'https://shop.example/',
    tracking_link: 'https://track.example/7001',
    merchant_domains: ['shop.example'],
    provider_offer_id: 9001,
    provider_merchant_id: 9101,
    // Stored on the row and never read by any of the seven reads.
    categories: 'Fashion',
    countries: 'TH',
    commission: 5,
    ...fields,
  });

const shop = (n: number, fields: Record<string, unknown> = {}): SeedRow =>
  row({
    id: id('e1', n),
    source: 'involve_shopeextra',
    shopId: n,
    offerId: PARENT,
    active: true,
    shopName: `Shop ${n}`,
    trackingLink: `https://track.example/shop/${n}`,
    // Stored on the row and never read.
    shopLink: `https://shop.example/${n}`,
    country: 'TH',
    cashbackRate: 0.015,
    ...fields,
  });

export function describeClickPreflightContract(
  name: string,
  harness: () => ClickPreflightContractHarness,
): void {
  describe(`InvolveReadPort click preflight (${name})`, () => {
    let h: ClickPreflightContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('findLegacyMintOffer', () => {
      const find = (offerId = OFFER, merchantId = MERCHANT) =>
        h.port().findLegacyMintOffer(offerId, merchantId);

      it('answers null when no offer is stored', async () => {
        await expect(find()).resolves.toBeNull();
      });

      it('answers the five fields the checks read and no other field of the row', async () => {
        await h.seedOffers([live(1)]);

        const found = await find();

        expectExactPortRow(found, [
          'offer_id',
          'merchant_id',
          'preview_url',
          'tracking_link',
          'merchant_domains',
        ]);
        expect(found).toEqual({
          offer_id: OFFER,
          merchant_id: MERCHANT,
          preview_url: 'https://shop.example/',
          tracking_link: 'https://track.example/7001',
          merchant_domains: ['shop.example'],
        });
      });

      it('finds a row of the Involve network, and a legacy row that has no source, each through its own branch', async () => {
        await h.seedOffers([
          live(1, { offer_id: 7001, merchant_id: 8001, source: 'involve' }),
          live(2, { offer_id: 7002, merchant_id: 8002, source: undefined }),
        ]);

        expect((await find(7001, 8001))?.offer_id).toBe(7001);
        expect((await find(7002, 8002))?.offer_id).toBe(7002);
      });

      it.each([
        ['a row of another network', { source: 'optimise' }],
        ['a row of the manual network', { source: 'manual' }],
        ['a row whose source is stored as null', { source: null }],
      ])('does not find %s', async (_label, fields) => {
        await h.seedOffers([live(1, fields)]);

        await expect(find()).resolves.toBeNull();
      });

      it.each([
        ['another offer_id', { offer_id: 7002 }],
        ['another merchant_id', { merchant_id: 8002 }],
      ])('does not find a row with %s', async (_label, fields) => {
        await h.seedOffers([live(1, fields)]);

        await expect(find()).resolves.toBeNull();
      });

      it.each([...NOT_LIVE, UNAVAILABLE])(
        'does not find a row that %s',
        async (_label, fields) => {
          await h.seedOffers([live(1, fields)]);

          await expect(find()).resolves.toBeNull();
        },
      );

      it.each(LIVE_BY_STORED_VALUE)(
        'finds a live row through %s',
        async (_label, fields) => {
          await h.seedOffers([live(1, fields)]);

          expect((await find())?.offer_id).toBe(OFFER);
        },
      );

      it('passes a field the row lacks on as a missing key', async () => {
        await h.seedOffers([
          live(1, {
            preview_url: undefined,
            tracking_link: undefined,
            merchant_domains: undefined,
          }),
        ]);

        const found = await find();

        expectExactPortRow(found, ['offer_id', 'merchant_id']);
      });

      it('answers one plain row when two rows match', async () => {
        await h.seedOffers([live(1), live(2, { source: undefined })]);

        const found = await find();

        expectExactPortRow(found, [
          'offer_id',
          'merchant_id',
          'preview_url',
          'tracking_link',
          'merchant_domains',
        ]);
      });

      it('throws when the store refuses the read, and answers no null', async () => {
        await expect(
          h.brokenPort().findLegacyMintOffer(OFFER, MERCHANT),
        ).rejects.toThrow();
      });
    });

    describe('findXtraOffer', () => {
      const find = (offerId = OFFER) => h.port().findXtraOffer(offerId);

      it('answers null when no offer is stored', async () => {
        await expect(find()).resolves.toBeNull();
      });

      it('answers the id as hex and the three fields the click reads, and no other field', async () => {
        await h.seedOffers([live(1)]);

        const found = await find();

        expectExactPortRow(found, [
          '_id',
          'merchant_id',
          'offer_name',
          'offer_name_display',
        ]);
        expect(found).toEqual({
          _id: id('b1', 1),
          merchant_id: MERCHANT,
          offer_name: 'Recorded Shop',
          offer_name_display: 'Recorded Shop Display',
        });
      });

      it.each([
        ['another offer_id', { offer_id: 7002 }],
        ['another network', { source: 'optimise' }],
        ['the manual network', { source: 'manual' }],
        ['no source, as a legacy row has none', { source: undefined }],
        ['a source stored as null', { source: null }],
      ])('does not find a row with %s', async (_label, fields) => {
        await h.seedOffers([live(1, fields)]);

        await expect(find()).resolves.toBeNull();
      });

      it.each([...NOT_LIVE, UNAVAILABLE])(
        'does not find a row that %s',
        async (_label, fields) => {
          await h.seedOffers([live(1, fields)]);

          await expect(find()).resolves.toBeNull();
        },
      );

      it.each(LIVE_BY_STORED_VALUE)(
        'finds a live row through %s',
        async (_label, fields) => {
          await h.seedOffers([live(1, fields)]);

          expect((await find())?._id).toBe(id('b1', 1));
        },
      );

      it('passes a field the row lacks on as a missing key', async () => {
        await h.seedOffers([
          live(1, { merchant_id: undefined, offer_name_display: undefined }),
        ]);

        expectExactPortRow(await find(), ['_id', 'offer_name']);
      });

      it('answers one plain row when two rows match', async () => {
        if (h.supportsDuplicateSameSourceOfferId === false) return;
        await h.seedOffers([live(1), live(2)]);

        const found = await find();

        expectExactPortRow(found, [
          '_id',
          'merchant_id',
          'offer_name',
          'offer_name_display',
        ]);
      });

      it('throws when the store refuses the read, and answers no null', async () => {
        await expect(h.brokenPort().findXtraOffer(OFFER)).rejects.toThrow();
      });
    });

    describe('findActiveXtraShop', () => {
      const find = (
        read: Partial<{ offerId: string; shopId: number; now: Date }> = {},
      ) =>
        h.port().findActiveXtraShop({
          offerId: PARENT,
          shopId: 11,
          now: NOW,
          ...read,
        });

      it('answers null when no shop is stored', async () => {
        await expect(find()).resolves.toBeNull();
      });

      it('answers the link and the name and no other field of the shop', async () => {
        await h.seedInvolveShops([shop(11)]);

        const found = await find();

        expectExactPortRow(found, ['trackingLink', 'shopName']);
        expect(found).toEqual({
          trackingLink: 'https://track.example/shop/11',
          shopName: 'Shop 11',
        });
      });

      it.each([
        ['another source', { source: 'involve_other' }],
        ['another shopId', { shopId: 12 }],
        ['another offer', { offerId: id('b1', 2) }],
        ['active: false', { active: false }],
        [
          'a periodEnd before now',
          { periodEnd: new Date(NOW.getTime() - TICK) },
        ],
      ])('does not find a shop with %s', async (_label, fields) => {
        await h.seedInvolveShops([shop(11, fields)]);

        await expect(find()).resolves.toBeNull();
      });

      it.each([
        ['a periodEnd that is null', { periodEnd: null }],
        ['no periodEnd', {}],
        [
          'a periodEnd after now',
          { periodEnd: new Date(NOW.getTime() + TICK) },
        ],
        ['a periodEnd exactly at now', { periodEnd: NOW }],
      ])('finds a shop with %s', async (_label, fields) => {
        await h.seedInvolveShops([shop(11, fields)]);

        expect((await find())?.shopName).toBe('Shop 11');
      });

      it('reads the end of the period against the now it is given', async () => {
        const end = new Date('2026-11-20T00:00:00.000Z');
        await h.seedInvolveShops([shop(11, { periodEnd: end })]);

        expect(
          await find({ now: new Date('2026-11-19T00:00:00.000Z') }),
        ).not.toBeNull();
        expect(
          await find({ now: new Date('2026-11-21T00:00:00.000Z') }),
        ).toBeNull();
      });

      it('finds the shop of the asked offer and shopId among the shops of other offers', async () => {
        await h.seedInvolveShops([
          shop(11, { shopName: 'Mine' }),
          shop(12, { shopName: 'Same offer, other shop' }),
          shop(13, { offerId: id('b1', 2), shopName: 'Other offer' }),
        ]);

        expect((await find())?.shopName).toBe('Mine');
        expect(
          (await find({ shopId: 13, offerId: id('b1', 2) }))?.shopName,
        ).toBe('Other offer');
      });

      it('passes a field the shop lacks on as a missing key', async () => {
        await h.seedInvolveShops([shop(11, { shopName: undefined })]);

        expectExactPortRow(await find(), ['trackingLink']);
      });

      it('throws for an offer id that is not an ObjectId before it asks the store', async () => {
        await h.seedInvolveShops([shop(11)]);

        await expect(find({ offerId: 'not-an-object-id' })).rejects.toThrow();
      });

      it('throws when the store refuses the read, and answers no null', async () => {
        await expect(
          h.brokenPort().findActiveXtraShop({
            offerId: PARENT,
            shopId: 11,
            now: NOW,
          }),
        ).rejects.toThrow();
      });
    });

    describe('findManualOffer', () => {
      const manual = (
        n: number,
        fields: Record<string, unknown> = {},
      ): SeedRow =>
        live(n, {
          source: 'manual',
          status: 'approved',
          tracking_period_mode: 'manual',
          tracking_days: 30,
          confirm_days: 45,
          validation_terms: 60,
          flow_type: 'two_step',
          max_cap: 800,
          currency: 'THB',
          updatedAt: new Date('2026-11-01T00:00:00.000Z'),
          ...fields,
        });
      const find = (offerId = OFFER) => h.port().findManualOffer(offerId);

      it('answers null when no offer is stored', async () => {
        await expect(find()).resolves.toBeNull();
      });

      it('answers the twelve fields the activation reads and no other field', async () => {
        await h.seedOffers([manual(1)]);

        const found = await find();

        expectExactPortRow(found, [
          'merchant_id',
          'tracking_link',
          'provider_offer_id',
          'provider_merchant_id',
          'tracking_period_mode',
          'tracking_days',
          'confirm_days',
          'validation_terms',
          'flow_type',
          'max_cap',
          'currency',
          'updatedAt',
        ]);
        expect(found).toEqual({
          merchant_id: MERCHANT,
          tracking_link: 'https://track.example/7001',
          provider_offer_id: 9001,
          provider_merchant_id: 9101,
          tracking_period_mode: 'manual',
          tracking_days: 30,
          confirm_days: 45,
          validation_terms: 60,
          flow_type: 'two_step',
          max_cap: 800,
          currency: 'THB',
          updatedAt: new Date('2026-11-01T00:00:00.000Z'),
        });
      });

      it.each([
        ['another offer_id', { offer_id: 7002 }],
        ['an Involve source', { source: 'involve' }],
        ['no source', { source: undefined }],
        ['a status of pending_review', { status: 'pending_review' }],
        ['a status of rejected', { status: 'rejected' }],
        ['no status, which is not approved', { status: undefined }],
        ['disabled: true', { disabled: true }],
        ['cashback_allowed: false', { cashback_allowed: false }],
      ])('does not find a row with %s', async (_label, fields) => {
        await h.seedOffers([manual(1, fields)]);

        await expect(find()).resolves.toBeNull();
      });

      it.each([
        ['no disabled flag', {}],
        ['a stored disabled: false', { disabled: false }],
        ['a stored cashback_allowed: true', { cashback_allowed: true }],
        ['a cashback_allowed that is null', { cashback_allowed: null }],
        [
          'a partner_availability of unavailable, which this read does not test',
          { partner_availability: 'unavailable' },
        ],
      ])('finds a row with %s', async (_label, fields) => {
        await h.seedOffers([manual(1, fields)]);

        expect((await find())?.merchant_id).toBe(MERCHANT);
      });

      it('passes a field the row lacks on as a missing key', async () => {
        await h.seedOffers([
          manual(1, {
            max_cap: undefined,
            currency: undefined,
            updatedAt: undefined,
          }),
        ]);

        const found = await find();

        expect(Object.keys(found ?? {})).not.toContain('max_cap');
        expect(Object.keys(found ?? {})).not.toContain('currency');
        expect(Object.keys(found ?? {})).not.toContain('updatedAt');
        expect(found?.provider_offer_id).toBe(9001);
      });

      it('throws when the store refuses the read, and answers no null', async () => {
        await expect(h.brokenPort().findManualOffer(OFFER)).rejects.toThrow();
      });
    });

    describe('findFeeMaxCap', () => {
      it('answers null when no fee rate is stored', async () => {
        await expect(h.port().findFeeMaxCap()).resolves.toBeNull();
      });

      it('answers the Max cap and no other field of the stored row', async () => {
        await h.seedFeeRates([
          row({
            id: id('d1', 1),
            system: 30,
            max_cap: 1000,
            store: 10,
            minimum_withdraw: 50,
          }),
        ]);

        const fee = await h.port().findFeeMaxCap();

        expectExactPortRow(fee, ['max_cap']);
        expect(fee).toEqual({ max_cap: 1000 });
      });

      it('answers a row with no key for a Max cap the stored row lacks', async () => {
        await h.seedFeeRates([row({ id: id('d1', 1), system: 30 })]);

        expectExactPortRow(await h.port().findFeeMaxCap(), []);
      });

      it('throws when the store refuses the read, and answers no null', async () => {
        await expect(h.brokenPort().findFeeMaxCap()).rejects.toThrow();
      });
    });

    describe('findMintOffer', () => {
      const FAILED_AT = new Date('2026-11-17T01:00:00.000Z');
      const mint = (n: number, fields: Record<string, unknown> = {}): SeedRow =>
        live(n, {
          consecutive_mint_failures: 2,
          mint_circuit_last_failure_at: FAILED_AT,
          ...fields,
        });
      /** A row the circuit hid, with the failures it had when it did. */
      const hidden = (n: number, fields: Record<string, unknown> = {}) =>
        mint(n, {
          partner_availability: 'unavailable',
          partner_hidden_reason: 'mint_failures',
          consecutive_mint_failures: BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
          ...fields,
        });
      const find = (offerId = OFFER) => h.port().findMintOffer(offerId);
      const KEYS = [
        '_id',
        'offer_id',
        'merchant_id',
        'offer_name',
        'preview_url',
        'tracking_link',
        'provider_offer_id',
        'provider_merchant_id',
        'consecutive_mint_failures',
        'mint_circuit_last_failure_at',
      ];

      it('answers null when no offer is stored', async () => {
        await expect(find()).resolves.toBeNull();
      });

      it('answers the id as hex and the nine fields the mint reads, and no other field', async () => {
        await h.seedOffers([mint(1)]);

        const found = await find();

        expectExactPortRow(found, KEYS);
        expect(found).toEqual({
          _id: id('b1', 1),
          offer_id: OFFER,
          merchant_id: MERCHANT,
          offer_name: 'Recorded Shop',
          preview_url: 'https://shop.example/',
          tracking_link: 'https://track.example/7001',
          provider_offer_id: 9001,
          provider_merchant_id: 9101,
          consecutive_mint_failures: 2,
          mint_circuit_last_failure_at: FAILED_AT,
        });
      });

      it('finds a row of the Involve network, a legacy row with no source, and a legacy row whose source is null, each through its own branch', async () => {
        await h.seedOffers([
          mint(1, { offer_id: 7001, source: 'involve' }),
          mint(2, { offer_id: 7002, source: undefined }),
          mint(3, { offer_id: 7003, source: null }),
        ]);

        expect((await find(7001))?._id).toBe(id('b1', 1));
        expect((await find(7002))?._id).toBe(id('b1', 2));
        expect((await find(7003))?._id).toBe(id('b1', 3));
      });

      const NOT_FOUND: ReadonlyArray<
        readonly [string, Record<string, unknown>]
      > = [
        ['another offer_id', { offer_id: 7002 }],
        ['another network', { source: 'optimise' }],
        ['the manual network', { source: 'manual' }],
        ...NOT_LIVE,
      ];

      it.each(NOT_FOUND)(
        'does not find a row with %s',
        async (_label, fields) => {
          await h.seedOffers([mint(1, fields)]);

          await expect(find()).resolves.toBeNull();
        },
      );

      it.each(LIVE_BY_STORED_VALUE)(
        'finds a live row through %s',
        async (_label, fields) => {
          await h.seedOffers([mint(1, fields)]);

          expect((await find())?._id).toBe(id('b1', 1));
        },
      );

      it('does not find a row that is unavailable at the partner and was not hidden by the circuit', async () => {
        await h.seedOffers([mint(1, { partner_availability: 'unavailable' })]);

        await expect(find()).resolves.toBeNull();
      });

      it('finds a row the circuit hid once it reached the failure threshold, and the same row above it', async () => {
        await h.seedOffers([hidden(1)]);
        expect((await find())?._id).toBe(id('b1', 1));

        await h.reset();
        await h.seedOffers([
          hidden(1, {
            consecutive_mint_failures: BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD + 1,
          }),
        ]);
        expect((await find())?._id).toBe(id('b1', 1));
      });

      it.each([
        [
          'one failure below the threshold',
          {
            consecutive_mint_failures: BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD - 1,
          },
        ],
        ['no failure count', { consecutive_mint_failures: undefined }],
        [
          'a hide reason that is not mint_failures',
          { partner_hidden_reason: 'manual' },
        ],
        ['no hide reason', { partner_hidden_reason: undefined }],
      ])('does not find a hidden row with %s', async (_label, fields) => {
        await h.seedOffers([hidden(1, fields)]);

        await expect(find()).resolves.toBeNull();
      });

      it('passes a field the row lacks on as a missing key, and a null as a null', async () => {
        await h.seedOffers([
          mint(1, {
            preview_url: undefined,
            provider_offer_id: undefined,
            mint_circuit_last_failure_at: null,
          }),
        ]);

        const found = await find();

        expectExactPortRow(
          found,
          KEYS.filter(
            (key) => key !== 'preview_url' && key !== 'provider_offer_id',
          ),
        );
        expect(found?.mint_circuit_last_failure_at).toBeNull();
      });

      it('answers one plain row when two rows match', async () => {
        await h.seedOffers([mint(1), mint(2, { source: undefined })]);

        expectExactPortRow(await find(), KEYS);
      });

      it('throws when the store refuses the read, and answers no null', async () => {
        await expect(h.brokenPort().findMintOffer(OFFER)).rejects.toThrow();
      });
    });

    describe('involveOfferRowExists', () => {
      const exists = (offerId = OFFER) =>
        h.port().involveOfferRowExists(offerId);

      it('answers false when no offer is stored', async () => {
        await expect(exists()).resolves.toBe(false);
      });

      it('answers true for a row of the Involve network, a legacy row with no source, and a legacy row whose source is null, each through its own branch', async () => {
        await h.seedOffers([
          live(1, { offer_id: 7001, source: 'involve' }),
          live(2, { offer_id: 7002, source: undefined }),
          live(3, { offer_id: 7003, source: null }),
        ]);

        await expect(exists(7001)).resolves.toBe(true);
        await expect(exists(7002)).resolves.toBe(true);
        await expect(exists(7003)).resolves.toBe(true);
      });

      it.each([
        ['another offer_id', { offer_id: 7002 }],
        ['another network', { source: 'optimise' }],
        ['the manual network', { source: 'manual' }],
      ])('answers false for a row with %s', async (_label, fields) => {
        await h.seedOffers([live(1, fields)]);

        await expect(exists()).resolves.toBe(false);
      });

      it.each([...NOT_LIVE, UNAVAILABLE])(
        'answers true for a row that %s, which is the row a mint refuses to run on',
        async (_label, fields) => {
          await h.seedOffers([live(1, fields)]);

          await expect(exists()).resolves.toBe(true);
        },
      );

      it('throws when the store refuses the read, and answers no false', async () => {
        await expect(
          h.brokenPort().involveOfferRowExists(OFFER),
        ).rejects.toThrow();
      });
    });
  });
}

const LINK_MEMBER = id('a1', 11);
const LINK_OTHER_MEMBER = id('a1', 12);
const LINK_OFFER = 7001;
const LINK_MERCHANT = 8001;
const LINK_TARGET = 'https://shop.example.test/p/1';
/** Destination hashes: the contract does not hash, so any 64 hex digits do. */
const HASH = 'a'.repeat(64);
const OTHER_HASH = 'b'.repeat(64);
const STAMP = new Date('2026-11-18T05:00:00.000Z');

/** A member's link for one exact destination, with every field a mint stores. */
const exactLink = (n: number, fields: Record<string, unknown> = {}): SeedRow =>
  row({
    id: id('d1', n),
    offer_id: LINK_OFFER,
    merchant_id: LINK_MERCHANT,
    user_id: LINK_MEMBER,
    deeplink: `https://invol.co/contract-${n}`,
    click_date: [STAMP],
    source: 'involve',
    destination_url: LINK_TARGET,
    destination_hash: HASH,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...fields,
  });

/** A hashless legacy general link: Involve, no destination, no hash. */
const legacyLink = (n: number, fields: Record<string, unknown> = {}): SeedRow =>
  row({
    id: id('d2', n),
    offer_id: LINK_OFFER,
    merchant_id: LINK_MERCHANT,
    user_id: LINK_MEMBER,
    deeplink: `https://invol.co/legacy-${n}`,
    click_date: [STAMP],
    source: 'involve',
    destination_url: '',
    createdAt: STAMP,
    updatedAt: STAMP,
    ...fields,
  });

const exactRead = (
  fields: Partial<ExactDestinationRead> = {},
): ExactDestinationRead => ({
  source: 'involve',
  userId: LINK_MEMBER,
  offerId: LINK_OFFER,
  merchantId: LINK_MERCHANT,
  destinationHash: HASH,
  ...fields,
});

const legacyRead = (
  fields: Partial<LegacyGeneralDestinationRead> = {},
): LegacyGeneralDestinationRead => ({
  userId: LINK_MEMBER,
  offerId: LINK_OFFER,
  merchantId: LINK_MERCHANT,
  ...fields,
});

/** The 422 the shared guard answers for a programme that forbids cashback. */
const CASHBACK_REFUSAL = {
  statusCode: 422,
  code: 'CASHBACK_NOT_ALLOWED',
  message:
    'This cashback program is not available right now. Please try another shop.',
};

/** What a rejected guard call answered: the response of an HTTP error, or its message. */
async function refusalOf(call: Promise<unknown>): Promise<unknown> {
  try {
    await call;
  } catch (error) {
    const http = error as { getResponse?: () => unknown; message?: string };
    return typeof http.getResponse === 'function'
      ? http.getResponse()
      : { message: http.message };
  }
  return 'allowed';
}

export function describeCachedDestinationContract(
  name: string,
  harness: () => CachedDestinationContractHarness,
): void {
  describe(`InvolveReadPort cached destinations (${name})`, () => {
    let h: CachedDestinationContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('findExactDestination', () => {
      const find = (fields: Partial<ExactDestinationRead> = {}) =>
        h.port().findExactDestination(exactRead(fields));

      it('answers null when no link is stored', async () => {
        await expect(find()).resolves.toBeNull();
      });

      it('answers the stored row whole, a field the schema does not declare too, with its ids as hex and its dates as dates', async () => {
        await h.seedDeeplinks([
          exactLink(1, { __v: 0, legacy_note: 'kept from an older writer' }),
        ]);

        const found = await find();

        expectExactPortRow(found, [
          '_id',
          'offer_id',
          'merchant_id',
          'user_id',
          'deeplink',
          'click_date',
          'source',
          'destination_url',
          'destination_hash',
          'createdAt',
          'updatedAt',
          '__v',
          'legacy_note',
        ]);
        expect(found).toEqual({
          _id: id('d1', 1),
          offer_id: LINK_OFFER,
          merchant_id: LINK_MERCHANT,
          user_id: LINK_MEMBER,
          deeplink: 'https://invol.co/contract-1',
          click_date: [STAMP],
          source: 'involve',
          destination_url: LINK_TARGET,
          destination_hash: HASH,
          createdAt: STAMP,
          updatedAt: STAMP,
          __v: 0,
          legacy_note: 'kept from an older writer',
        });
      });

      it('fills click_date with an empty list for a row that has none, as a document read does', async () => {
        await h.seedDeeplinks([exactLink(1, { click_date: undefined })]);

        const found = await find();

        expect(found?.click_date).toEqual([]);
        expectPlainRow(found);
      });

      it('reads the network it is asked for', async () => {
        await h.seedDeeplinks([exactLink(1, { source: 'optimise' })]);

        expect((await find({ source: 'optimise' }))?._id).toBe(id('d1', 1));
        await expect(find()).resolves.toBeNull();
      });

      it.each([
        ['another member', { user_id: LINK_OTHER_MEMBER }],
        ['another offer_id', { offer_id: LINK_OFFER + 1 }],
        ['another merchant_id', { merchant_id: LINK_MERCHANT + 1 }],
        ['another destination', { destination_hash: OTHER_HASH }],
        ['another network', { source: 'optimise' }],
        ['an Xtra click row', { source: 'involve_xtra_click' }],
      ])('does not find a row of %s', async (_label, fields) => {
        await h.seedDeeplinks([exactLink(1, fields)]);

        await expect(find()).resolves.toBeNull();
      });

      it('throws when the store refuses the read, and answers no null', async () => {
        await expect(
          h.brokenPort().findExactDestination(exactRead()),
        ).rejects.toThrow();
      });

      it('throws for a member id that is not an ObjectId', async () => {
        await h.seedDeeplinks([exactLink(1)]);

        await expect(find({ userId: 'not-a-member-id' })).rejects.toThrow();
      });
    });

    describe('findLegacyGeneralDestination', () => {
      const find = (fields: Partial<LegacyGeneralDestinationRead> = {}) =>
        h.port().findLegacyGeneralDestination(legacyRead(fields));

      it('answers null when no link is stored', async () => {
        await expect(find()).resolves.toBeNull();
      });

      it('answers the stored row whole, a field the schema does not declare too, with its ids as hex', async () => {
        await h.seedDeeplinks([
          legacyLink(1, { legacy_note: 'kept from an older writer' }),
        ]);

        const found = await find();

        expectExactPortRow(found, [
          '_id',
          'offer_id',
          'merchant_id',
          'user_id',
          'deeplink',
          'click_date',
          'source',
          'destination_url',
          'createdAt',
          'updatedAt',
          'legacy_note',
        ]);
        expect(found).toEqual({
          _id: id('d2', 1),
          offer_id: LINK_OFFER,
          merchant_id: LINK_MERCHANT,
          user_id: LINK_MEMBER,
          deeplink: 'https://invol.co/legacy-1',
          click_date: [STAMP],
          source: 'involve',
          destination_url: '',
          createdAt: STAMP,
          updatedAt: STAMP,
          legacy_note: 'kept from an older writer',
        });
      });

      it("fills source with 'involve' and click_date with an empty list for a row that stores neither, as a document read does", async () => {
        await h.seedDeeplinks([
          legacyLink(1, {
            source: undefined,
            click_date: undefined,
            destination_url: undefined,
          }),
        ]);

        const found = await find();

        expectExactPortRow(found, [
          '_id',
          'offer_id',
          'merchant_id',
          'user_id',
          'deeplink',
          'click_date',
          'source',
          'createdAt',
          'updatedAt',
        ]);
        expect(found?.source).toBe('involve');
        expect(found?.click_date).toEqual([]);
      });

      it.each([
        ['a row of the Involve network', { source: 'involve' }],
        ['a row with no source', { source: undefined }],
        ['a row whose destination is empty', { destination_url: '' }],
        ['a row with no destination', { destination_url: undefined }],
      ])('finds %s, through its own branch', async (_label, fields) => {
        await h.seedDeeplinks([legacyLink(1, fields)]);

        expect((await find())?._id).toBe(id('d2', 1));
      });

      it.each([
        ['another member', { user_id: LINK_OTHER_MEMBER }],
        ['another offer_id', { offer_id: LINK_OFFER + 1 }],
        ['another merchant_id', { merchant_id: LINK_MERCHANT + 1 }],
        ['a destination hash', { destination_hash: HASH }],
        ['another network', { source: 'optimise' }],
        ['an Xtra click row', { source: 'involve_xtra_click' }],
        ['a source stored as null', { source: null }],
        ['a destination', { destination_url: LINK_TARGET }],
        ['a destination stored as null', { destination_url: null }],
      ])('does not find a row with %s', async (_label, fields) => {
        await h.seedDeeplinks([legacyLink(1, fields)]);

        await expect(find()).resolves.toBeNull();
      });

      it('answers one plain row when two rows match', async () => {
        await h.seedDeeplinks([legacyLink(1), legacyLink(2)]);

        const found = await find();

        expectPlainRow(found);
        expect([id('d2', 1), id('d2', 2)]).toContain(found?._id);
      });

      it('throws when the store refuses the read, and answers no null', async () => {
        await expect(
          h.brokenPort().findLegacyGeneralDestination(legacyRead()),
        ).rejects.toThrow();
      });

      it('throws for a member id that is not an ObjectId', async () => {
        await h.seedDeeplinks([legacyLink(1)]);

        await expect(find({ userId: 'not-a-member-id' })).rejects.toThrow();
      });
    });

    describe('offerCashbackAllowedReads', () => {
      it('hands out an OfferCashbackAllowedPort, the reader the shared guard reads through', () => {
        expect(h.port().offerCashbackAllowedReads()).toBeInstanceOf(
          OfferCashbackAllowedPort,
        );
      });

      it('lets the shared guard refuse a flagged card, a card that wraps a flagged programme and a flagged wrapped programme, and allow the rest', async () => {
        await h.seedOffers([
          offer(1, { offer_id: 7101, cashback_allowed: false }),
          offer(2, { offer_id: 7102, provider_offer_id: 7103 }),
          offer(3, { offer_id: 7103, cashback_allowed: false }),
          offer(4, { offer_id: 7104, cashback_allowed: true }),
        ]);
        const reads = h.port().offerCashbackAllowedReads();

        await expect(
          refusalOf(assertInvolveCardAllowsCashback(reads, 7101)),
        ).resolves.toEqual(CASHBACK_REFUSAL);
        await expect(
          refusalOf(assertInvolveCardAllowsCashback(reads, 7102)),
        ).resolves.toEqual(CASHBACK_REFUSAL);
        await expect(
          refusalOf(assertInvolveWrappedProgrammeAllowsCashback(reads, 7103)),
        ).resolves.toEqual(CASHBACK_REFUSAL);
        await expect(
          refusalOf(assertInvolveCardAllowsCashback(reads, 7104)),
        ).resolves.toBe('allowed');
        await expect(
          involveProgrammeForbidsCashback(reads, 7103),
        ).resolves.toBe(true);
        await expect(
          involveProgrammeForbidsCashback(reads, 7104),
        ).resolves.toBe(false);
      });

      it('makes the shared guard reject, and never allow, when the store refuses the read', async () => {
        const reads = h.brokenPort().offerCashbackAllowedReads();

        const answer = await refusalOf(
          assertInvolveCardAllowsCashback(reads, 7104),
        );

        expect(answer).not.toBe('allowed');
        expect(answer).not.toEqual(CASHBACK_REFUSAL);
        await expect(
          involveProgrammeForbidsCashback(reads, 7104),
        ).rejects.toThrow();
      });
    });
  });
}

const MEMBER = id('a1', 1);
const OTHER = id('a1', 2);

/** Purchases from this date on are held to the Max cap. */
const CAP_FROM = new Date('2026-01-01T00:00:00.000Z');
const READ: MemberConversionRead = {
  feeSystemPercent: 30,
  feeMaxCap: 1000,
  maxCapEnforceFrom: CAP_FROM,
  paidOnlyFacts: false,
};

/** The fields `$project` keeps, with the ones the pipeline computes. */
const STORED_KEYS = [
  'conversion_id',
  'adv_sub1',
  'adv_sub2',
  'adv_sub3',
  'adv_sub4',
  'adv_sub5',
  'aff_sub1',
  'aff_sub2',
  'aff_sub3',
  'aff_sub4',
  'aff_sub5',
  'affiliate_remarks',
  'rejection_reason_type',
  'base_payout',
  'bonus_payout',
  'conversion_status',
  'currency',
  'datetime_conversion',
  'merchant_id',
  'offer_id',
  'offer_name',
  'payout',
  'sale_amount',
  'add_point',
];
const COMPUTED_KEYS = [
  '_id',
  'offer_name_display',
  'payoutNew',
  'catalog_policy_resolved',
  'member_hold',
];

/** A conversion of `user`: found by its user id and by its tag, unless `fields` says otherwise. */
const conversion = (
  n: number,
  user: string,
  fields: Record<string, unknown> = {},
): SeedRow =>
  row({
    id: id('c1', n),
    conversion_id: n,
    source: 'involve',
    offer_id: 7001,
    merchant_id: 7001,
    offer_name: 'Recorded Shop',
    user_id: user,
    aff_sub1: `user_id:${user}`,
    currency: 'USD',
    sale_amount: 10,
    payout: 100,
    conversion_status: 'approved',
    datetime_conversion: new Date('2026-11-10T05:00:00.000Z'),
    ...fields,
  });

const listedIds = (rows: readonly MemberConversionRow[]): unknown[] =>
  rows.map((entry) => entry.conversion_id);

export function describeMemberConversionContract(
  name: string,
  harness: () => MemberConversionContractHarness,
): void {
  describe(`InvolveReadPort member conversions (${name})`, () => {
    let h: MemberConversionContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const list = (read: Partial<MemberConversionRead> = {}, member = MEMBER) =>
      h.port().listMemberConversions(member, { ...READ, ...read });

    describe('which conversions belong to the member', () => {
      it('lists a row found through the user id alone, one found through the tag alone, and one found through both, once each', async () => {
        await h.seedConversions([
          conversion(1, MEMBER, { aff_sub1: 'unrelated-tag' }),
          conversion(2, MEMBER, { user_id: undefined }),
          conversion(3, MEMBER),
        ]);

        const rows = await list();

        expect([...listedIds(rows)].sort()).toEqual([1, 2, 3]);
      });

      it('lists none of the rows of another member, however they match', async () => {
        await h.seedConversions([
          conversion(1, MEMBER),
          // Another member, by user id and by tag.
          conversion(2, OTHER),
          // Another member, by user id alone.
          conversion(3, OTHER, { aff_sub1: 'unrelated-tag' }),
          // Another member, by tag alone.
          conversion(4, OTHER, { user_id: undefined }),
        ]);

        expect(listedIds(await list())).toEqual([1]);
        expect(listedIds(await list({}, OTHER)).sort()).toEqual([2, 3, 4]);
      });

      it('lists nothing for a member with no conversion', async () => {
        await h.seedConversions([conversion(1, OTHER)]);

        await expect(list()).resolves.toEqual([]);
      });

      it('lists the newest first', async () => {
        await h.seedConversions([
          conversion(1, MEMBER, {
            datetime_conversion: new Date('2026-11-02T05:00:00.000Z'),
          }),
          conversion(2, MEMBER, {
            datetime_conversion: new Date('2026-11-04T05:00:00.000Z'),
          }),
          conversion(3, MEMBER, {
            datetime_conversion: new Date('2026-11-01T05:00:00.000Z'),
          }),
          conversion(4, MEMBER, {
            datetime_conversion: new Date('2026-11-03T05:00:00.000Z'),
          }),
        ]);

        expect(listedIds(await list())).toEqual([2, 4, 1, 3]);
      });
    });

    describe('the offer a conversion joins', () => {
      it('joins the offer of the conversion own network and offer_id, once', async () => {
        await h.seedOffers([
          offer(1, {
            offer_id: 7001,
            source: 'involve',
            offer_name_display: 'Involve 7001',
          }),
          // Another network, same offer_id.
          offer(2, {
            offer_id: 7001,
            source: 'optimise',
            offer_name_display: 'Optimise 7001',
          }),
          // Same network, another offer_id.
          offer(3, {
            offer_id: 7002,
            source: 'involve',
            offer_name_display: 'Involve 7002',
          }),
          // Two offers match one conversion: it is still one row.
          offer(4, {
            offer_id: 7003,
            source: 'involve',
            offer_name_display: 'Involve 7003',
          }),
          ...(h.supportsDuplicateSameSourceOfferId === false
            ? []
            : [
                offer(5, {
                  offer_id: 7003,
                  source: 'involve',
                  offer_name_display: 'Involve 7003',
                }),
              ]),
        ]);
        await h.seedConversions([
          conversion(1, MEMBER, { source: 'involve', offer_id: 7001 }),
          conversion(2, MEMBER, { source: 'optimise', offer_id: 7001 }),
          // A legacy row has no source: it joins the Involve offer.
          conversion(3, MEMBER, { source: undefined, offer_id: 7001 }),
          conversion(4, MEMBER, { source: 'involve', offer_id: 7003 }),
        ]);

        const rows = await list();

        expect(rows).toHaveLength(4);
        const named = Object.fromEntries(
          rows.map((entry) => [entry.conversion_id, entry.offer_name_display]),
        );
        expect(named).toEqual({
          1: 'Involve 7001',
          2: 'Optimise 7001',
          3: 'Involve 7001',
          4: 'Involve 7003',
        });
      });

      it('lists a conversion whose offer is not stored, with no display name', async () => {
        await h.seedOffers([
          offer(1, { offer_id: 7001, offer_name_display: 'Involve 7001' }),
        ]);
        await h.seedConversions([conversion(1, MEMBER, { offer_id: 7999 })]);

        const rows = await list();

        expect(listedIds(rows)).toEqual([1]);
        expect(rows[0].offer_name_display).toBeNull();
      });

      it('shows the offer name when it has no display name', async () => {
        await h.seedOffers([offer(1, { offer_id: 7001 })]);
        await h.seedConversions([conversion(1, MEMBER)]);

        expect((await list())[0].offer_name_display).toBe('Programme 1');
      });
    });

    describe('what a row holds', () => {
      it('holds exactly the listed fields and no other stored one', async () => {
        const everything = Object.fromEntries(
          STORED_KEYS.map((key) => [key, `stored ${key}`]),
        );
        await h.seedConversions([
          conversion(1, MEMBER, {
            ...everything,
            conversion_id: 1,
            offer_id: 7001,
            merchant_id: 7001,
            payout: 30,
            sale_amount: 10,
            base_payout: 30,
            bonus_payout: 0,
            add_point: 0,
            currency: 'USD',
            conversion_status: 'approved',
            datetime_conversion: new Date('2026-11-05T05:00:00.000Z'),
            // Stored on the row and never listed.
            provider_account: 'default',
            provider_conversion_id: 'prov-1',
            flag_reason: 'held',
            raw: { note: 'never listed' },
          }),
        ]);

        const [first] = await list();

        expectExactPortRow(first, [...STORED_KEYS, ...COMPUTED_KEYS]);
        expect(first._id).toBe(id('c1', 1));
        expect(first.datetime_conversion).toEqual(
          new Date('2026-11-05T05:00:00.000Z'),
        );
      });

      it.each([
        ['  PAID  ', 'approved'],
        ['paid', 'approved'],
        ['APPROVED', 'approved'],
        [' Pending ', 'pending'],
        ['rejected', 'rejected'],
        [undefined, ''],
      ])('reads the stored status %j as %j', async (stored, word) => {
        await h.seedConversions([
          conversion(1, MEMBER, { conversion_status: stored }),
        ]);

        expect((await list())[0].conversion_status).toBe(word);
      });

      it('carries the hold facts on every row, and the paid-only facts only when asked', async () => {
        await h.seedConversions([conversion(1, MEMBER)]);

        const without = (await list({ paidOnlyFacts: false }))[0];
        const withFacts = (await list({ paidOnlyFacts: true }))[0];

        expect(typeof without.member_hold).toBe('object');
        expect('member_paid_only' in without).toBe(false);
        expect(typeof withFacts.member_hold).toBe('object');
        expect(typeof withFacts.member_paid_only).toBe('object');
      });
    });

    describe('what the row pays', () => {
      it('pays the member the share the fee rate leaves, and no more than the cap', async () => {
        await h.seedConversions([
          // Under the cap: 70% of 30.
          conversion(1, MEMBER, { payout: 30 }),
          // Over the cap: 70% of 5000 is above 1000.
          conversion(2, MEMBER, {
            payout: 5000,
            datetime_conversion: new Date('2026-11-12T05:00:00.000Z'),
          }),
          // Bought before the cap applied: no cap.
          conversion(3, MEMBER, {
            payout: 4000,
            datetime_conversion: new Date('2025-12-20T05:00:00.000Z'),
          }),
        ]);

        const pays = Object.fromEntries(
          (await list()).map((entry) => [entry.conversion_id, entry.payoutNew]),
        );

        expect(pays).toEqual({ 1: 21, 2: 1000, 3: 2800 });
      });

      it('takes the fee percentage, the cap and the cap date from the read', async () => {
        await h.seedConversions([
          conversion(1, MEMBER, {
            payout: 5000,
            datetime_conversion: new Date('2026-11-12T05:00:00.000Z'),
          }),
        ]);

        const pays = async (read: Partial<MemberConversionRead>) =>
          (await list(read))[0].payoutNew;

        expect(await pays({ feeSystemPercent: 50, feeMaxCap: 100000 })).toBe(
          2500,
        );
        expect(await pays({ feeMaxCap: 500 })).toBe(500);
        // A cap date after the purchase leaves the row uncapped.
        expect(
          await pays({ maxCapEnforceFrom: new Date('2027-01-01T00:00:00Z') }),
        ).toBe(3500);
      });
    });

    describe('failures', () => {
      it('throws for an id that is not an ObjectId', async () => {
        await h.seedConversions([conversion(1, MEMBER)]);

        await expect(list({}, 'not-an-object-id')).rejects.toThrow();
      });

      it('throws when the store refuses the read, and answers no empty list', async () => {
        await expect(
          h.brokenPort().listMemberConversions(MEMBER, READ),
        ).rejects.toThrow();
      });
    });
  });
}
