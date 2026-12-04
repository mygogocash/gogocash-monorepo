import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import { MERCHANT_ORDER_ADV_SUB_FIELDS } from 'src/quest-task-engine/merchant-order-claim';

import {
  CLAIM_MEMBER_FIELDS,
  CLAIM_OFFER_FIELDS,
  type ClaimListQuery,
  type ClaimTapLookup,
  type MissingOrderClaimPort,
  type NewMissingOrderClaim,
} from './missing-order-claim.port';
import {
  MISSING_ORDER_TRACKED_LOOKUP_LIMIT,
  TRACKED_ORDER_PROJECTION,
} from './missing-order-tracked-order';
import { OfferService } from './offer.service';

/**
 * The contract every `MissingOrderClaimPort` adapter keeps (#6463 Part 12). The
 * MongoDB adapter runs it now; a later store runs the same suite.
 *
 * Each condition of a read is named by a row that matches every other
 * condition and differs in that one alone: another member's claim, a claim in
 * another status, a claim bought a day outside the range, a tap of another
 * member, a failed tap, a tap of another programme or partner, a tap after the
 * purchase day. Each branch of the order-id `$or` has a row that matches only
 * through it, and each status that `rejected` is compared with has its own
 * claim. A page is named by one more claim than it holds. The port promises no
 * order, so pages are read as sets. A store failure, and an id that is not an
 * id, are thrown errors, never an empty answer; the tap read is the one call
 * whose failure is an answer (`undefined`), and its test says so.
 */

type Row = Record<string, unknown>;

export interface MissingOrderClaimContractHarness {
  port(): MissingOrderClaimPort;
  /** Empties the claims, the offers, the members, the taps and the conversions. */
  reset(): Promise<void>;
  /**
   * Stores claim rows outside the port. `_id`, `user_id`, `offer_id` and
   * `tap_id` are 24-hex strings, stored as the store keeps ids; any other
   * text, such as `not-an-id`, is stored as it is. A row may leave `offer_id`
   * out, or give `null`.
   */
  insertClaims(rows: Row[]): Promise<void>;
  /** Every claim row as stored, read outside the port, by `_id`, ids as hex. */
  storedClaims(): Promise<Row[]>;
  /** Stores offer rows outside the port. `_id` and `brand_id` are hex. */
  insertOffers(rows: Row[]): Promise<void>;
  /**
   * Stores member rows outside the port. `_id` and `merged_into_user_id` are
   * hex.
   */
  insertUsers(rows: Row[]): Promise<void>;
  /** Stores tap rows outside the port. `_id` and `user_id` are hex. */
  insertTaps(rows: Row[]): Promise<void>;
  /**
   * Stores conversion rows outside the port (#6463 Part 18). `_id` and
   * `user_id` are hex.
   */
  insertConversions(rows: Row[]): Promise<void>;
  /** 24-hex id, zero-padded, so numeric order and byte order agree. */
  idAt(n: number): string;
  /** A port whose database fails every read and every write. */
  brokenPort(): MissingOrderClaimPort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
}

const NOT_AN_ID = 'not-an-object-id';

/**
 * What a call fails with, whether it throws at the call or rejects: a port
 * method may do either, and a contract does not tell them apart.
 */
