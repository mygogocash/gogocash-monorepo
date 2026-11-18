import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  InvolveReadPort,
  MemberConversionRead,
  MemberConversionRow,
} from './involve-read.port';

/**
 * The contract every `InvolveReadPort` adapter keeps (#6465 Part 4). The
 * MongoDB adapter runs it now. A later store runs the same suite.
 *
 * `describeInvolveReadPortContract` covers the three reads a fake store can
 * host: the category list, the duplicate check and the fee rate.
 * `describeMemberConversionContract` covers the member's conversion list. Its
 * read is one aggregation of nine stages, which a store has to run for real,
 * so only a real store runs it.
 *
 * Each filter predicate has its own decoy: a row that matches every other
 * condition and differs in that one alone.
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
          offer(5, {
            offer_id: 7003,
            source: 'involve',
            offer_name_display: 'Involve 7003',
          }),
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
