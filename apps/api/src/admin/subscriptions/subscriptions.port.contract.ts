import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import {
  type SubscriptionChange,
  type SubscriptionCriteria,
  SubscriptionJoins,
  type SubscriptionRow,
  type SubscriptionsPort,
} from './subscriptions.port';

/**
 * The contract every `SubscriptionsPort` adapter keeps (#6402 Part 22b). The
 * MongoDB adapter runs it on a real replica set and on in-memory stand-ins
 * for its model (CI); a later store runs the same suite.
 *
 * Every read is held to its criteria, so each clause meets a decoy: a
 * subscription that matches every other clause and differs in that one
 * alone, which no read may count, sum, list or name. Each decoy also differs
 * from the wanted subscription in fields no clause reads (another member on
 * the list, another plan, another price), so a decoy let in shows in every
 * read's answer. The member list holds two members, and each one has a
 * subscription found only through it. A read by id meets a twin under
 * another id, stored before its target. A store failure is a rejection from
 * every method, never an empty list, a null or a zero.
 *
 * Rows keep the store's own values: an id is the store's id (`idOf`), so the
 * answers built from a row are the same on every store.
 */

type Row = Record<string, unknown>;

export interface SubscriptionsContractHarness {
  port(): SubscriptionsPort;
  /** Empties the subscriptions, the members and the plans. */
  reset(): Promise<void>;
  /** Stores rows outside the port, as given (ids as `idOf` makes them). */
  insert(rows: {
    subscriptions?: Row[];
    members?: Row[];
    plans?: Row[];
  }): Promise<void>;
  /** A subscription as stored, every field, read outside the port, or null. */
  stored(hex: string): Promise<Row | null>;
  /** Another writer sets `fields` on a stored subscription. */
  writeOutside(hex: string, fields: Row): Promise<void>;
  /** Another writer deletes a stored subscription. */
  deleteOutside(hex: string): Promise<void>;
  /** The store's own id for a 24-hex string. */
  idOf(hex: string): unknown;
  /** The 24 hex characters of a store id. */
  hexOf(id: unknown): string;
  /** A 24-hex id in lower case, zero-padded, so numeric and byte order agree. */
  idAt(n: number): string;
  /** A port whose database fails every read and every write. */
  brokenPort(): SubscriptionsPort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
}

/**
 * What a call fails with. It must fail: a call that answers instead returns a
 * marker the caller's `expect` rejects, so a swallowed error cannot pass.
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
const PERIOD_START = new Date('2026-10-01T05:00:00.000Z');
const PERIOD_END = new Date('2026-11-01T05:00:00.000Z');
/** The n-th minute after 06:00 on 2 Oct 2026: a later n is a newer row. */
const minute = (n: number) => new Date(Date.UTC(2026, 9, 2, 6, n));

