import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { MongoMemberActivityAdapter } from './member-activity.mongo.adapter';
import { MemberActivityService } from './member-activity.service';

type Doc = Record<string, unknown>;

/** Equality the way Mongo compares the values these filters hold. */
function same(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return a !== undefined && a !== null && String(a) === String(b);
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  return a === b;
}

function compare(value: unknown, arg: unknown): number | null {
  if (value instanceof Date && arg instanceof Date) {
    return value.getTime() - arg.getTime();
  }
  return null;
}

/**
 * A strict in-memory matcher for the operators the timeline may use. Anything
 * else (`$where`, `$expr`, an operator taken from input) throws, so a test
 * fails the moment the service builds one.
 */
function matchesValue(value: unknown, cond: unknown): boolean {
  if (
    cond === null ||
    typeof cond !== 'object' ||
    cond instanceof Types.ObjectId ||
    cond instanceof Date ||
    cond instanceof RegExp ||
    Array.isArray(cond)
  ) {
    if (cond instanceof RegExp) {
      return typeof value === 'string' && cond.test(value);
    }
    return same(value, cond);
  }
  const ops = cond as Record<string, unknown>;
  for (const [op, arg] of Object.entries(ops)) {
    switch (op) {
      case '$in':
        if (!(arg as unknown[]).some((item) => matchesValue(value, item))) {
          return false;
        }
        break;
      case '$nin':
        if ((arg as unknown[]).some((item) => matchesValue(value, item))) {
          return false;
        }
        break;
      case '$ne':
        if (same(value, arg)) return false;
        break;
      case '$exists':
        if ((value !== undefined) !== arg) return false;
        break;
      case '$type':
        if (arg !== 'date') throw new Error(`$type ${String(arg)}`);
        if (!(value instanceof Date)) return false;
        break;
      case '$gte': {
        const diff = compare(value, arg);
        if (diff === null || diff < 0) return false;
        break;
      }
      case '$lt': {
        const diff = compare(value, arg);
        if (diff === null || diff >= 0) return false;
        break;
      }
      case '$regex':
        if (
          typeof value !== 'string' ||
          !new RegExp(arg as string, (ops.$options as string) ?? '').test(value)
        ) {
          return false;
        }
        break;
      case '$options':
        break;
      default:
        throw new Error(`operator not allowed in the timeline: ${op}`);
    }
  }
  return true;
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$or') return (cond as Doc[]).some((f) => matches(doc, f));
    if (key === '$and') return (cond as Doc[]).every((f) => matches(doc, f));
    if (key.startsWith('$')) throw new Error(`top-level ${key}`);
    return matchesValue(doc[key], cond);
  });
}

function sortDocs(docs: Doc[], sort: Record<string, 1 | -1>): Doc[] {
  const keys = Object.entries(sort);
  return [...docs].sort((a, b) => {
    for (const [key, dir] of keys) {
      const av = a[key];
      const bv = b[key];
      const an = av instanceof Date ? av.getTime() : String(av);
      const bn = bv instanceof Date ? bv.getTime() : String(bv);
      if (an < bn) return -dir;
      if (an > bn) return dir;
    }
    return 0;
  });
}

function pick(doc: Doc, fields: string | undefined): Doc {
  if (!fields) return { ...doc };
  const out: Doc = {};
  for (const field of fields.split(/\s+/).filter(Boolean)) {
    // 18B (#4812, R119): a dotted field keeps only that part of a subdocument,
    // as Mongo's projection does (one level is all the timeline reads).
    const [head, sub] = field.split('.');
    const value = doc[head];
    if (sub === undefined) {
      if (head in doc) out[head] = value;
    } else if (value !== null && typeof value === 'object' && sub in value) {
      out[head] = {
        ...(out[head] as Doc | undefined),
        [sub]: (value as Doc)[sub],
      };
    }
  }
  if ('_id' in doc) out._id = doc._id;
  return out;
}

/**
 * Just enough of a Mongoose model: find/findOne/findById chains and
 * countDocuments. Every filter it is handed is recorded for assertions.
 */
class FakeModel {
  readonly filters: Doc[] = [];
  readonly pipelines: unknown[][] = [];

  constructor(readonly docs: Doc[]) {}

  private chain(rows: () => Doc[], single = false) {
    let sort: Record<string, 1 | -1> | undefined;
    let limit: number | undefined;
    let fields: string | undefined;
    const run = () => {
      let out = rows();
      if (sort) out = sortDocs(out, sort);
      if (limit !== undefined) out = out.slice(0, limit);
      out = out.map((doc) => pick(doc, fields));
      return single ? (out[0] ?? null) : out;
    };
    const query = {
      select(value: string) {
        fields = value;
        return query;
      },
      sort(value: Record<string, 1 | -1>) {
        sort = value;
        return query;
      },
      limit(value: number) {
        limit = value;
        return query;
      },
      lean() {
        return query;
      },
      exec: () => Promise.resolve(run()),
    };
    return query;
  }

  find(filter: Doc = {}) {
    this.filters.push(filter);
    return this.chain(() => this.docs.filter((doc) => matches(doc, filter)));
  }

  findOne(filter: Doc = {}) {
    this.filters.push(filter);
    return this.chain(
      () => this.docs.filter((doc) => matches(doc, filter)),
      true,
    );
  }

  findById(id: unknown) {
    return this.chain(() => this.docs.filter((doc) => same(doc._id, id)), true);
  }

  countDocuments(filter: Doc) {
    this.filters.push(filter);
    return {
      exec: () =>
        Promise.resolve(this.docs.filter((doc) => matches(doc, filter)).length),
    };
  }

  /**
   * `$match`, `$sort` and `$limit` run for real. The offer `$lookup` and the
   * payout stages are recorded and stood in for: `payoutNew` comes from the
   * fixture's `__payoutNew` (what the shared payout stages would compute), so
   * the test pins that the timeline shows the member's net amount and not the
   * brand's raw payout.
   */
  aggregate(pipeline: Doc[]) {
    this.pipelines.push(pipeline);
    let rows = [...this.docs];
    let addsPayoutNew = false;
    for (const stage of pipeline) {
      if (stage.$match) {
        this.filters.push(stage.$match as Doc);
        rows = rows.filter((doc) => matches(doc, stage.$match as Doc));
      } else if (stage.$sort) {
        rows = sortDocs(rows, stage.$sort as Record<string, 1 | -1>);
      } else if (stage.$limit !== undefined) {
        rows = rows.slice(0, stage.$limit as number);
      } else if (stage.$addFields && 'payoutNew' in (stage.$addFields as Doc)) {
        addsPayoutNew = true;
      }
    }
    return {
      exec: () =>
        Promise.resolve(
          rows.map((doc) =>
            addsPayoutNew
              ? { ...doc, payoutNew: doc.__payoutNew ?? doc.payout }
              : { ...doc },
          ),
        ),
    };
  }
}

