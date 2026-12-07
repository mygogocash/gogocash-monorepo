import { Types } from 'mongoose';

import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { TRACKED_ORDER_PROJECTION } from 'src/offer/missing-order-tracked-order';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { CompensationOrderPort } from './compensation-order.port';

/**
 * The contract every `CompensationOrderPort` adapter keeps (#6405 Part 17c).
 * In CI the real MongoDB adapter runs it over in-memory models and the real
 * transaction adapter (`compensation-order.port.contract.fake.spec.ts`); a
 * real replica set runs it with `npm run test:mongo`
 * (`compensation-order.port.contract.mongo.spec.ts`). Data is synthetic.
 *
 * - Every read stores decoys beside its target that differ in one matched
 *   field only (another member, another order, another source, another
 *   kind, a rejected claim), so a dropped or widened clause reaches a decoy.
 * - Each answer is compared whole and strictly: a read with a projection
 *   answers `_id` and the projected fields as stored and nothing else; a
 *   read without one answers every stored field as stored. The list read
 *   sends no sort, so its answer is compared in `_id` order (`byId`), not in
 *   the order the store happens to answer.
 * - The three refusal reads give the same answer outside a run (`tx` null)
 *   and inside one (a token): `bothWays`. What a token changes (the run's
 *   own writes, a rollback) is shown on a real store, in the MongoDB spec.
 * - Every method rejects on a store that is down, outside a run and in one,
 *   with the store's own error (`expectStoreError`), and none throws at once.
 */
export interface CompensationOrderContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): CompensationOrderPort;
  /** The transaction port over the same stores, for the runs a token comes from. */
  transactions(): TransactionPort;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port, in the order given. */
  store(kind: CompensationOrderStore, ...rows: Row[]): Promise<void>;
  /** A port whose database fails every read. */
  brokenPort(): CompensationOrderPort;
  /**
   * Asserts that `error` is the error the broken store's read failed with,
   * unchanged: not a wrapper or a new error in its place, which would drop
   * what the transaction's retry reads (a driver error's class and code).
   */
  expectStoreError(error: unknown): void;
  /** True on PostgreSQL where `wallet_adjustments` omits Mongoose `__v`. */
  omitVersion?: boolean;
  /** False on PostgreSQL where `0033` `offers.source` collapses null and omitted. */
  supportsExplicitNullOfferSource?: boolean;
  /** False on PostgreSQL where `0033` `offers.merchant_id` is `bigint`. */
  supportsNonNumericMerchantId?: boolean;
  /** True on PostgreSQL where `0031` `mission_orders.offer_id` stores string text. */
  claimOfferIdIsString?: boolean;
  /** True on PostgreSQL where `0007` `wallet_adjustments` enforces `NOT NULL` on `amount`/`admin_id`/`admin_name`/`idempotency_effect_hash`. */
  requiresAdjustmentColumns?: boolean;
}

export type CompensationOrderStore =
  'offers' | 'walletAdjustments' | 'conversions' | 'missionOrders';

type Row = Record<string, unknown>;

const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
const oid = (hex: string) => new Types.ObjectId(hex);

const MEMBER = oid(hexOf('6417c1', 1));
const OTHER_MEMBER = oid(hexOf('6417c1', 2));
/** The legacy tag of a member's partner rows, as `affSub1ForUserId` builds it. */
const tagOf = (member: Types.ObjectId) => `user_id:${member.toHexString()}`;

/** The shop's catalogue offer ID, and one no offer has. */
const SHOP = 64170;
const OTHER_SHOP = 64171;

/** The order number key the helper passes (normalized, upper case), and its neighbours. */
const ORDER = 'SYN-17C-0001';
const OTHER_ORDER = 'SYN-17C-0002';
const LONGER_ORDER = 'SYN-17C-00011';
/** A key with a dot, the one regex metacharacter a key can hold, and one that differs only there. */
const DOTTED_ORDER = 'SYN-17C.0001';
const DOT_AS_ANY_ORDER = 'SYN-17CX0001';

