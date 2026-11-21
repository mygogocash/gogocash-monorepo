import { Types } from 'mongoose';

import { exact } from 'src/offer/testing/exact-command-log';
import { captureEveryLog } from 'src/test-support/capture-every-log';

import { MongoMembershipSummaryAdapter } from './membership-summary.mongo.adapter';
import type { MembershipSummaryMonth } from './membership-summary.port';
import { describeMembershipSummaryPortContract } from './membership-summary.port.contract';
import {
  BROKEN_MEMBERSHIP_SUMMARY_STORE_MESSAGE,
  brokenMembershipSummaryModel,
  fakeMembershipSummaryStores,
} from './testing/fake-membership-summary-store';

/**
 * #6402 Part 21b: the membership summary port's contract on the real adapter
 * over in-memory stores, so CI (which skips the replica-set spec) runs it too.
 * The stores compare values as MongoDB does and cast nothing (see the fake's
 * header). The tests after the contract pin, in CI, what the recordings and
 * the MongoDB spec's wire comparisons pin on a real server: the exact call
 * each method sends (its arguments in their key order, its options and its
 * chain), what the index list's catch answers for each failure, and that no
 * method logs.
 */

const stores = fakeMembershipSummaryStores();
const adapterOver = (memberships: unknown, ledger: unknown) =>
  new MongoMembershipSummaryAdapter(memberships as never, ledger as never);
const adapter = () => adapterOver(stores.membershipModel, stores.ledgerModel);

describeMembershipSummaryPortContract('in-memory fakes', () => ({
  port: adapter,
  reset: async () => {
    stores.clear();
  },
  insert: async (rows) => {
    stores.insert(rows);
  },
  setLedger: async (state, without) => {
    stores.setLedger(state, without);
  },
  idOf: (hex) => new Types.ObjectId(hex),
  idAt: (n) => n.toString(16).padStart(24, '0'),
  brokenPort: () =>
    adapterOver(brokenMembershipSummaryModel(), brokenMembershipSummaryModel()),
  isStoreDownError: (error) =>
    error instanceof Error &&
    error.message === BROKEN_MEMBERSHIP_SUMMARY_STORE_MESSAGE,
}));

const hex = (n: number) => n.toString(16).padStart(24, '0');
const oid = (n: number) => new Types.ObjectId(hex(n));
/** A call's arguments as the fake keeps them: exact JSON in key order. */
const text = (...args: unknown[]) => JSON.stringify(exact(args));
const MONTH_START = new Date('2026-10-31T17:00:00.000Z');
const NEXT_MONTH_START = new Date('2026-11-30T17:00:00.000Z');
const MONTH: MembershipSummaryMonth = {
  monthStart: MONTH_START,
  nextMonthStart: NEXT_MONTH_START,
};
const BOUNDED: Array<[string, string]> = [
  ['maxTimeMS', '[5000]'],
  ['exec', '[]'],
];
/** The left frame's clause, as main's `membershipLeftFilter` built it. */
const LEFT = {
  $or: [
    {
      status: 'expired',
      end_date: { $gte: MONTH_START, $lt: NEXT_MONTH_START },
    },
    {
      status: 'cancelled',
      cancelled_at: { $gte: MONTH_START, $lt: NEXT_MONTH_START },
    },
  ],
};
/** The ledger's charge match, as main's `membershipChargeMatch` built it. */
const CHARGE = {
  event_type: { $in: ['initial', 'renewal'] },
  price_minor: { $gt: 0 },
  environment: 'production',
  $or: [
    { purchased_at: { $gte: MONTH_START, $lt: NEXT_MONTH_START } },
    {
      purchased_at: null,
      observed_at: { $gte: MONTH_START, $lt: NEXT_MONTH_START },
    },
  ],
};