const MEMBER = new Types.ObjectId('665f0c0ffee0000000000001');
const OTHER = new Types.ObjectId('665f0c0ffee0000000000002');
const FRIEND = new Types.ObjectId('665f0c0ffee0000000000003');
const MCB_UNLINKED = new Types.ObjectId('665f0c0ffee0000000000009');

const at = (iso: string) => new Date(iso);

/** What the billing reader answers in these tests; the service passes it on. */
const BILLING_PAGE = {
  data: [],
  meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
  trial: { status: 'unknown', first_event_at: null },
  recording: false,
};

/** What the sign-in reader answers in these tests; the service passes it on. */
const SIGN_INS_PAGE = {
  data: [],
  meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
};

/** What the messages reader answers in these tests; the service passes it on. */
const MESSAGES_PAGE = {
  data: [],
  meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
};

function fixtures() {
  const users = new FakeModel([
    {
      _id: MEMBER,
      market: 'TH',
      email: 'member@example.com',
      mobile: '0812345678',
      createdAt: at('2026-01-01T00:00:00.000Z'),
    },
    {
      _id: OTHER,
      market: 'TH',
      email: 'other@example.com',
      createdAt: at('2026-01-02T00:00:00.000Z'),
    },
    {
      _id: FRIEND,
      market: 'TH',
      referred_by: MEMBER.toHexString(),
      email: 'friend@example.com',
      createdAt: at('2026-03-05T03:00:00.000Z'),
    },
  ]);
  const myCashback = new FakeModel([
    { _id: MCB_UNLINKED, email: 'mcb@example.com', phoneNumber: '0899999999' },
  ]);
  const withdraws = new FakeModel([
    {
      // Requested, approved, paid: three events.
      _id: new Types.ObjectId('000000000000000000000a01'),
      user_id: MEMBER,
      status: 'paid',
      amount_total: 260,
      amount_net: 250,
      currency: 'THB',
      account_number: '1234567890',
      idempotency_key: 'idem-withdraw-secret',
      createdAt: at('2026-04-01T02:00:00.000Z'),
      updatedAt: at('2026-04-03T02:00:00.000Z'),
      approved_at: at('2026-04-02T02:00:00.000Z'),
      paid_at: at('2026-04-03T02:00:00.000Z'),
    },
    {
      // Rejected: requested + rejected (at updatedAt, no rejected_at exists).
      _id: new Types.ObjectId('000000000000000000000a02'),
      user_id: MEMBER,
      status: 'rejected',
      amount_total: 100,
      currency: 'THB',
      createdAt: at('2026-05-01T02:00:00.000Z'),
      updatedAt: at('2026-05-02T02:00:00.000Z'),
    },
    {
      // Returned by the bank after approval.
      _id: new Types.ObjectId('000000000000000000000a03'),
      user_id: MEMBER,
      status: 'returned',
      amount_total: 80,
      amount_net: 75,
      currency: 'THB',
      createdAt: at('2026-06-01T02:00:00.000Z'),
      updatedAt: at('2026-06-04T02:00:00.000Z'),
      approved_at: at('2026-06-02T02:00:00.000Z'),
      returned_at: at('2026-06-04T02:00:00.000Z'),
    },
    {
      // Someone else's withdrawal must never appear.
      _id: new Types.ObjectId('000000000000000000000b01'),
      user_id: OTHER,
      status: 'paid',
      amount_total: 999,
      currency: 'THB',
      createdAt: at('2026-04-10T02:00:00.000Z'),
      updatedAt: at('2026-04-11T02:00:00.000Z'),
      paid_at: at('2026-04-11T02:00:00.000Z'),
    },
  ]);
  const conversions = new FakeModel([
    {
      // Approved purchase that recorded when it changed.
      _id: new Types.ObjectId('000000000000000000000c01'),
      user_id: MEMBER,
      conversion_id: 7001,
      offer_name: 'Lazada',
      conversion_status: 'approved',
      currency: 'THB',
      payout: 100,
      __payoutNew: 70,
      datetime_conversion: at('2026-03-10T05:00:00.000Z'),
      lifecycle_occurred_at: at('2026-03-20T05:00:00.000Z'),
    },
    {
      // Legacy aff_sub1-only purchase, pending, no lifecycle time.
      _id: new Types.ObjectId('000000000000000000000c02'),
      aff_sub1: `user_id:${MEMBER.toHexString()}`,
      conversion_id: 7002,
      offer_name: 'Shopee',
      conversion_status: 'pending',
      currency: 'THB',
      payout: 50,
      __payoutNew: 35,
      datetime_conversion: at('2026-03-12T05:00:00.000Z'),
    },
    {
      // Approved, but no lifecycle time: no separate approved event.
      _id: new Types.ObjectId('000000000000000000000c03'),
      user_id: MEMBER,
      conversion_id: 7003,
      offer_name: 'Agoda',
      conversion_status: 'approved',
      currency: 'THB',
      payout: 40,
      __payoutNew: 28,
      datetime_conversion: at('2026-03-14T05:00:00.000Z'),
    },
    {
      _id: new Types.ObjectId('000000000000000000000c04'),
      user_id: MEMBER,
      conversion_id: -11,
      offer_name: 'reward_conversion_quest',
      quest_synthetic_reward: true,
      conversion_status: 'approved',
      currency: 'THB',
      payout: 20,
      reward_idempotency_key: 'idem-reward-secret',
      datetime_conversion: at('2026-03-15T05:00:00.000Z'),
      lifecycle_occurred_at: at('2026-03-15T05:00:00.000Z'),
    },
    {
      _id: new Types.ObjectId('000000000000000000000c05'),
      user_id: MEMBER,
      conversion_id: -12,
      offer_name: 'referral_bonus_conversion',
      conversion_status: 'approved',
      currency: 'THB',
      payout: 10.5,
      datetime_conversion: at('2026-03-16T05:00:00.000Z'),
      lifecycle_occurred_at: at('2026-03-16T05:00:00.000Z'),
    },
    {
      _id: new Types.ObjectId('000000000000000000000d01'),
      user_id: OTHER,
      conversion_id: 8001,
      offer_name: 'Lazada',
      conversion_status: 'approved',
      currency: 'THB',
      payout: 500,
      datetime_conversion: at('2026-03-11T05:00:00.000Z'),
    },
  ]);
  const adjustments = new FakeModel([
    {
      _id: new Types.ObjectId('000000000000000000000e01'),
      user_id: MEMBER,
      type: 'credit',
      amount: 15,
      currency: 'THB',
      reason: 'Goodwill for late payout',
      admin_id: 'admin-9',
      admin_name: 'Ops Nine',
      idempotency_key: 'idem-adjust-secret',
      createdAt: at('2026-02-01T05:00:00.000Z'),
    },
    {
      _id: new Types.ObjectId('000000000000000000000e02'),
      user_id: MEMBER,
      type: 'debit',
      amount: 5,
      currency: 'THB',
      reason: 'Duplicate credit reversed',
      admin_id: 'admin-9',
      admin_name: 'Ops Nine',
      idempotency_key: 'idem-adjust-secret-2',
      createdAt: at('2026-02-02T05:00:00.000Z'),
    },
    {
      _id: new Types.ObjectId('000000000000000000000f01'),
      user_id: OTHER,
      type: 'credit',
      amount: 1000,
      currency: 'THB',
      reason: 'Other member',
      admin_id: 'admin-9',
      admin_name: 'Ops Nine',
      idempotency_key: 'idem-other',
      createdAt: at('2026-02-03T05:00:00.000Z'),
    },
  ]);
  const points = new FakeModel([
    {
      _id: new Types.ObjectId('000000000000000000001001'),
      user_id: MEMBER,
      point: 30,
      type: 'add',
      action: 'purchase',
      idempotency_key: 'idem-point-secret',
      createdAt: at('2026-03-21T05:00:00.000Z'),
    },
    {
      _id: new Types.ObjectId('000000000000000000001002'),
      user_id: MEMBER,
      point: 10,
      type: 'remove',
      action: 'purchase',
      createdAt: at('2026-03-22T05:00:00.000Z'),
    },
  ]);
  const feeRates = new FakeModel([{ _id: 'fee', system: 30, max_cap: 500 }]);
  const billingData = {
    pageForMember: jest.fn().mockResolvedValue(BILLING_PAGE),
    activityEventsForMember: jest
      .fn()
      .mockResolvedValue({ rows: [], total: 0 }),
  };
  const signInsData = {
    pageForMember: jest.fn().mockResolvedValue(SIGN_INS_PAGE),
  };
  const messagesData = {
    pageForMember: jest.fn().mockResolvedValue(MESSAGES_PAGE),
  };
  // #6402 Part 7: the stand-ins are the models of the real adapter.
  const service = new MemberActivityService(
    new MongoMemberActivityAdapter(
      users as never,
      myCashback as never,
      withdraws as never,
      conversions as never,
      adjustments as never,
      points as never,
      feeRates as never,
    ),
    billingData as never,
    signInsData as never,
    messagesData as never,
    new MongoUserReadAdapter(users as never),
  );
  return {
    service,
    users,
    myCashback,
    withdraws,
    conversions,
    adjustments,
    points,
    feeRates,
    billingData,
    signInsData,
    messagesData,
  };
}