export function describeSubscriptionsPortContract(
  name: string,
  harness: () => SubscriptionsContractHarness,
): void {
  describe(`SubscriptionsPort contract: ${name}`, () => {
    let h: SubscriptionsContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    // Ids hold letters, and each kind has its own range.
    const subHex = (n: number) => h.idAt(0x5b00 + n);
    const memberHex = (n: number) => h.idAt(0xa100 + n);
    const planHex = (n: number) => h.idAt(0xc100 + n);
    const memberRef = (n: number) => h.idOf(memberHex(n));
    const planRef = (n: number) => h.idOf(planHex(n));

    const member = (n: number, fields: Row = {}): Row => ({
      _id: memberRef(n),
      email: `member.${n}@example.invalid`,
      username: `member_${n}`,
      market: 'TH',
      ...fields,
    });
    /** Plan n costs n hundred, so a sum names the plans in it. */
    const plan = (n: number, fields: Row = {}): Row => ({
      _id: planRef(n),
      name: `Plan ${n}`,
      description: `Plan ${n} perks`,
      price: 100 * n,
      currency: 'THB',
      billing_cycle: 'monthly',
      features: ['Perk'],
      ...fields,
    });
    /** Subscription n: member 1 on plan 1, active, created at minute n. */
    const sub = (n: number, fields: Row = {}): Row => ({
      _id: h.idOf(subHex(n)),
      user_id: memberRef(1),
      plan_id: planRef(1),
      status: 'active',
      current_period_start: PERIOD_START,
      current_period_end: PERIOD_END,
      paused_at: null,
      cancelled_at: null,
      createdAt: minute(n),
      updatedAt: SEEDED,
      __v: 0,
      ...fields,
    });
    const members = () => [1, 2, 3, 4].map((n) => member(n));
    const plans = () => [1, 2, 3, 4].map((n) => plan(n));
    const seed = (subscriptions: Row[]) =>
      h.insert({ subscriptions, members: members(), plans: plans() });

    const keyOf = (value: unknown) =>
      value === null || value === undefined || typeof value === 'string'
        ? String(value)
        : h.hexOf(value);
    const byKey = <T extends { _id: unknown }>(rows: readonly T[]) =>
      [...rows].sort((a, b) => keyOf(a._id).localeCompare(keyOf(b._id)));
    const ids = (rows: readonly SubscriptionRow[]) =>
      rows.map((row) => h.hexOf(row._id));
    const ALL = { skip: 0, limit: 100 };
    const NONE = SubscriptionJoins.none();

    describe('countByStatus', () => {
      it('answers one row per stored status with how many subscriptions hold it', async () => {
        await seed([
          sub(1),
          sub(2),
          sub(3, { status: 'paused' }),
          sub(4, { status: 'cancelled' }),
          sub(5),
        ]);

        const rows = await h.port().countByStatus({});

        expectPlainRow(rows);
        expect(byKey(rows)).toStrictEqual([
          { _id: 'active', count: 3 },
          { _id: 'cancelled', count: 1 },
          { _id: 'paused', count: 1 },
        ]);
      });

      it('answers no row when no subscription matches', async () => {
        await expect(h.port().countByStatus({})).resolves.toEqual([]);
        await seed([sub(1)]);
        await expect(
          h.port().countByStatus({ status: 'expired' }),
        ).resolves.toEqual([]);
      });
    });

    describe('planRevenue', () => {
      it('sums the price of the plan each matching subscription points at, a plan once per subscription', async () => {
        await seed([
          sub(1),
          sub(2),
          sub(3, { plan_id: planRef(2) }),
          sub(4, { status: 'paused', plan_id: planRef(4) }),
        ]);

        const rows = await h.port().planRevenue({ status: 'active' });

        expectPlainRow(rows);
        expect(rows).toStrictEqual([{ _id: null, total_revenue: 400 }]);
      });

      it('a subscription whose plan is gone adds nothing but still makes the row, which holds 0 when no plan is found', async () => {
        await seed([
          sub(1, { plan_id: h.idOf(planHex(9)) }),
          sub(2, { plan_id: h.idOf(planHex(8)) }),
        ]);

        await expect(h.port().planRevenue({})).resolves.toStrictEqual([
          { _id: null, total_revenue: 0 },
        ]);
      });

      it('a plan that keeps no price adds nothing to the others', async () => {
        const unpriced = plan(2);
        delete unpriced.price;
        await h.insert({
          subscriptions: [sub(1), sub(2, { plan_id: planRef(2) })],
          members: members(),
          plans: [plan(1), unpriced],
        });

        await expect(h.port().planRevenue({})).resolves.toStrictEqual([
          { _id: null, total_revenue: 100 },
        ]);
      });

      it('answers no row when no subscription matches', async () => {
        await expect(h.port().planRevenue({})).resolves.toEqual([]);
        await seed([sub(1)]);
        await expect(
          h.port().planRevenue({ status: 'paused' }),
        ).resolves.toEqual([]);
      });
    });

    describe('countByPlan', () => {
      it('answers one row per plan with how many matching subscriptions are on it', async () => {
        await seed([
          sub(1),
          sub(2, { plan_id: planRef(2) }),
          sub(3),
          sub(4, { plan_id: planRef(3), status: 'cancelled' }),
        ]);

        const rows = await h.port().countByPlan({ status: 'active' });

        expectPlainRow(rows);
        expect(byKey(rows)).toStrictEqual([
          { _id: planRef(1), count: 2 },
          { _id: planRef(2), count: 1 },
        ]);
      });

      it('answers no row when no subscription matches', async () => {
        await expect(h.port().countByPlan({})).resolves.toEqual([]);
      });
    });

    describe('holders', () => {
      it('answers each member who holds a matching subscription, once', async () => {
        await seed([
          sub(1),
          sub(2, { user_id: memberRef(2) }),
          sub(3),
          sub(4, { user_id: memberRef(3), status: 'paused' }),
        ]);

        const rows = await h.port().holders({ status: 'active' });

        expectPlainRow(rows);
        expect(byKey(rows)).toStrictEqual([
          { _id: memberRef(1) },
          { _id: memberRef(2) },
        ]);
      });

      it('answers no row when no subscription matches', async () => {
        await expect(h.port().holders({})).resolves.toEqual([]);
      });
    });

    describe('listNewestFirst', () => {
      it('answers the subscriptions newest first, each whole with every stored field', async () => {
        // Ids run against the time order, so an id order cannot pass.
        const oldest = sub(3, { createdAt: minute(1), legacy_note: 'kept' });
        const newest = sub(1, { createdAt: minute(3) });
        const middle = sub(2, { createdAt: minute(2) });
        await seed([oldest, newest, middle]);

        const rows = await h.port().listNewestFirst({}, ALL, NONE);

        expectPlainRow(rows);
        expect(rows).toStrictEqual([newest, middle, oldest]);
      });

      it('passes over page.skip rows and answers at most page.limit', async () => {
        await seed([1, 2, 3, 4, 5].map((n) => sub(n)));
        const list = (skip: number, limit: number) =>
          h.port().listNewestFirst({}, { skip, limit }, NONE);

        expect(ids(await list(1, 2))).toEqual([subHex(4), subHex(3)]);
        expect(ids(await list(0, 1))).toEqual([subHex(5)]);
        expect(ids(await list(4, 3))).toEqual([subHex(1)]);
        expect(await list(5, 3)).toEqual([]);
      });

      it('fills in the member and the plan with the fields named and their ids, and nothing else', async () => {
        await seed([sub(1)]);

        const [row] = await h
          .port()
          .listNewestFirst(
            {},
            ALL,
            SubscriptionJoins.none()
              .populate('user_id', 'email username')
              .populate('plan_id', 'name price'),
          );

        expectPlainRow(row);
        expectPlainRow(row.user_id);
        expectPlainRow(row.plan_id);
        expect(row).toStrictEqual({
          ...sub(1),
          user_id: {
            _id: memberRef(1),
            email: 'member.1@example.invalid',
            username: 'member_1',
          },
          plan_id: { _id: planRef(1), name: 'Plan 1', price: 100 },
        });
      });

      it('fills in only the references named, and leaves out a named field the row does not store', async () => {
        await h.insert({
          subscriptions: [sub(1)],
          members: [member(1, { username: undefined })].map((row) => {
            const copy = { ...row };
            delete copy.username;
            return copy;
          }),
          plans: plans(),
        });

        const [row] = await h
          .port()
          .listNewestFirst(
            {},
            ALL,
            SubscriptionJoins.none().populate('user_id', 'email username'),
          );

        expect(row.user_id).toStrictEqual({
          _id: memberRef(1),
          email: 'member.1@example.invalid',
        });
        expect(row.plan_id).toStrictEqual(planRef(1));
      });

      it('a reference whose row is gone reads as null', async () => {
        await seed([
          sub(1, {
            user_id: h.idOf(memberHex(9)),
            plan_id: h.idOf(planHex(9)),
          }),
        ]);

        const [row] = await h
          .port()
          .listNewestFirst(
            {},
            ALL,
            SubscriptionJoins.none()
              .populate('user_id', 'email')
              .populate('plan_id', 'name'),
          );

        expect(row).toStrictEqual({ ...sub(1), user_id: null, plan_id: null });
      });
    });

    describe('count', () => {
      it('counts every matching subscription, whatever a page would hold', async () => {
        await seed([1, 2, 3, 4, 5].map((n) => sub(n)));
        await expect(h.port().count({})).resolves.toBe(5);
        await expect(h.port().count({ status: 'paused' })).resolves.toBe(0);
      });
    });

    describe('every read keeps to the criteria it is given', () => {
      /**
       * The wanted subscription matches every clause. Each decoy differs from
       * it in one clause alone, and is held by member 2 (also on the list)
       * or 3, on plan 1 or 2, so a decoy let in changes every read's answer.
       */
      const wanted = () => sub(1, { status: 'paused', createdAt: minute(1) });
      const decoys: Record<'status' | 'planId' | 'memberIds', () => Row> = {
        status: () => sub(2, { status: 'active', user_id: memberRef(2) }),
        planId: () =>
          sub(3, {
            status: 'paused',
            user_id: memberRef(2),
            plan_id: planRef(2),
          }),
        memberIds: () => sub(4, { status: 'paused', user_id: memberRef(3) }),
      };
      const every = (): SubscriptionCriteria => ({
        status: 'paused',
        planId: planHex(1),
        memberIds: [memberHex(1), memberHex(2)],
      });
      const only = (clause: keyof typeof decoys): SubscriptionCriteria =>
        ({
          status: { status: 'paused' },
          planId: { planId: planHex(1) },
          memberIds: { memberIds: [memberHex(1), memberHex(2)] },
        })[clause];

      /** Each read's answer, in an order that does not depend on the store. */
      const reads: Array<
        [string, (criteria: SubscriptionCriteria) => Promise<unknown>]
      > = [
        ['countByStatus', async (c) => byKey(await h.port().countByStatus(c))],
        ['planRevenue', (c) => h.port().planRevenue(c)],
        ['countByPlan', async (c) => byKey(await h.port().countByPlan(c))],
        ['holders', async (c) => byKey(await h.port().holders(c))],
        ['listNewestFirst', (c) => h.port().listNewestFirst(c, ALL, NONE)],
        ['count', (c) => h.port().count(c)],
      ];
      /** What each read answers when exactly `rows` match. */
      const answerFrom = (read: string, rows: Row[]): unknown => {
        const tally = (field: string) => {
          const counts = new Map<string, { _id: unknown; count: number }>();
          for (const row of rows) {
            const key = keyOf(row[field]);
            const group = counts.get(key) ?? { _id: row[field], count: 0 };
            group.count += 1;
            counts.set(key, group);
          }
          return byKey([...counts.values()]);
        };
        switch (read) {
          case 'countByStatus':
            return tally('status');
          case 'planRevenue':
            return rows.length === 0
              ? []
              : [
                  {
                    _id: null,
                    total_revenue: rows.reduce(
                      (sum, row) =>
                        sum +
                        (plans().find(
                          (p) => keyOf(p._id) === keyOf(row.plan_id),
                        )?.price as number),
                      0,
                    ),
                  },
                ];
          case 'countByPlan':
            return tally('plan_id');
          case 'holders':
            return tally('user_id').map(({ _id }) => ({ _id }));
          case 'listNewestFirst':
            return [...rows].sort(
              (a, b) =>
                (b.createdAt as Date).getTime() -
                (a.createdAt as Date).getTime(),
            );
          default:
            return rows.length;
        }
      };

      it.each(reads)(
        '%s: the wanted subscription alone meets every clause, among a decoy for each',
        async (read, call) => {
          await seed([
            decoys.memberIds(),
            decoys.planId(),
            decoys.status(),
            wanted(),
          ]);
          expect(await call(every())).toStrictEqual(
            answerFrom(read, [wanted()]),
          );
        },
      );

      it.each(
        reads.flatMap(([read, call]) =>
          (Object.keys(decoys) as Array<keyof typeof decoys>).map(
            (clause) => [read, clause, call] as const,
          ),
        ),
      )(
        '%s: the %s clause on its own leaves out its decoy',
        async (read, clause, call) => {
          await seed([decoys[clause](), wanted()]);
          expect(await call(only(clause))).toStrictEqual(
            answerFrom(read, [wanted()]),
          );
        },
      );

      it.each(reads)(
        '%s: no criteria looks at every subscription',
        async (read, call) => {
          const rows = [
            wanted(),
            decoys.status(),
            decoys.planId(),
            decoys.memberIds(),
          ];
          await seed(rows);
          expect(await call({})).toStrictEqual(answerFrom(read, rows));
        },
      );

      it.each(reads)(
        '%s: each member on the list finds the subscription held only through it',
        async (read, call) => {
          const first = sub(1);
          const second = sub(2, { user_id: memberRef(2), plan_id: planRef(2) });
          const neither = sub(3, {
            user_id: memberRef(3),
            plan_id: planRef(3),
          });
          await seed([neither, second, first]);
          expect(
            await call({ memberIds: [memberHex(2), memberHex(1)] }),
          ).toStrictEqual(answerFrom(read, [first, second]));
        },
      );

      it.each(reads)(
        '%s: an empty member list matches no subscription',
        async (read, call) => {
          await seed([sub(1), sub(2, { user_id: memberRef(2) })]);
          expect(await call({ memberIds: [] })).toStrictEqual(
            answerFrom(read, []),
          );
        },
      );
    });

    describe('findById', () => {
      it('answers the subscription with this id, whole, and not its twin under another id', async () => {
        const wanted = sub(1, { legacy_note: 'kept' });
        const twin = sub(2, { legacy_note: 'kept', createdAt: minute(1) });
        await seed([twin, wanted]);

        const found = await h.port().findById(subHex(1), NONE);

        expectPlainRow(found);
        expect(found).toStrictEqual(wanted);
      });

      it('fills in the joins it is given', async () => {
        await seed([sub(1, { user_id: memberRef(2), plan_id: planRef(3) })]);

        const found = await h
          .port()
          .findById(
            subHex(1),
            SubscriptionJoins.none()
              .populate('user_id', 'email username market')
              .populate('plan_id', 'name description price'),
          );

        expect(found).toStrictEqual({
          ...sub(1),
          user_id: {
            _id: memberRef(2),
            email: 'member.2@example.invalid',
            username: 'member_2',
            market: 'TH',
          },
          plan_id: {
            _id: planRef(3),
            name: 'Plan 3',
            description: 'Plan 3 perks',
            price: 300,
          },
        });
      });

      it('answers null for an id no subscription has, with one stored on each side of it', async () => {
        // A read whose _id clause were widened to a range ($gte or $lte)
        // would take the row above or below the id asked for. On MongoDB the
        // range reads the _id index, so the twin above cannot show it when
        // the target exists.
        await seed([sub(1), sub(3)]);
        await expect(h.port().findById(subHex(2), NONE)).resolves.toBeNull();
      });
    });

    describe('change', () => {
      /** A `decide` that records each row it is handed and answers `change`. */
      const deciding = (
        change: SubscriptionChange,
        before?: () => Promise<void>,
      ) => {
        const handed: SubscriptionRow[] = [];
        const decide = jest.fn(async (row: SubscriptionRow) => {
          handed.push(row);
          await before?.();
          return change;
        });
        return { decide, handed };
      };

      it('hands decide the whole row, writes the fields it answers, moves updatedAt and answers the row; its twin, stored first, stays', async () => {
        const target = sub(1, { legacy_note: 'kept' });
        const twin = sub(2, { legacy_note: 'kept' });
        await seed([twin, target]);
        const pausedAt = new Date('2026-10-20T05:00:00.000Z');
        const { decide, handed } = deciding({
          status: 'paused',
          paused_at: pausedAt,
        });
        const before = Date.now();

        const changed = await h.port().change(subHex(1), decide);

        expect(decide).toHaveBeenCalledTimes(1);
        expectPlainRow(handed[0]);
        expect(handed[0]).toStrictEqual(target);
        expectPlainRow(changed);
        const stamp = changed?.updatedAt;
        expect(stamp).toBeInstanceOf(Date);
        expect((stamp as Date).getTime()).toBeGreaterThanOrEqual(before);
        const expected = {
          ...target,
          status: 'paused',
          paused_at: pausedAt,
          updatedAt: stamp,
        };
        expect(changed).toStrictEqual(expected);
        expect(await h.stored(subHex(1))).toStrictEqual(expected);
        expect(await h.stored(subHex(2))).toStrictEqual(twin);
      });

      it('writes a null and a date as given', async () => {
        const target = sub(1, {
          status: 'paused',
          paused_at: new Date('2026-10-10T05:00:00.000Z'),
        });
        await seed([target]);
        const end = new Date('2026-12-01T05:00:00.000Z');

        await h.port().change(
          subHex(1),
          deciding({
            status: 'active',
            paused_at: null,
            current_period_end: end,
          }).decide,
        );

        expect(await h.stored(subHex(1))).toEqual(
          expect.objectContaining({
            status: 'active',
            paused_at: null,
            current_period_end: end,
          }),
        );
      });

      it('a field the action leaves alone keeps a value another writer set after the read', async () => {
        await seed([sub(1)]);
        const later = new Date('2026-10-05T05:00:00.000Z');
        const { decide } = deciding({ status: 'cancelled' }, () =>
          h.writeOutside(subHex(1), { current_period_start: later }),
        );

        const changed = await h.port().change(subHex(1), decide);

        // The answer is the row as read, with the change; the store keeps the
        // other writer's value.
        expect(changed?.current_period_start).toEqual(PERIOD_START);
        expect(await h.stored(subHex(1))).toEqual(
          expect.objectContaining({
            status: 'cancelled',
            current_period_start: later,
          }),
        );
      });

      it('a change that sets every field to the value it has writes nothing and keeps updatedAt', async () => {
        const target = sub(1, { status: 'paused' });
        await seed([target]);

        const changed = await h
          .port()
          .change(
            subHex(1),
            deciding({ status: 'paused', paused_at: null }).decide,
          );

        expect(changed).toStrictEqual(target);
        expect(await h.stored(subHex(1))).toStrictEqual(target);
      });

      it('answers null for an id no subscription has, one stored on each side of it: decide is not called and nothing is written', async () => {
        // As the read's: a range would take the row above or below.
        const below = sub(1);
        const above = sub(3);
        await seed([below, above]);
        const { decide } = deciding({ status: 'cancelled' });

        await expect(h.port().change(subHex(2), decide)).resolves.toBeNull();

        expect(decide).not.toHaveBeenCalled();
        expect(await h.stored(subHex(1))).toStrictEqual(below);
        expect(await h.stored(subHex(3))).toStrictEqual(above);
        expect(await h.stored(subHex(2))).toBeNull();
      });

      it('when decide rejects, the call rejects with its error and nothing is written', async () => {
        const kept = sub(1);
        await seed([kept]);
        const refused = new Error('the action is refused');

        await expect(
          h.port().change(subHex(1), async () => {
            throw refused;
          }),
        ).rejects.toBe(refused);
        expect(await h.stored(subHex(1))).toStrictEqual(kept);
      });

      it.each([
        ['a change', { status: 'cancelled' }],
        ['no change', { status: 'active' }],
      ] as const)(
        'a subscription gone by the time of the write rejects (%s), and nothing is written',
        async (_label, change) => {
          await seed([sub(1)]);

          const error = await failureOf(() =>
            h
              .port()
              .change(
                subHex(1),
                deciding(change, () => h.deleteOutside(subHex(1))).decide,
              ),
          );

          expect(error).not.toBe(ANSWERED);
          expect(error).toBeInstanceOf(Error);
          expect(h.isStoreDownError(error)).toBe(false);
          expect(await h.stored(subHex(1))).toBeNull();
        },
      );
    });

    it('rejects from every method when the database fails, never an empty answer', async () => {
      await seed([sub(1)]);
      const port = h.brokenPort();
      const decide = jest.fn(async () => ({ status: 'cancelled' }));
      const calls: Array<[string, () => Promise<unknown>]> = [
        ['countByStatus', () => port.countByStatus({})],
        ['planRevenue', () => port.planRevenue({ status: 'active' })],
        ['countByPlan', () => port.countByPlan({ status: 'active' })],
        ['holders', () => port.holders({})],
        ['listNewestFirst', () => port.listNewestFirst({}, ALL, NONE)],
        ['count', () => port.count({})],
        ['findById', () => port.findById(subHex(1), NONE)],
        ['change', () => port.change(subHex(1), decide)],
      ];
      for (const [label, call] of calls) {
        const error = await failureOf(call);
        expect({ label, down: h.isStoreDownError(error) }).toEqual({
          label,
          down: true,
        });
      }
      expect(decide).not.toHaveBeenCalled();
      expect(await h.stored(subHex(1))).toStrictEqual(sub(1));
    });
  });
}