describe('MongoMembershipSummaryAdapter on the in-memory fakes: the exact calls (#6402 Part 21b)', () => {
  beforeEach(() => {
    stores.clear();
  });

  const only = () => {
    expect(stores.calls).toHaveLength(1);
    return stores.calls[0];
  };

  it('lists the ledger indexes with the collection index list, no argument and no chain', async () => {
    await adapter().listLedgerIndexes();
    expect(only()).toEqual({
      model: 'GoGoPassBillingEvent',
      method: 'collection.indexes',
      args: '[]',
      chain: [],
    });
  });

  it.each([
    ['no criterion', {}, {}],
    ['renews: true', { renews: true }, { will_renew: true }],
    [
      'every criterion, given in another order',
      {
        memberIds: [hex(0x203), hex(0x201)],
        tierId: hex(0x102),
        renews: false,
      },
      {
        will_renew: { $ne: true },
        tier_id: oid(0x102),
        user_id: { $in: [oid(0x203), oid(0x201)] },
      },
    ],
    ['an empty member list', { memberIds: [] }, { user_id: { $in: [] } }],
  ])(
    'counts the left frame with countDocuments({ $and: [the members, the left clause] }), bounded, for %s',
    async (_label, members, filter) => {
      await adapter().countLeftInMonth(members, MONTH);
      expect(only()).toEqual({
        model: 'Membership',
        method: 'countDocuments',
        args: text({ $and: [filter, LEFT] }),
        chain: BOUNDED,
      });
    },
  );

  it('reads the charged members with one aggregate: the charge match, then a group by member, bounded', async () => {
    await adapter().listChargedMemberIds(MONTH);
    expect(only()).toEqual({
      model: 'GoGoPassBillingEvent',
      method: 'aggregate',
      args: text([{ $match: CHARGE }, { $group: { _id: '$user_id' } }], {
        maxTimeMS: 5000,
      }),
      chain: [['exec', '[]']],
    });
  });

  it.each([
    ['no criterion', {}, {}],
    ['a status alone', { status: 'expired' }, { status: 'expired' }],
    [
      'every criterion, given in another order',
      {
        memberIds: [hex(0x202)],
        tierId: hex(0x101),
        renews: true,
        status: 'active',
      },
      {
        status: 'active',
        will_renew: true,
        tier_id: oid(0x101),
        user_id: { $in: [oid(0x202)] },
      },
    ],
  ])(
    'counts the paid frame with countDocuments({ $and: [the members, the charged members] }), bounded, for %s',
    async (_label, members, filter) => {
      await adapter().countChargedMembers(members, [hex(0x204), hex(0x202)]);
      expect(only()).toEqual({
        model: 'Membership',
        method: 'countDocuments',
        args: text({
          $and: [filter, { user_id: { $in: [oid(0x204), oid(0x202)] } }],
        }),
        chain: BOUNDED,
      });
    },
  );
});

describe('MongoMembershipSummaryAdapter.listLedgerIndexes on the in-memory fakes: what each failure answers (#6402 Part 21b)', () => {
  beforeEach(() => {
    stores.clear();
  });

  it.each([
    ['code 26 alone', { code: 26 }],
    ["codeName 'NamespaceNotFound' alone", { codeName: 'NamespaceNotFound' }],
    ['both', { code: 26, codeName: 'NamespaceNotFound' }],
  ])(
    "answers 'missing' for a failure with %s (the ledger does not exist yet)",
    async (_label, fields) => {
      stores.failNextIndexList(
        Object.assign(new Error('ns does not exist'), fields),
      );
      await expect(adapter().listLedgerIndexes()).resolves.toBe('missing');
    },
  );

  it.each([
    ['another code', Object.assign(new Error('mongo down'), { code: 13 })],
    [
      "code '26' as text",
      Object.assign(new Error('ns does not exist'), { code: '26' }),
    ],
    [
      'the namespace name in another case',
      Object.assign(new Error('ns does not exist'), {
        codeName: 'namespacenotfound',
      }),
    ],
    ['no code at all', new Error('connection reset')],
    ['a thrown string', 'connection reset'],
    ['a thrown null', null],
  ])(
    'rejects with the failure itself for %s, never an empty list',
    async (_label, failure) => {
      stores.failNextIndexList(failure);
      const answered = await adapter()
        .listLedgerIndexes()
        .then(
          (answer) => ({ answer }),
          (error: unknown) => ({ error }),
        );
      expect(answered).toEqual({ error: failure });
      if (failure !== null && typeof failure === 'object') {
        expect((answered as { error: unknown }).error).toBe(failure);
      }
    },
  );
});