const COUNTRY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
} as AdminGeoAccess;

describe('MemberActivityService (#3477)', () => {
  it('lists one member’s events newest first, each with the full event shape', async () => {
    const { service } = fixtures();

    const page = await service.list(
      MEMBER.toHexString(),
      { limit: 100 },
      HQ_ACCESS,
    );

    const times = page.data.map((e) => Date.parse(e.occurred_at));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    for (const event of page.data) {
      expect(Object.keys(event).sort()).toEqual(
        [
          'amount',
          'currency',
          'detail',
          'id',
          'occurred_at',
          'related_id',
          'related_type',
          'status',
          'title',
          'type',
        ].sort(),
      );
    }
    // 3 + 2 + 3 withdraw events, 3 tracked + 1 approved, reward, invite
    // reward, 2 adjustments, 2 points, 1 friend.
    expect(page.meta).toEqual({
      total: 19,
      page: 1,
      limit: 100,
      totalPages: 1,
    });
    expect(page.data).toHaveLength(19);
  });

  it('shows a requested, approved and paid withdrawal as three events at their own times', async () => {
    const { service } = fixtures();

    const page = await service.list(
      MEMBER.toHexString(),
      { limit: 100 },
      HQ_ACCESS,
    );
    const events = page.data.filter(
      (e) => e.related_id === '000000000000000000000a01',
    );

    expect(events.map((e) => [e.type, e.occurred_at])).toEqual([
      ['withdrawal_paid', '2026-04-03T02:00:00.000Z'],
      ['withdrawal_approved', '2026-04-02T02:00:00.000Z'],
      ['withdrawal_requested', '2026-04-01T02:00:00.000Z'],
    ]);
    expect(events[0]).toEqual({
      id: 'withdraw:000000000000000000000a01:paid',
      type: 'withdrawal_paid',
      title: 'Withdrawal paid',
      amount: 250,
      currency: 'THB',
      status: 'paid',
      related_type: 'withdraw',
      related_id: '000000000000000000000a01',
      detail: null,
      occurred_at: '2026-04-03T02:00:00.000Z',
    });
  });

  it('shows a rejected and a returned withdrawal as their own events', async () => {
    const { service } = fixtures();

    const page = await service.list(
      MEMBER.toHexString(),
      { type: ['withdrawal_rejected', 'withdrawal_returned'] },
      HQ_ACCESS,
    );

    expect(page.data.map((e) => [e.type, e.related_id, e.occurred_at])).toEqual(
      [
        [
          'withdrawal_returned',
          '000000000000000000000a03',
          '2026-06-04T02:00:00.000Z',
        ],
        // No rejected_at exists, so the rejection is dated by updatedAt.
        [
          'withdrawal_rejected',
          '000000000000000000000a02',
          '2026-05-02T02:00:00.000Z',
        ],
      ],
    );
    expect(page.data[1].amount).toBe(100);
  });

  it('shows purchases as cashback at the member’s net amount, and payouts as rewards, never cashback', async () => {
    const { service, conversions } = fixtures();

    const page = await service.list(
      MEMBER.toHexString(),
      {
        type: [
          'cashback_tracked',
          'cashback_approved',
          'reward',
          'invite_reward',
        ],
        limit: 100,
      },
      HQ_ACCESS,
    );
    const rows = page.data.map((e) => [e.type, e.related_id, e.amount]);

    expect(rows).toEqual([
      ['cashback_approved', '000000000000000000000c01', 70],
      ['invite_reward', '000000000000000000000c05', 10.5],
      ['reward', '000000000000000000000c04', 20],
      ['cashback_tracked', '000000000000000000000c03', 28],
      ['cashback_tracked', '000000000000000000000c02', 35],
      ['cashback_tracked', '000000000000000000000c01', 70],
    ]);
    const tracked = page.data.find(
      (e) => e.id === 'conversion:000000000000000000000c03:tracked',
    );
    // No lifecycle time: the tracked event carries the current status.
    expect(tracked).toMatchObject({ status: 'approved', detail: 'Agoda' });
    expect(
      page.data.filter(
        (e) =>
          e.type.startsWith('cashback') &&
          ['000000000000000000000c04', '000000000000000000000c05'].includes(
            e.related_id,
          ),
      ),
    ).toEqual([]);
    // Payout rows never expose the internal offer name.
    expect(page.data.find((e) => e.type === 'reward')?.detail).toBeNull();
    // The amount comes from the shared payout stages (#2848), never raw payout.
    const pipeline = conversions.pipelines[0] as Record<string, unknown>[];
    expect(
      pipeline.some(
        (stage) =>
          stage.$addFields && 'payoutNew' in (stage.$addFields as object),
      ),
    ).toBe(true);
    expect(
      pipeline.some(
        (stage) =>
          (stage.$lookup as { from?: string } | undefined)?.from === 'offers',
      ),
    ).toBe(true);
  });

  it('shows admin wallet credits and debits with their reason', async () => {
    const { service } = fixtures();

    const page = await service.list(
      MEMBER.toHexString(),
      { type: ['wallet_credit', 'wallet_debit'] },
      HQ_ACCESS,
    );

    expect(page.data).toEqual([
      expect.objectContaining({
        id: 'wallet_adjustment:000000000000000000000e02:debit',
        type: 'wallet_debit',
        title: 'Admin debit',
        amount: 5,
        currency: 'THB',
        detail: 'Duplicate credit reversed',
      }),
      expect.objectContaining({
        type: 'wallet_credit',
        title: 'Admin credit',
        amount: 15,
        detail: 'Goodwill for late payout',
      }),
    ]);
  });

  it('shows points as points, and a friend joining with no amount', async () => {
    const { service } = fixtures();

    const page = await service.list(
      MEMBER.toHexString(),
      { type: ['points_earned', 'points_removed', 'invite_joined'] },
      HQ_ACCESS,
    );

    expect(page.data.map((e) => [e.type, e.amount, e.currency])).toEqual([
      ['points_removed', 10, 'POINTS'],
      ['points_earned', 30, 'POINTS'],
      ['invite_joined', null, null],
    ]);
    expect(page.data[2]).toMatchObject({
      related_type: 'user',
      related_id: FRIEND.toHexString(),
      title: 'Friend joined',
    });
  });

  it('never puts one member’s events on another member’s timeline', async () => {
    const { service } = fixtures();

    const mine = await service.list(
      MEMBER.toHexString(),
      { limit: 100 },
      HQ_ACCESS,
    );
    const theirs = await service.list(
      OTHER.toHexString(),
      { limit: 100 },
      HQ_ACCESS,
    );

    const mineIds = new Set(mine.data.map((e) => e.related_id));
    expect(theirs.data.map((e) => e.related_id).sort()).toEqual(
      [
        '000000000000000000000b01',
        '000000000000000000000b01',
        '000000000000000000000d01',
        '000000000000000000000f01',
      ].sort(),
    );
    for (const event of theirs.data) {
      expect(mineIds.has(event.related_id)).toBe(false);
    }
  });

  it('applies type, Bangkok-day range, search and paging together, with a matching total', async () => {
    const { service } = fixtures();

    // 2026-03-10 05:00Z .. 2026-03-16 05:00Z are all inside 10-16 March in
    // Bangkok; the 20 March approval and later rows are not.
    const query = {
      type: ['cashback_tracked', 'reward', 'invite_reward'],
      from: '2026-03-10',
      to: '2026-03-16',
      limit: 2,
    };
    const first = await service.list(
      MEMBER.toHexString(),
      { ...query, page: 1 },
      HQ_ACCESS,
    );
    const second = await service.list(
      MEMBER.toHexString(),
      { ...query, page: 2 },
      HQ_ACCESS,
    );

    expect(first.meta).toEqual({ total: 5, page: 1, limit: 2, totalPages: 3 });
    expect(first.data.map((e) => e.related_id)).toEqual([
      '000000000000000000000c05',
      '000000000000000000000c04',
    ]);
    expect(second.data.map((e) => e.related_id)).toEqual([
      '000000000000000000000c03',
      '000000000000000000000c02',
    ]);

    const searched = await service.list(
      MEMBER.toHexString(),
      { ...query, search: 'shop', page: 1 },
      HQ_ACCESS,
    );
    expect(searched.meta.total).toBe(1);
    expect(searched.data.map((e) => e.detail)).toEqual(['Shopee']);
  });

  it('cuts a Bangkok day at 17:00 UTC the day before', async () => {
    const { service } = fixtures();

    // The friend joined 2026-03-05T03:00Z, which is 10:00 on 5 March in
    // Bangkok.
    const onDay = await service.list(
      MEMBER.toHexString(),
      { type: ['invite_joined'], from: '2026-03-05', to: '2026-03-05' },
      HQ_ACCESS,
    );
    const dayBefore = await service.list(
      MEMBER.toHexString(),
      { type: ['invite_joined'], from: '2026-03-04', to: '2026-03-04' },
      HQ_ACCESS,
    );

    expect(onDay.meta.total).toBe(1);
    expect(dayBefore.meta.total).toBe(0);
  });

  it('searches by title, related id, offer name and adjustment reason, with the input escaped', async () => {
    const { service } = fixtures();
    const run = async (search: string) =>
      (
        await service.list(
          MEMBER.toHexString(),
          { search, limit: 100 },
          HQ_ACCESS,
        )
      ).data;

    expect((await run('withdrawal paid')).map((e) => e.type)).toEqual([
      'withdrawal_paid',
    ]);
    expect((await run('000000000000000000000a02')).map((e) => e.type)).toEqual([
      'withdrawal_rejected',
      'withdrawal_requested',
    ]);
    expect((await run('goodwill')).map((e) => e.type)).toEqual([
      'wallet_credit',
    ]);
    expect((await run('lazada')).map((e) => e.id)).toEqual([
      'conversion:000000000000000000000c01:approved',
      'conversion:000000000000000000000c01:tracked',
    ]);
    // A regex metacharacter is a literal, not a pattern that matches all.
    expect(await run('.*')).toEqual([]);
  });

  it('caps the page size at 100', async () => {
    const { service } = fixtures();

    const page = await service.list(
      MEMBER.toHexString(),
      { limit: 5000 },
      HQ_ACCESS,
    );

    expect(page.meta.limit).toBe(100);
  });

  it('never returns a bank account number, idempotency key, email or phone', async () => {
    const { service } = fixtures();

    const page = await service.list(
      MEMBER.toHexString(),
      { limit: 100 },
      HQ_ACCESS,
    );
    const body = JSON.stringify(page);

    for (const secret of [
      '1234567890',
      'idem-',
      '@example.com',
      '0812345678',
      'Ops Nine',
      'admin-9',
    ]) {
      expect(body).not.toContain(secret);
    }
  });

  it('refuses an admin outside the member’s market, the same way list-check-admin does', async () => {
    const { service } = fixtures();

    await expect(
      service.list(MEMBER.toHexString(), {}, COUNTRY),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('returns an empty page for a MyCashback-only id with no linked user', async () => {
    const { service } = fixtures();

    await expect(
      service.list(
        MCB_UNLINKED.toHexString(),
        { page: 2, limit: 10 },
        HQ_ACCESS,
      ),
    ).resolves.toEqual({
      data: [],
      meta: { total: 0, page: 2, limit: 10, totalPages: 0 },
    });
    // Unlinked MyCashback has no market, so a country admin is refused.
    await expect(
      service.list(MCB_UNLINKED.toHexString(), {}, COUNTRY),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('reads a linked MyCashback id as the member who holds the link', async () => {
    const { service, users } = fixtures();
    users.docs[0].mycashback_linked_ids = MCB_UNLINKED;

    const page = await service.list(
      MCB_UNLINKED.toHexString(),
      { type: ['wallet_credit'] },
      HQ_ACCESS,
    );

    expect(page.data.map((e) => e.related_id)).toEqual([
      '000000000000000000000e01',
    ]);
  });

  it('returns 404 for an unknown member and 400 for a malformed id', async () => {
    const { service } = fixtures();

    await expect(
      service.list('665f0c0ffee00000000000ff', {}, HQ_ACCESS),
    ).rejects.toBeInstanceOf(NotFoundException);
    for (const bad of ['nope', 'aaaaaaaaaaaa', '']) {
      await expect(service.list(bad, {}, HQ_ACCESS)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    }
  });

  it('refuses a from after to and a day that does not exist', async () => {
    const { service } = fixtures();

    for (const range of [
      { from: '2026-03-10', to: '2026-03-09' },
      { from: '2026-02-30' },
      { to: '2026-13-01' },
    ]) {
      await expect(
        service.list(MEMBER.toHexString(), range, HQ_ACCESS),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it('shows purchases with no amount, rather than a wrong one, when no fee rate is configured', async () => {
    const { service, feeRates } = fixtures();
    feeRates.docs.length = 0;

    const page = await service.list(
      MEMBER.toHexString(),
      { type: ['cashback_tracked', 'reward'] },
      HQ_ACCESS,
    );

    expect(page.data.map((e) => [e.type, e.amount])).toEqual([
      ['reward', 20],
      ['cashback_tracked', null],
      ['cashback_tracked', null],
      ['cashback_tracked', null],
    ]);
  });
});

describe('MemberActivityService.billing (#4069)', () => {
  it('reads the billing page of the member the timeline resolves, with the page asked for', async () => {
    const { service, billingData } = fixtures();

    await expect(
      service.billing(MEMBER.toHexString(), { page: 2, limit: 50 }, HQ_ACCESS),
    ).resolves.toBe(BILLING_PAGE);

    expect(billingData.pageForMember).toHaveBeenCalledTimes(1);
    const [memberId, page, limit] = billingData.pageForMember.mock.calls[0];
    expect(String(memberId)).toBe(MEMBER.toHexString());
    expect([page, limit]).toEqual([2, 50]);
  });

  it('reads a linked MyCashback id as the member who holds the link', async () => {
    const { service, users, billingData } = fixtures();
    users.docs[0].mycashback_linked_ids = MCB_UNLINKED;

    await service.billing(MCB_UNLINKED.toHexString(), {}, HQ_ACCESS);

    expect(String(billingData.pageForMember.mock.calls[0][0])).toBe(
      MEMBER.toHexString(),
    );
  });

  it('gives an unlinked MyCashback id the empty page and names no account', async () => {
    const { service, billingData } = fixtures();

    await service.billing(
      MCB_UNLINKED.toHexString(),
      { page: 1, limit: 10 },
      HQ_ACCESS,
    );

    expect(billingData.pageForMember).toHaveBeenCalledWith(null, 1, 10);
  });

  it('refuses an admin outside the member market, an unknown member and a malformed id before any billing read', async () => {
    const { service, billingData } = fixtures();

    await expect(
      service.billing(MEMBER.toHexString(), {}, COUNTRY),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.billing('665f0c0ffee00000000000ff', {}, HQ_ACCESS),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.billing('nope', {}, HQ_ACCESS)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(billingData.pageForMember).not.toHaveBeenCalled();
  });
});

describe('MemberActivityService.signIns (#3478)', () => {
  it('reads the sign-ins of the member the timeline resolves, with the Bangkok days as instants, the IP and the page asked for', async () => {
    const { service, signInsData } = fixtures();

    await expect(
      service.signIns(
        MEMBER.toHexString(),
        {
          from: '2026-10-28',
          to: '2026-10-28',
          ip: '203.0.113.',
          page: 2,
          limit: 50,
        },
        HQ_ACCESS,
      ),
    ).resolves.toBe(SIGN_INS_PAGE);

    expect(signInsData.pageForMember).toHaveBeenCalledTimes(1);
    const [memberId, query] = signInsData.pageForMember.mock.calls[0];
    expect(String(memberId)).toBe(MEMBER.toHexString());
    expect(query).toEqual({
      start: new Date('2026-10-27T17:00:00.000Z'),
      endExclusive: new Date('2026-10-28T17:00:00.000Z'),
      ip: '203.0.113.',
      page: 2,
      limit: 50,
    });
  });

  it('leaves a side of the range open when that day is not given', async () => {
    const { service, signInsData } = fixtures();

    await service.signIns(
      MEMBER.toHexString(),
      { to: '2026-10-28' },
      HQ_ACCESS,
    );

    const [, query] = signInsData.pageForMember.mock.calls[0];
    expect(query.start).toBeUndefined();
    expect(query.endExclusive).toEqual(new Date('2026-10-28T17:00:00.000Z'));
  });

  it('reads a linked MyCashback id as the member who holds the link', async () => {
    const { service, users, signInsData } = fixtures();
    users.docs[0].mycashback_linked_ids = MCB_UNLINKED;

    await service.signIns(MCB_UNLINKED.toHexString(), {}, HQ_ACCESS);

    expect(String(signInsData.pageForMember.mock.calls[0][0])).toBe(
      MEMBER.toHexString(),
    );
  });

  it('gives an unlinked MyCashback id the empty page and names no account', async () => {
    const { service, signInsData } = fixtures();

    await service.signIns(
      MCB_UNLINKED.toHexString(),
      { page: 1, limit: 10 },
      HQ_ACCESS,
    );

    expect(signInsData.pageForMember).toHaveBeenCalledWith(null, {
      ip: undefined,
      page: 1,
      limit: 10,
    });
  });

  it('refuses a day that does not exist and a start after the end before looking the member up', async () => {
    const { service, signInsData } = fixtures();
    // An unknown member: the lookup would answer 404, so a 400 proves the
    // day checks ran first.
    const unknown = '665f0c0ffee00000000000ff';

    await expect(
      service.signIns(unknown, { from: '2026-02-30' }, HQ_ACCESS),
    ).rejects.toThrow('Dates must be real calendar days written YYYY-MM-DD.');
    await expect(
      service.signIns(
        unknown,
        { from: '2026-10-29', to: '2026-10-28' },
        HQ_ACCESS,
      ),
    ).rejects.toThrow('The start date is after the end date.');
    expect(signInsData.pageForMember).not.toHaveBeenCalled();
  });

  it('refuses an admin outside the member market, an unknown member and a malformed id before any sign-in read', async () => {
    const { service, signInsData } = fixtures();

    await expect(
      service.signIns(MEMBER.toHexString(), {}, COUNTRY),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.signIns('665f0c0ffee00000000000ff', {}, HQ_ACCESS),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.signIns('nope', {}, HQ_ACCESS)).rejects.toThrow(
      BadRequestException,
    );
    expect(signInsData.pageForMember).not.toHaveBeenCalled();
  });
});

/**
 * #5723 slice 2.4: the member's Messages tab reads the member the timeline
 * resolves, inside the admin's markets, before any delivery row is read.
 * Delivery rows carry no market, so the scope is the member's (one record).
 */
describe('MemberActivityService.messages (#5723 slice 2.4)', () => {
  const TH_ONLY: AdminGeoAccess = {
    scope: { kind: 'country', countryCodes: ['TH'] },
    countrySet: ['TH'],
  } as AdminGeoAccess;
  const NO_COUNTRY: AdminGeoAccess = {
    scope: { kind: 'country', countryCodes: [] },
    countrySet: [],
  } as AdminGeoAccess;

  it('reads the messages of the member the timeline resolves, with the channel and the page asked for', async () => {
    const { service, messagesData } = fixtures();

    await expect(
      service.messages(
        MEMBER.toHexString(),
        { channel: 'email', page: 2, limit: 50 },
        HQ_ACCESS,
      ),
    ).resolves.toBe(MESSAGES_PAGE);

    expect(messagesData.pageForMember).toHaveBeenCalledTimes(1);
    const [memberId, query] = messagesData.pageForMember.mock.calls[0];
    expect(String(memberId)).toBe(MEMBER.toHexString());
    expect(query).toEqual({ channel: 'email', page: 2, limit: 50 });
  });

  it('lets a country Super Admin read a member of their own market', async () => {
    const { service, messagesData } = fixtures();

    await service.messages(MEMBER.toHexString(), {}, TH_ONLY);

    expect(String(messagesData.pageForMember.mock.calls[0][0])).toBe(
      MEMBER.toHexString(),
    );
  });

  it('refuses a country Super Admin a member of another market, with the scope words, before any delivery row is read', async () => {
    const { service, users, messagesData } = fixtures();
    users.docs[0].market = 'VN';

    const error: unknown = await service
      .messages(MEMBER.toHexString(), {}, TH_ONLY)
      .then(
        () => undefined,
        (rejected: unknown) => rejected,
      );

    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).message).toBe(
      'This record is outside your assigned markets.',
    );
    expect(messagesData.pageForMember).not.toHaveBeenCalled();
  });

  it('refuses an assignment with no country, and a member with no market to a country admin', async () => {
    const { service, users, messagesData } = fixtures();

    await expect(
      service.messages(MEMBER.toHexString(), {}, NO_COUNTRY),
    ).rejects.toBeInstanceOf(ForbiddenException);
    delete users.docs[0].market;
    await expect(
      service.messages(MEMBER.toHexString(), {}, COUNTRY),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(messagesData.pageForMember).not.toHaveBeenCalled();
  });

  it('reads a linked MyCashback id as the member who holds the link', async () => {
    const { service, users, messagesData } = fixtures();
    users.docs[0].mycashback_linked_ids = MCB_UNLINKED;

    await service.messages(MCB_UNLINKED.toHexString(), {}, HQ_ACCESS);

    expect(String(messagesData.pageForMember.mock.calls[0][0])).toBe(
      MEMBER.toHexString(),
    );
  });

  it('gives head office the empty page for an unlinked MyCashback id, and refuses it to a country admin', async () => {
    const { service, messagesData } = fixtures();

    await service.messages(
      MCB_UNLINKED.toHexString(),
      { page: 1, limit: 10 },
      HQ_ACCESS,
    );
    expect(messagesData.pageForMember).toHaveBeenCalledWith(null, {
      channel: undefined,
      page: 1,
      limit: 10,
    });

    messagesData.pageForMember.mockClear();
    await expect(
      service.messages(MCB_UNLINKED.toHexString(), {}, TH_ONLY),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(messagesData.pageForMember).not.toHaveBeenCalled();
  });

  it('answers an unknown member 404 and a malformed id 400 before any delivery row is read', async () => {
    const { service, messagesData } = fixtures();

    await expect(
      service.messages('665f0c0ffee00000000000ff', {}, HQ_ACCESS),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.messages('nope', {}, HQ_ACCESS)).rejects.toThrow(
      BadRequestException,
    );
    expect(messagesData.pageForMember).not.toHaveBeenCalled();
  });
});

/**
 * 18B (#4812, R119): the nightly referral bonus clawback writes a wallet line
 * to take back or give back an inviter's bonus. The timeline titles it from
 * the line's stored `partner_reversal.subject`, never as a colleague's manual
 * debit or credit, and a paid invite reward it took back says so beside its
 * whole amount. Display only.
 */
describe('MemberActivityService: the referral bonus clawback (18B #4812, R119)', () => {
  const line = (
    id: string,
    type: 'debit' | 'credit',
    reversal: Doc,
    createdAt: string,
  ): Doc => ({
    _id: new Types.ObjectId(id),
    user_id: MEMBER,
    type,
    amount: 10.5,
    currency: 'THB',
    reason: 'The friend’s order was rejected after the bonus was paid',
    partner_reversal: {
      conversion_id: '7001',
      source: 'involve',
      episode: 1,
      partner_status: 'rejected',
      ...reversal,
    },
    admin_id: 'system:referral-bonus-reversal',
    admin_name: 'Referral bonus clawback (automatic)',
    createdAt: at(createdAt),
  });
  const bonus = (id: string, extra: Doc): Doc => ({
    _id: new Types.ObjectId(id),
    user_id: MEMBER,
    conversion_id: -20,
    offer_name: 'referral_bonus_conversion',
    conversion_status: 'approved',
    currency: 'THB',
    payout: 12,
    datetime_conversion: at('2026-03-17T05:00:00.000Z'),
    ...extra,
  });
  const wallet = async (docs: Doc[]) => {
    const { service, adjustments } = fixtures();
    adjustments.docs.push(...docs);
    const page = await service.list(
      MEMBER.toHexString(),
      { type: ['wallet_credit', 'wallet_debit'] },
      HQ_ACCESS,
    );
    return page.data.map((e) => [e.related_id, e.type, e.title, e.amount]);
  };

  it('titles the clawback’s take-back and give-back lines for what they are, from the stored subject (R119)', async () => {
    const rows = await wallet([
      line(
        '000000000000000000000e11',
        'debit',
        {
          kind: 'take_back',
          subject: 'referral_bonus',
          brand: 'Referral bonus',
        },
        '2026-03-25T05:00:00.000Z',
      ),
      line(
        '000000000000000000000e12',
        'credit',
        { kind: 'restore', subject: 'referral_bonus', brand: 'Referral bonus' },
        '2026-03-26T05:00:00.000Z',
      ),
    ]);

    expect(rows).toEqual([
      [
        '000000000000000000000e12',
        'wallet_credit',
        'Referral bonus given back',
        10.5,
      ],
      [
        '000000000000000000000e11',
        'wallet_debit',
        'Referral bonus taken back',
        10.5,
      ],
      ['000000000000000000000e02', 'wallet_debit', 'Admin debit', 5],
      ['000000000000000000000e01', 'wallet_credit', 'Admin credit', 15],
    ]);
  });

  it('leaves every other debit and credit in the admin’s words, a partner’s take-back and restore included (R119)', async () => {
    const rows = await wallet([
      line(
        '000000000000000000000e13',
        'debit',
        { kind: 'take_back', brand: 'Lazada' },
        '2026-03-27T05:00:00.000Z',
      ),
      line(
        '000000000000000000000e14',
        'credit',
        { kind: 'restore', brand: 'Lazada' },
        '2026-03-28T05:00:00.000Z',
      ),
      line(
        '000000000000000000000e15',
        'debit',
        { kind: 'adjust', subject: 'referral_bonus', brand: 'Referral bonus' },
        '2026-03-29T05:00:00.000Z',
      ),
    ]);

    expect(rows.map(([id, , title]) => [id, title])).toEqual([
      ['000000000000000000000e15', 'Admin debit'],
      ['000000000000000000000e14', 'Admin credit'],
      ['000000000000000000000e13', 'Admin debit'],
      ['000000000000000000000e02', 'Admin debit'],
      ['000000000000000000000e01', 'Admin credit'],
    ]);
  });

  it('says a paid invite reward the clawback took back, open or final, and keeps its whole amount and status (R119)', async () => {
    const { service, conversions } = fixtures();
    conversions.docs.push(
      bonus('000000000000000000000c06', {
        referral_bonus_reversal_open_at: at('2026-03-25T05:00:00.000Z'),
      }),
      bonus('000000000000000000000c07', {
        datetime_conversion: at('2026-03-18T05:00:00.000Z'),
        payout: 14,
        referral_bonus_reversal_open_at: at('2026-03-25T05:00:00.000Z'),
        referral_bonus_reversal_final_at: at('2026-03-27T05:00:00.000Z'),
      }),
    );

    const page = await service.list(
      MEMBER.toHexString(),
      { type: ['invite_reward'] },
      HQ_ACCESS,
    );

    expect(
      page.data.map((e) => [e.related_id, e.title, e.amount, e.status]),
    ).toEqual([
      [
        '000000000000000000000c07',
        'Invite reward, taken back (final)',
        14,
        'approved',
      ],
      ['000000000000000000000c06', 'Invite reward, taken back', 12, 'approved'],
      ['000000000000000000000c05', 'Invite reward', 10.5, 'approved'],
    ]);
  });

  it('never says taken back on an invite reward that is not paid (R119)', async () => {
    const { service, conversions } = fixtures();
    const marked = {
      referral_bonus_reversal_open_at: at('2026-03-25T05:00:00.000Z'),
      referral_bonus_reversal_final_at: at('2026-03-27T05:00:00.000Z'),
    };
    conversions.docs.push(
      bonus('000000000000000000000c08', {
        conversion_status: 'pending',
        ...marked,
      }),
      bonus('000000000000000000000c09', {
        conversion_status: 'rejected',
        ...marked,
      }),
    );

    const page = await service.list(
      MEMBER.toHexString(),
      { type: ['invite_reward'] },
      HQ_ACCESS,
    );

    expect(page.data.map((e) => e.title)).toEqual([
      'Invite reward',
      'Invite reward',
      'Invite reward',
    ]);
  });

  it('reads the clawback’s two markers in the conversion read (R119)', async () => {
    const { service, conversions } = fixtures();

    await service.list(
      MEMBER.toHexString(),
      { type: ['invite_reward'] },
      HQ_ACCESS,
    );

    const pipeline = conversions.pipelines[0] as Doc[];
    expect(pipeline[pipeline.length - 1].$project).toMatchObject({
      referral_bonus_reversal_open_at: 1,
      referral_bonus_reversal_final_at: 1,
    });
  });

  describe('GoGoPass billing events in Activity (#4069 S1d)', () => {
    const billingRow = (
      id: string,
      overrides: Record<string, unknown> = {},
    ) => ({
      id,
      event_type: 'renewal',
      occurred_at: '2026-03-26T05:00:00.000Z',
      product_id: 'gogopass_monthly_thb_v2',
      new_product_id: null,
      period_type: 'normal',
      store: 'app_store',
      environment: 'production',
      price_minor: 9900,
      currency: 'THB',
      reason: null,
      is_family_share: null,
      purchased_at: '2026-03-26T05:00:00.000Z',
      expires_at: '2026-04-26T05:00:00.000Z',
      ...overrides,
    });

    it('maps all 10 billing event types with Option A money rules and allowlisted detail', async () => {
      const { service, billingData } = fixtures();
      const rows = [
        billingRow('000000000000000000000b10', {
          event_type: 'transfer',
          occurred_at: '2026-03-30T10:00:00.000Z',
          store: 'unknown',
          product_id: null,
          price_minor: 9900,
          currency: 'THB',
        }),
        billingRow('000000000000000000000b09', {
          event_type: 'refund_reversed',
          occurred_at: '2026-03-30T09:00:00.000Z',
          price_minor: 1239,
          currency: 'KWD',
          store: 'stripe',
        }),
        billingRow('000000000000000000000b08', {
          event_type: 'refund',
          occurred_at: '2026-03-30T08:00:00.000Z',
          price_minor: -9900,
          currency: 'THB',
          store: 'app_store',
        }),
        billingRow('000000000000000000000b07', {
          event_type: 'expiration',
          occurred_at: '2026-03-30T07:00:00.000Z',
          reason: 'billing_error',
          price_minor: 9900,
          currency: 'THB',
        }),
        billingRow('000000000000000000000b06', {
          event_type: 'billing_issue',
          occurred_at: '2026-03-30T06:00:00.000Z',
          store: 'play_store',
          price_minor: 9900,
          currency: 'THB',
        }),
        billingRow('000000000000000000000b05', {
          event_type: 'uncancel',
          occurred_at: '2026-03-30T05:00:00.000Z',
          store: 'rc_billing',
          price_minor: 9900,
          currency: 'THB',
        }),
        billingRow('000000000000000000000b04', {
          event_type: 'cancel',
          occurred_at: '2026-03-30T04:00:00.000Z',
          reason: 'unsubscribe',
          environment: 'sandbox',
          price_minor: 9900,
          currency: 'THB',
        }),
        billingRow('000000000000000000000b03', {
          event_type: 'product_change',
          occurred_at: '2026-03-30T03:00:00.000Z',
          product_id: 'gogopass_monthly',
          new_product_id: 'gogopass_yearly',
          price_minor: 9900,
          currency: 'THB',
        }),
        billingRow('000000000000000000000b02', {
          event_type: 'renewal',
          occurred_at: '2026-03-30T02:00:00.000Z',
          price_minor: 9900,
          currency: 'THB',
          period_type: 'intro',
        }),
        billingRow('000000000000000000000b01', {
          event_type: 'initial',
          occurred_at: '2026-03-30T01:00:00.000Z',
          period_type: 'trial',
          price_minor: 0,
          currency: 'THB',
        }),
        billingRow('000000000000000000000b00', {
          event_type: 'initial',
          occurred_at: '2026-03-30T00:00:00.000Z',
          period_type: 'normal',
          price_minor: 1200,
          currency: 'JPY',
        }),
      ];
      billingData.activityEventsForMember.mockResolvedValue({
        rows,
        total: rows.length,
      });

      const page = await service.list(
        MEMBER.toHexString(),
        {
          type: [
            'gogopass_initial',
            'gogopass_renewal',
            'gogopass_product_change',
            'gogopass_cancel',
            'gogopass_uncancel',
            'gogopass_billing_issue',
            'gogopass_expiration',
            'gogopass_refund',
            'gogopass_refund_reversed',
            'gogopass_transfer',
          ],
          limit: 100,
        },
        HQ_ACCESS,
      );

      expect(page.meta.total).toBe(rows.length);
      expect(
        page.data.map((e) => [
          e.type,
          e.title,
          e.amount,
          e.currency,
          e.status,
          e.related_type,
          e.detail,
        ]),
      ).toEqual([
        [
          'gogopass_transfer',
          'GoGoPass transferred',
          null,
          null,
          null,
          'gogopass_billing',
          null,
        ],
        [
          'gogopass_refund_reversed',
          'GoGoPass refund reversed',
          1.23,
          'KWD',
          null,
          'gogopass_billing',
          'Stripe · gogopass_monthly_thb_v2',
        ],
        [
          'gogopass_refund',
          'GoGoPass refunded',
          -99,
          'THB',
          null,
          'gogopass_billing',
          'App Store · gogopass_monthly_thb_v2',
        ],
        [
          'gogopass_expiration',
          'GoGoPass expired',
          null,
          null,
          null,
          'gogopass_billing',
          'App Store · gogopass_monthly_thb_v2 · billing error',
        ],
        [
          'gogopass_billing_issue',
          'GoGoPass billing issue',
          null,
          null,
          null,
          'gogopass_billing',
          'Play Store · gogopass_monthly_thb_v2',
        ],
        [
          'gogopass_uncancel',
          'GoGoPass reactivated',
          null,
          null,
          null,
          'gogopass_billing',
          'Web · gogopass_monthly_thb_v2',
        ],
        [
          'gogopass_cancel',
          'GoGoPass cancelled',
          null,
          null,
          null,
          'gogopass_billing',
          'App Store · gogopass_monthly_thb_v2 · unsubscribe · Sandbox',
        ],
        [
          'gogopass_product_change',
          'GoGoPass plan changed',
          null,
          null,
          null,
          'gogopass_billing',
          'App Store · gogopass_monthly → gogopass_yearly',
        ],
        [
          'gogopass_renewal',
          'GoGoPass renewed',
          99,
          'THB',
          null,
          'gogopass_billing',
          'App Store · gogopass_monthly_thb_v2 · Intro',
        ],
        [
          'gogopass_initial',
          'GoGoPass trial started',
          0,
          'THB',
          null,
          'gogopass_billing',
          'App Store · gogopass_monthly_thb_v2',
        ],
        [
          'gogopass_initial',
          'GoGoPass started',
          1200,
          'JPY',
          null,
          'gogopass_billing',
          'App Store · gogopass_monthly_thb_v2',
        ],
      ]);
    });

    it('leaves amount and currency null when a money event lacks a valid currency or integer price', async () => {
      const { service, billingData } = fixtures();
      billingData.activityEventsForMember.mockResolvedValue({
        rows: [
          billingRow('000000000000000000000b11', {
            price_minor: 9900,
            currency: null,
          }),
          billingRow('000000000000000000000b12', {
            price_minor: null,
            currency: 'THB',
          }),
        ],
        total: 2,
      });

      const page = await service.list(
        MEMBER.toHexString(),
        { type: ['gogopass_renewal'] },
        HQ_ACCESS,
      );

      expect(page.data.map((e) => [e.amount, e.currency])).toEqual([
        [null, null],
        [null, null],
      ]);
    });

    it('keeps new_product_id in product_change detail when product_id is missing (#4069 S1d)', async () => {
      const { service, billingData } = fixtures();
      billingData.activityEventsForMember.mockResolvedValue({
        rows: [
          billingRow('000000000000000000000b13', {
            event_type: 'product_change',
            product_id: null,
            new_product_id: 'gogopass_yearly',
            store: 'app_store',
          }),
        ],
        total: 1,
      });

      const page = await service.list(
        MEMBER.toHexString(),
        { type: ['gogopass_product_change'] },
        HQ_ACCESS,
      );

      expect(page.data[0].detail).toBe('App Store · gogopass_yearly');
    });

    it('merges billing events newest-first alongside core events and sums totals', async () => {
      const { service, billingData } = fixtures();
      const basePage = await service.list(
        MEMBER.toHexString(),
        { limit: 100 },
        HQ_ACCESS,
      );
      const newestBilling = billingRow('000000000000000000000b99', {
        occurred_at: '2026-12-10T00:00:00.000Z',
      });
      billingData.activityEventsForMember.mockResolvedValue({
        rows: [newestBilling],
        total: 1,
      });

      const merged = await service.list(
        MEMBER.toHexString(),
        { limit: 100 },
        HQ_ACCESS,
      );

      expect(merged.meta.total).toBe(basePage.meta.total + 1);
      expect(merged.data[0].id).toBe(
        'gogopass_billing:000000000000000000000b99:renewal',
      );
      expect(merged.data[0].title).toBe('GoGoPass renewed');
    });
  });
});