async function failureOf(call: () => unknown): Promise<unknown> {
  try {
    await call();
    return undefined;
  } catch (error) {
    return error;
  }
}
const STAMP = new Date('2026-11-10T05:00:00.000Z');
const PURCHASE = new Date('2026-11-05T00:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

export function describeMissingOrderClaimPortContract(
  name: string,
  harness: () => MissingOrderClaimContractHarness,
): void {
  describe(`MissingOrderClaimPort contract: ${name}`, () => {
    let h: MissingOrderClaimContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const MEMBER = () => h.idAt(1);
    const OTHER = () => h.idAt(2);
    const offerId = (n: number) => h.idAt(10 + n);
    const claimId = (n: number) => h.idAt(100 + n);
    const ids = (rows: readonly Row[]) => rows.map((row) => row._id as string);
    const sorted = (list: readonly string[]) => [...list].sort();
    const q = (extra: Partial<ClaimListQuery> = {}): ClaimListQuery => ({
      search: '',
      ...extra,
    });

    /** A stored claim. `undefined` for `orderId` leaves `order_id` out. */
    const claim = (
      n: number,
      member: string,
      orderId: string | undefined,
      extra: Row = {},
    ): Row => ({
      _id: claimId(n),
      user_id: member,
      offer_id: offerId(1),
      ...(orderId === undefined ? {} : { order_id: orderId }),
      status: 'pending',
      currency: 'THB',
      remarks: 'A claim.',
      purchase_date: PURCHASE,
      createdAt: STAMP,
      updatedAt: STAMP,
      ...extra,
    });

    /** A stored offer: the claim fields, and fields a claim never copies. */
    const offer = (n: number, extra: Row = {}): Row => ({
      _id: offerId(n),
      source: 'involve',
      offer_id: 500 + n,
      offer_name: `Shop ${n}`,
      offer_name_display: `Shop ${n} shown`,
      tracking_link: 'https://track.example/secret',
      categories: 'Fashion',
      commissions: [{ rate: '9%' }],
      brand_id: h.idAt(900 + n),
      ...extra,
    });

    const member = (n: number, extra: Row = {}): Row => ({
      _id: h.idAt(n),
      name: `Member ${n}`,
      email: `member${n}@example.com`,
      username: `member-${n}`,
      mobile: '0812345678',
      ...extra,
    });

    describe('findClaimOffer', () => {
      it('answers the offer with the four claim fields and its id, and no other field', async () => {
        await h.insertOffers([offer(1)]);

        const row = await h.port().findClaimOffer(offerId(1));

        expectExactPortRow(row, ['_id', ...CLAIM_OFFER_FIELDS]);
        expect(row).toEqual({
          _id: offerId(1),
          source: 'involve',
          offer_id: 501,
          offer_name: 'Shop 1',
          offer_name_display: 'Shop 1 shown',
        });
      });

      it('names the offer: answers the offer asked for, not another stored beside it', async () => {
        await h.insertOffers([offer(1), offer(2)]);

        await expect(h.port().findClaimOffer(offerId(2))).resolves.toEqual(
          expect.objectContaining({ _id: offerId(2), offer_name: 'Shop 2' }),
        );
      });

      it('answers null for an offer that is not stored', async () => {
        await h.insertOffers([offer(1)]);

        await expect(h.port().findClaimOffer(offerId(2))).resolves.toBeNull();
      });

      it('leaves out a field the offer does not store', async () => {
        const sparse = offer(1);
        delete sparse.offer_name_display;
        await h.insertOffers([sparse]);

        const row = await h.port().findClaimOffer(offerId(1));

        expect(Object.keys(row ?? {}).sort()).toEqual(
          ['_id', 'offer_id', 'offer_name', 'source'].sort(),
        );
      });

      it('throws for an id that is not an id', async () => {
        const failure = await failureOf(() =>
          h.port().findClaimOffer(NOT_AN_ID),
        );

        expect(failure).toBeInstanceOf(Error);
      });

      it('throws when the store is down, and never answers null for it', async () => {
        const failure = await h
          .brokenPort()
          .findClaimOffer(offerId(1))
          .then(
            () => undefined,
            (error: unknown) => error,
          );

        expect(h.isStoreDownError(failure)).toBe(true);
      });
    });

    describe('findClaimMember', () => {
      it('answers the member with the member fields it stores and its id, and no other field', async () => {
        await h.insertUsers([
          member(1, {
            phone: '+66812345678',
            merged_into_user_id: h.idAt(3),
            id_firebase: 'firebase-uid-1',
            mycashback_linked_ids: ['MC-1'],
            createdAt: STAMP,
          }),
        ]);

        const row = await h.port().findClaimMember(MEMBER());

        expectExactPortRow(row, ['_id', ...CLAIM_MEMBER_FIELDS]);
        expect(row).toEqual({
          _id: MEMBER(),
          username: 'member-1',
          name: 'Member 1',
          email: 'member1@example.com',
          mobile: '0812345678',
          phone: '+66812345678',
          merged_into_user_id: h.idAt(3),
        });
      });

      it('names the member: answers the member asked for, not the ones directly below and above it, stored first', async () => {
        await h.insertUsers([member(4), member(6), member(5)]);

        await expect(h.port().findClaimMember(h.idAt(5))).resolves.toEqual(
          expect.objectContaining({ _id: h.idAt(5), name: 'Member 5' }),
        );
      });

      it('answers null for a member that is not stored, between two stored ids', async () => {
        await h.insertUsers([member(4), member(6)]);

        await expect(h.port().findClaimMember(h.idAt(5))).resolves.toBeNull();
      });

      it('leaves out a field the member does not store', async () => {
        await h.insertUsers([{ _id: MEMBER(), username: 'only-a-username' }]);

        await expect(h.port().findClaimMember(MEMBER())).resolves.toEqual({
          _id: MEMBER(),
          username: 'only-a-username',
        });
      });

      it.each(['username', 'name', 'email', 'mobile', 'phone'] as const)(
        'preserves an ObjectId stored in member contact field %s',
        async (field) => {
          const value = new Types.ObjectId(h.idAt(81));
          await h.insertUsers([member(1, { [field]: value })]);

          const row = await h.port().findClaimMember(MEMBER());

          expectPlainRow(row);
          expect(row?.[field]).toBeInstanceOf(Types.ObjectId);
          expect(row).toMatchObject({ _id: MEMBER(), [field]: value });
        },
      );

      it('throws for an id that is not an id', async () => {
        const failure = await failureOf(() =>
          h.port().findClaimMember(NOT_AN_ID),
        );

        expect(failure).toBeInstanceOf(Error);
      });

      it('throws when the store is down, and never answers null for it', async () => {
        const failure = await failureOf(() =>
          h.brokenPort().findClaimMember(MEMBER()),
        );

        expect(h.isStoreDownError(failure)).toBe(true);
      });
    });

    describe('hasOpenClaimForOrder', () => {
      it('is true for a member claim of the order number and false for a number with no claim', async () => {
        await h.insertClaims([claim(1, MEMBER(), 'ORD-1')]);

        const port = h.port();
        await expect(
          port.hasOpenClaimForOrder(MEMBER(), 'ORD-1'),
        ).resolves.toBe(true);
        await expect(
          port.hasOpenClaimForOrder(MEMBER(), 'ORD-2'),
        ).resolves.toBe(false);
      });

      it("names the member: another member's claim of the same order is not this member's open claim", async () => {
        await h.insertClaims([claim(1, OTHER(), 'ORD-1')]);

        await expect(
          h.port().hasOpenClaimForOrder(MEMBER(), 'ORD-1'),
        ).resolves.toBe(false);
        await expect(
          h.port().hasOpenClaimForOrder(OTHER(), 'ORD-1'),
        ).resolves.toBe(true);
      });

      it.each(['pending', 'under_review', 'approved', 'investigating'])(
        'counts a %s claim as open',
        async (status) => {
          await h.insertClaims([claim(1, MEMBER(), 'ORD-1', { status })]);

          await expect(
            h.port().hasOpenClaimForOrder(MEMBER(), 'ORD-1'),
          ).resolves.toBe(true);
        },
      );

      it('does not count a rejected claim as open', async () => {
        await h.insertClaims([
          claim(1, MEMBER(), 'ORD-1', { status: 'rejected' }),
        ]);

        await expect(
          h.port().hasOpenClaimForOrder(MEMBER(), 'ORD-1'),
        ).resolves.toBe(false);
      });

      it('finds a claim that stores the number only as order_id', async () => {
        await h.insertClaims([claim(1, MEMBER(), 'ORD-1')]);

        await expect(
          h.port().hasOpenClaimForOrder(MEMBER(), 'ORD-1'),
        ).resolves.toBe(true);
      });

      it('finds a claim that stores the number only under the legacy orderId', async () => {
        await h.insertClaims([
          claim(1, MEMBER(), undefined, { orderId: 'ORD-9' }),
        ]);

        await expect(
          h.port().hasOpenClaimForOrder(MEMBER(), 'ORD-9'),
        ).resolves.toBe(true);
        await expect(
          h.port().hasOpenClaimForOrder(MEMBER(), 'ORD-1'),
        ).resolves.toBe(false);
      });

      it('reads the number in any case, with spaces around the stored value ignored', async () => {
        await h.insertClaims([claim(1, MEMBER(), '  ord-1 ')]);

        await expect(
          h.port().hasOpenClaimForOrder(MEMBER(), 'ORD-1'),
        ).resolves.toBe(true);
      });

      it('reads the whole number: a longer number that starts with it, and one that ends with it, are other orders', async () => {
        await h.insertClaims([
          claim(1, MEMBER(), 'ORD-12'),
          claim(2, MEMBER(), 'XORD-2'),
        ]);

        const port = h.port();
        await expect(
          port.hasOpenClaimForOrder(MEMBER(), 'ORD-1'),
        ).resolves.toBe(false);
        await expect(
          port.hasOpenClaimForOrder(MEMBER(), 'ORD-2'),
        ).resolves.toBe(false);
        await expect(
          port.hasOpenClaimForOrder(MEMBER(), 'ORD-12'),
        ).resolves.toBe(true);
        await expect(
          port.hasOpenClaimForOrder(MEMBER(), 'XORD-2'),
        ).resolves.toBe(true);
      });

      it('reads every character of the number as text', async () => {
        await h.insertClaims([
          claim(1, MEMBER(), 'AB1'),
          claim(2, MEMBER(), 'A+(1)'),
        ]);

        const port = h.port();
        await expect(port.hasOpenClaimForOrder(MEMBER(), 'A.1')).resolves.toBe(
          false,
        );
        await expect(
          port.hasOpenClaimForOrder(MEMBER(), 'A+(1)'),
        ).resolves.toBe(true);
        await expect(port.hasOpenClaimForOrder(MEMBER(), 'A+(')).resolves.toBe(
          false,
        );
      });

      it('throws for an id that is not an id', async () => {
        const failure = await failureOf(() =>
          h.port().hasOpenClaimForOrder(NOT_AN_ID, 'ORD-1'),
        );

        expect(failure).toBeInstanceOf(Error);
      });

      it('throws when the store is down, and never answers false for it', async () => {
        const failure = await h
          .brokenPort()
          .hasOpenClaimForOrder(MEMBER(), 'ORD-1')
          .then(
            () => undefined,
            (error: unknown) => error,
          );

        expect(h.isStoreDownError(failure)).toBe(true);
      });
    });

    describe('findTrackedOrderCandidates', () => {
      const PROJECTED = TRACKED_ORDER_PROJECTION.split(' ');

      /** A conversion of `owner` that holds no order number unless given. */
      const conversion = (n: number, owner: string, extra: Row = {}): Row => ({
        _id: h.idAt(400 + n),
        user_id: owner,
        merchant_id: 601,
        offer_name: 'Recorded Shop',
        conversion_id: `conv-${n}`,
        conversion_status: 'pending',
        datetime_conversion: STAMP,
        ...extra,
      });
      const candidates = (owner: string, orderNumber: string) =>
        h.port().findTrackedOrderCandidates(owner, orderNumber);

      it.each(MERCHANT_ORDER_ADV_SUB_FIELDS.map((field) => [field]))(
        'finds a conversion that holds the number in %s alone, and not one whose same field holds another number',
        async (field) => {
          await h.insertConversions([
            conversion(2, MEMBER(), { [field]: 'ORD-2002' }),
            conversion(1, MEMBER(), { [field]: 'ORD-1001' }),
          ]);

          expect(ids(await candidates(MEMBER(), 'ORD-1001'))).toEqual([
            h.idAt(401),
          ]);
        },
      );

      it("names the member: another member's conversion of the same order is not read", async () => {
        await h.insertConversions([
          conversion(1, OTHER(), { adv_sub2: 'ORD-1001' }),
        ]);

        await expect(candidates(MEMBER(), 'ORD-1001')).resolves.toEqual([]);
        expect(ids(await candidates(OTHER(), 'ORD-1001'))).toEqual([
          h.idAt(401),
        ]);
      });

      it('reads the number as the whole value or one whole |-separated part, in any case, with spaces around it ignored', async () => {
        await h.insertConversions([
          conversion(1, MEMBER(), { adv_sub2: 'ord-1001' }),
          conversion(2, MEMBER(), { adv_sub2: '  ORD-1001  ' }),
          conversion(3, MEMBER(), { adv_sub1: 'CHK-9|ORD-1001' }),
          conversion(4, MEMBER(), { adv_sub1: 'ORD-1001|LINE-2' }),
          conversion(5, MEMBER(), { adv_sub1: 'A | ORD-1001 | B' }),
          // Other orders: the number is only the start, the end or the inside
          // of a longer value.
          conversion(6, MEMBER(), { adv_sub2: 'ORD-10012' }),
          conversion(7, MEMBER(), { adv_sub2: 'XORD-1001' }),
          conversion(8, MEMBER(), { adv_sub2: 'CHK-ORD-1001' }),
          conversion(9, MEMBER(), { adv_sub2: 'ORD-1001 2' }),
        ]);

        expect(sorted(ids(await candidates(MEMBER(), 'ORD-1001')))).toEqual(
          [1, 2, 3, 4, 5].map((n) => h.idAt(400 + n)),
        );
      });

      it('reads every character of the number as text: a dot stands for itself, not for any character', async () => {
        await h.insertConversions([
          conversion(1, MEMBER(), { adv_sub2: 'ORD.1001' }),
          conversion(2, MEMBER(), { adv_sub2: 'ORDX1001' }),
        ]);

        expect(ids(await candidates(MEMBER(), 'ORD.1001'))).toEqual([
          h.idAt(401),
        ]);
      });

      it(`answers at most ${MISSING_ORDER_TRACKED_LOOKUP_LIMIT} conversions when one more holds the number`, async () => {
        const stored = Array.from(
          { length: MISSING_ORDER_TRACKED_LOOKUP_LIMIT + 1 },
          (_, index) =>
            conversion(index + 1, MEMBER(), { adv_sub2: 'ORD-1001' }),
        );
        await h.insertConversions(stored);

        const rows = await candidates(MEMBER(), 'ORD-1001');

        expect(rows).toHaveLength(MISSING_ORDER_TRACKED_LOOKUP_LIMIT);
        expect(
          ids(rows).every((id) => stored.some((row) => row._id === id)),
        ).toBe(true);
      });

      it('answers each conversion with its id and the fields the guard reads, as stored, and no other field', async () => {
        await h.insertConversions([
          conversion(1, MEMBER(), {
            adv_sub1: 'CHK-9|ORD-1001',
            adv_sub2: 'ORD-1001',
            adv_sub3: 'SKU-1',
            adv_sub4: 'x',
            adv_sub5: 'y',
            provider_conversion_id: 'prov-1',
            quest_synthetic_reward: false,
            reward_idempotency_key: 'reward-1',
            quest_payout_key: 'payout-1',
            // Fields the guard never reads.
            commission: 12.5,
            tracking_link: 'https://track.example/secret',
            offer_id: 501,
          }),
        ]);

        const [row] = await candidates(MEMBER(), 'ORD-1001');

        expectExactPortRow(row, ['_id', ...PROJECTED]);
        expect(row).toEqual({
          _id: h.idAt(401),
          merchant_id: 601,
          offer_name: 'Recorded Shop',
          adv_sub1: 'CHK-9|ORD-1001',
          adv_sub2: 'ORD-1001',
          adv_sub3: 'SKU-1',
          adv_sub4: 'x',
          adv_sub5: 'y',
          conversion_id: 'conv-1',
          provider_conversion_id: 'prov-1',
          quest_synthetic_reward: false,
          reward_idempotency_key: 'reward-1',
          quest_payout_key: 'payout-1',
          conversion_status: 'pending',
          datetime_conversion: STAMP,
        });
      });

      it('answers an empty list when no conversion holds the number', async () => {
        await h.insertConversions([
          conversion(1, MEMBER(), { adv_sub2: 'ORD-2002' }),
        ]);

        await expect(candidates(MEMBER(), 'ORD-1001')).resolves.toEqual([]);
      });

      it.each([
        ...MERCHANT_ORDER_ADV_SUB_FIELDS,
        'offer_name',
        'reward_idempotency_key',
        'quest_payout_key',
      ])(
        'preserves an ObjectId stored in conversion field %s',
        async (field) => {
          const value = new Types.ObjectId(h.idAt(82));
          const matchingField = field === 'adv_sub2' ? 'adv_sub1' : 'adv_sub2';
          await h.insertConversions([
            conversion(1, MEMBER(), {
              [field]: value,
              [matchingField]: 'ORD-1001',
            }),
          ]);

          const rows = await candidates(MEMBER(), 'ORD-1001');

          expectPlainRow(rows);
          expect(rows).toHaveLength(1);
          expect(rows[0][field]).toBeInstanceOf(Types.ObjectId);
          expect(rows[0]).toMatchObject({ _id: h.idAt(401), [field]: value });
        },
      );

      it('throws for an id that is not an id', async () => {
        const failure = await failureOf(() =>
          h.port().findTrackedOrderCandidates(NOT_AN_ID, 'ORD-1001'),
        );

        expect(failure).toBeInstanceOf(Error);
      });

      it('throws when the store is down, and never answers an empty list for it', async () => {
        const failure = await failureOf(() =>
          h.brokenPort().findTrackedOrderCandidates(MEMBER(), 'ORD-1001'),
        );

        expect(h.isStoreDownError(failure)).toBe(true);
      });
    });

    describe('OfferService.saveMissingOrder with stored claim rows', () => {
      beforeEach(async () => {
        await h.insertOffers([offer(1)]);
      });

      const saveClaim = async (orderId: string, memberFields: Row = {}) => {
        await h.insertUsers([{ _id: MEMBER(), ...memberFields }]);
        const service = Object.create(OfferService.prototype) as OfferService;
        Object.assign(service, {
          missingOrders: h.port(),
          logger: { log: jest.fn() },
        });
        return service.saveMissingOrder(
          MEMBER(),
          {
            offer_id: offerId(1),
            orderId,
            purchaseDate: new Date(Date.now() - 2 * DAY)
              .toISOString()
              .slice(0, 10),
            note: '',
            amount: '1200',
          },
          [],
        );
      };

      const insertConversion = (fields: Row) =>
        h.insertConversions([
          { _id: h.idAt(401), user_id: MEMBER(), merchant_id: 601, ...fields },
        ]);

      const expectTrackedRefusal = async (orderId: string) => {
        const failure = await failureOf(() => saveClaim(orderId));

        expect(failure).toBeInstanceOf(ConflictException);
        expect((failure as ConflictException).getResponse()).toMatchObject({
          code: 'MISSING_ORDER_ALREADY_TRACKED',
        });
        expect(await h.storedClaims()).toEqual([]);
      };

      it('files a claim if the selected conversion has an ObjectId instead of an order number', async () => {
        const orderId = h.idAt(82);
        await insertConversion({
          adv_sub1: orderId,
          adv_sub2: new Types.ObjectId(orderId),
        });

        await expect(saveClaim(orderId)).resolves.toMatchObject({ orderId });

        expect(await h.storedClaims()).toMatchObject([{ order_id: orderId }]);
      });

      it.each(['quest_payout_key', 'reward_idempotency_key'])(
        'refuses a tracked order even if %s stores an ObjectId',
        async (field) => {
          await insertConversion({
            adv_sub2: 'ORD-1001',
            [field]: new Types.ObjectId(h.idAt(82)),
          });

          await expectTrackedRefusal('ORD-1001');
        },
      );

      it('refuses a tracked ASCII order when the member types full-width letters', async () => {
        await insertConversion({ adv_sub2: 'ORD-1001' });

        await expectTrackedRefusal('\uFF2F\uFF32\uFF24-1001');
      });

      it('stores null for legacy contact fields holding ObjectIds', async () => {
        const value = new Types.ObjectId(h.idAt(81));

        await saveClaim('ORD-1001', { name: value, phone: value });

        expect(await h.storedClaims()).toMatchObject([
          { customer_snapshot: { name: null, email: null, phone: null } },
        ]);
      });
    });

    describe('createMissingOrderClaim', () => {
      const tapFields = {
        tap_id: undefined as string | undefined,
        tap_occurred_at: new Date('2026-11-04T08:00:00.000Z'),
        tap_partner: 'involve',
        tap_flow: 'shop_now',
        tap_client_platform: 'android',
        tap_client_version: '1.2.3',
      };
      const newClaim = (
        n: number,
        extra: Partial<NewMissingOrderClaim> = {},
      ): NewMissingOrderClaim => ({
        user_id: MEMBER(),
        offer_id: offerId(1),
        customer_snapshot: {
          name: 'Member One',
          email: 'one@example.com',
          phone: null,
        },
        offer_snapshot: {
          source: 'involve',
          provider_offer_id: 501,
          name: 'Shop 1',
        },
        evidence_refs: [],
        order_id: `ORD-${n}`,
        purchase_date: PURCHASE,
        remarks: 'A claim.',
        order_amount: 1250.5,
        currency: 'THB',
        status: 'pending',
        notes: [],
        schema_version: 2,
        dedupe_key: `key-${n}`,
        ...extra,
      });
      const withoutVersion = (row: Row): Row => {
        const out = { ...row };
        delete out.__v;
        return out;
      };

      it('stores one claim and answers the row it stored: every field given, ids as hex, an id of its own and two equal stamps', async () => {
        const stored = await h.port().createMissingOrderClaim(newClaim(1));

        expectPlainRow(stored);
        expect(stored._id).toMatch(/^[a-f0-9]{24}$/);
        expect(stored).toEqual(
          expect.objectContaining({
            user_id: MEMBER(),
            offer_id: offerId(1),
            customer_snapshot: {
              name: 'Member One',
              email: 'one@example.com',
              phone: null,
            },
            offer_snapshot: {
              source: 'involve',
              provider_offer_id: 501,
              name: 'Shop 1',
            },
            evidence_refs: [],
            order_id: 'ORD-1',
            purchase_date: PURCHASE,
            remarks: 'A claim.',
            order_amount: 1250.5,
            currency: 'THB',
            status: 'pending',
            notes: [],
            schema_version: 2,
            dedupe_key: 'key-1',
          }),
        );
        expect(stored.createdAt).toBeInstanceOf(Date);
        expect(stored.createdAt).toEqual(stored.updatedAt);
        const rows = await h.storedClaims();
        expect(rows.map(withoutVersion)).toEqual([withoutVersion(stored)]);
      });

      it('stores the evidence references as given, in order', async () => {
        const refs = [
          'https://cdn.example/b.webp',
          'https://cdn.example/a.webp',
        ];

        const stored = await h
          .port()
          .createMissingOrderClaim(newClaim(1, { evidence_refs: refs }));

        expect(stored.evidence_refs).toEqual(refs);
      });

      it('stores the tap fields when given, the tap id as an id, and leaves them out when not given', async () => {
        const withTap = await h
          .port()
          .createMissingOrderClaim(
            newClaim(1, { ...tapFields, tap_id: h.idAt(300) }),
          );
        const withoutTap = await h.port().createMissingOrderClaim(newClaim(2));

        expect(withTap).toEqual(
          expect.objectContaining({
            tap_id: h.idAt(300),
            tap_occurred_at: tapFields.tap_occurred_at,
            tap_partner: 'involve',
            tap_flow: 'shop_now',
            tap_client_platform: 'android',
            tap_client_version: '1.2.3',
          }),
        );
        expect(
          Object.keys(withoutTap).filter((key) => key.startsWith('tap_')),
        ).toEqual([]);
      });

      it('leaves every claim that was already stored as it was', async () => {
        const before = [
          claim(1, OTHER(), 'ORD-1', { dedupe_key: 'other-1' }),
          claim(2, MEMBER(), 'ORD-2', { dedupe_key: 'member-2' }),
        ];
        await h.insertClaims(before);
        const stored = (await h.storedClaims()).map(withoutVersion);

        await h.port().createMissingOrderClaim(newClaim(1));

        const after = (await h.storedClaims()).map(withoutVersion);
        expect(after.filter((row) => row.dedupe_key !== 'key-1')).toEqual(
          stored,
        );
        expect(after).toHaveLength(3);
      });

      it('stores two claims of one member for one order when their dedupe keys differ', async () => {
        await h
          .port()
          .createMissingOrderClaim(newClaim(1, { dedupe_key: 'a' }));
        await h
          .port()
          .createMissingOrderClaim(newClaim(1, { dedupe_key: 'b' }));

        expect(await h.storedClaims()).toHaveLength(2);
      });

      it("refuses a second claim with the same dedupe key: it rejects with the store's own error, stores nothing and leaves the first as it was", async () => {
        const first = await h.port().createMissingOrderClaim(newClaim(1));
        const before = (await h.storedClaims()).map(withoutVersion);

        const failure = await h
          .port()
          .createMissingOrderClaim(
            newClaim(2, { dedupe_key: 'key-1', order_id: 'ORD-OTHER' }),
          )
          .then(
            () => undefined,
            (error: unknown) => error,
          );

        expect(failure).toBeInstanceOf(Error);
        expect(h.isStoreDownError(failure)).toBe(false);
        expect((await h.storedClaims()).map(withoutVersion)).toEqual(before);
        expect(before.map((row) => row._id)).toEqual([first._id]);
      });

      it('throws for an id that is not an id and stores nothing', async () => {
        await expect(
          h.port().createMissingOrderClaim(newClaim(1, { user_id: NOT_AN_ID })),
        ).rejects.toThrow();
        await expect(
          h
            .port()
            .createMissingOrderClaim(newClaim(2, { offer_id: NOT_AN_ID })),
        ).rejects.toThrow();

        expect(await h.storedClaims()).toEqual([]);
      });

      it("rejects with the store's own failure when the store is down, which is not the duplicate refusal", async () => {
        const failure = await h
          .brokenPort()
          .createMissingOrderClaim(newClaim(1))
          .then(
            () => undefined,
            (error: unknown) => error,
          );

        expect(h.isStoreDownError(failure)).toBe(true);
      });
    });

    describe('findClaimTapSnapshot', () => {
      const tap = (n: number, extra: Row = {}): Row => ({
        _id: h.idAt(200 + n),
        user_id: MEMBER(),
        offer_id: 501,
        partner: 'involve',
        result: 'success',
        flow: 'shop_now',
        client_platform: 'android',
        client_version: '1.2.3',
        occurred_at: new Date('2026-11-04T08:00:00.000Z'),
        ...extra,
      });
      const lookup = (extra: Partial<ClaimTapLookup> = {}): ClaimTapLookup => ({
        userId: MEMBER(),
        partner: 'involve',
        providerOfferId: 501,
        purchaseDate: PURCHASE,
        ...extra,
      });
      /** The qualifying tap every decoy test keeps, older than the decoy. */
      const older = () =>
        tap(1, { occurred_at: new Date('2026-11-03T08:00:00.000Z') });
      const OLDER_SNAPSHOT = () => ({
        tap_id: h.idAt(201),
        tap_occurred_at: new Date('2026-11-03T08:00:00.000Z'),
        tap_partner: 'involve',
        tap_flow: 'shop_now',
        tap_client_platform: 'android',
        tap_client_version: '1.2.3',
      });

      it('answers the newest qualifying tap as a snapshot of exactly its ids, time, partner, flow and build', async () => {
        await h.insertTaps([older(), tap(2)]);

        const snapshot = await h.port().findClaimTapSnapshot(lookup());

        expectExactPortRow(snapshot, [
          'tap_id',
          'tap_occurred_at',
          'tap_partner',
          'tap_flow',
          'tap_client_platform',
          'tap_client_version',
        ]);
        expect(snapshot).toEqual({
          tap_id: h.idAt(202),
          tap_occurred_at: new Date('2026-11-04T08:00:00.000Z'),
          tap_partner: 'involve',
          tap_flow: 'shop_now',
          tap_client_platform: 'android',
          tap_client_version: '1.2.3',
        });
      });

      it.each([
        ['another member', { user_id: '__OTHER__' }],
        ['a failed tap', { result: 'failed' }],
        ['another programme', { offer_id: 502 }],
        ['another partner', { partner: 'accesstrade' }],
        [
          'a tap after the purchase day',
          { occurred_at: new Date('2026-11-07T08:00:00.000Z') },
        ],
      ] as Array<[string, Row]>)(
        'names the tap: a newer tap of %s is not copied',
        async (_name, decoy) => {
          const row = { ...decoy };
          if (row.user_id === '__OTHER__') row.user_id = OTHER();
          await h.insertTaps([
            older(),
            tap(2, {
              occurred_at: new Date('2026-11-05T09:00:00.000Z'),
              ...row,
            }),
          ]);

          await expect(
            h.port().findClaimTapSnapshot(lookup()),
          ).resolves.toEqual(OLDER_SNAPSHOT());
        },
      );

      it('takes a tap just before the end of the purchase day and not one at its end', async () => {
        const end = PURCHASE.getTime() + DAY;
        await h.insertTaps([
          older(),
          tap(2, { occurred_at: new Date(end - 1) }),
          tap(3, { occurred_at: new Date(end) }),
        ]);

        const snapshot = await h.port().findClaimTapSnapshot(lookup());

        expect(snapshot?.tap_id).toBe(h.idAt(202));
      });

      it('ends the purchase day a whole day after the date it is given, time of day included', async () => {
        await h.insertTaps([
          older(),
          tap(2, { occurred_at: new Date('2026-11-06T09:00:00.000Z') }),
        ]);

        const snapshot = await h
          .port()
          .findClaimTapSnapshot(
            lookup({ purchaseDate: new Date('2026-11-05T10:00:00.000Z') }),
          );

        expect(snapshot?.tap_id).toBe(h.idAt(202));
      });

      it('answers undefined when no tap qualifies', async () => {
        await h.insertTaps([
          tap(1, { user_id: OTHER() }),
          tap(2, { result: 'failed' }),
        ]);

        await expect(
          h.port().findClaimTapSnapshot(lookup()),
        ).resolves.toBeUndefined();
      });

      it.each([
        ['no flow', undefined],
        ['a blank flow', '   '],
      ])(
        'answers undefined when the newest qualifying tap has %s, though an older tap is complete',
        async (_name, flow) => {
          const incomplete = tap(2, {
            occurred_at: new Date('2026-11-04T09:00:00.000Z'),
            flow,
          });
          if (flow === undefined) delete incomplete.flow;
          await h.insertTaps([older(), incomplete]);

          await expect(
            h.port().findClaimTapSnapshot(lookup()),
          ).resolves.toBeUndefined();
        },
      );

      it('keeps the build only when the platform is a known one and the version is dotted numbers', async () => {
        await h.insertTaps([
          tap(1, { client_platform: 'desktop' }),
          tap(2, {
            occurred_at: new Date('2026-11-04T09:00:00.000Z'),
            offer_id: 502,
            client_version: '1.x',
          }),
        ]);

        const badPlatform = await h.port().findClaimTapSnapshot(lookup());
        const badVersion = await h
          .port()
          .findClaimTapSnapshot(lookup({ providerOfferId: 502 }));

        const withoutBuild = [
          'tap_id',
          'tap_occurred_at',
          'tap_partner',
          'tap_flow',
        ];
        expectExactPortRow(badPlatform, withoutBuild);
        expect(badPlatform?.tap_id).toBe(h.idAt(201));
        expectExactPortRow(badVersion, withoutBuild);
        expect(badVersion?.tap_id).toBe(h.idAt(202));
      });

      // The answer half only. That nothing is read is pinned by the fake and
      // MongoDB specs, which see the store calls (#6398 Part 9a).
      it('answers undefined for a provider id that is not a number', async () => {
        await h.insertTaps([tap(1)]);

        await expect(
          h
            .port()
            .findClaimTapSnapshot(lookup({ providerOfferId: Number.NaN })),
        ).resolves.toBeUndefined();
      });

      // MongoDB casts an infinity and matches a stored one, so a guard that
      // lets it through answers with the stored tap's snapshot.
      it.each([
        ['positive infinity', Number.POSITIVE_INFINITY],
        ['negative infinity', Number.NEGATIVE_INFINITY],
      ])(
        'answers undefined for a provider id of %s, though a tap of that programme is stored',
        async (_name, providerOfferId) => {
          await h.insertTaps([tap(1, { offer_id: providerOfferId })]);

          await expect(
            h.port().findClaimTapSnapshot(lookup({ providerOfferId })),
          ).resolves.toBeUndefined();
        },
      );

      it('answers undefined when the tap log is down: the claim is saved without a tap, never refused', async () => {
        await expect(
          h.brokenPort().findClaimTapSnapshot(lookup()),
        ).resolves.toBeUndefined();
      });

      it('throws for a member id that is not an id', async () => {
        await expect(
          h.port().findClaimTapSnapshot(lookup({ userId: NOT_AN_ID })),
        ).rejects.toThrow();
      });
    });

    describe('listClaims and countClaims', () => {
      /** The member's claims, and the decoys each condition is named by. */
      const world = (): Row[] => [
        claim(1, MEMBER(), 'ORD-7101', {
          purchase_date: new Date('2026-11-01T00:00:00.000Z'),
        }),
        claim(2, MEMBER(), 'ORD-7102', {
          status: 'under_review',
          purchase_date: new Date('2026-11-05T00:00:00.000Z'),
        }),
        claim(3, MEMBER(), 'ORD-7103', {
          status: 'approved',
          purchase_date: new Date('2026-11-10T00:00:00.000Z'),
        }),
        claim(4, MEMBER(), 'ORD-7104', {
          status: 'rejected',
          purchase_date: new Date('2026-11-12T00:00:00.000Z'),
        }),
        // The legacy shape: the order id under `orderId`, no status, no
        // `purchase_date`.
        {
          _id: claimId(5),
          user_id: MEMBER(),
          offer_id: offerId(1),
          orderId: 'LEGACY-7105',
          note: 'A legacy note.',
          // Not a field of the claim schema, so a claim never shows it.
          created_at: new Date('2026-11-04T05:00:00.000Z'),
        },
        claim(6, OTHER(), 'ORD-7101-OTHER', {
          purchase_date: new Date('2026-11-05T00:00:00.000Z'),
        }),
        claim(7, MEMBER(), undefined),
        claim(8, MEMBER(), 'A(B)', {
          purchase_date: new Date('2026-11-03T00:00:00.000Z'),
        }),
        claim(9, MEMBER(), 'AXB', {
          purchase_date: new Date('2026-11-03T00:00:00.000Z'),
        }),
      ];

      const CASES: Array<[string, Partial<ClaimListQuery>, number[]]> = [
        ['an empty search', {}, [1, 2, 3, 4, 5, 8, 9]],
        [
          'a search that holds the text in any case',
          { search: 'ord-710' },
          [1, 2, 3, 4],
        ],
        [
          'a search that only the legacy orderId holds',
          { search: 'LEGACY' },
          [5],
        ],
        ['a search with a bracket, read as text', { search: 'A(B' }, [8]],
        ['a search whose dot is not a wildcard', { search: 'A.B' }, []],
        ["a search for another member's order", { search: 'OTHER' }, []],
        ['the pending status', { status: 'pending' }, [1, 8, 9]],
        ['the under_review status', { status: 'under_review' }, [2]],
        ['the approved status', { status: 'approved' }, [3]],
        ['the rejected status', { status: 'rejected' }, [4]],
        [
          'purchases from a date on, the date included',
          { purchasedFrom: new Date('2026-11-05T00:00:00.000Z') },
          [2, 3, 4],
        ],
        [
          'purchases up to a date, the date included',
          { purchasedTo: new Date('2026-11-05T00:00:00.000Z') },
          [1, 2, 8, 9],
        ],
        [
          'purchases between two dates, both included',
          {
            purchasedFrom: new Date('2026-11-05T00:00:00.000Z'),
            purchasedTo: new Date('2026-11-10T00:00:00.000Z'),
          },
          [2, 3],
        ],
        [
          'a purchase date range of one day',
          {
            purchasedFrom: new Date('2026-11-05T00:00:00.000Z'),
            purchasedTo: new Date('2026-11-05T00:00:00.000Z'),
          },
          [2],
        ],
        [
          'a status, a range and a search together',
          {
            search: 'ORD',
            status: 'pending',
            purchasedTo: new Date('2026-11-02T00:00:00.000Z'),
          },
          [1],
        ],
      ];

      beforeEach(async () => {
        await h.insertClaims(world());
        await h.insertOffers([offer(1)]);
        await h.insertUsers([member(1), member(2)]);
      });

      it.each(CASES)(
        "lists only this member's claims for %s, and counts the same claims",
        async (_name, query, wanted) => {
          const rows = await h
            .port()
            .listClaims(MEMBER(), q(query), { skip: 0, limit: 100 });

          expect(sorted(ids(rows))).toEqual(
            sorted(wanted.map((n) => claimId(n))),
          );
          await expect(h.port().countClaims(MEMBER(), q(query))).resolves.toBe(
            wanted.length,
          );
        },
      );

      it("lists another member's claims for that member, and counts them", async () => {
        const rows = await h
          .port()
          .listClaims(OTHER(), q(), { skip: 0, limit: 100 });

        expect(ids(rows)).toEqual([claimId(6)]);
        await expect(h.port().countClaims(OTHER(), q())).resolves.toBe(1);
      });

      it('lists no claim that stores no order id at all, whatever the search', async () => {
        const rows = await h
          .port()
          .listClaims(MEMBER(), q(), { skip: 0, limit: 100 });

        expect(ids(rows)).not.toContain(claimId(7));
      });

      it('pages by skip and limit: five claims in pages of two, one more than a page holds', async () => {
        const port = h.port();
        const query = q({ search: 'ORD-71' });
        await h.insertClaims([claim(11, MEMBER(), 'ORD-7111')]);

        const pages = [
          await port.listClaims(MEMBER(), query, { skip: 0, limit: 2 }),
          await port.listClaims(MEMBER(), query, { skip: 2, limit: 2 }),
          await port.listClaims(MEMBER(), query, { skip: 4, limit: 2 }),
        ];

        expect(pages.map((page) => page.length)).toEqual([2, 2, 1]);
        expect(sorted(pages.flatMap(ids))).toEqual(
          sorted([1, 2, 3, 4, 11].map((n) => claimId(n))),
        );
        await expect(port.countClaims(MEMBER(), query)).resolves.toBe(5);
        await expect(
          port.listClaims(MEMBER(), query, { skip: 9, limit: 2 }),
        ).resolves.toEqual([]);
      });

      it("shows each claim as a plain row with ids as hex, and the claim's own fields as stored", async () => {
        const rows = await h
          .port()
          .listClaims(MEMBER(), q({ search: 'ORD-7102' }), {
            skip: 0,
            limit: 100,
          });

        expectPlainRow(rows);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toEqual(
          expect.objectContaining({
            _id: claimId(2),
            order_id: 'ORD-7102',
            status: 'under_review',
            currency: 'THB',
            remarks: 'A claim.',
            purchase_date: new Date('2026-11-05T00:00:00.000Z'),
            createdAt: STAMP,
          }),
        );
      });

      it('fills in the status, currency and remarks a legacy claim lacks, keeps its note beside them, and leaves out a stored field the claim schema does not declare', async () => {
        const rows = await h
          .port()
          .listClaims(MEMBER(), q({ search: 'LEGACY' }), {
            skip: 0,
            limit: 100,
          });

        expect(rows).toHaveLength(1);
        expect(rows[0]).toEqual(
          expect.objectContaining({
            orderId: 'LEGACY-7105',
            status: 'pending',
            currency: 'THB',
            remarks: '',
            note: 'A legacy note.',
          }),
        );
        expect('created_at' in rows[0]).toBe(false);
      });

      it('shows the offer in offer_id with its id and name only, and the member in user_id with id, name and e-mail only', async () => {
        const [row] = await h
          .port()
          .listClaims(MEMBER(), q({ search: 'ORD-7102' }), {
            skip: 0,
            limit: 100,
          });

        expectExactPortRow(row.offer_id, ['_id', 'offer_name']);
        expect(row.offer_id).toEqual({ _id: offerId(1), offer_name: 'Shop 1' });
        expectExactPortRow(row.user_id, ['_id', 'name', 'email']);
        expect(row.user_id).toEqual({
          _id: MEMBER(),
          name: 'Member 1',
          email: 'member1@example.com',
        });
      });

      it('shows the offer each claim names: two claims, two offers', async () => {
        await h.insertOffers([offer(2)]);
        await h.insertClaims([
          claim(12, MEMBER(), 'TWO-1', { offer_id: offerId(2) }),
        ]);

        const [row] = await h
          .port()
          .listClaims(MEMBER(), q({ search: 'TWO-1' }), { skip: 0, limit: 10 });

        expect(row.offer_id).toEqual({ _id: offerId(2), offer_name: 'Shop 2' });
      });

      it('shows null for an offer that is not stored, null for a stored null, and no offer_id for a claim that stores none', async () => {
        const absent = claim(13, MEMBER(), 'GHOST-3');
        delete absent.offer_id;
        await h.insertClaims([
          claim(11, MEMBER(), 'GHOST-1', { offer_id: offerId(9) }),
          claim(12, MEMBER(), 'GHOST-2', { offer_id: null }),
          absent,
        ]);

        const rows = await h
          .port()
          .listClaims(MEMBER(), q({ search: 'GHOST' }), { skip: 0, limit: 10 });
        const byOrder = Object.fromEntries(
          rows.map((row) => [row.order_id as string, row]),
        );

        expect(byOrder['GHOST-1'].offer_id).toBeNull();
        expect(byOrder['GHOST-2'].offer_id).toBeNull();
        expect('offer_id' in byOrder['GHOST-3']).toBe(false);
      });

      it('shows null for a member that is not stored', async () => {
        await h.insertClaims([claim(14, h.idAt(77), 'NO-USER-1')]);

        const [row] = await h
          .port()
          .listClaims(h.idAt(77), q(), { skip: 0, limit: 10 });

        expect(row.user_id).toBeNull();
      });

      it('fails the whole page for a claim that stores an offer id that is not an id', async () => {
        await h.insertClaims([
          claim(15, MEMBER(), 'BAD-OFFER', { offer_id: NOT_AN_ID }),
        ]);

        await expect(
          h.port().listClaims(MEMBER(), q(), { skip: 0, limit: 100 }),
        ).rejects.toThrow();
        // The count does not read offers, so it still answers.
        await expect(h.port().countClaims(MEMBER(), q())).resolves.toBe(8);
      });

      it('throws for a member id that is not an id, on the list and on the count', async () => {
        await expect(
          h.port().listClaims(NOT_AN_ID, q(), { skip: 0, limit: 10 }),
        ).rejects.toThrow();
        await expect(h.port().countClaims(NOT_AN_ID, q())).rejects.toThrow();
      });

      it('throws when the store is down, on the list and on the count, and never answers an empty page or zero for it', async () => {
        const down = h.brokenPort();
        const listFailure = await down
          .listClaims(MEMBER(), q(), { skip: 0, limit: 10 })
          .then(
            () => undefined,
            (error: unknown) => error,
          );
        const countFailure = await down.countClaims(MEMBER(), q()).then(
          () => undefined,
          (error: unknown) => error,
        );

        expect(h.isStoreDownError(listFailure)).toBe(true);
        expect(h.isStoreDownError(countFailure)).toBe(true);
      });
    });
  });
}