describe('MongoMembershipSummaryAdapter on the in-memory fakes: nothing logs (#6402 Part 21b)', () => {
  it('logs nothing on any method, answering or failing', async () => {
    stores.clear();
    stores.insert({
      memberships: [
        {
          _id: oid(0x301),
          user_id: oid(0x201),
          status: 'expired',
          end_date: new Date('2026-11-10T05:00:00.000Z'),
        },
      ],
      ledger: [
        {
          _id: oid(0x401),
          user_id: oid(0x201),
          event_type: 'renewal',
          price_minor: 4900,
          environment: 'production',
          purchased_at: new Date('2026-11-10T05:00:00.000Z'),
        },
      ],
    });
    const capture = captureEveryLog();
    try {
      const port = adapter();
      await port.listLedgerIndexes();
      await port.countLeftInMonth({ memberIds: [hex(0x201)] }, MONTH);
      await port.listChargedMemberIds(MONTH);
      await port.countChargedMembers({ status: 'expired' }, [hex(0x201)]);
      stores.setLedger('absent');
      await port.listLedgerIndexes();
      stores.failNextIndexList(new Error('connection reset'));
      await port.listLedgerIndexes().catch(() => undefined);
      const broken = adapterOver(
        brokenMembershipSummaryModel(),
        brokenMembershipSummaryModel(),
      );
      await broken.listLedgerIndexes().catch(() => undefined);
      await broken.countLeftInMonth({}, MONTH).catch(() => undefined);
      await broken.listChargedMemberIds(MONTH).catch(() => undefined);
      await broken.countChargedMembers({}, [hex(0x201)]).catch(() => undefined);
      await port.countChargedMembers({}, ['not-an-id']).catch(() => undefined);
      expect(capture.calls).toEqual([]);
      expect(capture.writes).toEqual([]);
    } finally {
      capture.restore();
    }
  });
});

describe('the in-memory summary stores compare as MongoDB does (#6402 Part 21b)', () => {
  beforeEach(() => {
    stores.clear();
  });

  it('never casts: a member id given as text matches no ObjectId row', async () => {
    stores.insert({ memberships: [{ _id: oid(0x301), user_id: oid(0x201) }] });
    const model = stores.membershipModel as {
      countDocuments(filter: unknown): { exec(): Promise<number> };
    };
    await expect(
      model.countDocuments({ user_id: { $in: [hex(0x201)] } }).exec(),
    ).resolves.toBe(0);
    await expect(
      model.countDocuments({ user_id: { $in: [oid(0x201)] } }).exec(),
    ).resolves.toBe(1);
  });

  it('refuses a chain step, an option or a stage the adapter does not send', () => {
    const memberships = stores.membershipModel as {
      countDocuments(...args: unknown[]): Record<string, () => unknown>;
    };
    const ledger = stores.ledgerModel as {
      aggregate(...args: unknown[]): Record<string, () => unknown>;
    };
    expect(() => memberships.countDocuments({}).lean()).toThrow(
      /unsupported chain step lean/,
    );
    expect(() => memberships.countDocuments({}, { limit: 1 })).toThrow(
      /unsupported countDocuments arguments/,
    );
    expect(() =>
      ledger.aggregate([{ $match: {} }, { $group: { _id: '$user_id' } }], {
        maxTimeMS: 5000,
        allowDiskUse: true,
      }),
    ).toThrow(/unsupported option allowDiskUse/);
    expect(() =>
      ledger.aggregate(
        [{ $match: {} }, { $group: { _id: '$user_id' } }, { $limit: 1 }],
        { maxTimeMS: 5000 },
      ),
    ).toThrow(/unsupported pipeline/);
    expect(() =>
      ledger
        .aggregate([{ $match: {} }, { $group: { _id: '$user_id' } }], {
          maxTimeMS: 5000,
        })
        .maxTimeMS(),
    ).toThrow(/unsupported chain step maxTimeMS/);
  });
});