/**
 * Cases for a store that may keep a subscription's member and plan as the
 * store's id or as that id's text (MongoDB's Mixed `user_id` and `plan_id`
 * paths, and the fake that stands in for it). A later store whose references
 * are typed has no such rows, and runs only the contract above.
 */
export function describeSubscriptionsTextReferenceCases(
  name: string,
  harness: () => SubscriptionsContractHarness,
): void {
  describe(`SubscriptionsPort, references kept as text: ${name}`, () => {
    let h: SubscriptionsContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const subHex = (n: number) => h.idAt(0x5b00 + n);
    const memberHex = (n: number) => h.idAt(0xa100 + n);
    const planHex = (n: number) => h.idAt(0xc100 + n);
    const ALL = { skip: 0, limit: 100 };
    const NONE = SubscriptionJoins.none();
    const sub = (n: number, fields: Row = {}): Row => ({
      _id: h.idOf(subHex(n)),
      user_id: h.idOf(memberHex(1)),
      plan_id: h.idOf(planHex(1)),
      status: 'active',
      current_period_start: PERIOD_START,
      current_period_end: PERIOD_END,
      paused_at: null,
      cancelled_at: null,
      createdAt: minute(n),
      updatedAt: SEEDED,
      __v: 0,
      ...fields,
    });
    const members = () =>
      [1, 2].map((n) => ({
        _id: h.idOf(memberHex(n)),
        email: `member.${n}@example.invalid`,
        username: `member_${n}`,
      }));
    const plans = () =>
      [1, 2].map((n) => ({
        _id: h.idOf(planHex(n)),
        name: `Plan ${n}`,
        description: `Plan ${n} perks`,
        price: 100 * n,
        currency: 'THB',
        billing_cycle: 'monthly',
      }));
    const seed = (subscriptions: Row[]) =>
      h.insert({ subscriptions, members: members(), plans: plans() });
    const ids = (rows: readonly SubscriptionRow[]) =>
      rows.map((row) => h.hexOf(row._id));

    it('a member on the list finds a subscription that keeps it as the id and one that keeps it as text in lower case, not text in upper case', async () => {
      const asId = sub(1);
      const asText = sub(2, { user_id: memberHex(1) });
      const asUpperText = sub(3, { user_id: memberHex(1).toUpperCase() });
      const another = sub(4, { user_id: h.idOf(memberHex(2)) });
      await seed([another, asUpperText, asText, asId]);
      const criteria = { memberIds: [memberHex(1)] };

      expect(ids(await h.port().listNewestFirst(criteria, ALL, NONE))).toEqual([
        subHex(2),
        subHex(1),
      ]);
      await expect(h.port().count(criteria)).resolves.toBe(2);
      const holders = await h.port().holders(criteria);
      expect(
        holders
          .map((row) =>
            typeof row._id === 'string' ? row._id : h.hexOf(row._id),
          )
          .sort(),
      ).toEqual([memberHex(1), memberHex(1)]);
      expect(holders.filter((row) => typeof row._id === 'string')).toEqual([
        { _id: memberHex(1) },
      ]);
      await expect(h.port().countByStatus(criteria)).resolves.toEqual([
        { _id: 'active', count: 2 },
      ]);
    });

    it('the plan clause finds only a subscription that keeps the plan as the id', async () => {
      await seed([sub(2, { plan_id: planHex(1) }), sub(1)]);

      expect(
        ids(await h.port().listNewestFirst({ planId: planHex(1) }, ALL, NONE)),
      ).toEqual([subHex(1)]);
      await expect(h.port().count({ planId: planHex(1) })).resolves.toBe(1);
    });

    it('counts a plan kept as the id apart from the same plan kept as text, and sums no price for the text', async () => {
      await seed([sub(1), sub(2, { plan_id: planHex(1) })]);

      const rows = await h.port().countByPlan({});
      expect(
        rows
          .map((row) =>
            typeof row._id === 'string'
              ? `text ${row._id}`
              : `id ${h.hexOf(row._id)}`,
          )
          .sort(),
      ).toEqual([`id ${planHex(1)}`, `text ${planHex(1)}`]);
      expect(rows.map((row) => row.count)).toEqual([1, 1]);
      await expect(h.port().planRevenue({})).resolves.toStrictEqual([
        { _id: null, total_revenue: 100 },
      ]);
    });

    it('a join finds a member kept as text in lower case, and reads one in upper case as null', async () => {
      await seed([
        sub(1, { user_id: memberHex(1) }),
        sub(2, { user_id: memberHex(1).toUpperCase() }),
      ]);
      const joins = SubscriptionJoins.none().populate('user_id', 'email');

      const [upper, lower] = await h.port().listNewestFirst({}, ALL, joins);

      expect(lower.user_id).toStrictEqual({
        _id: h.idOf(memberHex(1)),
        email: 'member.1@example.invalid',
      });
      expect(upper.user_id).toBeNull();
      await expect(h.port().findById(subHex(2), joins)).resolves.toEqual(
        expect.objectContaining({ user_id: null }),
      );
    });

    it('a stored member value that is no id fails every read that fills the member in, and no other', async () => {
      await seed([sub(1), sub(2, { user_id: 'not-an-id' })]);
      const joins = SubscriptionJoins.none().populate('user_id', 'email');

      for (const read of [
        () => h.port().listNewestFirst({}, ALL, joins),
        () => h.port().findById(subHex(2), joins),
      ]) {
        const error = await failureOf(read);
        expect(error).not.toBe(ANSWERED);
        expect(error).toBeInstanceOf(Error);
        expect(h.isStoreDownError(error)).toBe(false);
      }
      expect(ids(await h.port().listNewestFirst({}, ALL, NONE))).toEqual([
        subHex(2),
        subHex(1),
      ]);
      await expect(h.port().holders({})).resolves.toHaveLength(2);
      await expect(h.port().findById(subHex(1), joins)).resolves.toEqual(
        expect.objectContaining({ status: 'active' }),
      );
    });
  });
}
