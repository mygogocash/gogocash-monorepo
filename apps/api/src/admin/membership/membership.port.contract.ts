import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { AdminCountrySet } from '../scope/admin-geo-scope';
import type {
  MembershipCriteria,
  MembershipPort,
  NewMembershipTier,
} from './membership.port';

/**
 * The contract every `MembershipPort` adapter keeps (#6402 Part 21). The
 * MongoDB adapter runs it on a real replica set and on in-memory stand-ins for
 * its models (CI); a later store runs the same suite.
 *
 * Every read and write meets decoys: for each condition of a method, a row
 * that differs from a wanted row in that condition alone, which the call must
 * leave out or leave alone; for each list value, a row that matches through
 * that value alone. A row asked for by id has a twin under another id stored
 * BEFORE it, and an id no row has sits between two stored rows, so a dropped
 * or widened id clause takes a row. Each write is checked inside a run that
 * commits, and inside a run that fails after it, which must leave the store
 * as it was. A store failure is a rejection from every method, never an empty
 * list, a null, a zero or `false`.
 *
 * Rows keep the store's own values: an id is the store's id (`idOf`), so the
 * answers and the audit event built from a row are the same on every store.
 */

type Row = Record<string, unknown>;

export interface MembershipContractHarness {
  port(): MembershipPort;
  /** The transaction port of the same store. */
  transactions(): TransactionPort;
  /** Empties the tiers, the memberships and the members. */
  reset(): Promise<void>;
  /** Stores rows outside the port, as given (ids as `idOf` makes them). */
  insert(rows: {
    tiers?: Row[];
    memberships?: Row[];
    members?: Row[];
  }): Promise<void>;
  /** A tier as stored, every field (its fence included), read outside any run, or null. */
  storedTier(hex: string): Promise<Row | null>;
  /** The 24-hex ids of every stored tier, sorted. */
  storedTierIds(): Promise<string[]>;
  /** A membership as stored, by its own id, read outside any run, or null. */
  storedMembership(hex: string): Promise<Row | null>;
  /** The store's own id for a 24-hex string. */
  idOf(hex: string): unknown;
  /** The 24 hex characters of a store id. */
  hexOf(id: unknown): string;
  /** A 24-hex id, zero-padded, so numeric order and byte order agree. */
  idAt(n: number): string;
  /** A port whose database fails every read and every write. */
  brokenPort(): MembershipPort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
  /** True on stores that omit Mongoose's `__v` version key (e.g. Postgres). */
  readonly omitVersion?: boolean;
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

const SEEDED = new Date('2026-10-01T05:00:00.000Z');
const ENDED = new Date('2026-11-01T05:00:00.000Z');
/** The `createdSince` bound of the criteria cases. */
const SINCE = new Date('2026-10-15T05:00:00.000Z');
const at = (ms: number) => new Date(SINCE.getTime() + ms);

export function describeMembershipPortContract(
  name: string,
  harness: () => MembershipContractHarness,
): void {
  describe(`MembershipPort contract: ${name}`, () => {
    let h: MembershipContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const tierHex = (n: number) => h.idAt(0x100 + n);
    const memberHex = (n: number) => h.idAt(0x200 + n);
    const membershipHex = (n: number) => h.idAt(0x300 + n);

    /**
     * A stored tier. `fields` are its fields besides the id; two tiers built
     * from the same `fields` differ in their id alone.
     */
    const tier = (n: number, fields: Row = {}): Row => ({
      _id: h.idOf(tierHex(n)),
      name: 'Gold',
      price: 199,
      currency: 'THB',
      benefits: ['Perk A', 'Perk B'],
      cashback_bonus_percent: 2,
      is_active: true,
      sort_order: 1,
      createdAt: SEEDED,
      updatedAt: SEEDED,
      ...(h.omitVersion ? {} : { __v: 0 }),
      ...fields,
    });

    /** A stored member (a `users` row). */
    const member = (n: number, fields: Row = {}): Row => ({
      _id: h.idOf(memberHex(n)),
      email: `member.${n}@example.invalid`,
      username: `member_${n}`,
      market: 'TH',
      ...fields,
    });

    /**
     * Member `n`'s stored membership (its own id is `membershipHex(n)`), an
     * active admin one on tier 1. Two built from the same `fields` differ in
     * their ids and their member alone.
     */
    const membership = (n: number, fields: Row = {}): Row => ({
      _id: h.idOf(membershipHex(n)),
      user_id: h.idOf(memberHex(n)),
      tier_id: h.idOf(tierHex(1)),
      tier_assignment_started_at: SEEDED,
      status: 'active',
      start_date: SEEDED,
      end_date: ENDED,
      cancelled_at: null,
      cancellation_reason: null,
      source: 'admin',
      createdAt: SEEDED,
      updatedAt: SEEDED,
      ...(h.omitVersion ? {} : { __v: 0 }),
      ...fields,
    });

    const withoutField = (row: Row, field: string): Row => {
      const copy = { ...row };
      delete copy[field];
      return copy;
    };

    const required: NewMembershipTier = { name: 'Basic' };

    /** `work` in one run of the store's transaction port. */
    const inRun = <T>(work: (tx: TransactionToken) => Promise<T>) =>
      h.transactions().run(work);

    /** `work` in a run that then fails: the run must leave nothing. */
    async function inFailedRun(
      work: (tx: TransactionToken) => Promise<unknown>,
    ): Promise<void> {
      const boom = new Error('the run fails after the write');
      await expect(
        inRun(async (tx) => {
          await work(tx);
          throw boom;
        }),
      ).rejects.toBe(boom);
    }

    /** The membership numbers a list answered, from each row's own id. */
    const numbersOf = (rows: readonly Row[]) =>
      rows.map((row) => parseInt(h.hexOf(row._id), 16) - 0x300);

    describe('listTiersInOrder', () => {
      it('answers every tier, lowest sort order first, each whole with every stored field but the fence', async () => {
        const last = tier(1, { sort_order: 3, legacy_note: 'kept' });
        const first = tier(2, { sort_order: 1, assignment_fence: 4 });
        const middle = tier(3, { sort_order: 2 });
        await h.insert({ tiers: [last, first, middle] });

        const listed = await h.port().listTiersInOrder();

        expectPlainRow(listed);
        expect(listed).toStrictEqual([
          withoutField(first, 'assignment_fence'),
          middle,
          last,
        ]);
      });

      it('puts a tier with no stored sort order ahead of every ordered one, and orders numbers, not text', async () => {
        const two = tier(1, { sort_order: 2 });
        const ten = tier(2, { sort_order: 10 });
        const unordered = withoutField(tier(3), 'sort_order');
        const zero = tier(4, { sort_order: 0 });
        await h.insert({ tiers: [ten, two, unordered, zero] });

        const listed = await h.port().listTiersInOrder();

        expect(listed.map((row) => h.hexOf(row._id))).toEqual([
          tierHex(3),
          tierHex(4),
          tierHex(1),
          tierHex(2),
        ]);
      });

      it('answers an empty list when there is no tier', async () => {
        await expect(h.port().listTiersInOrder()).resolves.toEqual([]);
      });
    });

    describe('createTier', () => {
      it('stores a new tier with the store defaults, its id and its stamps, and answers it as stored', async () => {
        const before = Date.now();
        const created = await inRun((tx) => h.port().createTier(required, tx));

        expectPlainRow(created);
        expect(created).toEqual(
          expect.objectContaining({
            name: 'Basic',
            price: 0,
            currency: 'THB',
            benefits: [],
            cashback_bonus_percent: 0,
            is_active: true,
            sort_order: 0,
          }),
        );
        expect(created).not.toHaveProperty('assignment_fence');
        expect(created.createdAt).toBeInstanceOf(Date);
        expect((created.createdAt as Date).getTime()).toBeGreaterThanOrEqual(
          before,
        );
        expect(created.updatedAt).toEqual(created.createdAt);
        const hex = h.hexOf(created._id);
        expect(await h.storedTier(hex)).toStrictEqual(created);
        expect(await h.storedTierIds()).toEqual([hex]);
      });

      it('keeps every field the admin sent', async () => {
        const full: NewMembershipTier = {
          name: 'Platinum',
          price: 0,
          currency: 'USD',
          benefits: ['A', 'B'],
          cashback_bonus_percent: 5,
          is_active: false,
          sort_order: 7,
        };
        const created = await inRun((tx) => h.port().createTier(full, tx));

        expect(created).toEqual(expect.objectContaining(full));
        expect(await h.storedTier(h.hexOf(created._id))).toStrictEqual(created);
      });

      it('adds a tier beside the stored ones and changes none of them', async () => {
        const kept = tier(1, { assignment_fence: 2 });
        await h.insert({ tiers: [kept] });

        const created = await inRun((tx) => h.port().createTier(required, tx));

        expect(await h.storedTierIds()).toEqual(
          [tierHex(1), h.hexOf(created._id)].sort(),
        );
        expect(await h.storedTier(tierHex(1))).toStrictEqual(kept);
      });

      it('a create in a run that fails after it stores nothing', async () => {
        await inFailedRun((tx) => h.port().createTier(required, tx));
        expect(await h.storedTierIds()).toEqual([]);
      });

      it('refuses a tier with no name and stores nothing, where the same tier with one is stored', async () => {
        const error = await failureOf(() =>
          inRun((tx) =>
            h
              .port()
              .createTier({ price: 5 } as unknown as NewMembershipTier, tx),
          ),
        );
        expect(error).not.toBe(ANSWERED);
        expect(error).toBeInstanceOf(Error);
        expect(h.isStoreDownError(error)).toBe(false);
        expect(await h.storedTierIds()).toEqual([]);
        // The control: the same tier with a name is stored.
        const created = await inRun((tx) =>
          h.port().createTier({ name: 'Named', price: 5 }, tx),
        );
        expect(await h.storedTierIds()).toEqual([h.hexOf(created._id)]);
      });
    });

    describe('findTierById', () => {
      it('answers the tier with this id, whole but the fence, and not its twin under another id', async () => {
        const wanted = tier(1, { legacy_note: 'kept', assignment_fence: 3 });
        const twin = tier(2, { legacy_note: 'kept', assignment_fence: 3 });
        // The twin is stored first: a read that takes its first match would
        // take it if the _id clause were dropped or widened downwards.
        await h.insert({ tiers: [twin, wanted] });

        const outside = await h.port().findTierById(tierHex(1));
        const inside = await inRun((tx) =>
          h.port().findTierById(tierHex(1), tx),
        );

        expectPlainRow(outside);
        expectPlainRow(inside);
        expect(outside).toStrictEqual(withoutField(wanted, 'assignment_fence'));
        expect(inside).toStrictEqual(withoutField(wanted, 'assignment_fence'));
      });

      it('answers null for an id no tier has, with a tier stored on each side of it', async () => {
        // A read whose _id clause were widened to a range ($gte or $lte)
        // would take the tier above or below the id asked for.
        await h.insert({ tiers: [tier(1), tier(3)] });

        await expect(h.port().findTierById(tierHex(2))).resolves.toBeNull();
        await expect(
          inRun((tx) => h.port().findTierById(tierHex(2), tx)),
        ).resolves.toBeNull();
      });

      it("a read with the token sees the run's own write; a read without it sees only what is committed", async () => {
        await h.insert({ tiers: [tier(1, { price: 100 })] });

        const seen = await inRun(async (tx) => {
          await h.port().findByIdAndUpdate(tierHex(1), { price: 250 }, tx);
          return {
            inside: (await h.port().findTierById(tierHex(1), tx))?.price,
            outside: (await h.port().findTierById(tierHex(1)))?.price,
          };
        });

        expect(seen).toEqual({ inside: 250, outside: 100 });
        expect((await h.port().findTierById(tierHex(1)))?.price).toBe(250);
      });
    });

    describe('findByIdAndUpdate', () => {
      it("sets only the patch's fields on the tier with this id, moves its updatedAt and answers it after the write; its twin is left alone", async () => {
        const target = tier(1, { assignment_fence: 2 });
        const twin = tier(2, { assignment_fence: 2 });
        // The twin is stored first: a write that acts on its first match
        // would take it if the _id clause were dropped or widened downwards.
        await h.insert({ tiers: [twin, target] });
        const before = Date.now();

        const updated = await inRun((tx) =>
          h
            .port()
            .findByIdAndUpdate(
              tierHex(1),
              { name: 'Gold Renamed', price: 0 },
              tx,
            ),
        );

        expectPlainRow(updated);
        const expected = {
          ...withoutField(target, 'assignment_fence'),
          name: 'Gold Renamed',
          price: 0,
          updatedAt: updated?.updatedAt,
        };
        expect(updated).toStrictEqual(expected);
        const stamp = updated?.updatedAt;
        expect(stamp).toBeInstanceOf(Date);
        expect(stamp instanceof Date && stamp.getTime() >= before).toBe(true);
        expect(await h.storedTier(tierHex(1))).toStrictEqual({
          ...expected,
          assignment_fence: 2,
        });
        expect(await h.storedTier(tierHex(2))).toStrictEqual(twin);
      });

      it('sets a list, a zero and a false value as given', async () => {
        await h.insert({ tiers: [tier(1)] });

        const updated = await inRun((tx) =>
          h
            .port()
            .findByIdAndUpdate(
              tierHex(1),
              { benefits: [], cashback_bonus_percent: 0, is_active: false },
              tx,
            ),
        );

        const set = {
          benefits: [],
          cashback_bonus_percent: 0,
          is_active: false,
        };
        expect(updated).toEqual(expect.objectContaining(set));
        expect(await h.storedTier(tierHex(1))).toEqual(
          expect.objectContaining(set),
        );
      });

      it('an empty patch moves only updatedAt and answers the tier', async () => {
        const target = tier(1);
        await h.insert({ tiers: [target] });

        const updated = await inRun((tx) =>
          h.port().findByIdAndUpdate(tierHex(1), {}, tx),
        );

        expect(updated).toStrictEqual({
          ...target,
          updatedAt: updated?.updatedAt,
        });
        expect(updated?.updatedAt).not.toEqual(SEEDED);
      });

      it('answers null for an id no tier has and writes nothing, with a tier stored on each side of it', async () => {
        // An update whose _id clause were widened to a range ($gte or $lte)
        // would take the tier above or below the id asked for.
        const below = tier(1);
        const above = tier(3);
        await h.insert({ tiers: [below, above] });

        await expect(
          inRun((tx) =>
            h.port().findByIdAndUpdate(tierHex(2), { price: 1 }, tx),
          ),
        ).resolves.toBeNull();
        expect(await h.storedTierIds()).toEqual([tierHex(1), tierHex(3)]);
        expect(await h.storedTier(tierHex(1))).toStrictEqual(below);
        expect(await h.storedTier(tierHex(3))).toStrictEqual(above);
      });

      it('an update in a run that fails after it leaves the tier as it was', async () => {
        const kept = tier(1);
        await h.insert({ tiers: [kept] });

        await inFailedRun((tx) =>
          h.port().findByIdAndUpdate(tierHex(1), { price: 1 }, tx),
        );

        expect(await h.storedTier(tierHex(1))).toStrictEqual(kept);
      });
    });

    describe('deleteTierById', () => {
      it('deletes the tier with this id and answers 1; its twin stays', async () => {
        const twin = tier(2);
        // Stored first, as the update's twin is.
        await h.insert({ tiers: [twin, tier(1)] });

        await expect(
          inRun((tx) => h.port().deleteTierById(tierHex(1), tx)),
        ).resolves.toBe(1);

        expect(await h.storedTierIds()).toEqual([tierHex(2)]);
        expect(await h.storedTier(tierHex(2))).toStrictEqual(twin);
      });

      it('answers 0 for an id no tier has and deletes nothing, with a tier stored on each side of it', async () => {
        await h.insert({ tiers: [tier(1), tier(3)] });

        await expect(
          inRun((tx) => h.port().deleteTierById(tierHex(2), tx)),
        ).resolves.toBe(0);

        expect(await h.storedTierIds()).toEqual([tierHex(1), tierHex(3)]);
      });

      it('a delete in a run that fails after it keeps the tier', async () => {
        const kept = tier(1);
        await h.insert({ tiers: [kept] });

        await inFailedRun((tx) => h.port().deleteTierById(tierHex(1), tx));

        expect(await h.storedTier(tierHex(1))).toStrictEqual(kept);
      });
    });

    describe('bumpAssignmentFence', () => {
      it('adds one to the fence of the tier with this id, answers 1 and changes nothing else, updatedAt included; its twin is left alone', async () => {
        const target = tier(1, { assignment_fence: 4 });
        const twin = tier(2, { assignment_fence: 4 });
        // The twin is stored first, as the update's is.
        await h.insert({ tiers: [twin, target] });

        await expect(
          inRun((tx) => h.port().bumpAssignmentFence(tierHex(1), tx)),
        ).resolves.toBe(1);

        expect(await h.storedTier(tierHex(1))).toStrictEqual({
          ...target,
          assignment_fence: 5,
        });
        expect(await h.storedTier(tierHex(2))).toStrictEqual(twin);
      });

      it('starts the fence of a tier that stores none at 1, and two bumps in one run add two', async () => {
        await h.insert({ tiers: [tier(1)] });

        await inRun(async (tx) => {
          await h.port().bumpAssignmentFence(tierHex(1), tx);
          await h.port().bumpAssignmentFence(tierHex(1), tx);
        });
        expect((await h.storedTier(tierHex(1)))?.assignment_fence).toBe(2);
      });

      it('answers 0 for an id no tier has and writes nothing, with a tier stored on each side of it', async () => {
        const below = tier(1);
        const above = tier(3);
        await h.insert({ tiers: [below, above] });

        await expect(
          inRun((tx) => h.port().bumpAssignmentFence(tierHex(2), tx)),
        ).resolves.toBe(0);

        expect(await h.storedTier(tierHex(1))).toStrictEqual(below);
        expect(await h.storedTier(tierHex(3))).toStrictEqual(above);
      });

      it('a bump in a run that fails after it leaves the fence as it was', async () => {
        const kept = tier(1, { assignment_fence: 4 });
        await h.insert({ tiers: [kept] });

        await inFailedRun((tx) => h.port().bumpAssignmentFence(tierHex(1), tx));

        expect(await h.storedTier(tierHex(1))).toStrictEqual(kept);
      });
    });

    /**
     * The criteria cases a count and a list each meet on their own. Each
     * stores wanted rows and, for each condition, decoys that differ from a
     * wanted row in that condition alone; `wanted` names the memberships the
     * criteria match.
     */
    type CriteriaCase = {
      title: string;
      criteria: () => MembershipCriteria;
      rows: () => Row[];
      wanted: number[];
    };
    const criteriaCases: CriteriaCase[] = [
      {
        title: 'no criteria: every membership, whatever it stores',
        criteria: () => ({}),
        rows: () => [
          membership(1),
          membership(2, { status: 'expired', source: 'revenuecat' }),
          withoutField(membership(3), 'status'),
          membership(4, { tier_id: h.idOf(tierHex(9)) }),
        ],
        wanted: [1, 2, 3, 4],
      },
      {
        title:
          'a status: only that status as stored, not another case, another status or none',
        criteria: () => ({ status: 'cancelled' }),
        rows: () => [
          membership(1, { status: 'cancelled' }),
          membership(2, { status: 'active' }),
          membership(3, { status: 'Cancelled' }),
          withoutField(membership(4), 'status'),
          membership(5, { status: 'cancelled' }),
          membership(6, { status: 'expired' }),
        ],
        wanted: [1, 5],
      },
      {
        title: 'renews: only a membership whose will_renew is true',
        criteria: () => ({ renews: true }),
        rows: () => [
          membership(1, { will_renew: true }),
          membership(2, { will_renew: false }),
          membership(3, { will_renew: null }),
          membership(4),
          membership(5, { will_renew: true }),
        ],
        wanted: [1, 5],
      },
      {
        title:
          'does not renew: false, null and a will_renew not stored, never true',
        criteria: () => ({ renews: false }),
        rows: () => [
          membership(1, { will_renew: true }),
          membership(2, { will_renew: false }),
          membership(3, { will_renew: null }),
          membership(4),
          membership(5, { will_renew: true }),
        ],
        wanted: [2, 3, 4],
      },
      {
        title:
          'a tier: only that tier, not the tiers whose ids sit on each side of it',
        criteria: () => ({ tierId: tierHex(2) }),
        rows: () => [
          membership(1, { tier_id: h.idOf(tierHex(1)) }),
          membership(2, { tier_id: h.idOf(tierHex(2)) }),
          membership(3, { tier_id: h.idOf(tierHex(3)) }),
          membership(4, { tier_id: h.idOf(tierHex(2)) }),
          withoutField(membership(5), 'tier_id'),
        ],
        wanted: [2, 4],
      },
      {
        title:
          'members: each one listed, not a member between, below or above them',
        criteria: () => ({ memberIds: [memberHex(2), memberHex(4)] }),
        rows: () => [1, 2, 3, 4, 5].map((n) => membership(n)),
        wanted: [2, 4],
      },
      {
        title: 'members: a list of one member matches that member alone',
        criteria: () => ({ memberIds: [memberHex(3)] }),
        rows: () => [1, 2, 3, 4, 5].map((n) => membership(n)),
        wanted: [3],
      },
      {
        title: 'members: an empty list matches no membership',
        criteria: () => ({ memberIds: [] }),
        rows: () => [1, 2, 3].map((n) => membership(n)),
        wanted: [],
      },
      {
        title:
          'created since: at the instant and after, not a millisecond before, nor a row with no stamp',
        criteria: () => ({ createdSince: SINCE }),
        rows: () => [
          membership(1, { createdAt: at(-1) }),
          membership(2, { createdAt: at(0) }),
          membership(3, { createdAt: at(1) }),
          membership(4, { createdAt: null }),
          withoutField(membership(5), 'createdAt'),
          membership(6, { createdAt: at(-86_400_000) }),
        ],
        wanted: [2, 3],
      },
      {
        title:
          "the stats' criteria: every clause holds, and a decoy that fails one alone is left out",
        criteria: () => ({
          memberIds: [memberHex(1), memberHex(3), memberHex(5)],
          status: 'active',
          createdSince: SINCE,
        }),
        rows: () => [
          membership(1, { createdAt: at(0) }),
          // Not a listed member.
          membership(2, { createdAt: at(0) }),
          // Another status.
          membership(3, { createdAt: at(5), status: 'expired' }),
          // Created a millisecond before.
          membership(5, { createdAt: at(-1) }),
          membership(7, { createdAt: at(9) }),
        ],
        wanted: [1],
      },
      {
        title:
          "the list's criteria: every clause holds, and a decoy that fails one alone is left out",
        criteria: () => ({
          status: 'active',
          renews: false,
          tierId: tierHex(2),
          memberIds: [
            memberHex(1),
            memberHex(3),
            memberHex(5),
            memberHex(7),
            memberHex(9),
          ],
        }),
        rows: () => {
          const wanted = { tier_id: h.idOf(tierHex(2)), will_renew: false };
          return [
            membership(1, wanted),
            // Another status.
            membership(3, { ...wanted, status: 'cancelled' }),
            // Renews.
            membership(5, { ...wanted, will_renew: true }),
            // Another tier.
            membership(7, { ...wanted, tier_id: h.idOf(tierHex(3)) }),
            // Not a listed member.
            membership(8, wanted),
            // Matches through a will_renew that is not stored.
            withoutField(membership(9, wanted), 'will_renew'),
          ];
        },
        wanted: [1, 9],
      },
    ];

    describe('countDocuments', () => {
      it.each(criteriaCases.map((c) => [c.title, c] as const))(
        '%s',
        async (_title, c) => {
          await h.insert({ memberships: c.rows() });

          await expect(h.port().countDocuments(c.criteria())).resolves.toBe(
            c.wanted.length,
          );
          await expect(
            h.port().countDocuments(c.criteria(), { bounded: true }),
          ).resolves.toBe(c.wanted.length);
          await expect(
            inRun((tx) => h.port().countDocuments(c.criteria(), { tx })),
          ).resolves.toBe(c.wanted.length);
        },
      );

      it("a count with the token sees the run's own write; a count without it sees only what is committed", async () => {
        await h.insert({
          tiers: [tier(1), tier(2)],
          memberships: [
            membership(1),
            membership(2, { tier_id: h.idOf(tierHex(2)) }),
          ],
        });
        const onTier2 = { tierId: tierHex(2), status: 'active' };

        const seen = await inRun(async (tx) => {
          await h.port().assignTier(memberHex(1), tierHex(2), tx);
          return {
            inside: await h.port().countDocuments(onTier2, { tx }),
            outside: await h.port().countDocuments(onTier2),
          };
        });

        expect(seen).toEqual({ inside: 2, outside: 1 });
        await expect(h.port().countDocuments(onTier2)).resolves.toBe(2);
      });
    });

    describe('listNewestFirst', () => {
      it.each(criteriaCases.map((c) => [c.title, c] as const))(
        '%s',
        async (_title, c) => {
          await h.insert({ memberships: c.rows() });

          const listed = await h
            .port()
            .listNewestFirst(c.criteria(), { skip: 0, limit: 50 });

          expect(numbersOf(listed).sort((a, b) => a - b)).toEqual(c.wanted);
        },
      );

      it('answers each row whole, its member and its tier filled in with only the fields the list shows', async () => {
        const stored = membership(1, {
          will_renew: true,
          provider_status: 'kept',
        });
        await h.insert({
          tiers: [tier(1, { assignment_fence: 3 })],
          members: [member(1, { phone: '+66000000000' })],
          memberships: [stored],
        });

        const [row] = await h.port().listNewestFirst({}, { skip: 0, limit: 5 });

        expectPlainRow(row);
        expect(row).toStrictEqual({
          ...stored,
          user_id: {
            _id: h.idOf(memberHex(1)),
            email: 'member.1@example.invalid',
            username: 'member_1',
          },
          tier_id: {
            _id: h.idOf(tierHex(1)),
            name: 'Gold',
            price: 199,
            currency: 'THB',
          },
        });
      });

      it('fills in only the fields a member or a tier stores, and null for a member or a tier no row has', async () => {
        await h.insert({
          tiers: [withoutField(tier(1), 'currency')],
          members: [withoutField(member(1), 'username')],
          memberships: [
            membership(1, { createdAt: at(2) }),
            membership(2, { tier_id: h.idOf(tierHex(4)), createdAt: at(1) }),
          ],
        });

        const rows = await h.port().listNewestFirst({}, { skip: 0, limit: 5 });

        expect(rows.map((row) => [row.user_id, row.tier_id])).toStrictEqual([
          [
            { _id: h.idOf(memberHex(1)), email: 'member.1@example.invalid' },
            { _id: h.idOf(tierHex(1)), name: 'Gold', price: 199 },
          ],
          [null, null],
        ]);
      });

      it('answers newest first, then passes over `skip` rows and answers at most `limit`', async () => {
        await h.insert({
          memberships: [3, 1, 5, 2, 4].map((n) =>
            membership(n, { createdAt: at(n * 1000) }),
          ),
        });

        const page = (skip: number, limit: number) =>
          h
            .port()
            .listNewestFirst({}, { skip, limit })
            .then((rows) => numbersOf(rows));

        await expect(page(0, 10)).resolves.toEqual([5, 4, 3, 2, 1]);
        await expect(page(1, 2)).resolves.toEqual([4, 3]);
        await expect(page(3, 1)).resolves.toEqual([2]);
        await expect(page(4, 3)).resolves.toEqual([1]);
        await expect(page(5, 3)).resolves.toEqual([]);
      });
    });

    describe('assignTier', () => {
      it("moves the member's admin membership onto the tier, stamps the store's clock and answers it after the write with its tier filled in; the twin of another member is left alone", async () => {
        const twin = membership(0);
        const target = membership(1);
        // The twin is stored first: a write that acts on its first match
        // would take it if the member clause were dropped or widened.
        await h.insert({
          tiers: [
            tier(1),
            tier(2, { name: 'Platinum', price: 399, assignment_fence: 1 }),
          ],
          memberships: [twin, target],
        });
        const before = Date.now();

        const assigned = await inRun((tx) =>
          h.port().assignTier(memberHex(1), tierHex(2), tx),
        );
        const after = Date.now();

        expectPlainRow(assigned);
        const stamp = assigned?.tier_assignment_started_at as Date;
        expect(stamp).toBeInstanceOf(Date);
        // The store's clock: allow a second of skew from this host's.
        expect(stamp.getTime()).toBeGreaterThanOrEqual(before - 1000);
        expect(stamp.getTime()).toBeLessThanOrEqual(after + 1000);
        expect(assigned).toStrictEqual({
          ...target,
          tier_id: {
            _id: h.idOf(tierHex(2)),
            name: 'Platinum',
            price: 399,
            currency: 'THB',
          },
          tier_assignment_started_at: stamp,
          updatedAt: assigned?.updatedAt,
        });
        expect(await h.storedMembership(membershipHex(1))).toStrictEqual({
          ...target,
          tier_id: h.idOf(tierHex(2)),
          tier_assignment_started_at: stamp,
          updatedAt: assigned?.updatedAt,
        });
        expect(await h.storedMembership(membershipHex(0))).toStrictEqual(twin);
      });

      it('keeps the stamp of a membership already on that tier', async () => {
        await h.insert({ tiers: [tier(1)], memberships: [membership(1)] });

        const assigned = await inRun((tx) =>
          h.port().assignTier(memberHex(1), tierHex(1), tx),
        );

        expect(assigned?.tier_assignment_started_at).toEqual(SEEDED);
        expect(
          (await h.storedMembership(membershipHex(1)))
            ?.tier_assignment_started_at,
        ).toEqual(SEEDED);
      });

      it.each([
        ['admin', { source: 'admin' }],
        ['null', { source: null }],
      ] as const)(
        'moves a membership whose source is %s',
        async (_label, fields) => {
          await h.insert({
            tiers: [tier(1), tier(2)],
            memberships: [membership(1, fields)],
          });

          const assigned = await inRun((tx) =>
            h.port().assignTier(memberHex(1), tierHex(2), tx),
          );

          expect(h.hexOf((assigned as { tier_id: Row }).tier_id._id)).toBe(
            tierHex(2),
          );
        },
      );

      it('moves a membership that stores no source', async () => {
        await h.insert({
          tiers: [tier(1), tier(2)],
          memberships: [withoutField(membership(1), 'source')],
        });

        const assigned = await inRun((tx) =>
          h.port().assignTier(memberHex(1), tierHex(2), tx),
        );

        expect(h.hexOf((assigned as { tier_id: Row }).tier_id._id)).toBe(
          tierHex(2),
        );
      });

      it('answers null for a RevenueCat membership and leaves it as it was', async () => {
        const managed = membership(1, { source: 'revenuecat' });
        await h.insert({ tiers: [tier(1), tier(2)], memberships: [managed] });

        await expect(
          inRun((tx) => h.port().assignTier(memberHex(1), tierHex(2), tx)),
        ).resolves.toBeNull();
        expect(await h.storedMembership(membershipHex(1))).toStrictEqual(
          managed,
        );
      });

      it('answers null for a member with no membership and writes nothing, with a member stored on each side of it', async () => {
        const below = membership(1);
        const above = membership(3);
        await h.insert({
          tiers: [tier(1), tier(2)],
          memberships: [below, above],
        });

        await expect(
          inRun((tx) => h.port().assignTier(memberHex(2), tierHex(2), tx)),
        ).resolves.toBeNull();
        expect(await h.storedMembership(membershipHex(1))).toStrictEqual(below);
        expect(await h.storedMembership(membershipHex(3))).toStrictEqual(above);
      });

      it('stores a tier id no tier has, and fills it in as null', async () => {
        await h.insert({ tiers: [tier(1)], memberships: [membership(1)] });

        const assigned = await inRun((tx) =>
          h.port().assignTier(memberHex(1), tierHex(7), tx),
        );

        expect(assigned?.tier_id).toBeNull();
        expect(
          h.hexOf((await h.storedMembership(membershipHex(1)))?.tier_id),
        ).toBe(tierHex(7));
      });

      it('an assignment in a run that fails after it leaves the membership as it was', async () => {
        const kept = membership(1);
        await h.insert({ tiers: [tier(1), tier(2)], memberships: [kept] });

        await inFailedRun((tx) =>
          h.port().assignTier(memberHex(1), tierHex(2), tx),
        );

        expect(await h.storedMembership(membershipHex(1))).toStrictEqual(kept);
      });
    });

    describe('cancel', () => {
      const AT = new Date('2026-11-20T05:00:00.000Z');

      it("cancels the member's admin membership at the given instant with the reason, and answers it after the write; the twin of another member is left alone", async () => {
        const twin = membership(0);
        const target = membership(1);
        // The twin is stored first, as the assignment's is.
        await h.insert({ memberships: [twin, target] });

        const cancelled = await h.port().cancel(memberHex(1), 'Moved away', AT);

        expectPlainRow(cancelled);
        const expected = {
          ...target,
          status: 'cancelled',
          cancelled_at: AT,
          cancellation_reason: 'Moved away',
          updatedAt: cancelled?.updatedAt,
        };
        expect(cancelled).toStrictEqual(expected);
        expect(cancelled?.updatedAt).not.toEqual(SEEDED);
        expect(await h.storedMembership(membershipHex(1))).toStrictEqual(
          expected,
        );
        expect(await h.storedMembership(membershipHex(0))).toStrictEqual(twin);
      });

      it.each([
        ['null', { source: null }],
        ['admin', { source: 'admin' }],
      ] as const)(
        'cancels a membership whose source is %s',
        async (_l, fields) => {
          await h.insert({ memberships: [membership(1, fields)] });

          const cancelled = await h.port().cancel(memberHex(1), 'Asked', AT);

          expect(cancelled?.status).toBe('cancelled');
        },
      );

      it('cancels a membership that stores no source', async () => {
        await h.insert({
          memberships: [withoutField(membership(1), 'source')],
        });

        const cancelled = await h.port().cancel(memberHex(1), 'Asked', AT);

        expect(cancelled?.status).toBe('cancelled');
      });

      it('answers null for a RevenueCat membership and leaves it as it was', async () => {
        const managed = membership(1, { source: 'revenuecat' });
        await h.insert({ memberships: [managed] });

        await expect(
          h.port().cancel(memberHex(1), 'Asked', AT),
        ).resolves.toBeNull();
        expect(await h.storedMembership(membershipHex(1))).toStrictEqual(
          managed,
        );
      });

      it('answers null for a member with no membership and writes nothing, with a member stored on each side of it', async () => {
        const below = membership(1);
        const above = membership(3);
        await h.insert({ memberships: [below, above] });

        await expect(
          h.port().cancel(memberHex(2), 'Asked', AT),
        ).resolves.toBeNull();
        expect(await h.storedMembership(membershipHex(1))).toStrictEqual(below);
        expect(await h.storedMembership(membershipHex(3))).toStrictEqual(above);
      });
    });

    describe('hasMembership', () => {
      it('is true for a member with a membership of any source', async () => {
        await h.insert({
          memberships: [
            membership(1, { source: 'revenuecat' }),
            membership(3, { status: 'expired' }),
          ],
        });

        await expect(h.port().hasMembership(memberHex(1))).resolves.toBe(true);
        await expect(h.port().hasMembership(memberHex(3))).resolves.toBe(true);
      });

      it('is false for a member with none, with a member stored on each side of it', async () => {
        await h.insert({ memberships: [membership(1), membership(3)] });

        await expect(h.port().hasMembership(memberHex(2))).resolves.toBe(false);
      });
    });

    describe('memberIdsInMarkets', () => {
      const ids = async (
        search: string | undefined,
        countrySet: AdminCountrySet,
      ) => {
        const unbounded = await h
          .port()
          .memberIdsInMarkets(search, countrySet, false);
        const bounded = await h
          .port()
          .memberIdsInMarkets(search, countrySet, true);
        expect([...bounded].sort()).toEqual([...unbounded].sort());
        return [...unbounded].sort();
      };
      const hexes = (...n: number[]) => n.map(memberHex).sort();

      it('with no search, every member in all markets, as 24 lower-case hex characters', async () => {
        await h.insert({
          members: [
            member(1),
            member(2, { market: 'VN' }),
            withoutField(member(3), 'market'),
          ],
        });

        const found = await ids(undefined, 'all');

        expect(found).toEqual(hexes(1, 2, 3));
        for (const id of found) expect(id).toMatch(/^[0-9a-f]{24}$/);
      });

      it('Thailand holds its own members and every member whose market is not stored or null, never another market, a lower-case or a blank one', async () => {
        await h.insert({
          members: [
            member(1, { market: 'TH' }),
            withoutField(member(2), 'market'),
            member(3, { market: null }),
            member(4, { market: 'VN' }),
            member(5, { market: 'th' }),
            member(6, { market: '' }),
            member(7, { market: 'TH' }),
          ],
        });

        await expect(ids(undefined, ['TH'])).resolves.toEqual(
          hexes(1, 2, 3, 7),
        );
      });

      it('a set without Thailand holds only its own markets, not a member whose market is not stored or null', async () => {
        await h.insert({
          members: [
            member(1, { market: 'VN' }),
            withoutField(member(2), 'market'),
            member(3, { market: null }),
            member(4, { market: 'TH' }),
            member(5, { market: 'SG' }),
            member(6, { market: 'vn' }),
          ],
        });

        await expect(ids(undefined, ['VN'])).resolves.toEqual(hexes(1));
        await expect(ids(undefined, ['VN', 'SG'])).resolves.toEqual(
          hexes(1, 5),
        );
      });

      it('a set with Thailand and another market holds both, and the members with no market', async () => {
        await h.insert({
          members: [
            member(1, { market: 'VN' }),
            withoutField(member(2), 'market'),
            member(3, { market: 'TH' }),
            member(4, { market: 'SG' }),
          ],
        });

        await expect(ids(undefined, ['VN', 'TH'])).resolves.toEqual(
          hexes(1, 2, 3),
        );
      });

      it('an empty set holds no member', async () => {
        await h.insert({
          members: [member(1), withoutField(member(2), 'market')],
        });

        await expect(ids(undefined, [])).resolves.toEqual([]);
        await expect(ids('member', [])).resolves.toEqual([]);
      });

      it('a search finds a member by email alone and by username alone, in any case, and not one that holds it in neither', async () => {
        await h.insert({
          members: [
            // Only the email holds "ann".
            member(1, { email: 'ANN@example.invalid', username: 'first' }),
            // Only the username holds it.
            member(2, { email: 'second@example.invalid', username: 'Joanne' }),
            // Neither does.
            member(3, { email: 'third@example.invalid', username: 'third' }),
            // No email or username stored at all.
            withoutField(withoutField(member(4), 'email'), 'username'),
          ],
        });

        await expect(ids('aNn', 'all')).resolves.toEqual(hexes(1, 2));
      });

      it('a search is literal text, trimmed: a regular-expression character matches only itself', async () => {
        await h.insert({
          members: [
            member(1, { email: 'a.b@example.invalid', username: 'one' }),
            member(2, { email: 'axb@example.invalid', username: 'two' }),
            member(3, { email: 'three@example.invalid', username: 'c+d' }),
            member(4, { email: 'four@example.invalid', username: 'ccd' }),
          ],
        });

        await expect(ids('  a.b  ', 'all')).resolves.toEqual(hexes(1));
        await expect(ids('c+d', 'all')).resolves.toEqual(hexes(3));
      });

      it('a search holds to the markets: a member that matches outside them, or in them without the text, is left out', async () => {
        await h.insert({
          members: [
            member(1, { username: 'ann_th', market: 'TH' }),
            member(2, { username: 'ann_vn', market: 'VN' }),
            member(3, { username: 'bob_th', market: 'TH' }),
            withoutField(member(4, { username: 'ann_none' }), 'market'),
            member(5, {
              email: 'ann@example.invalid',
              username: 'x',
              market: 'VN',
            }),
          ],
        });

        await expect(ids('ann', ['TH'])).resolves.toEqual(hexes(1, 4));
        await expect(ids('ann', ['VN'])).resolves.toEqual(hexes(2, 5));
      });
    });

    describe('memberInMarkets', () => {
      it('is true for a member in the markets, Thailand holding a member with no market, and false outside them, a lower-case or a blank market included', async () => {
        await h.insert({
          members: [
            member(1, { market: 'TH' }),
            withoutField(member(2), 'market'),
            member(3, { market: 'VN' }),
            member(4, { market: null }),
            member(5, { market: 'th' }),
            member(6, { market: '' }),
            member(7, { market: 'vn' }),
          ],
        });
        const inMarkets = (n: number, set: AdminCountrySet) =>
          h.port().memberInMarkets(memberHex(n), set);

        await expect(inMarkets(1, ['TH'])).resolves.toBe(true);
        await expect(inMarkets(2, ['TH'])).resolves.toBe(true);
        await expect(inMarkets(4, ['TH'])).resolves.toBe(true);
        await expect(inMarkets(3, ['TH'])).resolves.toBe(false);
        await expect(inMarkets(3, ['VN'])).resolves.toBe(true);
        await expect(inMarkets(1, ['VN'])).resolves.toBe(false);
        await expect(inMarkets(2, ['VN'])).resolves.toBe(false);
        await expect(inMarkets(4, ['VN'])).resolves.toBe(false);
        await expect(inMarkets(1, [])).resolves.toBe(false);
        await expect(inMarkets(3, 'all')).resolves.toBe(true);
        // A market is the code as stored: a lower-case or a blank one is in
        // no set, Thailand's included.
        for (const set of [['TH'], ['VN'], ['VN', 'TH']]) {
          for (const n of [5, 6, 7]) {
            await expect(inMarkets(n, set)).resolves.toBe(false);
          }
        }
      });

      it('is false for a member no row has, with a member in the markets stored on each side of it', async () => {
        await h.insert({ members: [member(1), member(3)] });

        await expect(
          h.port().memberInMarkets(memberHex(2), ['TH']),
        ).resolves.toBe(false);
        await expect(
          h.port().memberInMarkets(memberHex(2), 'all'),
        ).resolves.toBe(false);
      });
    });

    it('commits every write of one run together', async () => {
      await h.insert({
        tiers: [tier(1), tier(2), tier(3)],
        memberships: [membership(1)],
      });

      const created = await inRun(async (tx) => {
        const made = await h.port().createTier(required, tx);
        await h.port().findByIdAndUpdate(tierHex(1), { price: 1 }, tx);
        await h.port().bumpAssignmentFence(tierHex(2), tx);
        await h.port().assignTier(memberHex(1), tierHex(2), tx);
        await h.port().deleteTierById(tierHex(3), tx);
        return made;
      });

      expect(await h.storedTierIds()).toEqual(
        [tierHex(1), tierHex(2), h.hexOf(created._id)].sort(),
      );
      expect((await h.storedTier(tierHex(1)))?.price).toBe(1);
      expect((await h.storedTier(tierHex(2)))?.assignment_fence).toBe(1);
      expect(
        h.hexOf((await h.storedMembership(membershipHex(1)))?.tier_id),
      ).toBe(tierHex(2));
    });

    it('rejects, never throws, when an id given is no id', async () => {
      const port = h.port();
      const calls: Array<[string, () => Promise<unknown>]> = [
        ['findTierById', () => port.findTierById('not-an-id')],
        [
          'findByIdAndUpdate',
          () => inRun((tx) => port.findByIdAndUpdate('not-an-id', {}, tx)),
        ],
        [
          'deleteTierById',
          () => inRun((tx) => port.deleteTierById('not-an-id', tx)),
        ],
        [
          'bumpAssignmentFence',
          () => inRun((tx) => port.bumpAssignmentFence('not-an-id', tx)),
        ],
        ['countDocuments', () => port.countDocuments({ tierId: 'not-an-id' })],
        [
          'listNewestFirst',
          () =>
            port.listNewestFirst(
              { memberIds: ['not-an-id'] },
              { skip: 0, limit: 1 },
            ),
        ],
        [
          'assignTier',
          () => inRun((tx) => port.assignTier('not-an-id', tierHex(1), tx)),
        ],
        ['cancel', () => port.cancel('not-an-id', 'Asked', SEEDED)],
        ['hasMembership', () => port.hasMembership('not-an-id')],
        ['memberInMarkets', () => port.memberInMarkets('not-an-id', ['TH'])],
      ];
      for (const [label, call] of calls) {
        let returned: unknown;
        expect({
          label,
          threw: threwAtOnce(() => (returned = call())),
        }).toEqual({
          label,
          threw: false,
        });
        const error = await failureOf(() => returned);
        expect({ label, rejected: error !== ANSWERED }).toEqual({
          label,
          rejected: true,
        });
      }
    });

    it('rejects from every method when the database fails, never an empty answer', async () => {
      await h.insert({
        tiers: [tier(1)],
        memberships: [membership(1)],
        members: [member(1)],
      });
      const port = h.brokenPort();
      const calls: Array<[string, () => Promise<unknown>]> = [
        ['listTiersInOrder', () => port.listTiersInOrder()],
        ['createTier', () => inRun((tx) => port.createTier(required, tx))],
        ['findTierById', () => port.findTierById(tierHex(1))],
        [
          'findTierById in a run',
          () => inRun((tx) => port.findTierById(tierHex(1), tx)),
        ],
        [
          'findByIdAndUpdate',
          () =>
            inRun((tx) => port.findByIdAndUpdate(tierHex(1), { price: 1 }, tx)),
        ],
        [
          'deleteTierById',
          () => inRun((tx) => port.deleteTierById(tierHex(1), tx)),
        ],
        [
          'bumpAssignmentFence',
          () => inRun((tx) => port.bumpAssignmentFence(tierHex(1), tx)),
        ],
        ['countDocuments', () => port.countDocuments({ status: 'active' })],
        [
          'countDocuments bounded',
          () => port.countDocuments({ status: 'active' }, { bounded: true }),
        ],
        [
          'countDocuments in a run',
          () =>
            inRun((tx) => port.countDocuments({ tierId: tierHex(1) }, { tx })),
        ],
        [
          'listNewestFirst',
          () => port.listNewestFirst({}, { skip: 0, limit: 5 }),
        ],
        [
          'assignTier',
          () => inRun((tx) => port.assignTier(memberHex(1), tierHex(1), tx)),
        ],
        ['cancel', () => port.cancel(memberHex(1), 'Asked', SEEDED)],
        ['hasMembership', () => port.hasMembership(memberHex(1))],
        [
          'memberIdsInMarkets',
          () => port.memberIdsInMarkets(undefined, ['TH'], false),
        ],
        [
          'memberIdsInMarkets bounded',
          () => port.memberIdsInMarkets('m', 'all', true),
        ],
        ['memberInMarkets', () => port.memberInMarkets(memberHex(1), ['TH'])],
      ];
      for (const [label, call] of calls) {
        const error = await failureOf(call);
        expect({ label, down: h.isStoreDownError(error) }).toEqual({
          label,
          down: true,
        });
      }
      expect(await h.storedTierIds()).toEqual([tierHex(1)]);
      expect(await h.storedMembership(membershipHex(1))).toStrictEqual(
        membership(1),
      );
    });
  });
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
