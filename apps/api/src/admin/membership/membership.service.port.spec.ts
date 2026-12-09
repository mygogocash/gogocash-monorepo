import { NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';

import { createRevenueCatOptions } from 'src/customer-billing/revenuecat.options';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import type { MembershipPort } from './membership.port';
import { MembershipService } from './membership.service';

/**
 * #6402 Part 21: `MembershipService` on a stub `MembershipPort` and the real
 * `MongoTransactionAdapter` over a stand-in session, with no model at all. The
 * service reaches the tiers, memberships and members only through the port,
 * so a service that took a model again could not be built here. Each test
 * pins what the service itself decides, per call site: the criteria it hands
 * a count or a list, in the order the filter took them before the move; the
 * page; the options; that every read and write of a tier save, delete or
 * change takes the run's token and its activity event the token's session;
 * which calls stay outside the run; and the order of the calls.
 */

const TIER = '65f0c0ffee1234567890abcd';
const MEMBER = '65f0c0ffee1234567890abc1';
const ACTOR = {
  id: '65f0c0ffee1234567890abce',
  label: 'ops',
  role: 'superadmin',
};
const THAI_TEAM: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
} as AdminGeoAccess;

type Seen = {
  method: string;
  args: unknown[];
  /** The session of the run the call was made in, or null outside a run. */
  session: unknown;
};

function sessionRunning(attempts = 1) {
  return {
    withTransaction: jest.fn(async (body: () => Promise<unknown>) => {
      for (let attempt = 1; attempt < attempts; attempt += 1) {
        await body().catch(() => undefined);
      }
      return body();
    }),
    endSession: jest.fn().mockResolvedValue(undefined),
  };
}

const METHODS = [
  'listTiersInOrder',
  'createTier',
  'findTierById',
  'findByIdAndUpdate',
  'deleteTierById',
  'bumpAssignmentFence',
  'countDocuments',
  'listNewestFirst',
  'assignTier',
  'cancel',
  'hasMembership',
  'memberIdsInMarkets',
  'memberInMarkets',
] as const;

/** The run's token among a call's arguments, read while the run is live. */
function sessionIn(args: unknown[]): unknown {
  for (const arg of args) {
    const candidate =
      arg !== null && typeof arg === 'object' && 'tx' in arg
        ? (arg as { tx?: unknown }).tx
        : arg;
    if (
      candidate !== null &&
      typeof candidate === 'object' &&
      (candidate as { kind?: unknown }).kind === 'transaction-token'
    ) {
      return mongoSessionOf(candidate as TransactionToken);
    }
  }
  return null;
}

function build(
  answers: Partial<Record<(typeof METHODS)[number], unknown>> = {},
  session = sessionRunning(),
) {
  const seen: Seen[] = [];
  const port = Object.fromEntries(
    METHODS.map((method) => [
      method,
      jest.fn(async (...args: unknown[]) => {
        seen.push({ method, args, session: sessionIn(args) });
        return answers[method];
      }),
    ]),
  ) as unknown as MembershipPort;
  const events: Array<{ entry: Record<string, unknown>; session: unknown }> =
    [];
  const activity = {
    appendRequiredInTx: jest.fn(
      async (entry: Record<string, unknown>, tx: TransactionToken) => {
        events.push({ entry, session: mongoSessionOf(tx) });
      },
    ),
  };
  const service = new MembershipService(
    port,
    activity as never,
    createRevenueCatOptions({}),
    new MongoTransactionAdapter({
      startSession: jest.fn().mockResolvedValue(session),
    } as never),
  );
  return { service, seen, events, session };
}

const tierRow = (fields: Record<string, unknown> = {}) => ({
  _id: new Types.ObjectId(TIER),
  name: 'Gold',
  price: 199,
  currency: 'THB',
  ...fields,
});