const SEEDED = new Date('2026-11-01T05:00:00.000Z');
const NOV_10 = new Date('2026-11-10T18:00:00.000Z');
const NOV_20 = new Date('2026-11-20T03:00:00.000Z');
const OCT_01 = new Date('2026-10-01T03:00:00.000Z');

/** A catalogue offer: the selected fields and others the shop read must not answer. */
function offer(n: number, overrides: Row = {}): Row {
  return {
    _id: oid(hexOf('6417c0', n)),
    offer_id: SHOP,
    source: 'involve',
    merchant_id: 7000 + n,
    offer_name: `Synthetic Shop ${n}`,
    status: 'active',
    categories: ['synthetic'],
    createdAt: SEEDED,
    updatedAt: SEEDED,
    ...overrides,
  };
}

/** The shop read's answer for a stored offer: its id, merchant id and name, as stored. */
function shopOf(row: Row): Row {
  const answer: Row = { _id: row._id };
  if ('merchant_id' in row) answer.merchant_id = row.merchant_id;
  if ('offer_name' in row) answer.offer_name = row.offer_name;
  return answer;
}

/** A member's compensation credit for the order, with a nested link and other stored fields. */
function compensation(n: number, overrides: Row = {}): Row {
  return {
    _id: oid(hexOf('6417c2', n)),
    user_id: MEMBER,
    type: 'credit',
    reward_kind: 'compensation',
    reason: `synthetic compensation ${n}`,
    idempotency_key: `synthetic-17c-line-${n}`,
    compensation_order: {
      partner: 'involve',
      shop_offer_id: SHOP,
      order_number: ORDER.toLowerCase(),
      shop_merchant_id: 7001,
      shop_name: 'Synthetic Shop 1',
      order_number_key: ORDER,
    },
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...overrides,
  };
}

/** A compensation link naming another order key. */
const linkFor = (orderNumberKey: string) => ({
  partner: 'involve',
  shop_offer_id: SHOP,
  order_number: orderNumberKey,
  shop_merchant_id: 7001,
  shop_name: 'Synthetic Shop 1',
  order_number_key: orderNumberKey,
});

/**
 * A member's partner row naming the order in `adv_sub1`, with fields the
 * tracked read must not answer. It holds the member by `user_id` only: a case
 * that needs the legacy `aff_sub1` tag adds it, so a row matches the tag
 * branch of the scope only where a case says so.
 */
function conversion(n: number, overrides: Row = {}): Row {
  return {
    _id: oid(hexOf('6417c3', n)),
    conversion_id: 9_170_000 + n,
    user_id: MEMBER,
    merchant_id: 7001,
    offer_name: 'Synthetic Shop 1',
    adv_sub1: ORDER,
    conversion_status: 'pending',
    datetime_conversion: SEEDED,
    payout: 12,
    sale_amount: 300,
    createdAt: SEEDED,
    ...overrides,
  };
}

const TRACKED_FIELDS = TRACKED_ORDER_PROJECTION.split(' ');

/** A list of rows in `_id` order, for a read that sends no sort. */
const byId = (rows: readonly Row[]): Row[] =>
  [...rows].sort((a, b) =>
    (a._id as Types.ObjectId)
      .toHexString()
      .localeCompare((b._id as Types.ObjectId).toHexString()),
  );

/** The tracked read's answer for a stored row: `_id` and the projected fields it stores. */
function trackedOf(row: Row): Row {
  const answer: Row = { _id: row._id };
  for (const field of TRACKED_FIELDS) {
    if (field in row) answer[field] = row[field];
  }
  return answer;
}

/** A member's missing-order claim on the order. */
function claim(n: number, overrides: Row = {}): Row {
  return {
    _id: oid(hexOf('6417c4', n)),
    user_id: MEMBER,
    order_id: ORDER,
    status: 'pending',
    offer_id: SHOP,
    note: `synthetic claim ${n}`,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    ...overrides,
  };
}

/** The member's legacy tag, for the rows that hold it beside `user_id`. */
const TAGGED: Row = { aff_sub1: tagOf(MEMBER) };

