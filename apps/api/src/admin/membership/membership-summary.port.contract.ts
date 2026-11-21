import { GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES } from 'src/customer-billing/gogopass-billing-ledger.contract';
import {
  gogopassIndexMatches,
  type GoGoPassIndexInfo,
} from 'src/customer-billing/gogopass-index.contract';

import type {
  MembershipSummaryMembers,
  MembershipSummaryMonth,
  MembershipSummaryPort,
} from './membership-summary.port';

/**
 * The contract every `MembershipSummaryPort` adapter keeps (#6402 Part 21b).
 * The MongoDB adapter runs it on a real replica set and on in-memory
 * stand-ins for its models (CI); a later store runs the same suite.
 *
 * Every read meets decoys: for each condition of a method, a row that
 * differs from a wanted row in that condition alone, which the read must
 * leave out; for each list value and each branch of an either-or, a row that
 * matches through that value or that branch alone. Each date bound has a
 * twin 1 ms on either side of it. An id no row has sorts below the stored
 * ones, and a decoy sits between two wanted ids, so a dropped or widened id
 * clause takes a row. The member criteria run at BOTH counts, each on its
 * own. A store failure is a rejection from every method, never a zero, an
 * empty list or `'missing'`.
 */

type Row = Record<string, unknown>;

/** How the billing ledger stands: no ledger, one with no index of its own, or one built. */
export type LedgerState = 'absent' | 'bare' | 'built';

export interface MembershipSummaryContractHarness {
  port(): MembershipSummaryPort;
  /** Empties the memberships and the ledger, and leaves the ledger built. */
  reset(): Promise<void>;
  /** Stores rows outside the port, in the order given (ids as `idOf` makes them). */
  insert(rows: { memberships?: Row[]; ledger?: Row[] }): Promise<void>;
  /**
   * Sets the ledger's state; `without` leaves that one index out of a built
   * ledger. The ledger's rows are lost.
   */
  setLedger(state: LedgerState, without?: string): Promise<void>;
  /** The store's own id for a 24-hex string. */
  idOf(hex: string): unknown;
  /** A 24-hex id, zero-padded, so numeric order and byte order agree. */
  idAt(n: number): string;
  /** A port whose database fails every read. */
  brokenPort(): MembershipSummaryPort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
}

/**
 * What a call fails with. It must fail: a call that answers instead returns a
 * marker the caller's `expect` rejects, so a swallowed store error cannot pass
 * (#6658's lesson).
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

/** Whether `call` throws before it returns (it must return a promise instead). */
function threwAtOnce(call: () => unknown): boolean {
  try {
    const returned = call();
    // A rejection is read later; keep it from being reported as unhandled.
    void Promise.resolve(returned).catch(() => undefined);
    return false;
  } catch {
    return true;
  }
}

/** November 2026 in Bangkok: 1 Nov 00:00 to 1 Dec 00:00, Bangkok time. */
const MONTH_START = new Date('2026-10-31T17:00:00.000Z');
const NEXT_MONTH_START = new Date('2026-11-30T17:00:00.000Z');
const MONTH: MembershipSummaryMonth = {
  monthStart: MONTH_START,
  nextMonthStart: NEXT_MONTH_START,
};
const SEEDED = new Date('2026-09-01T05:00:00.000Z');
const BEFORE = new Date('2026-10-10T05:00:00.000Z');
const IN_MONTH = new Date('2026-11-10T05:00:00.000Z');
const AFTER = new Date('2026-12-10T05:00:00.000Z');
const shifted = (at: Date, ms: number) => new Date(at.getTime() + ms);

/** The row without the keys whose value is `undefined`: those fields are not stored. */
function stored(row: Row): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** A sortable copy of a charged-member list: ids in order, the null last. */
function inOrder(ids: Array<string | null>): Array<string | null> {
  return [...ids].sort((a, b) => {
    if (a === b) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    return a < b ? -1 : 1;
  });
}