describe('MembershipService on its port: the calls each site makes (#6402 Part 21)', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-11-21T05:00:00.000Z') });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('createTier: the create and its event in one run, the event on the run session', async () => {
    const created = tierRow({ name: 'Basic', price: 99 });
    const { service, seen, events, session } = build({ createTier: created });

    await expect(
      service.createTier({ name: 'Basic', price: 99 } as never, ACTOR),
    ).resolves.toBe(created);

    expect(seen.map(({ method, args }) => [method, args.length])).toEqual([
      ['createTier', 2],
    ]);
    expect(seen[0].args[0]).toEqual({ name: 'Basic', price: 99 });
    expect(seen[0].session).toBe(session);
    expect(events).toHaveLength(1);
    expect(events[0].session).toBe(session);
    expect(events[0].entry).toMatchObject({
      action: 'membership_tier.created',
      entity_id: TIER,
    });
    expect(session.withTransaction).toHaveBeenCalledTimes(1);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('updateTier: the read and the write in the run, the patch in the order the fields are listed, then the event', async () => {
    const { service, seen, events, session } = build({
      findTierById: tierRow(),
      findByIdAndUpdate: tierRow({ price: 249, name: 'Gold 2' }),
    });

    await service.updateTier(
      TIER,
      { sort_order: 2, price: 249, name: 'Gold 2' } as never,
      ACTOR,
    );

    expect(seen.map(({ method }) => method)).toEqual([
      'findTierById',
      'findByIdAndUpdate',
    ]);
    expect(seen[0].args.slice(0, 1)).toEqual([TIER]);
    expect(seen[1].args[0]).toBe(TIER);
    expect(Object.keys(seen[1].args[1] as object)).toEqual([
      'name',
      'price',
      'sort_order',
    ]);
    for (const call of seen) expect(call.session).toBe(session);
    expect(events).toHaveLength(1);
    expect(events[0].session).toBe(session);
  });

  it('updateTier: records no event when nothing changed, and a retried run reads the tier again', async () => {
    const { service, seen, events } = build(
      { findTierById: tierRow(), findByIdAndUpdate: tierRow() },
      sessionRunning(2),
    );

    await service.updateTier(TIER, { price: 199 } as never, ACTOR);

    expect(seen.map(({ method }) => method)).toEqual([
      'findTierById',
      'findByIdAndUpdate',
      'findTierById',
      'findByIdAndUpdate',
    ]);
    expect(events).toHaveLength(0);
  });

  it('deleteTier: the read, the count of the active members on the tier and the delete in the run, then the event', async () => {
    const { service, seen, events, session } = build({
      findTierById: tierRow(),
      countDocuments: 0,
      deleteTierById: 1,
    });

    await expect(service.deleteTier(TIER, ACTOR)).resolves.toEqual({
      deleted: true,
    });

    expect(seen.map(({ method }) => method)).toEqual([
      'findTierById',
      'countDocuments',
      'deleteTierById',
    ]);
    const [criteria, options] = seen[1].args as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(criteria).toEqual({ tierId: TIER, status: 'active' });
    expect(Object.keys(criteria)).toEqual(['tierId', 'status']);
    expect(Object.keys(options)).toEqual(['tx']);
    for (const call of seen) expect(call.session).toBe(session);
    expect(events).toHaveLength(1);
    expect(events[0].session).toBe(session);
    expect(events[0].entry).toMatchObject({
      action: 'membership_tier.deleted',
      summary: 'Deleted membership tier "Gold"',
      metadata: { name: 'Gold', price: 199, currency: 'THB' },
    });
  });

  it("changeTier: the member check outside the run, then the fence and the move in it; a missing move checks the member's rows outside it", async () => {
    const { service, seen, session } = build({
      memberInMarkets: true,
      bumpAssignmentFence: 1,
      assignTier: null,
      hasMembership: false,
    });

    await expect(service.changeTier(MEMBER, TIER, THAI_TEAM)).rejects.toThrow(
      NotFoundException,
    );

    expect(
      seen.map(({ method, args }) => [
        method,
        ...args.filter((a) => typeof a === 'string' || Array.isArray(a)),
      ]),
    ).toEqual([
      ['memberInMarkets', MEMBER, ['TH']],
      ['bumpAssignmentFence', TIER],
      ['assignTier', MEMBER, TIER],
      ['hasMembership', MEMBER],
    ]);
    expect(seen.map(({ session: s }) => s === session)).toEqual([
      false,
      true,
      true,
      false,
    ]);
    expect(seen[3].args).toHaveLength(1);
  });

  it('changeTier: head office reads no member, and a fence that matches no tier is the 404 before any move', async () => {
    const { service, seen } = build({ bumpAssignmentFence: 0 });

    await expect(service.changeTier(MEMBER, TIER, HQ_ACCESS)).rejects.toThrow(
      `Tier ${TIER} not found`,
    );

    expect(seen.map(({ method }) => method)).toEqual(['bumpAssignmentFence']);
  });

  it('cancelMembership: the cancel outside any run, stamped now, with the reason', async () => {
    const { service, seen } = build({
      memberInMarkets: true,
      cancel: { _id: new Types.ObjectId() },
    });

    await service.cancelMembership(MEMBER, 'Moved away', THAI_TEAM);

    expect(seen.map(({ method }) => method)).toEqual([
      'memberInMarkets',
      'cancel',
    ]);
    expect(seen[1].args).toEqual([
      MEMBER,
      'Moved away',
      new Date('2026-11-21T05:00:00.000Z'),
    ]);
    expect(seen[1].session).toBeNull();
  });

  it.each([
    [
      'a country team',
      THAI_TEAM,
      [['memberIdsInMarkets', undefined, ['TH'], true]],
      ['memberIds', 'status'],
      ['memberIds', 'status', 'createdSince'],
    ],
    ['head office', HQ_ACCESS, [], ['status'], ['status', 'createdSince']],
  ] as const)(
    'getStats, for %s: both counts bounded, the members first, then the status, then the month',
    async (_label, access, memberReads, activeKeys, newKeys) => {
      const { service, seen } = build({
        memberIdsInMarkets: [MEMBER],
        countDocuments: 3,
      });

      await expect(service.getStats(access)).resolves.toEqual({
        active_memberships: 3,
        new_this_month: 3,
      });

      expect(
        seen
          .filter(({ method }) => method === 'memberIdsInMarkets')
          .map(({ method, args }) => [method, ...args]),
      ).toEqual(memberReads);
      const counts = seen.filter(({ method }) => method === 'countDocuments');
      expect(counts.map(({ args }) => Object.keys(args[0] as object))).toEqual([
        activeKeys,
        newKeys,
      ]);
      expect(counts.map(({ args }) => args[1])).toEqual([
        { bounded: true },
        { bounded: true },
      ]);
      expect(counts[0].args[0]).toMatchObject({ status: 'active' });
      expect(counts[1].args[0]).toMatchObject({
        status: 'active',
        createdSince: new Date(2026, 10, 1),
      });
    },
  );

  it('getMembers: the list and its count take one set of criteria, in the order the filter took them, and the page', async () => {
    const { service, seen } = build({
      memberIdsInMarkets: [MEMBER],
      listNewestFirst: [],
      countDocuments: 41,
    });

    await expect(
      service.getMembers(
        {
          page: '3',
          limit: '20',
          search: 'ann',
          tierId: TIER,
          status: 'active',
          autoRenew: 'false',
        },
        THAI_TEAM,
      ),
    ).resolves.toEqual({
      data: [],
      meta: { total: 41, page: 3, limit: 20, totalPages: 3 },
    });

    expect(seen.map(({ method }) => method)).toEqual([
      'memberIdsInMarkets',
      'listNewestFirst',
      'countDocuments',
    ]);
    expect(seen[0].args).toEqual(['ann', ['TH'], false]);
    const criteria = seen[1].args[0] as Record<string, unknown>;
    expect(criteria).toEqual({
      status: 'active',
      renews: false,
      tierId: TIER,
      memberIds: [MEMBER],
    });
    expect(Object.keys(criteria)).toEqual([
      'status',
      'renews',
      'tierId',
      'memberIds',
    ]);
    expect(seen[1].args[1]).toEqual({ skip: 40, limit: 20 });
    expect(seen[2].args).toEqual([criteria]);
  });

  it('getMembers: head office with no search reads no member and lists every membership', async () => {
    const { service, seen } = build({ listNewestFirst: [], countDocuments: 0 });

    await service.getMembers({ autoRenew: 'true' }, HQ_ACCESS);

    expect(seen.map(({ method, args }) => [method, args[0]])).toEqual([
      ['listNewestFirst', { renews: true }],
      ['countDocuments', { renews: true }],
    ]);
  });
});
