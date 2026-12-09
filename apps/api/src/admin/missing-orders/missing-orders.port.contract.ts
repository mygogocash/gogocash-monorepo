import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { MISSING_ORDER_PARTNER_ANSWER_DAYS } from 'src/offer/missing-order-claim-window';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  MissingOrderClaimCriteria,
  MissingOrdersPort,
  MissingOrderWindow,
} from './missing-orders.port';

/**
 * The contract every `MissingOrdersPort` adapter keeps (#6402 Parts 33 and
 * 34). The MongoDB adapter runs it on a real replica set and on in-memory
 * stand-ins for its models (CI); a later store runs the same suite.
 *
 * Every read and write meets decoys: for each condition of a method, a row
 * that differs from the wanted row in that condition alone, stored BEFORE the
 * wanted row, which the call must leave out or leave alone; for each value of
 * a list and each branch of an `$or`, a row that matches through it alone.
 * The three claim reads that share the list's criteria (`countClaims`,
 * `listClaimsPage`, `listNewestClaims`) each meet every decoy on their own,
 * so no one of them can drop a criterion another keeps. Each bound has a row
 * on it and a row just past it; each sort is pinned by rows stored in another
 * order; each projection by the exact keys of its rows. Each write runs in a
 * run that commits and in one that fails after it, which must leave the store
 * as it was. A store failure is a rejection from every method, never an empty
 * list, a null, a zero or `false`.
 *
 * Rows keep the store's own values: an id is the store's id (`idOf`).
 */
type Row = Record<string, unknown>;