export function describeMembershipSummaryPortContract(
  name: string,
  harness: () => MembershipSummaryContractHarness,
): void {
  describe(`MembershipSummaryPort contract: ${name}`, () => {
    let h: MembershipSummaryContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const tierHex = (n: number) => h.idAt(0x100 + n);
    const memberHex = (n: number) => h.idAt(0x200 + n);
    const membershipHex = (n: number) => h.idAt(0x300 + n);
    const eventHex = (n: number) => h.idAt(0x400 + n);

    /**
     * Member `n`'s membership (one per member): active on tier 1, renewing,
     * ending after the month, never cancelled. Two built from the same
     * `fields` differ in their ids and their member alone.
     */
    const membership = (n: number, fields: Row = {}): Row =>
      stored({
        _id: h.idOf(membershipHex(n)),
        user_id: h.idOf(memberHex(n)),
        tier_id: h.idOf(tierHex(1)),
        source: 'revenuecat',
        status: 'active',
        will_renew: true,
        start_date: SEEDED,
        end_date: AFTER,
        cancelled_at: null,
        ...fields,
      });
    /** Member `n`'s membership, expired in the month (it ends in it). */
    const leftInMonth = (n: number, fields: Row = {}): Row =>
      membership(n, {
        status: 'expired',
        will_renew: false,
        end_date: IN_MONTH,
        ...fields,
      });

    /**
     * Ledger row `n`: a THB 49 renewal in production, bought and seen in the
     * month, by member `member` (null: no member link stored).
     */
    const charge = (n: number, member: number | null, fields: Row = {}): Row =>
      stored({
        _id: h.idOf(eventHex(n)),
        event_id: `synthetic-event-${n}`,
        event_type: 'renewal',
        store: 'app_store',
        store_transaction_id: `synthetic-transaction-${n}`,
        environment: 'production',
        price_minor: 4900,
        currency: 'THB',
        purchased_at: IN_MONTH,
        observed_at: IN_MONTH,
        ...(member === null ? {} : { user_id: h.idOf(memberHex(member)) }),
        ...fields,
      });

    /**
     * The member criteria, which both counts take: each case stores decoys
     * first, each differing from a wanted row in one criterion alone. `base`
     * makes a row that counts at the site under test.
     */
    type MemberCase = {
      title: string;
      rows: (base: (n: number, fields?: Row) => Row) => Row[];
      members: () => MembershipSummaryMembers;
      count: number;
    };
    const renewRows = (base: (n: number, fields?: Row) => Row) => [
      base(1, { will_renew: false }),
      base(2, { will_renew: undefined }),
      base(3, { will_renew: null }),
      base(4, { will_renew: true }),
    ];
    const tierRows = (base: (n: number, fields?: Row) => Row) => [
      base(1, { tier_id: h.idOf(tierHex(1)) }),
      base(3, { tier_id: h.idOf(tierHex(3)) }),
      base(2, { tier_id: h.idOf(tierHex(2)) }),
    ];
    const memberRows = (base: (n: number, fields?: Row) => Row) => [
      base(1),
      base(3),
      base(5),
      base(2),
      base(4),
    ];
    const memberCases: MemberCase[] = [
      {
        title: 'no criterion counts every membership',
        rows: (base) => [base(1), base(2)],
        members: () => ({}),
        count: 2,
      },
      {
        title: 'renews: true counts only a membership that renews',
        rows: renewRows,
        members: () => ({ renews: true }),
        count: 1,
      },
      {
        title:
          'renews: false counts one that does not renew, keeps no will_renew, or a null one',
        rows: renewRows,
        members: () => ({ renews: false }),
        count: 3,
      },
      {
        title:
          'a tier counts only the memberships on it, not those on a tier below or above it',
        rows: tierRows,
        members: () => ({ tierId: tierHex(2) }),
        count: 1,
      },
      {
        title:
          'a tier no membership is on, below every stored tier, counts none',
        rows: tierRows,
        members: () => ({ tierId: tierHex(0) }),
        count: 0,
      },
      {
        title:
          "a member list counts only those members' memberships, each through its own id, not one between them",
        rows: memberRows,
        members: () => ({ memberIds: [memberHex(4), memberHex(2)] }),
        count: 2,
      },
      {
        title:
          'a member list of one member with no membership, below every stored member, counts none',
        rows: memberRows,
        members: () => ({ memberIds: [memberHex(0)] }),
        count: 0,
      },
      {
        title: 'an empty member list counts none',
        rows: memberRows,
        members: () => ({ memberIds: [] }),
        count: 0,
      },
      {
        title:
          'every criterion at once: a row that misses one alone is not counted',
        rows: (base) => [
          base(2, { will_renew: false, tier_id: h.idOf(tierHex(2)) }),
          base(3, { will_renew: true, tier_id: h.idOf(tierHex(2)) }),
          base(5, { will_renew: false, tier_id: h.idOf(tierHex(1)) }),
          base(1, { will_renew: false, tier_id: h.idOf(tierHex(2)) }),
        ],
        members: () => ({
          renews: false,
          tierId: tierHex(2),
          memberIds: [memberHex(1), memberHex(3), memberHex(5)],
        }),
        count: 1,
      },
    ];

    describe('listLedgerIndexes', () => {
      const required = GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES;
      /** For each index the writer needs, whether the answer has it. */
      const builtOf = (answer: GoGoPassIndexInfo[] | 'missing') =>
        answer === 'missing'
          ? 'missing'
          : required.map((index) =>
              answer.some((listed) => gogopassIndexMatches(listed, index)),
            );

      it('answers every index the writer needs once the ledger is built', async () => {
        await h.setLedger('built');
        const answer = await h.port().listLedgerIndexes();
        expect(Array.isArray(answer)).toBe(true);
        expect(builtOf(answer)).toEqual(required.map(() => true));
      });

      it.each(required.map((index) => [index.name] as const))(
        'answers a built ledger without %s without it, and every other index',
        async (left) => {
          await h.setLedger('built', left);
          expect(builtOf(await h.port().listLedgerIndexes())).toEqual(
            required.map((index) => index.name !== left),
          );
        },
      );

      it("answers a ledger with no index of its own as a list with none the writer needs, never 'missing'", async () => {
        await h.setLedger('bare');
        const answer = await h.port().listLedgerIndexes();
        expect(Array.isArray(answer)).toBe(true);
        expect(builtOf(answer)).toEqual(required.map(() => false));
      });

      it("answers 'missing' while the ledger does not exist", async () => {
        await h.setLedger('absent');
        await expect(h.port().listLedgerIndexes()).resolves.toBe('missing');
      });
    });

    describe('countLeftInMonth', () => {
      type LeftCase = { title: string; rows: () => Row[]; count: number };
      const leftCases: LeftCase[] = [
        {
          title:
            'counts an expired membership dated in the month by its end date, through that branch alone',
          rows: () => [
            membership(1, {
              status: 'expired',
              end_date: IN_MONTH,
              cancelled_at: BEFORE,
            }),
          ],
          count: 1,
        },
        {
          title:
            'counts a cancelled membership dated in the month by its cancelled_at, through that branch alone',
          rows: () => [
            membership(2, {
              status: 'cancelled',
              cancelled_at: IN_MONTH,
              end_date: AFTER,
            }),
          ],
          count: 1,
        },
        {
          title: 'skips a cancelled membership that only ends in the month',
          rows: () => [
            membership(3, {
              status: 'cancelled',
              cancelled_at: AFTER,
              end_date: IN_MONTH,
            }),
          ],
          count: 0,
        },
        {
          title:
            'skips an expired membership that was only cancelled in the month',
          rows: () => [
            membership(4, {
              status: 'expired',
              end_date: AFTER,
              cancelled_at: IN_MONTH,
            }),
          ],
          count: 0,
        },
        {
          title:
            'skips an active membership that ends and was cancelled in the month',
          rows: () => [
            membership(5, { end_date: IN_MONTH, cancelled_at: IN_MONTH }),
          ],
          count: 0,
        },
        {
          title: 'skips a status stored in another case',
          rows: () => [
            membership(6, { status: 'Expired', end_date: IN_MONTH }),
            membership(7, { status: 'CANCELLED', cancelled_at: IN_MONTH }),
            membership(8, { status: 'Cancelled', cancelled_at: IN_MONTH }),
          ],
          count: 0,
        },
        {
          title:
            'counts an end date from the first instant of the month to the last, and none 1 ms outside',
          rows: () => [
            leftInMonth(1, { end_date: shifted(MONTH_START, -1) }),
            leftInMonth(4, { end_date: NEXT_MONTH_START }),
            leftInMonth(2, { end_date: MONTH_START }),
            leftInMonth(3, { end_date: shifted(NEXT_MONTH_START, -1) }),
          ],
          count: 2,
        },
        {
          title:
            'counts a cancelled_at from the first instant of the month to the last, and none 1 ms outside',
          rows: () => [
            membership(1, {
              status: 'cancelled',
              cancelled_at: shifted(MONTH_START, -1),
            }),
            membership(4, {
              status: 'cancelled',
              cancelled_at: NEXT_MONTH_START,
            }),
            membership(2, { status: 'cancelled', cancelled_at: MONTH_START }),
            membership(3, {
              status: 'cancelled',
              cancelled_at: shifted(NEXT_MONTH_START, -1),
            }),
          ],
          count: 2,
        },
        {
          title:
            'skips a membership whose date is not stored, is null, or is stored as text',
          rows: () => [
            membership(1, { status: 'expired', end_date: undefined }),
            membership(2, { status: 'expired', end_date: null }),
            membership(3, {
              status: 'expired',
              end_date: IN_MONTH.toISOString(),
            }),
            membership(4, { status: 'cancelled', cancelled_at: undefined }),
            membership(5, { status: 'cancelled', cancelled_at: null }),
            membership(6, {
              status: 'cancelled',
              cancelled_at: IN_MONTH.toISOString(),
            }),
          ],
          count: 0,
        },
      ];

      it.each(leftCases.map((c) => [c.title, c] as const))(
        '%s',
        async (_title, c) => {
          await h.insert({ memberships: c.rows() });
          await expect(h.port().countLeftInMonth({}, MONTH)).resolves.toBe(
            c.count,
          );
        },
      );

      it.each(memberCases.map((c) => [c.title, c] as const))(
        'among the members: %s',
        async (_title, c) => {
          await h.insert({ memberships: c.rows(leftInMonth) });
          await expect(
            h.port().countLeftInMonth(c.members(), MONTH),
          ).resolves.toBe(c.count);
        },
      );

      it('counts only the month asked for', async () => {
        await h.insert({
          memberships: [
            leftInMonth(1, { end_date: BEFORE }),
            leftInMonth(2, { end_date: IN_MONTH }),
          ],
        });
        await expect(
          h.port().countLeftInMonth(
            {},
            {
              monthStart: new Date('2026-09-30T17:00:00.000Z'),
              nextMonthStart: MONTH_START,
            },
          ),
        ).resolves.toBe(1);
      });
    });

    describe('listChargedMemberIds', () => {
      type ChargeCase = {
        title: string;
        rows: () => Row[];
        /** The members answered (null: the charges with no member link). */
        members: Array<number | null>;
      };
      const chargeCases: ChargeCase[] = [
        {
          title: 'a first payment and a renewal, each through its own type',
          rows: () => [
            charge(1, 1, { event_type: 'initial' }),
            charge(2, 2, { event_type: 'renewal' }),
          ],
          members: [1, 2],
        },
        {
          title: 'not a row of another event type, or of one in another case',
          rows: () => [
            charge(3, 3, { event_type: 'refund' }),
            charge(4, 4, { event_type: 'refund_reversed' }),
            charge(5, 5, { event_type: 'Renewal' }),
            charge(6, 6, { event_type: 'INITIAL' }),
            charge(7, 7, { event_type: undefined }),
            charge(8, 8),
          ],
          members: [8],
        },
        {
          title: 'only a price above 0: not 0, below 0, null or not stored',
          rows: () => [
            charge(1, 1, { price_minor: 0 }),
            charge(2, 2, { price_minor: -4900 }),
            charge(3, 3, { price_minor: null }),
            charge(4, 4, { price_minor: undefined }),
            charge(5, 5, { price_minor: 1 }),
          ],
          members: [5],
        },
        {
          title:
            'only production: not sandbox, another case, null or not stored',
          rows: () => [
            charge(1, 1, { environment: 'sandbox' }),
            charge(2, 2, { environment: 'Production' }),
            charge(3, 3, { environment: null }),
            charge(4, 4, { environment: undefined }),
            charge(5, 5),
          ],
          members: [5],
        },
        {
          title:
            'a purchase in the month seen outside it, through the purchase branch alone',
          rows: () => [
            charge(1, 1, { purchased_at: IN_MONTH, observed_at: BEFORE }),
          ],
          members: [1],
        },
        {
          title:
            'a charge with no purchase time, null or not stored, seen in the month, through the observed branch alone',
          rows: () => [
            charge(1, 1, { purchased_at: null, observed_at: IN_MONTH }),
            charge(2, 2, { purchased_at: undefined, observed_at: IN_MONTH }),
          ],
          members: [1, 2],
        },
        {
          title: 'not a purchase outside the month seen inside it',
          rows: () => [
            charge(1, 1, { purchased_at: BEFORE, observed_at: IN_MONTH }),
            charge(2, 2, { purchased_at: AFTER, observed_at: IN_MONTH }),
          ],
          members: [],
        },
        {
          title:
            'not a charge with no purchase time seen outside the month, or never seen',
          rows: () => [
            charge(1, 1, { purchased_at: null, observed_at: BEFORE }),
            charge(2, 2, { purchased_at: null, observed_at: AFTER }),
            charge(3, 3, { purchased_at: undefined, observed_at: undefined }),
          ],
          members: [],
        },
        {
          title:
            'a purchase time from the first instant of the month to the last, and none 1 ms outside',
          rows: () => [
            charge(1, 1, {
              purchased_at: shifted(MONTH_START, -1),
              observed_at: IN_MONTH,
            }),
            charge(4, 4, {
              purchased_at: NEXT_MONTH_START,
              observed_at: IN_MONTH,
            }),
            charge(2, 2, { purchased_at: MONTH_START, observed_at: BEFORE }),
            charge(3, 3, {
              purchased_at: shifted(NEXT_MONTH_START, -1),
              observed_at: AFTER,
            }),
          ],
          members: [2, 3],
        },
        {
          title:
            'with no purchase time, a sighting from the first instant of the month to the last, and none 1 ms outside',
          rows: () => [
            charge(1, 1, {
              purchased_at: null,
              observed_at: shifted(MONTH_START, -1),
            }),
            charge(4, 4, { purchased_at: null, observed_at: NEXT_MONTH_START }),
            charge(2, 2, { purchased_at: null, observed_at: MONTH_START }),
            charge(3, 3, {
              purchased_at: null,
              observed_at: shifted(NEXT_MONTH_START, -1),
            }),
          ],
          members: [2, 3],
        },
        {
          title: 'a member charged twice, once',
          rows: () => [
            charge(1, 1),
            charge(2, 1, { event_type: 'initial' }),
            charge(3, 2),
          ],
          members: [1, 2],
        },
        {
          title:
            'the charges with no member link, not stored or null, as one null',
          rows: () => [
            charge(1, null),
            charge(2, null, { user_id: null }),
            charge(3, 3),
          ],
          members: [3, null],
        },
      ];

      it.each(chargeCases.map((c) => [c.title, c] as const))(
        'answers %s',
        async (_title, c) => {
          await h.insert({ ledger: c.rows() });
          const answer = await h.port().listChargedMemberIds(MONTH);
          expect(inOrder(answer)).toEqual(
            inOrder(c.members.map((n) => (n === null ? null : memberHex(n)))),
          );
        },
      );

      it('answers each member as plain text: 24 hex characters in lower case', async () => {
        await h.insert({ ledger: [charge(1, 0xab), charge(2, 0xcd)] });
        const answer = await h.port().listChargedMemberIds(MONTH);
        expect(answer).toHaveLength(2);
        for (const id of answer) {
          expect(typeof id).toBe('string');
          expect(id).toMatch(/^[0-9a-f]{24}$/);
        }
      });

      it('answers only the month asked for', async () => {
        await h.insert({
          ledger: [
            charge(1, 1, { purchased_at: BEFORE, observed_at: BEFORE }),
            charge(2, 2),
          ],
        });
        await expect(
          h.port().listChargedMemberIds({
            monthStart: new Date('2026-09-30T17:00:00.000Z'),
            nextMonthStart: MONTH_START,
          }),
        ).resolves.toEqual([memberHex(1)]);
      });

      it('answers an empty list when nobody was charged in the month', async () => {
        await h.insert({
          ledger: [charge(1, 1, { purchased_at: BEFORE, observed_at: BEFORE })],
        });
        await expect(h.port().listChargedMemberIds(MONTH)).resolves.toEqual([]);
      });
    });

    describe('countChargedMembers', () => {
      /** Every member any case stores, all charged. */
      const allCharged = () =>
        [0x0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => memberHex(n));

      it.each(memberCases.map((c) => [c.title, c] as const))(
        'among the members: %s',
        async (_title, c) => {
          await h.insert({ memberships: c.rows(membership) });
          await expect(
            h.port().countChargedMembers(c.members(), allCharged()),
          ).resolves.toBe(c.count);
        },
      );

      it('counts the memberships of the charged members, each through its own id, not one between them', async () => {
        await h.insert({ memberships: memberRows(membership) });
        await expect(
          h.port().countChargedMembers({}, [memberHex(4), memberHex(2)]),
        ).resolves.toBe(2);
      });

      it('counts none for a charged member with no membership, below every stored member', async () => {
        await h.insert({ memberships: memberRows(membership) });
        await expect(
          h.port().countChargedMembers({}, [memberHex(0)]),
        ).resolves.toBe(0);
      });

      it('counts none for an empty list of charged members', async () => {
        await h.insert({ memberships: memberRows(membership) });
        await expect(h.port().countChargedMembers({}, [])).resolves.toBe(0);
      });

      it("counts the list's members and the charged members both: a row in one list alone is not counted", async () => {
        await h.insert({
          memberships: [
            membership(1),
            membership(4),
            membership(2),
            membership(3),
          ],
        });
        await expect(
          h
            .port()
            .countChargedMembers(
              { memberIds: [memberHex(1), memberHex(2), memberHex(3)] },
              [memberHex(2), memberHex(3), memberHex(4)],
            ),
        ).resolves.toBe(2);
      });

      const statusRows = () => [
        membership(1, { status: 'Active' }),
        membership(2, { status: 'cancelled' }),
        membership(3, { status: 'expired' }),
        membership(5, { status: undefined }),
        membership(4, { status: 'active' }),
      ];

      it('with a status, counts only the memberships in it, as stored', async () => {
        await h.insert({ memberships: statusRows() });
        await expect(
          h.port().countChargedMembers({ status: 'active' }, allCharged()),
        ).resolves.toBe(1);
        await expect(
          h.port().countChargedMembers({ status: 'expired' }, allCharged()),
        ).resolves.toBe(1);
      });

      it('with no status, counts every status', async () => {
        await h.insert({ memberships: statusRows() });
        await expect(
          h.port().countChargedMembers({}, allCharged()),
        ).resolves.toBe(5);
      });

      it('with a status and every other criterion: a row that misses one alone is not counted', async () => {
        const on2 = { will_renew: false, tier_id: h.idOf(tierHex(2)) };
        await h.insert({
          memberships: [
            membership(2, { ...on2, status: 'cancelled' }),
            membership(3, { ...on2, will_renew: true }),
            membership(5, { ...on2, tier_id: h.idOf(tierHex(1)) }),
            membership(6, on2),
            membership(1, on2),
          ],
        });
        await expect(
          h.port().countChargedMembers(
            {
              status: 'active',
              renews: false,
              tierId: tierHex(2),
              memberIds: [
                memberHex(1),
                memberHex(2),
                memberHex(3),
                memberHex(5),
              ],
            },
            allCharged(),
          ),
        ).resolves.toBe(1);
      });
    });

    it('rejects, never throws, when an id given is no id', async () => {
      const port = h.port();
      const calls: Array<[string, () => Promise<unknown>]> = [
        [
          'countLeftInMonth tierId',
          () => port.countLeftInMonth({ tierId: 'not-an-id' }, MONTH),
        ],
        [
          'countLeftInMonth memberIds',
          () => port.countLeftInMonth({ memberIds: ['not-an-id'] }, MONTH),
        ],
        [
          'countChargedMembers tierId',
          () =>
            port.countChargedMembers({ tierId: 'not-an-id' }, [memberHex(1)]),
        ],
        [
          'countChargedMembers memberIds',
          () =>
            port.countChargedMembers({ memberIds: ['not-an-id'] }, [
              memberHex(1),
            ]),
        ],
        [
          'countChargedMembers charged ids',
          () => port.countChargedMembers({}, ['not-an-id']),
        ],
      ];
      for (const [label, call] of calls) {
        let returned: unknown;
        expect({
          label,
          threw: threwAtOnce(() => (returned = call())),
        }).toEqual({ label, threw: false });
        const error = await failureOf(() => returned);
        expect({ label, rejected: error !== ANSWERED }).toEqual({
          label,
          rejected: true,
        });
      }
    });

    it("rejects from every method when the database fails, never a zero, an empty list or 'missing'", async () => {
      await h.insert({
        memberships: [leftInMonth(1), membership(2)],
        ledger: [charge(1, 2)],
      });
      const port = h.brokenPort();
      const calls: Array<[string, () => Promise<unknown>]> = [
        ['listLedgerIndexes', () => port.listLedgerIndexes()],
        ['countLeftInMonth', () => port.countLeftInMonth({}, MONTH)],
        [
          'countLeftInMonth among members',
          () =>
            port.countLeftInMonth(
              { renews: false, tierId: tierHex(1), memberIds: [memberHex(1)] },
              MONTH,
            ),
        ],
        ['listChargedMemberIds', () => port.listChargedMemberIds(MONTH)],
        [
          'countChargedMembers',
          () => port.countChargedMembers({}, [memberHex(2)]),
        ],
        [
          'countChargedMembers among members',
          () =>
            port.countChargedMembers(
              {
                status: 'active',
                renews: true,
                tierId: tierHex(1),
                memberIds: [memberHex(2)],
              },
              [memberHex(2)],
            ),
        ],
      ];
      for (const [label, call] of calls) {
        const error = await failureOf(call);
        expect({ label, down: h.isStoreDownError(error) }).toEqual({
          label,
          down: true,
        });
      }
    });
  });
}