/**
 * Each reason the helper refuses a row the tracked read answers: a rejected
 * status (the four `isRejectedConversionStatus` takes), or a synthetic
 * reward, which names the order in `adv_sub1` but whose order keys are none
 * (`orderNumberKeysOf`). Keys are per row, as their unique indexes need.
 */
const refusedFor = (n: number): Row =>
  [
    { conversion_status: 'rejected' },
    { conversion_status: 'reversed' },
    { conversion_status: 'cancelled' },
    { conversion_status: 'declined' },
    { quest_synthetic_reward: true },
    { reward_idempotency_key: `synthetic-17c-reward-${n}` },
    { quest_payout_key: `synthetic-17c-payout-${n}` },
    { offer_name: 'reward_conversion_quest' },
  ][n % 8];

/** What `settled` answers for a run that is still running after 20 s. */
const STILL_RUNNING = 'the run had not settled after 20 s';

export function describeCompensationOrderPortContract(
  name: string,
  harness: () => CompensationOrderContractHarness,
): void {
  describe(`CompensationOrderPort contract: ${name}`, () => {
    let h: CompensationOrderContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    /** Runs `fn` in a run of the harness's transaction port. */
    const inRun = <T>(fn: (tx: TransactionToken) => Promise<T>) =>
      h.transactions().run(fn);

    /** A refusal read outside a run and inside one: both answers, for the same expectation. */
    const bothWays = async <T>(
      read: (tx: TransactionToken | null) => Promise<T>,
    ): Promise<{ outside: T; inside: T }> => ({
      outside: await read(null),
      inside: await inRun((tx) => read(tx)),
    });

    /**
     * What a run settles to: its answer, its error, or `STILL_RUNNING` when
     * it has not settled after 20 s, so a run the driver keeps re-running
     * fails the case's assertion instead of the test's time limit.
     */
    const settled = async (run: Promise<unknown>): Promise<unknown> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stillRunning = new Promise<unknown>((resolve) => {
        timer = setTimeout(() => resolve(STILL_RUNNING), 20_000);
      });
      try {
        return await Promise.race([
          run.then(
            () => 'resolved',
            (error: unknown) => error,
          ),
          stillRunning,
        ]);
      } finally {
        clearTimeout(timer);
      }
    };

    /** A refusal read on the store that is down: what it rejects with outside a run and in one. */
    const brokenBothWays = async (
      read: (tx: TransactionToken | null) => Promise<unknown>,
    ) => ({
      outside: await settled(read(null)),
      inside: await settled(inRun((tx) => read(tx))),
    });

    describe('findShopOffer', () => {
      it("answers Involve's own offer for 'involve', not the same offer ID from another source or with no source", async () => {
        const otherSource = offer(1, { source: 'accesstrade' });
        const legacy = offer(2);
        delete legacy.source;
        const involve = offer(3);
        const otherShop = offer(4, { offer_id: OTHER_SHOP });
        await h.store('offers', otherSource, legacy, involve, otherShop);

        const row = await h.port().findShopOffer(SHOP, 'involve');

        expectPlainRow(row);
        expect(row).toStrictEqual(shopOf(involve));
      });

      it("answers the legacy offer that stores no source for 'unset', not Involve's or another source's", async () => {
        const involve = offer(1);
        const otherSource = offer(2, { source: 'optimise' });
        const legacy = offer(3);
        delete legacy.source;
        await h.store('offers', involve, otherSource, legacy);

        const row = await h.port().findShopOffer(SHOP, 'unset');

        expectPlainRow(row);
        expect(row).toStrictEqual(shopOf(legacy));
      });

      it("answers null for 'unset' when the only other row stores its source as null: a stored null is a source", async () => {
        if (h.supportsExplicitNullOfferSource === false) return;
        await h.store(
          'offers',
          offer(1),
          offer(2, { source: null }),
          offer(3, { source: 'accesstrade' }),
        );

        await expect(h.port().findShopOffer(SHOP, 'unset')).resolves.toBeNull();
      });

      it("answers null for 'involve' when only other sources hold the offer ID", async () => {
        const legacy = offer(2);
        delete legacy.source;
        await h.store('offers', offer(1, { source: 'accesstrade' }), legacy);

        await expect(
          h.port().findShopOffer(SHOP, 'involve'),
        ).resolves.toBeNull();
      });

      it('answers null for an offer ID no offer has, from either source', async () => {
        const legacy = offer(2);
        delete legacy.source;
        await h.store('offers', offer(1), legacy);

        await expect(
          h.port().findShopOffer(OTHER_SHOP, 'involve'),
        ).resolves.toBeNull();
        await expect(
          h.port().findShopOffer(OTHER_SHOP, 'unset'),
        ).resolves.toBeNull();
      });

      it('answers the merchant id and name as stored: a text stays text and a missing name stays absent, with no other field', async () => {
        const allowTextMerchant = h.supportsNonNumericMerchantId !== false;
        const stored = offer(1, {
          merchant_id: allowTextMerchant ? '7001' : 7001,
        });
        delete stored.offer_name;
        await h.store('offers', stored);

        const row = await h.port().findShopOffer(SHOP, 'involve');

        expect(row).toStrictEqual({
          _id: stored._id,
          merchant_id: allowTextMerchant ? '7001' : 7001,
        });
        expect(row?._id).toBeInstanceOf(Types.ObjectId);
      });

      it("rejects on a failing store with the store's own error instead of answering null", async () => {
        h.expectStoreError(
          await settled(h.brokenPort().findShopOffer(SHOP, 'involve')),
        );
      });
    });

    describe('findEarliestOrderCompensation', () => {
      const storedComp = (n: number, overrides: Row = {}): Row =>
        compensation(
          n,
          h.requiresAdjustmentColumns
            ? {
                amount: 100,
                admin_id: 'admin-1',
                admin_name: 'Admin',
                idempotency_effect_hash: `hash-${hexOf('6417c2', n)}`,
                ...overrides,
              }
            : overrides,
        );
      const asStoredComp = (doc: Row): Row => {
        if (!h.omitVersion) return doc;
        const { __v: _ignoredVersion, ...rest } = doc;
        return rest;
      };

      it("answers the member's earliest compensation for the order, every field as stored, when the later one is stored first", async () => {
        const later = storedComp(1, { createdAt: NOV_20, updatedAt: NOV_20 });
        const earlier = storedComp(2, {
          createdAt: NOV_10,
          updatedAt: NOV_10,
        });
        await h.store(
          'walletAdjustments',
          later,
          earlier,
          storedComp(3, {
            createdAt: OCT_01,
            compensation_order: linkFor(OTHER_ORDER),
          }),
          storedComp(4, { createdAt: OCT_01, user_id: OTHER_MEMBER }),
          storedComp(5, { createdAt: OCT_01, type: 'debit' }),
          storedComp(6, { createdAt: OCT_01, reward_kind: 'goodwill' }),
        );

        const { outside, inside } = await bothWays((tx) =>
          h.port().findEarliestOrderCompensation(tx, MEMBER, ORDER),
        );

        expectPlainRow(outside);
        expect(outside).toStrictEqual(asStoredComp(earlier));
        expect(inside).toStrictEqual(asStoredComp(earlier));
        expect(outside?.createdAt).toBeInstanceOf(Date);
      });

      it('answers a compensation stored without createdAt before every dated one, as MongoDB sorts a missing field first', async () => {
        const dated = storedComp(1, { createdAt: OCT_01 });
        const undated = storedComp(2);
        delete undated.createdAt;
        await h.store('walletAdjustments', dated, undated);

        const { outside, inside } = await bothWays((tx) =>
          h.port().findEarliestOrderCompensation(tx, MEMBER, ORDER),
        );

        expect(outside).toStrictEqual(asStoredComp(undated));
        expect(inside).toStrictEqual(asStoredComp(undated));
      });

      it('answers null when only another member, another order, a debit or another kind matches', async () => {
        await h.store(
          'walletAdjustments',
          compensation(1, { user_id: OTHER_MEMBER }),
          compensation(2, { compensation_order: linkFor(OTHER_ORDER) }),
          compensation(3, { type: 'debit' }),
          compensation(4, { reward_kind: 'goodwill' }),
        );

        const { outside, inside } = await bothWays((tx) =>
          h.port().findEarliestOrderCompensation(tx, MEMBER, ORDER),
        );

        expect(outside).toBeNull();
        expect(inside).toBeNull();
      });

      it("rejects on a failing store, outside a run and in one, with the store's own error instead of answering null", async () => {
        const { outside, inside } = await brokenBothWays((tx) =>
          h.brokenPort().findEarliestOrderCompensation(tx, MEMBER, ORDER),
        );
        h.expectStoreError(outside);
        h.expectStoreError(inside);
      });
    });

    describe('findTrackedOrderRows', () => {
      it("answers the member's rows naming the order in any adv_sub field, whole or as the first, a middle or the last | part, letter case ignored, by user_id or by the tag, each with the projected fields only", async () => {
        // provider_conversion_id is a projected field: stored here, it must come back.
        const inSub1 = conversion(1, {
          ...TAGGED,
          provider_conversion_id: 'SYN-17C-PCV-0001',
        });
        const lowerInSub2 = conversion(2, {
          ...TAGGED,
          adv_sub1: 'label only',
          adv_sub2: ORDER.toLowerCase(),
        });
        const partInSub3 = conversion(3, {
          ...TAGGED,
          adv_sub1: undefined,
          adv_sub3: `checkout-1|${ORDER}`,
        });
        delete partInSub3.adv_sub1;
        const rejected = conversion(4, {
          ...TAGGED,
          adv_sub1: undefined,
          adv_sub5: ` ${ORDER} `,
          conversion_status: 'rejected',
        });
        delete rejected.adv_sub1;
        // Held by user_id alone: no aff_sub1, then another member's tag.
        const userIdOnly = conversion(5);
        const otherMembersTag = conversion(6, {
          aff_sub1: tagOf(OTHER_MEMBER),
        });
        // The order named in adv_sub4 and in no other field.
        const onlyInSub4 = conversion(7, {
          adv_sub1: undefined,
          adv_sub4: ORDER,
        });
        delete onlyInSub4.adv_sub1;
        // The order as the first | part (a Shopee checkout id typed as the
        // order) and as a middle part, each in one field and no other.
        const firstPartInSub1 = conversion(8, {
          adv_sub1: `${ORDER}|Synthetic label`,
        });
        const middlePartInSub2 = conversion(9, {
          adv_sub1: undefined,
          adv_sub2: `Synthetic label|${ORDER}|Synthetic label`,
        });
        delete middlePartInSub2.adv_sub1;
        // The member's tag on a row whose user_id names another member: the
        // scope is user_id OR tag, with no condition on the other field.
        const tagWithOtherMembersId = conversion(10, {
          ...TAGGED,
          user_id: OTHER_MEMBER,
        });
        await h.store(
          'conversions',
          inSub1,
          lowerInSub2,
          partInSub3,
          rejected,
          userIdOnly,
          otherMembersTag,
          onlyInSub4,
          firstPartInSub1,
          middlePartInSub2,
          tagWithOtherMembersId,
        );

        const { outside, inside } = await bothWays((tx) =>
          h.port().findTrackedOrderRows(tx, MEMBER, ORDER),
        );

        const expected = byId(
          [
            inSub1,
            lowerInSub2,
            partInSub3,
            rejected,
            userIdOnly,
            otherMembersTag,
            onlyInSub4,
            firstPartInSub1,
            middlePartInSub2,
            tagWithOtherMembersId,
          ].map(trackedOf),
        );
        expectPlainRow(outside);
        expect(byId(outside)).toStrictEqual(expected);
        expect(byId(inside)).toStrictEqual(expected);
        expect(expected[0]).toHaveProperty(
          'provider_conversion_id',
          'SYN-17C-PCV-0001',
        );
        expect(outside[0]).not.toHaveProperty('payout');
        expect(outside[0]).not.toHaveProperty('user_id');
      });

      it('answers a legacy row the member holds by the aff_sub1 tag alone, with no user_id', async () => {
        const legacy = conversion(1, { ...TAGGED, user_id: undefined });
        delete legacy.user_id;
        await h.store('conversions', legacy);

        const { outside, inside } = await bothWays((tx) =>
          h.port().findTrackedOrderRows(tx, MEMBER, ORDER),
        );

        expect(outside).toStrictEqual([trackedOf(legacy)]);
        expect(inside).toStrictEqual([trackedOf(legacy)]);
      });

      it("answers no row of another member, another order, a longer number (whole or before a | part), a tag that is not exactly the member's, or the number outside adv_sub", async () => {
        const otherMember = conversion(1, {
          user_id: OTHER_MEMBER,
          aff_sub1: tagOf(OTHER_MEMBER),
        });
        const capitalTag = conversion(2, {
          aff_sub1: tagOf(MEMBER).toUpperCase(),
        });
        delete capitalTag.user_id;
        const suffixedTag = conversion(3, {
          aff_sub1: `${tagOf(MEMBER)}-old`,
        });
        delete suffixedTag.user_id;
        await h.store(
          'conversions',
          otherMember,
          capitalTag,
          suffixedTag,
          conversion(4, { ...TAGGED, adv_sub1: OTHER_ORDER }),
          conversion(5, { ...TAGGED, adv_sub1: LONGER_ORDER }),
          // A part that only starts with the order: the | must follow it.
          conversion(7, { ...TAGGED, adv_sub1: `${ORDER}9|Synthetic label` }),
          conversion(6, {
            ...TAGGED,
            adv_sub1: 'label only',
            offer_name: ORDER,
          }),
        );

        const { outside, inside } = await bothWays((tx) =>
          h.port().findTrackedOrderRows(tx, MEMBER, ORDER),
        );

        expect(outside).toEqual([]);
        expect(inside).toEqual([]);
      });

      it('answers all 21 rows that name the order when the 20 stored first are each refused and the open one is last', async () => {
        const refused = Array.from({ length: 20 }, (_, i) =>
          conversion(10 + i, refusedFor(i)),
        );
        const open = conversion(30, { conversion_status: 'approved' });
        await h.store('conversions', ...refused, open);

        const { outside, inside } = await bothWays((tx) =>
          h.port().findTrackedOrderRows(tx, MEMBER, ORDER),
        );

        const expected = byId([...refused, open].map(trackedOf));
        expect(outside).toHaveLength(21);
        expect(byId(outside)).toStrictEqual(expected);
        expect(byId(inside)).toStrictEqual(expected);
      });

      it('matches a dot in the order number as a dot, not as any character', async () => {
        const dotted = conversion(1, { adv_sub1: DOTTED_ORDER });
        await h.store(
          'conversions',
          conversion(2, { adv_sub1: DOT_AS_ANY_ORDER }),
          dotted,
        );

        const { outside, inside } = await bothWays((tx) =>
          h.port().findTrackedOrderRows(tx, MEMBER, DOTTED_ORDER),
        );

        expect(outside).toStrictEqual([trackedOf(dotted)]);
        expect(inside).toStrictEqual([trackedOf(dotted)]);
      });

      it("rejects on a failing store, outside a run and in one, with the store's own error instead of answering an empty list", async () => {
        const { outside, inside } = await brokenBothWays((tx) =>
          h.brokenPort().findTrackedOrderRows(tx, MEMBER, ORDER),
        );
        h.expectStoreError(outside);
        h.expectStoreError(inside);
      });
    });

    describe('findOpenOrderClaim', () => {
      const asStoredClaim = (doc: Row): Row =>
        h.claimOfferIdIsString && 'offer_id' in doc
          ? { ...doc, offer_id: String(doc.offer_id) }
          : doc;

      it("answers the member's claim on the order by order_id, letter case and spaces ignored, every field as stored", async () => {
        const open = claim(1, { order_id: `  ${ORDER.toLowerCase()} ` });
        await h.store(
          'missionOrders',
          claim(2, { user_id: OTHER_MEMBER }),
          claim(3, { order_id: OTHER_ORDER }),
          open,
        );

        const { outside, inside } = await bothWays((tx) =>
          h.port().findOpenOrderClaim(tx, MEMBER, ORDER),
        );

        expectPlainRow(outside);
        expect(outside).toStrictEqual(asStoredClaim(open));
        expect(inside).toStrictEqual(asStoredClaim(open));
      });

      it('answers a legacy claim that names the order in orderId only', async () => {
        const legacy = claim(1, { orderId: ORDER });
        delete legacy.order_id;
        await h.store('missionOrders', legacy);

        const { outside, inside } = await bothWays((tx) =>
          h.port().findOpenOrderClaim(tx, MEMBER, ORDER),
        );

        expect(outside).toStrictEqual(asStoredClaim(legacy));
        expect(inside).toStrictEqual(asStoredClaim(legacy));
      });

      it("answers a claim with no status and one stored as 'Rejected', and none stored as 'rejected'", async () => {
        const noStatus = claim(2);
        delete noStatus.status;
        await h.store(
          'missionOrders',
          claim(1, { status: 'rejected' }),
          noStatus,
        );
        const first = await bothWays((tx) =>
          h.port().findOpenOrderClaim(tx, MEMBER, ORDER),
        );
        expect(first.outside).toStrictEqual(asStoredClaim(noStatus));
        expect(first.inside).toStrictEqual(asStoredClaim(noStatus));

        await h.reset();
        const capital = claim(4, { status: 'Rejected' });
        await h.store(
          'missionOrders',
          claim(3, { status: 'rejected' }),
          capital,
        );
        const second = await bothWays((tx) =>
          h.port().findOpenOrderClaim(tx, MEMBER, ORDER),
        );
        expect(second.outside).toStrictEqual(asStoredClaim(capital));
        expect(second.inside).toStrictEqual(asStoredClaim(capital));
      });

      it('answers null when only a rejected claim, another member, another order or a longer number matches', async () => {
        await h.store(
          'missionOrders',
          claim(1, { status: 'rejected' }),
          claim(2, { user_id: OTHER_MEMBER }),
          claim(3, { order_id: OTHER_ORDER }),
          claim(4, { order_id: LONGER_ORDER }),
          claim(5, { order_id: `checkout-1|${ORDER}` }),
        );

        const { outside, inside } = await bothWays((tx) =>
          h.port().findOpenOrderClaim(tx, MEMBER, ORDER),
        );

        expect(outside).toBeNull();
        expect(inside).toBeNull();
      });

      it('matches a dot in the order number as a dot, on order_id and on the legacy orderId: a claim that differs only there is not answered', async () => {
        const read = () =>
          bothWays((tx) =>
            h.port().findOpenOrderClaim(tx, MEMBER, DOTTED_ORDER),
          );
        const decoy = claim(1, { order_id: DOT_AS_ANY_ORDER });
        const legacyDecoy = claim(2, { orderId: DOT_AS_ANY_ORDER });
        delete legacyDecoy.order_id;
        const dotted = claim(3, { order_id: DOTTED_ORDER });
        const legacyDotted = claim(4, { orderId: DOTTED_ORDER });
        delete legacyDotted.order_id;

        // Each decoy alone answers null.
        await h.store('missionOrders', decoy);
        await expect(read()).resolves.toEqual({ outside: null, inside: null });
        await h.reset();
        await h.store('missionOrders', legacyDecoy);
        await expect(read()).resolves.toEqual({ outside: null, inside: null });

        // Stored after its decoy, each dotted claim is the answer.
        await h.reset();
        await h.store('missionOrders', decoy, dotted);
        const current = await read();
        expect(current.outside).toStrictEqual(asStoredClaim(dotted));
        expect(current.inside).toStrictEqual(asStoredClaim(dotted));
        await h.reset();
        await h.store('missionOrders', legacyDecoy, legacyDotted);
        const legacy = await read();
        expect(legacy.outside).toStrictEqual(asStoredClaim(legacyDotted));
        expect(legacy.inside).toStrictEqual(asStoredClaim(legacyDotted));
      });

      it("rejects on a failing store, outside a run and in one, with the store's own error instead of answering null", async () => {
        const { outside, inside } = await brokenBothWays((tx) =>
          h.brokenPort().findOpenOrderClaim(tx, MEMBER, ORDER),
        );
        h.expectStoreError(outside);
        h.expectStoreError(inside);
      });
    });
  });
}