export interface MissingOrdersContractHarness {
  port(): MissingOrdersPort;
  /** The transaction port of the same store. */
  transactions(): TransactionPort;
  /**
   * Empties the claims, members, programmes, conversions, fee rates, tracking
   * links, activation receipts and taps.
   */
  reset(): Promise<void>;
  /** Stores rows outside the port, as given, in the order given. */
  insert(rows: {
    claims?: Row[];
    members?: Row[];
    offers?: Row[];
    conversions?: Row[];
    feeRates?: Row[];
    deeplinks?: Row[];
    activations?: Row[];
    taps?: Row[];
  }): Promise<void>;
  /** The claims as stored, every field, read outside any run, by id. */
  storedClaims(): Promise<Row[]>;
  /** The store's own id for a 24-hex string. */
  idOf(hex: string): unknown;
  /** The 24 hex characters of a store id. */
  hexOf(id: unknown): string;
  /** A port whose database fails every read and every write. */
  brokenPort(): MissingOrdersPort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
  /**
   * True on PostgreSQL, where `0031_mission_orders.sql` omits Mongoose's `__v`
   * version key (nothing in the port types or callers reads it).
   */
  readonly omitVersion?: boolean;
  /**
   * True on PostgreSQL, where `0005_core_users.sql` enforces the partial unique
   * `phone_1` index (`users.phone` unique when non-null).
   */
  readonly uniqueMemberPhone?: boolean;
  /**
   * True on PostgreSQL, where `0006_core_conversions.sql` stores numeric
   * `conversion_id` (`bigint NOT NULL`), matching `ConversionSchema`.
   */
  readonly numericConversionIds?: boolean;
  /**
   * True on PostgreSQL, where `0033_offers.sql` stores `validation_terms` as
   * `exact_decimal`, matching `OfferSchema`.
   */
  readonly numericValidationTerms?: boolean;
  /**
   * True on PostgreSQL, where `0022_tracking_taps.sql` (`tracking_taps_result_known`)
   * restricts `result` to `'success'` | `'failure'`.
   */
  readonly closedTapResults?: boolean;
  /**
   * True on PostgreSQL, where `0006_core_conversions.sql` marks
   * `conversions.merchant_id` `NOT NULL`.
   */
  readonly requiredConversionMerchantId?: boolean;
  /**
   * Store representation for an ObjectId-typed owner on `activations`
   * (`0038_gogosense.sql`), defaults to `idOf(hex)`.
   */
  objectIdOwnerOf?(hex: string): unknown;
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

const FILED = new Date('2026-10-01T05:00:00.000Z');
const NOW = new Date('2026-11-15T05:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
/** The latest hand-off still in the no-answer frame at `NOW`. */
const UNANSWERED_BOUND = new Date(
  NOW.getTime() - MISSING_ORDER_PARTNER_ANSWER_DAYS * DAY_MS,
);
const ms = (date: Date, offset: number) => new Date(date.getTime() + offset);
const AFTER_THE_WORK = new Error('the run fails after its work is done');

/** A 24-hex id, zero-padded, so numeric order and byte order agree. */
const hexAt = (kind: number, n: number) =>
  `${kind.toString(16)}${n.toString(16).padStart(23, '0')}`;
const claimHex = (n: number) => hexAt(0xc, n);
const memberHex = (n: number) => hexAt(0xa, n);
const offerHex = (n: number) => hexAt(0xb, n);
const conversionHex = (n: number) => hexAt(0xd, n);
const feeHex = (n: number) => hexAt(0xe, n);
const linkHex = (n: number) => hexAt(0xf, n);
const activationHex = (n: number) => hexAt(9, n);
const tapHex = (n: number) => hexAt(8, n);

/** The window the tracer's reads are asked for: `from` is in it, `to` is not. */
const WINDOW_FROM = new Date('2026-09-01T00:00:00.000Z');
const WINDOW_TO = new Date('2026-10-01T00:00:00.000Z');
const WINDOW: MissingOrderWindow = { from: WINDOW_FROM, to: WINDOW_TO };
/** Five days into the window, and a day before it. */
const INSIDE = ms(WINDOW_FROM, 5 * DAY_MS);
const BEFORE = ms(WINDOW_FROM, -DAY_MS);

export function describeMissingOrdersPortContract(
  name: string,
  harness: () => MissingOrdersContractHarness,
): void {
  describe(`MissingOrdersPort contract: ${name}`, () => {
    let h: MissingOrdersContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    /** A stored claim of member 1 on programme 1. Two built from the same fields differ in their id alone. */
    const claim = (n: number, fields: Row = {}): Row => ({
      _id: h.idOf(claimHex(n)),
      user_id: h.idOf(memberHex(1)),
      offer_id: h.idOf(offerHex(1)),
      customer_snapshot: {
        name: 'Ann Member',
        email: 'ann@example.invalid',
        phone: '+66800000000',
      },
      offer_snapshot: {
        source: 'involve',
        provider_offer_id: 6101,
        name: 'Alpha Shop',
      },
      order_id: 'ORD-1001',
      status: 'pending',
      notes: [],
      createdAt: FILED,
      updatedAt: FILED,
      ...(h.omitVersion ? {} : { __v: 0 }),
      ...fields,
    });
    const member = (n: number, fields: Row = {}): Row => ({
      _id: h.idOf(memberHex(n)),
      email: `member.${n}@example.invalid`,
      username: `member_${n}`,
      phone: h.uniqueMemberPhone ? `+6680000000${n}` : '+66800000000',
      market: 'VN',
      ...fields,
    });
    const idsOf = (rows: readonly Row[]) => rows.map((row) => h.hexOf(row._id));
    const sortedIds = (rows: readonly Row[]) => idsOf(rows).sort();

    /** Every claim as stored, keyed by id, for a before-and-after compare. */
    const snapshot = async () => {
      const rows = await h.storedClaims();
      return Object.fromEntries(rows.map((row) => [h.hexOf(row._id), row]));
    };

    // ---- the claim reads that share the list's criteria ------------------

    /**
     * One case per criterion: the criteria, the rows that must match (each
     * through that criterion), and the decoys that differ from a match in
     * that criterion alone. The decoys are stored first.
     */
    type CriteriaCase = {
      name: string;
      criteria: () => MissingOrderClaimCriteria;
      decoys: () => Row[];
      matches: () => Row[];
    };
    const criteriaCases: CriteriaCase[] = [
      {
        name: 'member: another member is left out',
        criteria: () => ({ member: memberHex(1) }),
        decoys: () => [claim(1, { user_id: h.idOf(memberHex(2)) })],
        matches: () => [claim(2)],
      },
      {
        name: 'member ids: each member matches through its own id, another is left out',
        criteria: () => ({ memberIds: [memberHex(1), memberHex(3)] }),
        decoys: () => [claim(1, { user_id: h.idOf(memberHex(2)) })],
        matches: () => [claim(2), claim(3, { user_id: h.idOf(memberHex(3)) })],
      },
      {
        name: 'member ids: an empty list matches none',
        criteria: () => ({ memberIds: [] }),
        decoys: () => [claim(1)],
        matches: () => [],
      },
      {
        name: 'programme: another programme is left out',
        criteria: () => ({ offerId: offerHex(1) }),
        decoys: () => [claim(1, { offer_id: h.idOf(offerHex(2)) })],
        matches: () => [claim(2)],
      },
      {
        name: 'network: another network is left out',
        criteria: () => ({ partner: 'involve' }),
        decoys: () => [
          claim(1, {
            offer_snapshot: {
              source: 'optimise',
              provider_offer_id: 6101,
              name: 'Alpha Shop',
            },
          }),
        ],
        matches: () => [claim(2)],
      },
      {
        name: 'one status: another status is left out',
        criteria: () => ({ statuses: ['approved'] }),
        decoys: () => [claim(1, { status: 'pending' })],
        matches: () => [claim(2, { status: 'approved' })],
      },
      {
        name: 'statuses: each status matches through its own value, another is left out',
        criteria: () => ({ statuses: ['under_review', 'investigating'] }),
        decoys: () => [claim(1, { status: 'pending' })],
        matches: () => [
          claim(2, { status: 'under_review' }),
          claim(3, { status: 'investigating' }),
        ],
      },
      {
        name: 'no-answer frame: a hand-off on the bound is in, one a millisecond later is out',
        criteria: () => ({ unansweredAsOf: NOW }),
        decoys: () => [
          claim(1, { partner_submitted_at: ms(UNANSWERED_BOUND, 1) }),
        ],
        matches: () => [claim(2, { partner_submitted_at: UNANSWERED_BOUND })],
      },
      {
        name: 'no-answer frame: a claim with a partner record is out',
        criteria: () => ({ unansweredAsOf: NOW }),
        decoys: () => [
          claim(1, {
            partner_submitted_at: UNANSWERED_BOUND,
            partner_record_status: 'confirmed',
          }),
        ],
        matches: () => [
          claim(2, {
            partner_submitted_at: UNANSWERED_BOUND,
            partner_record_status: null,
          }),
        ],
      },
      {
        name: 'no-answer frame: a claim never sent is out',
        criteria: () => ({ unansweredAsOf: NOW }),
        decoys: () => [claim(1)],
        matches: () => [claim(2, { partner_submitted_at: UNANSWERED_BOUND })],
      },
      {
        name: 'search: the order number matches in any case',
        criteria: () => ({ search: { text: 'zeta-9' } }),
        decoys: () => [claim(1)],
        matches: () => [claim(2, { order_id: 'ORD-ZETA-9' })],
      },
      {
        name: "search: the claimant's name matches",
        criteria: () => ({ search: { text: 'zeta' } }),
        decoys: () => [claim(1)],
        matches: () => [
          claim(2, {
            customer_snapshot: {
              name: 'Zeta Member',
              email: 'ann@example.invalid',
              phone: '+66800000000',
            },
          }),
        ],
      },
      {
        name: "search: the claimant's email matches",
        criteria: () => ({ search: { text: 'zeta' } }),
        decoys: () => [claim(1)],
        matches: () => [
          claim(2, {
            customer_snapshot: {
              name: 'Ann Member',
              email: 'zeta@example.invalid',
              phone: '+66800000000',
            },
          }),
        ],
      },
      {
        name: "search: the programme's name matches",
        criteria: () => ({ search: { text: 'zeta' } }),
        decoys: () => [claim(1)],
        matches: () => [
          claim(2, {
            offer_snapshot: {
              source: 'involve',
              provider_offer_id: 6101,
              name: 'Zeta Shop',
            },
          }),
        ],
      },
      {
        name: 'search: the text is a literal, not a pattern',
        criteria: () => ({ search: { text: 'ORD.1001' } }),
        decoys: () => [claim(1, { order_id: 'ORDX1001' })],
        matches: () => [claim(2, { order_id: 'ORD.1001' })],
      },
      {
        name: 'search: the phone is not searched',
        criteria: () => ({ search: { text: '+66899' } }),
        decoys: () => [
          claim(1, {
            customer_snapshot: {
              name: 'Ann Member',
              email: 'ann@example.invalid',
              phone: '+66899999999',
            },
          }),
        ],
        matches: () => [],
      },
      {
        name: "search: with a member id, that member's claims match too, another member's do not",
        criteria: () => ({
          search: { text: memberHex(4), memberId: memberHex(4) },
        }),
        decoys: () => [claim(1, { user_id: h.idOf(memberHex(5)) })],
        matches: () => [claim(2, { user_id: h.idOf(memberHex(4)) })],
      },
      {
        name: 'filed from: a claim filed on the bound is in, one a millisecond earlier is out',
        criteria: () => ({ filedFrom: FILED }),
        decoys: () => [claim(1, { createdAt: ms(FILED, -1) })],
        matches: () => [claim(2, { createdAt: FILED })],
      },
      {
        name: 'filed to: a claim filed on the bound is in, one a millisecond later is out',
        criteria: () => ({ filedTo: FILED }),
        decoys: () => [claim(1, { createdAt: ms(FILED, 1) })],
        matches: () => [claim(2, { createdAt: FILED })],
      },
      {
        name: 'filed from and to: both bounds apply together',
        criteria: () => ({ filedFrom: FILED, filedTo: ms(FILED, 10) }),
        decoys: () => [
          claim(1, { createdAt: ms(FILED, -1) }),
          claim(3, { createdAt: ms(FILED, 11) }),
        ],
        matches: () => [claim(2, { createdAt: ms(FILED, 5) })],
      },
    ];

    const listMethods: Array<{
      name: string;
      read: (criteria: MissingOrderClaimCriteria) => Promise<Row[] | number>;
    }> = [
      { name: 'countClaims', read: (c) => h.port().countClaims(c) },
      {
        name: 'listClaimsPage',
        read: (c) =>
          h.port().listClaimsPage(c, 'newest-filed', { skip: 0, limit: 100 }),
      },
      {
        name: 'listNewestClaims',
        read: (c) => h.port().listNewestClaims(c, 100),
      },
    ];

    describe.each(listMethods)(
      '$name meets every criterion on its own',
      ({ read }) => {
        it.each(criteriaCases)('$name', async (each) => {
          const matches = each.matches();
          await h.insert({ claims: [...each.decoys(), ...matches] });
          const answer = await read(each.criteria());
          if (typeof answer === 'number') {
            expect(answer).toBe(matches.length);
          } else {
            expect(sortedIds(answer)).toEqual(sortedIds(matches));
            expectPlainRow(answer);
          }
        });

        it('applies every criterion together', async () => {
          const wanted = claim(9, {
            status: 'under_review',
            partner_submitted_at: UNANSWERED_BOUND,
            order_id: 'ORD-ZETA',
          });
          await h.insert({
            claims: [
              claim(1, {
                ...wanted,
                _id: h.idOf(claimHex(1)),
                status: 'pending',
              }),
              claim(2, {
                ...wanted,
                _id: h.idOf(claimHex(2)),
                offer_id: h.idOf(offerHex(2)),
              }),
              wanted,
            ],
          });
          const answer = await read({
            member: memberHex(1),
            offerId: offerHex(1),
            partner: 'involve',
            statuses: ['under_review'],
            unansweredAsOf: NOW,
            search: { text: 'zeta' },
            filedFrom: FILED,
            filedTo: FILED,
          });
          if (typeof answer === 'number') expect(answer).toBe(1);
          else expect(idsOf(answer)).toEqual([claimHex(9)]);
        });
      },
    );

    describe('listClaimsPage', () => {
      it('answers the newest filed first, stored order aside, a page at a time', async () => {
        await h.insert({
          claims: [
            claim(1, { createdAt: ms(FILED, 2000) }),
            claim(2, { createdAt: ms(FILED, 3000) }),
            claim(3, { createdAt: ms(FILED, 1000) }),
          ],
        });
        const page = (skip: number, limit: number) =>
          h.port().listClaimsPage({}, 'newest-filed', { skip, limit });
        expect(idsOf(await page(0, 3))).toEqual([
          claimHex(2),
          claimHex(1),
          claimHex(3),
        ]);
        expect(idsOf(await page(0, 2))).toEqual([claimHex(2), claimHex(1)]);
        expect(idsOf(await page(2, 2))).toEqual([claimHex(3)]);
        expect(idsOf(await page(1, 1))).toEqual([claimHex(1)]);
      });

      it('answers the hand-off sent longest ago first, ties by claim id, stored order aside', async () => {
        const sent = (n: number, at: Date) =>
          claim(n, { status: 'under_review', partner_submitted_at: at });
        await h.insert({
          claims: [
            sent(5, ms(UNANSWERED_BOUND, -10)),
            sent(4, ms(UNANSWERED_BOUND, -10)),
            sent(7, ms(UNANSWERED_BOUND, -5)),
            sent(6, ms(UNANSWERED_BOUND, -20)),
          ],
        });
        const page = (skip: number, limit: number) =>
          h
            .port()
            .listClaimsPage({ unansweredAsOf: NOW }, 'longest-unanswered', {
              skip,
              limit,
            });
        expect(idsOf(await page(0, 10))).toEqual([
          claimHex(6),
          claimHex(4),
          claimHex(5),
          claimHex(7),
        ]);
        expect(idsOf(await page(1, 2))).toEqual([claimHex(4), claimHex(5)]);
      });

      it('answers each claim with every stored field', async () => {
        const stored = claim(1, {
          status: 'under_review',
          partner_submitted_at: UNANSWERED_BOUND,
          partner_submitted_by: 'admin-1',
          notes: [
            {
              admin_id: 'admin-1',
              admin_name: 'Ops',
              text: 'Asked the partner',
              created_at: FILED,
            },
          ],
        });
        await h.insert({ claims: [stored] });
        const [row] = await h
          .port()
          .listClaimsPage({}, 'newest-filed', { skip: 0, limit: 1 });
        expect(row).toEqual(stored);
      });
    });

    describe('listNewestClaims', () => {
      it('answers at most the limit, newest filed first, so the oldest is the one left out', async () => {
        await h.insert({
          claims: [
            claim(1, { createdAt: ms(FILED, 2000) }),
            claim(2, { createdAt: ms(FILED, 1000) }),
            claim(3, { createdAt: ms(FILED, 3000) }),
          ],
        });
        expect(idsOf(await h.port().listNewestClaims({}, 2))).toEqual([
          claimHex(3),
          claimHex(1),
        ]);
        expect(idsOf(await h.port().listNewestClaims({}, 3))).toEqual([
          claimHex(3),
          claimHex(1),
          claimHex(2),
        ]);
      });
    });

    describe('findClaim', () => {
      it('answers the claim with that id, every stored field, and null for an id no claim has', async () => {
        const wanted = claim(3, { order_id: 'ORD-WANTED' });
        await h.insert({ claims: [claim(1), wanted, claim(5)] });
        const found = await h.port().findClaim(claimHex(3));
        expect(found).toEqual(wanted);
        expectPlainRow(found);
        await expect(h.port().findClaim(claimHex(4))).resolves.toBeNull();
      });
    });

    // ---- the stats reads ---------------------------------------------------

    describe('countClaimsByStatus', () => {
      const byStatus = async (memberIds: readonly string[] | null) =>
        [...(await h.port().countClaimsByStatus(memberIds))]
          .map((row) => ({ ...row }))
          .sort((a, b) => String(a._id).localeCompare(String(b._id)));

      it('counts every claim by stored status, with the oldest filing of each', async () => {
        await h.insert({
          claims: [
            claim(1, { status: 'pending', createdAt: ms(FILED, 500) }),
            claim(2, { status: 'pending', createdAt: ms(FILED, 100) }),
            claim(3, { status: 'pending', createdAt: ms(FILED, 900) }),
            claim(4, { status: 'investigating', createdAt: ms(FILED, 50) }),
            claim(5, { status: 'approved', createdAt: ms(FILED, 70) }),
          ],
        });
        const rows = await byStatus(null);
        expect(rows).toEqual([
          { _id: 'approved', count: 1, oldestCreatedAt: ms(FILED, 70) },
          { _id: 'investigating', count: 1, oldestCreatedAt: ms(FILED, 50) },
          { _id: 'pending', count: 3, oldestCreatedAt: ms(FILED, 100) },
        ]);
        expectPlainRow(rows);
      });

      it("counts only the given members' claims", async () => {
        await h.insert({
          claims: [
            claim(1, { user_id: h.idOf(memberHex(2)), status: 'rejected' }),
            claim(2, { user_id: h.idOf(memberHex(2)), status: 'pending' }),
            claim(3, { status: 'pending' }),
            claim(4, { user_id: h.idOf(memberHex(3)), status: 'approved' }),
          ],
        });
        expect(await byStatus([memberHex(1), memberHex(3)])).toEqual([
          { _id: 'approved', count: 1, oldestCreatedAt: FILED },
          { _id: 'pending', count: 1, oldestCreatedAt: FILED },
        ]);
      });

      it('answers no row when there is no claim', async () => {
        expect(await byStatus(null)).toEqual([]);
      });
    });

    describe('averageResolutionHours', () => {
      const resolved = (n: number, hours: number, fields: Row = {}) =>
        claim(n, {
          status: 'approved',
          resolved_at: ms(FILED, hours * 60 * 60 * 1000),
          ...fields,
        });

      it('averages the hours from filing to resolution of the resolved claims', async () => {
        await h.insert({
          claims: [resolved(1, 2), claim(2), resolved(3, 4)],
        });
        const rows = await h.port().averageResolutionHours(null);
        expect(rows.map(({ avgHours }) => avgHours)).toEqual([3]);
        expectPlainRow([...rows]);
      });

      it('answers no row when no claim is resolved', async () => {
        await h.insert({
          claims: [claim(1, { resolved_at: null }), claim(2)],
        });
        expect([...(await h.port().averageResolutionHours(null))]).toEqual([]);
      });

      it("averages only the given members' claims", async () => {
        await h.insert({
          claims: [
            resolved(1, 10, { user_id: h.idOf(memberHex(2)) }),
            resolved(2, 2),
          ],
        });
        const rows = await h.port().averageResolutionHours([memberHex(1)]);
        expect(rows.map(({ avgHours }) => avgHours)).toEqual([2]);
      });
    });

    describe('countResolvedSince', () => {
      it.each(['approved', 'rejected'] as const)(
        'counts the %s claims resolved on or after the bound, and no claim of another status or resolved earlier',
        async (status) => {
          const other = status === 'approved' ? 'rejected' : 'approved';
          await h.insert({
            claims: [
              claim(1, { status: other, resolved_at: NOW }),
              claim(2, { status, resolved_at: ms(NOW, -1) }),
              claim(3, { status, resolved_at: NOW }),
              claim(4, { status, resolved_at: ms(NOW, 1000) }),
            ],
          });
          await expect(
            h.port().countResolvedSince(null, status, NOW),
          ).resolves.toBe(2);
        },
      );

      it("counts only the given members' claims", async () => {
        await h.insert({
          claims: [
            claim(1, {
              user_id: h.idOf(memberHex(2)),
              status: 'approved',
              resolved_at: NOW,
            }),
            claim(2, { status: 'approved', resolved_at: NOW }),
          ],
        });
        await expect(
          h.port().countResolvedSince([memberHex(1)], 'approved', NOW),
        ).resolves.toBe(1);
      });
    });

    describe('countUnanswered', () => {
      const sent = (n: number, fields: Row = {}) =>
        claim(n, {
          status: 'under_review',
          partner_submitted_at: UNANSWERED_BOUND,
          ...fields,
        });

      it('counts the Submitted claims (under review or investigating) sent on or before the bound with no partner record', async () => {
        await h.insert({
          claims: [
            sent(1, { status: 'pending' }),
            sent(2, { status: 'approved' }),
            sent(3, { partner_submitted_at: ms(UNANSWERED_BOUND, 1) }),
            sent(4, { partner_record_status: 'confirmed' }),
            sent(5, { partner_submitted_at: 'a long time ago' }),
            sent(6),
            sent(7, { status: 'investigating' }),
            sent(8, { partner_submitted_at: ms(UNANSWERED_BOUND, -1) }),
          ],
        });
        await expect(h.port().countUnanswered(null, NOW)).resolves.toBe(3);
      });

      it("counts only the given members' claims", async () => {
        await h.insert({
          claims: [sent(1, { user_id: h.idOf(memberHex(2)) }), sent(2)],
        });
        await expect(
          h.port().countUnanswered([memberHex(1)], NOW),
        ).resolves.toBe(1);
      });
    });

    // ---- the two writes ------------------------------------------------------

    const SUBMISSION = {
      at: NOW,
      by: 'admin-7',
      byName: 'Ops Seven',
      to: 'involve',
    };

    describe('markSubmitted', () => {
      it('moves the New claim to Submitted with its hand-off, answers it as it is after, and leaves the claim stored before it alone', async () => {
        await h.insert({ claims: [claim(1), claim(2)] });
        const before = await snapshot();
        const startedAt = Date.now();
        const answer = await h
          .transactions()
          .run((tx) => h.port().markSubmitted(claimHex(2), SUBMISSION, tx));
        const after = await snapshot();
        const expected = {
          ...before[claimHex(2)],
          status: 'under_review',
          partner_submitted_at: NOW,
          partner_submitted_by: 'admin-7',
          partner_submitted_by_name: 'Ops Seven',
          partner_submitted_to: 'involve',
          updatedAt: expect.any(Date),
        };
        expect(answer).toEqual(expected);
        expectPlainRow(answer);
        expect(after[claimHex(2)]).toEqual(expected);
        expect(
          (after[claimHex(2)].updatedAt as Date).getTime(),
        ).toBeGreaterThanOrEqual(startedAt - 1000);
        expect(after[claimHex(1)]).toEqual(before[claimHex(1)]);
      });

      it('stores a null partner as null', async () => {
        await h.insert({ claims: [claim(1)] });
        const answer = await h
          .transactions()
          .run((tx) =>
            h
              .port()
              .markSubmitted(claimHex(1), { ...SUBMISSION, to: null }, tx),
          );
        expect(answer?.partner_submitted_to).toBeNull();
      });

      it.each(['under_review', 'investigating', 'approved', 'rejected'])(
        'answers null and changes nothing for a claim that is %s, not New',
        async (status) => {
          await h.insert({ claims: [claim(1), claim(2, { status })] });
          const before = await snapshot();
          await expect(
            h
              .transactions()
              .run((tx) => h.port().markSubmitted(claimHex(2), SUBMISSION, tx)),
          ).resolves.toBeNull();
          expect(await snapshot()).toEqual(before);
        },
      );

      it('answers null and changes nothing for an id no claim has', async () => {
        await h.insert({ claims: [claim(1), claim(3)] });
        const before = await snapshot();
        await expect(
          h
            .transactions()
            .run((tx) => h.port().markSubmitted(claimHex(2), SUBMISSION, tx)),
        ).resolves.toBeNull();
        expect(await snapshot()).toEqual(before);
      });

      it('leaves the claim New when the run fails after the move', async () => {
        await h.insert({ claims: [claim(1)] });
        const before = await snapshot();
        await expect(
          h.transactions().run(async (tx) => {
            await h.port().markSubmitted(claimHex(1), SUBMISSION, tx);
            throw AFTER_THE_WORK;
          }),
        ).rejects.toBe(AFTER_THE_WORK);
        expect(await snapshot()).toEqual(before);
      });
    });

    describe('appendNote', () => {
      const NOTE = {
        adminId: 'admin-7',
        adminName: 'Ops Seven',
        text: 'Asked the partner again',
        at: NOW,
      };
      const EARLIER = {
        admin_id: 'admin-1',
        admin_name: 'Ops One',
        text: 'First look',
        created_at: FILED,
      };

      it("adds the note after the claim's notes, answers the claim as it is after, and leaves the claim stored before it alone", async () => {
        await h.insert({
          claims: [claim(1), claim(2, { notes: [EARLIER] })],
        });
        const before = await snapshot();
        const answer = await h
          .transactions()
          .run((tx) => h.port().appendNote(claimHex(2), NOTE, tx));
        const expected = {
          ...before[claimHex(2)],
          notes: [
            EARLIER,
            {
              admin_id: 'admin-7',
              admin_name: 'Ops Seven',
              text: 'Asked the partner again',
              created_at: NOW,
            },
          ],
          updatedAt: expect.any(Date),
        };
        expect(answer).toEqual(expected);
        expectPlainRow(answer);
        const after = await snapshot();
        expect(after[claimHex(2)]).toEqual(expected);
        expect(after[claimHex(1)]).toEqual(before[claimHex(1)]);
      });

      it('starts the notes of a claim stored without any', async () => {
        const bare = claim(1);
        delete bare.notes;
        await h.insert({ claims: [bare] });
        const answer = await h
          .transactions()
          .run((tx) => h.port().appendNote(claimHex(1), NOTE, tx));
        expect(answer?.notes).toEqual([
          {
            admin_id: 'admin-7',
            admin_name: 'Ops Seven',
            text: 'Asked the partner again',
            created_at: NOW,
          },
        ]);
      });

      it('answers null and changes nothing for an id no claim has', async () => {
        await h.insert({ claims: [claim(1), claim(3)] });
        const before = await snapshot();
        await expect(
          h
            .transactions()
            .run((tx) => h.port().appendNote(claimHex(2), NOTE, tx)),
        ).resolves.toBeNull();
        expect(await snapshot()).toEqual(before);
      });

      it('leaves the notes as they were when the run fails after the note', async () => {
        await h.insert({ claims: [claim(1, { notes: [EARLIER] })] });
        const before = await snapshot();
        await expect(
          h.transactions().run(async (tx: TransactionToken) => {
            await h.port().appendNote(claimHex(1), NOTE, tx);
            throw AFTER_THE_WORK;
          }),
        ).rejects.toBe(AFTER_THE_WORK);
        expect(await snapshot()).toEqual(before);
      });
    });

    // ---- members --------------------------------------------------------------

    describe('findMemberMarket', () => {
      it("answers the member's market and id only, and null for an id no member has", async () => {
        await h.insert({
          members: [member(1, { market: 'TH' }), member(2), member(4)],
        });
        const row = await h.port().findMemberMarket(memberHex(2));
        expect(row).toEqual({ _id: h.idOf(memberHex(2)), market: 'VN' });
        expect(Object.keys(row ?? {}).sort()).toEqual(['_id', 'market']);
        expectPlainRow(row);
        await expect(
          h.port().findMemberMarket(h.idOf(memberHex(2))),
        ).resolves.toEqual(row);
        await expect(
          h.port().findMemberMarket(memberHex(3)),
        ).resolves.toBeNull();
      });

      it('answers a member stored without a market as its id alone', async () => {
        const bare = member(1);
        delete bare.market;
        await h.insert({ members: [bare] });
        await expect(h.port().findMemberMarket(memberHex(1))).resolves.toEqual({
          _id: h.idOf(memberHex(1)),
        });
      });
    });

    describe('memberInScope', () => {
      it.each([
        ['a member in one of the markets', { market: 'VN' }, ['VN'], true],
        ['a member in another market', { market: 'TH' }, ['VN'], false],
        [
          'a member with no market, for the home market (TH)',
          { market: null },
          ['TH'],
          true,
        ],
        [
          'a member with no market, for another market',
          { market: null },
          ['VN'],
          false,
        ],
        ['any member, for no market', { market: 'VN' }, [], false],
      ] as const)('%s', async (_name, fields, countrySet, inScope) => {
        await h.insert({ members: [member(1, { ...fields })] });
        await expect(
          h.port().memberInScope(memberHex(1), countrySet),
        ).resolves.toBe(inScope);
      });

      it('answers false for an id no member has, with a member of that market stored', async () => {
        await h.insert({ members: [member(1), member(3)] });
        await expect(
          h.port().memberInScope(memberHex(2), ['VN']),
        ).resolves.toBe(false);
      });
    });

    describe('listMemberIdsInScope', () => {
      it('answers the ids, as text, of the members in the markets', async () => {
        await h.insert({
          members: [
            member(1, { market: 'TH' }),
            member(2),
            member(3, { market: 'LA' }),
            member(4),
          ],
        });
        const ids = await h.port().listMemberIdsInScope(['VN', 'LA']);
        expect([...ids].sort()).toEqual([
          memberHex(2),
          memberHex(3),
          memberHex(4),
        ]);
      });

      it('counts a member with no market as the home market (TH)', async () => {
        const noField = member(3, { market: 'TH' });
        delete noField.market;
        await h.insert({
          members: [member(1, { market: null }), member(2), noField],
        });
        expect(
          [...(await h.port().listMemberIdsInScope(['TH']))].sort(),
        ).toEqual([memberHex(1), memberHex(3)]);
        expect(await h.port().listMemberIdsInScope(['VN'])).toEqual([
          memberHex(2),
        ]);
      });

      it('answers none for no market', async () => {
        await h.insert({ members: [member(1), member(2, { market: null })] });
        await expect(h.port().listMemberIdsInScope([])).resolves.toEqual([]);
      });
    });

    // ---- programmes, conversions, the fee rate -------------------------------

    describe('findOfferNames', () => {
      it('answers the names and ids only of the programmes with those ids', async () => {
        const offer = (n: number) => ({
          _id: h.idOf(offerHex(n)),
          offer_name: `Shop ${n} Affiliate`,
          offer_name_display: `Shop ${n}`,
          source: 'involve',
          offer_id: 6100 + n,
          max_cap: 100,
        });
        await h.insert({ offers: [offer(1), offer(2), offer(3)] });
        const rows = await h.port().findOfferNames([offerHex(3), offerHex(1)]);
        expect(
          [...rows].sort((a, b) =>
            h.hexOf(a._id).localeCompare(h.hexOf(b._id)),
          ),
        ).toEqual([
          {
            _id: h.idOf(offerHex(1)),
            offer_name: 'Shop 1 Affiliate',
            offer_name_display: 'Shop 1',
          },
          {
            _id: h.idOf(offerHex(3)),
            offer_name: 'Shop 3 Affiliate',
            offer_name_display: 'Shop 3',
          },
        ]);
        expectPlainRow(rows);
      });
    });

    describe('findCashbackOffers', () => {
      const offer = (n: number, source: string, offerId: number) => ({
        _id: h.idOf(offerHex(n)),
        source,
        offer_id: offerId,
        offer_name: `Shop ${n}`,
        max_cap: 100 + n,
        upsize_max_cap: 200 + n,
        upsize_start_date: '2026-10-01',
        upsize_end_date: '2026-10-31',
        upsize_start_time: '00:00',
        upsize_end_time: '23:59',
        terms: 'not read',
      });

      it('answers each programme on one of the networks and offer numbers, with its caps and window only', async () => {
        await h.insert({
          offers: [
            offer(1, 'involve', 7001),
            offer(2, 'optimise', 6101),
            offer(3, 'involve', 6101),
            offer(4, 'optimise', 7001),
          ],
        });
        const rows = await h.port().findCashbackOffers([
          { source: 'involve', offer_id: 6101 },
          { source: 'optimise', offer_id: 7001 },
        ]);
        const sorted = [...rows].sort((a, b) =>
          h.hexOf(a._id).localeCompare(h.hexOf(b._id)),
        );
        /** The stored programme without the two fields the read leaves out. */
        const read = (row: Row): Row =>
          Object.fromEntries(
            Object.entries(row).filter(
              ([key]) => key !== 'offer_name' && key !== 'terms',
            ),
          );
        expect(sorted).toEqual([
          read(offer(3, 'involve', 6101)),
          read(offer(4, 'optimise', 7001)),
        ]);
        expect(Object.keys(sorted[0]).sort()).toEqual([
          '_id',
          'max_cap',
          'offer_id',
          'source',
          'upsize_end_date',
          'upsize_end_time',
          'upsize_max_cap',
          'upsize_start_date',
          'upsize_start_time',
        ]);
        expectPlainRow(rows);
      });
    });

    describe('keepsConversions', () => {
      it('is true', () => {
        expect(h.port().keepsConversions()).toBe(true);
      });
    });

    describe('findTrackedConversions', () => {
      const convId = (n: number) =>
        h.numericConversionIds ? 5000 + n : `CV-${n}`;
      const conversion = (n: number, fields: Row = {}): Row => ({
        _id: h.idOf(conversionHex(n)),
        user_id: h.idOf(memberHex(1)),
        ...(h.requiredConversionMerchantId ? { merchant_id: 1001 } : {}),
        conversion_id: convId(n),
        conversion_status: 'pending',
        offer_name: 'Alpha Shop',
        datetime_conversion: ms(FILED, n * 1000),
        payout: 12.5,
        currency: 'THB',
        raw: { status: 'pending', secret: 'not read' },
        member_note: 'not read',
        ...fields,
      });

      it('finds the order in each order field, between separators, in any case', async () => {
        await h.insert({
          conversions: [
            conversion(1, { adv_sub1: 'ORD-1' }),
            conversion(2, { adv_sub2: 'x | ord-1 | y' }),
            conversion(3, { adv_sub3: 'ORD-1|other' }),
            conversion(4, { adv_sub4: 'other|ORD-1' }),
            conversion(5, { adv_sub5: ' ORD-1 ' }),
            conversion(6, { adv_sub1: 'ORD-10' }),
            conversion(7, { adv_sub1: 'XORD-1' }),
            conversion(8, { order_id: 'ORD-1' }),
          ],
        });
        const rows = await h
          .port()
          .findTrackedConversions(memberHex(1), 'ORD-1', 20);
        expect(idsOf(rows)).toEqual([
          conversionHex(5),
          conversionHex(4),
          conversionHex(3),
          conversionHex(2),
          conversionHex(1),
        ]);
        expectPlainRow(rows);
      });

      it("reads only the member's own conversions", async () => {
        await h.insert({
          conversions: [
            conversion(1, {
              user_id: h.idOf(memberHex(2)),
              adv_sub1: 'ORD-1',
            }),
            conversion(2, { adv_sub1: 'ORD-1' }),
          ],
        });
        expect(
          idsOf(
            await h.port().findTrackedConversions(memberHex(1), 'ORD-1', 20),
          ),
        ).toEqual([conversionHex(2)]);
      });

      it('answers at most the limit, newest conversion first, stored order aside', async () => {
        await h.insert({
          conversions: [
            conversion(2, { adv_sub1: 'ORD-1' }),
            conversion(1, { adv_sub1: 'ORD-1' }),
            conversion(3, { adv_sub1: 'ORD-1' }),
          ],
        });
        expect(
          idsOf(
            await h.port().findTrackedConversions(memberHex(1), 'ORD-1', 2),
          ),
        ).toEqual([conversionHex(3), conversionHex(2)]);
      });

      it('answers the settlement fields only', async () => {
        await h.insert({ conversions: [conversion(1, { adv_sub1: 'ORD-1' })] });
        const [row] = await h
          .port()
          .findTrackedConversions(memberHex(1), 'ORD-1', 20);
        expect(row).toEqual({
          _id: h.idOf(conversionHex(1)),
          ...(h.requiredConversionMerchantId ? { merchant_id: 1001 } : {}),
          conversion_id: convId(1),
          conversion_status: 'pending',
          offer_name: 'Alpha Shop',
          datetime_conversion: ms(FILED, 1000),
          payout: 12.5,
          currency: 'THB',
          raw: { status: 'pending' },
          adv_sub1: 'ORD-1',
        });
      });
    });

    describe('findLiveFee', () => {
      it('answers the first stored fee rate, its two fields and id only, and null when none is stored', async () => {
        await expect(h.port().findLiveFee()).resolves.toBeNull();
        await h.insert({
          feeRates: [
            {
              _id: h.idOf(feeHex(1)),
              max_cap: 50,
              system: 30,
              note: 'not read',
            },
            { _id: h.idOf(feeHex(2)), system: 10, max_cap: 5 },
          ],
        });
        const fee = await h.port().findLiveFee();
        expect(fee).toEqual({
          _id: h.idOf(feeHex(1)),
          max_cap: 50,
          system: 30,
        });
        expectPlainRow(fee);
      });
    });

    // ---- the partner tracer's reads (#6402 Part 34) --------------------------

    /**
     * One case of a read that meets decoys: rows that differ from a wanted
     * row in one condition alone (stored first), and the rows it must answer.
     */
    type DecoyCase = {
      name: string;
      decoys: () => Row[];
      matches: () => Row[];
    };

    /** The programme fields the claim trace reads, and no others. */
    const TRACE_OFFER_KEYS = [
      '_id',
      'affiliate_network_id',
      'brand_id',
      'offer_id',
      'offer_name',
      'offer_name_display',
      'provider_offer_id',
      'source',
      'tracking_days',
      'tracking_mode',
      'tracking_period_mode',
      'validation_terms',
    ];
    const traceOffer = (n: number, fields: Row = {}): Row => ({
      _id: h.idOf(offerHex(n)),
      offer_id: 7000 + n,
      source: 'involve',
      offer_name: `Shop ${n} - CPS`,
      offer_name_display: `Shop ${n}`,
      provider_offer_id: 9000 + n,
      affiliate_network_id: 'involve',
      brand_id: h.idOf(hexAt(4, n)),
      tracking_period_mode: 'custom',
      tracking_mode: 'days',
      tracking_days: 30,
      validation_terms: h.numericValidationTerms ? 90 : 'Ninety days',
      // Stored, and never read by the trace.
      max_cap: 100,
      terms: 'not read',
      ...fields,
    });
    /** What the trace's read answers for a stored programme: its fields only. */
    const readOfPartnerOffer = (row: Row): Row =>
      Object.fromEntries(
        Object.entries(row).filter(([key]) => TRACE_OFFER_KEYS.includes(key)),
      );

    describe('findOfferForTrace', () => {
      it('answers the programme with that id, the trace fields only, and null for an id no programme has', async () => {
        await h.insert({
          offers: [traceOffer(1), traceOffer(2), traceOffer(4)],
        });
        const row = await h.port().findOfferForTrace(offerHex(2));
        expect(row).toEqual(readOfPartnerOffer(traceOffer(2)));
        expect(Object.keys(row ?? {}).sort()).toEqual(TRACE_OFFER_KEYS);
        expectPlainRow(row);
        await expect(
          h.port().findOfferForTrace(h.idOf(offerHex(2))),
        ).resolves.toEqual(row);
        await expect(
          h.port().findOfferForTrace(offerHex(3)),
        ).resolves.toBeNull();
      });
    });

    describe('findOffersByProviderIds', () => {
      it('answers each programme through its own offer number, and none with another', async () => {
        await h.insert({
          offers: [
            traceOffer(1, { offer_id: 6102 }),
            traceOffer(2, { offer_id: 6101 }),
            traceOffer(3, { offer_id: 6103 }),
          ],
        });
        const rows = await h.port().findOffersByProviderIds([6101, 6103]);
        expect(sortedIds(rows)).toEqual([offerHex(2), offerHex(3)]);
        expect(Object.keys(rows[0]).sort()).toEqual(TRACE_OFFER_KEYS);
        expectPlainRow(rows);
      });

      it.each([6101, 6103])(
        'answers the programme of offer number %i when it is the only one asked for',
        async (offerId) => {
          await h.insert({
            offers: [
              traceOffer(1, { offer_id: 6102 }),
              traceOffer(2, { offer_id: 6101 }),
              traceOffer(3, { offer_id: 6103 }),
            ],
          });
          const rows = await h.port().findOffersByProviderIds([offerId]);
          expect(idsOf(rows)).toEqual([offerHex(offerId === 6101 ? 2 : 3)]);
        },
      );

      it('answers both programmes that share an offer number on two networks', async () => {
        await h.insert({
          offers: [
            traceOffer(1, { offer_id: 6101, source: 'involve' }),
            traceOffer(2, { offer_id: 6101, source: 'optimise' }),
          ],
        });
        const rows = await h.port().findOffersByProviderIds([6101]);
        expect(sortedIds(rows)).toEqual([offerHex(1), offerHex(2)]);
      });

      it('answers a programme once when its offer number is given twice', async () => {
        await h.insert({ offers: [traceOffer(1, { offer_id: 6101 })] });
        const rows = await h.port().findOffersByProviderIds([6101, 6101, 6101]);
        expect(idsOf(rows)).toEqual([offerHex(1)]);
      });

      it('answers none for no offer number', async () => {
        await h.insert({ offers: [traceOffer(1)] });
        await expect(h.port().findOffersByProviderIds([])).resolves.toEqual([]);
      });
    });

    /** A member's tracking link: one click inside the window, made before it. */
    const link = (n: number, fields: Row = {}): Row => ({
      _id: h.idOf(linkHex(n)),
      user_id: h.idOf(memberHex(1)),
      offer_id: 6101,
      source: 'involve',
      click_date: [INSIDE],
      createdAt: BEFORE,
      updatedAt: BEFORE,
      destination: 'not read',
      __v: 0,
      ...fields,
    });
    const withoutClicks = (row: Row): Row => {
      const bare = { ...row };
      delete bare.click_date;
      return bare;
    };

    describe('findMemberLinkTaps', () => {
      const linkCases: DecoyCase[] = [
        {
          name: "member: another member's link is left out",
          decoys: () => [link(1, { user_id: h.idOf(memberHex(2)) })],
          matches: () => [link(2)],
        },
        {
          name: 'click branch: a link with a click inside the window and made before it matches through the click alone',
          decoys: () => [link(1, { click_date: [BEFORE] })],
          matches: () => [link(2)],
        },
        {
          name: 'created branch: a link made inside the window, with no click or only clicks before it, matches through its creation alone',
          decoys: () => [link(1, { click_date: [BEFORE] })],
          matches: () => [
            withoutClicks(link(2, { createdAt: INSIDE })),
            link(3, { click_date: [BEFORE], createdAt: INSIDE }),
            link(4, { click_date: [], createdAt: INSIDE }),
          ],
        },
        {
          name: 'click window: a click on the lower bound is in, one a millisecond earlier is out',
          decoys: () => [link(1, { click_date: [ms(WINDOW_FROM, -1)] })],
          matches: () => [link(2, { click_date: [WINDOW_FROM] })],
        },
        {
          name: 'click window: a click a millisecond before the upper bound is in, one on it is out',
          decoys: () => [link(1, { click_date: [WINDOW_TO] })],
          matches: () => [link(2, { click_date: [ms(WINDOW_TO, -1)] })],
        },
        {
          name: 'created window: a link made on the lower bound is in, one a millisecond earlier is out',
          decoys: () => [
            link(1, { click_date: [BEFORE], createdAt: ms(WINDOW_FROM, -1) }),
          ],
          matches: () => [
            link(2, { click_date: [BEFORE], createdAt: WINDOW_FROM }),
          ],
        },
        {
          name: 'created window: a link made a millisecond before the upper bound is in, one made on it is out',
          decoys: () => [
            link(1, { click_date: [BEFORE], createdAt: WINDOW_TO }),
          ],
          matches: () => [
            link(2, { click_date: [BEFORE], createdAt: ms(WINDOW_TO, -1) }),
          ],
        },
        {
          name: 'one click meets both bounds: a link with one click before the window and another after it is out',
          decoys: () => [
            link(1, { click_date: [ms(WINDOW_FROM, -1), WINDOW_TO] }),
          ],
          matches: () => [link(2)],
        },
      ];

      it.each(linkCases)('$name', async (each) => {
        const matches = each.matches();
        await h.insert({ deeplinks: [...each.decoys(), ...matches] });
        const rows = await h.port().findMemberLinkTaps(memberHex(1), WINDOW);
        expect(sortedIds(rows)).toEqual(sortedIds(matches));
        expectPlainRow(rows);
      });

      it("answers each link's network, offer number, clicks and creation time, and its id, and no other field", async () => {
        const stored = link(1, { createdAt: INSIDE });
        await h.insert({ deeplinks: [stored] });
        const [row] = await h.port().findMemberLinkTaps(memberHex(1), WINDOW);
        expect(Object.keys(row).sort()).toEqual([
          '_id',
          'click_date',
          'createdAt',
          'offer_id',
          'source',
        ]);
        expect(row).toEqual({
          _id: stored._id,
          source: 'involve',
          offer_id: 6101,
          click_date: [INSIDE],
          createdAt: INSIDE,
        });
      });
    });

    /** A member's activation receipt, held under the member's id as text. */
    const activation = (n: number, fields: Row = {}): Row => ({
      _id: h.idOf(activationHex(n)),
      user_id: memberHex(1),
      offer_id: 6101,
      catalog_offer_id: 6201,
      catalog_offer_source: 'manual',
      createdAt: INSIDE,
      updatedAt: INSIDE,
      deeplink: 'not read',
      __v: 0,
      ...fields,
    });

    describe('findMemberActivations', () => {
      const activationCases: DecoyCase[] = [
        {
          name: "member: another member's receipt is left out",
          decoys: () => [activation(1, { user_id: memberHex(2) })],
          matches: () => [activation(2)],
        },
        {
          name: "member id type: a receipt held under the member's ObjectId is not the member's",
          decoys: () => [
            activation(1, {
              user_id: h.objectIdOwnerOf
                ? h.objectIdOwnerOf(memberHex(1))
                : h.idOf(memberHex(1)),
            }),
          ],
          matches: () => [activation(2)],
        },
        {
          name: 'window: a receipt made on the lower bound is in, one a millisecond earlier is out',
          decoys: () => [activation(1, { createdAt: ms(WINDOW_FROM, -1) })],
          matches: () => [activation(2, { createdAt: WINDOW_FROM })],
        },
        {
          name: 'window: a receipt made a millisecond before the upper bound is in, one made on it is out',
          decoys: () => [activation(1, { createdAt: WINDOW_TO })],
          matches: () => [activation(2, { createdAt: ms(WINDOW_TO, -1) })],
        },
      ];

      it.each(activationCases)('$name', async (each) => {
        const matches = each.matches();
        await h.insert({ activations: [...each.decoys(), ...matches] });
        const rows = await h.port().findMemberActivations(memberHex(1), WINDOW);
        expect(sortedIds(rows)).toEqual(sortedIds(matches));
        expectPlainRow(rows);
      });

      it("answers each receipt's offer numbers and creation time, and its id, and no other field", async () => {
        const stored = activation(1);
        await h.insert({ activations: [stored] });
        const [row] = await h
          .port()
          .findMemberActivations(memberHex(1), WINDOW);
        expect(Object.keys(row).sort()).toEqual([
          '_id',
          'catalog_offer_id',
          'catalog_offer_source',
          'createdAt',
          'offer_id',
        ]);
        expect(row).toEqual({
          _id: stored._id,
          offer_id: 6101,
          catalog_offer_id: 6201,
          catalog_offer_source: 'manual',
          createdAt: INSIDE,
        });
      });
    });

    /** A tap: the member's failure, a little way into the window. */
    const tap = (n: number, fields: Row = {}): Row => ({
      _id: h.idOf(tapHex(n)),
      occurred_at: ms(INSIDE, n * 1000),
      flow: 'involve_create_affiliate',
      partner: 'involve',
      user_id: h.idOf(memberHex(1)),
      offer_id: 6101,
      result: 'failure',
      failure_code: 'OFFER_NOT_AVAILABLE',
      http_status: 502,
      ...fields,
    });
    const taps = (rows: Row[]) => h.insert({ taps: rows });

    describe('findMemberFailedTaps', () => {
      const failedCases: DecoyCase[] = [
        {
          name: "member: another member's failure is left out",
          decoys: () => [tap(1, { user_id: h.idOf(memberHex(2)) })],
          matches: () => [tap(2)],
        },
        {
          name: 'result: a successful tap and a tap of any other result are left out',
          decoys: () => [
            tap(1, { result: 'success' }),
            ...(h.closedTapResults ? [] : [tap(3, { result: 'timeout' })]),
          ],
          matches: () => [tap(2)],
        },
        {
          name: 'window: a failure on the lower bound is in, one a millisecond earlier is out',
          decoys: () => [tap(1, { occurred_at: ms(WINDOW_FROM, -1) })],
          matches: () => [tap(2, { occurred_at: WINDOW_FROM })],
        },
        {
          name: 'window: a failure a millisecond before the upper bound is in, one on it is out',
          decoys: () => [tap(1, { occurred_at: WINDOW_TO })],
          matches: () => [tap(2, { occurred_at: ms(WINDOW_TO, -1) })],
        },
      ];

      it.each(failedCases)('$name', async (each) => {
        const matches = each.matches();
        await taps([...each.decoys(), ...matches]);
        const rows = await h
          .port()
          .findMemberFailedTaps(memberHex(1), WINDOW, 200);
        expect(sortedIds(rows)).toEqual(sortedIds(matches));
        expectPlainRow(rows);
      });

      it('answers the newest failure first, stored order aside', async () => {
        await taps([
          tap(1, { occurred_at: ms(INSIDE, 2000) }),
          tap(2, { occurred_at: ms(INSIDE, 3000) }),
          tap(3, { occurred_at: ms(INSIDE, 1000) }),
        ]);
        const rows = await h
          .port()
          .findMemberFailedTaps(memberHex(1), WINDOW, 10);
        expect(idsOf(rows)).toEqual([tapHex(2), tapHex(1), tapHex(3)]);
      });

      it('answers at most the limit, the oldest the one left out', async () => {
        await taps([
          tap(1, { occurred_at: ms(INSIDE, 1000) }),
          tap(2, { occurred_at: ms(INSIDE, 2000) }),
          tap(3, { occurred_at: ms(INSIDE, 3000) }),
        ]);
        const rows = await h
          .port()
          .findMemberFailedTaps(memberHex(1), WINDOW, 2);
        expect(idsOf(rows)).toEqual([tapHex(3), tapHex(2)]);
      });

      it('answers 200 failures of 201 stored, the oldest the one left out, stored oldest first', async () => {
        await taps(
          Array.from({ length: 201 }, (_, index) =>
            tap(index + 1, {
              occurred_at: ms(WINDOW_FROM, (index + 1) * 60_000),
            }),
          ),
        );
        const rows = await h
          .port()
          .findMemberFailedTaps(memberHex(1), WINDOW, 200);
        expect(rows).toHaveLength(200);
        expect(h.hexOf(rows[0]._id)).toBe(tapHex(201));
        expect(h.hexOf(rows[199]._id)).toBe(tapHex(2));
      });

      it("answers each failure's network, offer number, code and time, and its id, and no other field", async () => {
        const stored = tap(1);
        await taps([stored]);
        const [row] = await h
          .port()
          .findMemberFailedTaps(memberHex(1), WINDOW, 200);
        expect(Object.keys(row).sort()).toEqual([
          '_id',
          'failure_code',
          'occurred_at',
          'offer_id',
          'partner',
        ]);
        expect(row).toEqual({
          _id: stored._id,
          partner: 'involve',
          offer_id: 6101,
          failure_code: 'OFFER_NOT_AVAILABLE',
          occurred_at: stored.occurred_at,
        });
      });
    });

    describe('findOldestTap', () => {
      it.each(['success', 'failure'])(
        'answers the oldest tap through a %s result alone, an older tap of another result left out',
        async (result) => {
          if (h.closedTapResults) {
            await taps([tap(2, { result, occurred_at: INSIDE })]);
          } else {
            await taps([
              tap(1, {
                result: 'timeout',
                occurred_at: ms(WINDOW_FROM, -2 * DAY_MS),
              }),
              tap(2, { result, occurred_at: INSIDE }),
            ]);
          }
          await expect(h.port().findOldestTap()).resolves.toEqual({
            _id: h.idOf(tapHex(2)),
            occurred_at: INSIDE,
          });
        },
      );

      it('answers the oldest tap of the whole log, whichever result and whoever tapped, stored newest first', async () => {
        await taps([
          tap(1, { result: 'success', occurred_at: ms(INSIDE, 3000) }),
          tap(2, {
            result: 'failure',
            user_id: h.idOf(memberHex(2)),
            occurred_at: ms(INSIDE, 2000),
          }),
          tap(3, { result: 'success', occurred_at: ms(INSIDE, 1000) }),
        ]);
        const row = await h.port().findOldestTap();
        expect(row).toEqual({
          _id: h.idOf(tapHex(3)),
          occurred_at: ms(INSIDE, 1000),
        });
        expect(Object.keys(row ?? {}).sort()).toEqual(['_id', 'occurred_at']);
        expectPlainRow(row);
      });

      it('answers a tap made by no member', async () => {
        const anonymous = tap(1, { occurred_at: INSIDE });
        delete anonymous.user_id;
        await taps([anonymous, tap(2, { occurred_at: ms(INSIDE, 1000) })]);
        await expect(h.port().findOldestTap()).resolves.toEqual({
          _id: h.idOf(tapHex(1)),
          occurred_at: INSIDE,
        });
      });

      it('answers null when no tap is stored, and when only taps of another result are', async () => {
        await expect(h.port().findOldestTap()).resolves.toBeNull();
        if (!h.closedTapResults) {
          await taps([tap(1, { result: 'timeout' })]);
          await expect(h.port().findOldestTap()).resolves.toBeNull();
        }
      });
    });

    // ---- the partner-record sync (#6402 Part 34) -------------------------------

    /** A claim as the sync reads it: every field it selects, stored. */
    const syncClaim = (n: number, fields: Row = {}): Row =>
      claim(n, {
        status: 'under_review',
        orderId: 'ORD-LEGACY-1001',
        partner_record_status: 'pending',
        partner_record_conversion_ids: ['CV-1'],
        partner_record_linked_at: FILED,
        ...fields,
      });
    const OPEN_STATUSES = ['pending', 'under_review', 'investigating'];
    /** Every stored state a claim can be in, the legacy one included. */
    const ALL_STATUSES = [
      'pending',
      'under_review',
      'investigating',
      'approved',
      'rejected',
    ];

    describe('listOpenClaims', () => {
      it('answers the claims in each open status through its own value, and none that is approved or rejected', async () => {
        await h.insert({
          claims: [
            syncClaim(1, { status: 'approved' }),
            syncClaim(2, { status: 'rejected' }),
            syncClaim(3, { status: 'pending' }),
            syncClaim(4, { status: 'under_review' }),
            syncClaim(5, { status: 'investigating' }),
          ],
        });
        const rows = await h.port().listOpenClaims(OPEN_STATUSES, 100);
        expect(sortedIds(rows)).toEqual([
          claimHex(3),
          claimHex(4),
          claimHex(5),
        ]);
        expectPlainRow(rows);
      });

      it.each(ALL_STATUSES)(
        'answers only the %s claim when that is the one status asked for',
        async (status) => {
          await h.insert({
            claims: ALL_STATUSES.map((each, index) =>
              syncClaim(index + 1, { status: each }),
            ),
          });
          const rows = await h.port().listOpenClaims([status], 100);
          expect(idsOf(rows)).toEqual([
            claimHex(ALL_STATUSES.indexOf(status) + 1),
          ]);
        },
      );

      it('answers none for no status', async () => {
        await h.insert({ claims: [syncClaim(1)] });
        await expect(h.port().listOpenClaims([], 100)).resolves.toEqual([]);
      });

      it('answers the oldest filed first, stored order aside, and at most the limit', async () => {
        await h.insert({
          claims: [
            syncClaim(1, { createdAt: ms(FILED, 3000) }),
            syncClaim(2, { createdAt: ms(FILED, 1000) }),
            syncClaim(3, { createdAt: ms(FILED, 2000) }),
          ],
        });
        expect(idsOf(await h.port().listOpenClaims(OPEN_STATUSES, 10))).toEqual(
          [claimHex(2), claimHex(3), claimHex(1)],
        );
        expect(idsOf(await h.port().listOpenClaims(OPEN_STATUSES, 2))).toEqual([
          claimHex(2),
          claimHex(3),
        ]);
      });

      it('answers 1001 claims of 1002 stored, the newest the one left out, stored newest first', async () => {
        await h.insert({
          claims: Array.from({ length: 1002 }, (_, index) =>
            syncClaim(1002 - index, {
              createdAt: ms(FILED, (1002 - index) * 1000),
            }),
          ),
        });
        const rows = await h.port().listOpenClaims(OPEN_STATUSES, 1001);
        expect(rows).toHaveLength(1001);
        expect(h.hexOf(rows[0]._id)).toBe(claimHex(1));
        expect(h.hexOf(rows[1000]._id)).toBe(claimHex(1001));
      });

      it("answers the sync's fields and the id only, as stored", async () => {
        const stored = syncClaim(1);
        await h.insert({ claims: [stored] });
        const [row] = await h.port().listOpenClaims(OPEN_STATUSES, 10);
        expect(Object.keys(row).sort()).toEqual([
          '_id',
          'orderId',
          'order_id',
          'partner_record_conversion_ids',
          'partner_record_linked_at',
          'partner_record_status',
          'status',
          'user_id',
        ]);
        expect(row).toEqual({
          _id: stored._id,
          user_id: stored.user_id,
          order_id: 'ORD-1001',
          orderId: 'ORD-LEGACY-1001',
          status: 'under_review',
          partner_record_status: 'pending',
          partner_record_conversion_ids: ['CV-1'],
          partner_record_linked_at: FILED,
        });
      });
    });

    describe('applyPartnerRecord', () => {
      const DECISION = {
        status: 'approved',
        resolved_at: NOW,
        resolved_by: 'partner_record',
        partner_record_status: 'approved',
        partner_record_conversion_ids: ['CV-9'],
        partner_record_linked_at: NOW,
      };

      it('writes the fields onto the claim still in the expected status, answers true, and leaves the claim stored before it alone', async () => {
        await h.insert({
          claims: [syncClaim(1), syncClaim(2)],
        });
        const before = await snapshot();
        const startedAt = Date.now();
        await expect(
          h.port().applyPartnerRecord(claimHex(2), 'under_review', DECISION),
        ).resolves.toBe(true);
        const after = await snapshot();
        expect(after[claimHex(2)]).toEqual({
          ...before[claimHex(2)],
          ...DECISION,
          updatedAt: expect.any(Date),
        });
        expect(
          (after[claimHex(2)].updatedAt as Date).getTime(),
        ).toBeGreaterThanOrEqual(startedAt - 1000);
        expect(after[claimHex(1)]).toEqual(before[claimHex(1)]);
      });

      it('writes only the fields it is given: a link that carries no decision leaves the status as it is', async () => {
        await h.insert({ claims: [syncClaim(1), syncClaim(2)] });
        const before = await snapshot();
        const link = {
          partner_record_status: 'pending',
          partner_record_conversion_ids: ['CV-9'],
          partner_record_linked_at: NOW,
        };
        await expect(
          h.port().applyPartnerRecord(claimHex(2), 'under_review', link),
        ).resolves.toBe(true);
        expect((await snapshot())[claimHex(2)]).toEqual({
          ...before[claimHex(2)],
          ...link,
          updatedAt: expect.any(Date),
        });
      });

      it.each(ALL_STATUSES.filter((status) => status !== 'under_review'))(
        'answers false and changes nothing for a claim that is %s, not under_review',
        async (status) => {
          await h.insert({
            claims: [syncClaim(1), syncClaim(2, { status })],
          });
          const before = await snapshot();
          await expect(
            h.port().applyPartnerRecord(claimHex(2), 'under_review', DECISION),
          ).resolves.toBe(false);
          expect(await snapshot()).toEqual(before);
        },
      );

      it('answers false and changes nothing for an id no claim has, with claims of that status stored', async () => {
        await h.insert({ claims: [syncClaim(1), syncClaim(3)] });
        const before = await snapshot();
        await expect(
          h.port().applyPartnerRecord(claimHex(2), 'under_review', DECISION),
        ).resolves.toBe(false);
        expect(await snapshot()).toEqual(before);
      });
    });

    describe('findPartnerRecordConversions', () => {
      const convId = (n: number) =>
        h.numericConversionIds ? 5000 + n : `CV-${n}`;
      const conversion = (n: number, fields: Row = {}): Row => ({
        _id: h.idOf(conversionHex(n)),
        user_id: h.idOf(memberHex(1)),
        merchant_id: 1001,
        conversion_id: convId(n),
        provider_conversion_id: `PCV-${n}`,
        conversion_status: 'rejected',
        rejection_reason_type: 'cancelled_or_returned',
        offer_name: 'Alpha Shop',
        datetime_conversion: ms(FILED, n * 1000),
        // Stored, and never read by the sync.
        payout: 12.5,
        currency: 'THB',
        raw: { status: 'pending', secret: 'not read' },
        member_note: 'not read',
        ...fields,
      });

      it.each([
        ['adv_sub1', 'ORD-1'],
        ['adv_sub2', 'x | ord-1 | y'],
        ['adv_sub3', 'ORD-1|other'],
        ['adv_sub4', 'other|ORD-1'],
        ['adv_sub5', ' ORD-1 '],
      ])(
        'finds the order held in %s, between separators, in any case, and no order that only contains it',
        async (field, value) => {
          await h.insert({
            conversions: [
              conversion(1, { adv_sub1: 'ORD-10' }),
              conversion(2, { adv_sub2: 'XORD-1' }),
              conversion(3, { order_id: 'ORD-1' }),
              conversion(4, { [field]: value }),
            ],
          });
          const rows = await h
            .port()
            .findPartnerRecordConversions(memberHex(1), 'ORD-1', 20);
          expect(idsOf(rows)).toEqual([conversionHex(4)]);
          expectPlainRow(rows);
        },
      );

      it("reads only the member's own conversions", async () => {
        await h.insert({
          conversions: [
            conversion(1, {
              user_id: h.idOf(memberHex(2)),
              adv_sub1: 'ORD-1',
            }),
            conversion(2, { adv_sub1: 'ORD-1' }),
          ],
        });
        expect(
          idsOf(
            await h
              .port()
              .findPartnerRecordConversions(memberHex(1), 'ORD-1', 20),
          ),
        ).toEqual([conversionHex(2)]);
      });

      it('answers at most the limit, newest conversion first, stored order aside', async () => {
        await h.insert({
          conversions: [
            conversion(2, { adv_sub1: 'ORD-1' }),
            conversion(1, { adv_sub1: 'ORD-1' }),
            conversion(3, { adv_sub1: 'ORD-1' }),
          ],
        });
        expect(
          idsOf(
            await h
              .port()
              .findPartnerRecordConversions(memberHex(1), 'ORD-1', 2),
          ),
        ).toEqual([conversionHex(3), conversionHex(2)]);
      });

      it('answers 20 conversions of 21 stored, the oldest the one left out, stored oldest first', async () => {
        await h.insert({
          conversions: Array.from({ length: 21 }, (_, index) =>
            conversion(index + 1, { adv_sub1: 'ORD-1' }),
          ),
        });
        const rows = await h
          .port()
          .findPartnerRecordConversions(memberHex(1), 'ORD-1', 20);
        expect(rows).toHaveLength(20);
        expect(h.hexOf(rows[0]._id)).toBe(conversionHex(21));
        expect(h.hexOf(rows[19]._id)).toBe(conversionHex(2));
      });

      it("answers the order's identity fields, the status and the rejection reason only, not the settlement fields", async () => {
        await h.insert({ conversions: [conversion(1, { adv_sub1: 'ORD-1' })] });
        const [row] = await h
          .port()
          .findPartnerRecordConversions(memberHex(1), 'ORD-1', 20);
        expect(row).toEqual({
          _id: h.idOf(conversionHex(1)),
          merchant_id: 1001,
          offer_name: 'Alpha Shop',
          adv_sub1: 'ORD-1',
          conversion_id: convId(1),
          provider_conversion_id: 'PCV-1',
          conversion_status: 'rejected',
          datetime_conversion: ms(FILED, 1000),
          rejection_reason_type: 'cancelled_or_returned',
        });
      });
    });

    // ---- a store that is down -------------------------------------------------

    describe('a store that is down', () => {
      const reads: Array<[string, (port: MissingOrdersPort) => unknown]> = [
        ['findClaim', (p) => p.findClaim(claimHex(1))],
        ['countClaims', (p) => p.countClaims({})],
        [
          'listClaimsPage',
          (p) => p.listClaimsPage({}, 'newest-filed', { skip: 0, limit: 1 }),
        ],
        ['listNewestClaims', (p) => p.listNewestClaims({}, 1)],
        ['countClaimsByStatus', (p) => p.countClaimsByStatus(null)],
        ['averageResolutionHours', (p) => p.averageResolutionHours(null)],
        [
          'countResolvedSince',
          (p) => p.countResolvedSince(null, 'approved', NOW),
        ],
        ['countUnanswered', (p) => p.countUnanswered(null, NOW)],
        ['findMemberMarket', (p) => p.findMemberMarket(memberHex(1))],
        ['memberInScope', (p) => p.memberInScope(memberHex(1), ['VN'])],
        ['listMemberIdsInScope', (p) => p.listMemberIdsInScope(['VN'])],
        ['findOfferNames', (p) => p.findOfferNames([offerHex(1)])],
        [
          'findCashbackOffers',
          (p) => p.findCashbackOffers([{ source: 'involve', offer_id: 1 }]),
        ],
        [
          'findTrackedConversions',
          (p) => p.findTrackedConversions(memberHex(1), 'ORD-1', 20),
        ],
        ['findLiveFee', (p) => p.findLiveFee()],
        ['findOfferForTrace', (p) => p.findOfferForTrace(offerHex(1))],
        [
          'findMemberLinkTaps',
          (p) => p.findMemberLinkTaps(memberHex(1), WINDOW),
        ],
        [
          'findMemberActivations',
          (p) => p.findMemberActivations(memberHex(1), WINDOW),
        ],
        ['findOffersByProviderIds', (p) => p.findOffersByProviderIds([6101])],
        [
          'findMemberFailedTaps',
          (p) => p.findMemberFailedTaps(memberHex(1), WINDOW, 200),
        ],
        ['findOldestTap', (p) => p.findOldestTap()],
        ['listOpenClaims', (p) => p.listOpenClaims(OPEN_STATUSES, 100)],
        [
          'applyPartnerRecord',
          (p) =>
            p.applyPartnerRecord(claimHex(1), 'under_review', {
              partner_record_status: 'pending',
            }),
        ],
        [
          'findPartnerRecordConversions',
          (p) => p.findPartnerRecordConversions(memberHex(1), 'ORD-1', 20),
        ],
      ];

      it.each(reads)('%s fails, never answers', async (_name, read) => {
        const error = await failureOf(() => read(h.brokenPort()));
        expect(error).not.toBe(ANSWERED);
        expect(h.isStoreDownError(error)).toBe(true);
      });

      it.each([
        [
          'markSubmitted',
          (p: MissingOrdersPort, tx: TransactionToken) =>
            p.markSubmitted(claimHex(1), SUBMISSION, tx),
        ],
        [
          'appendNote',
          (p: MissingOrdersPort, tx: TransactionToken) =>
            p.appendNote(
              claimHex(1),
              { adminId: 'a', adminName: 'b', text: 'c', at: NOW },
              tx,
            ),
        ],
      ])('%s fails, never answers', async (_name, write) => {
        const error = await failureOf(() =>
          h.transactions().run((tx) => write(h.brokenPort(), tx) as never),
        );
        expect(error).not.toBe(ANSWERED);
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });
  });
}
