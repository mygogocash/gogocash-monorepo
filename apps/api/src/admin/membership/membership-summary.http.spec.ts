import 'reflect-metadata';
import {
  ForbiddenException,
  INestApplication,
  Logger,
  type Provider,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { ADMIN_V2_SUMMARY_PATHS } from '@gogocash/contracts';
import { Types } from 'mongoose';
import request from 'supertest';

import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES } from 'src/customer-billing/gogopass-billing-ledger.contract';
import { GoGoPassBillingEventSchema } from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import { createFakeCollection } from 'src/user/testing/fake-gogopass-lifecycle';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { AdminRegion } from '../scope/admin-region.schema';
import { AdminScopeService } from '../scope/admin-scope.service';
import { ADMIN_SCOPE_PORT_PROVIDER } from '../scope/admin-scope.mongo.adapter';
import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { MembershipController } from './membership.controller';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { MembershipService } from './membership.service';
import { MongoMembershipAdapter } from './membership.mongo.adapter';
import { MongoMembershipSummaryAdapter } from './membership-summary.mongo.adapter';
import { MembershipSummaryService } from './membership-summary.service';
import { MembershipSchema } from './schemas/membership.schema';

/*
 * #4361 (BE-02, page 26): the HTTP boundary of the Membership counts. The
 * real route table, the real global ValidationPipe and the real
 * SanitisedExceptionFilter, behind stand-in guards (who may reach the route
 * is pinned in admin-rbac-guards.spec.ts). Block B runs every kind of admin
 * through the real scope service, the real summary service and the real list
 * over the same fake collections.
 */

// ---- shared fakes (copied verbatim into membership-summary.http.spec.ts) ----

type Row = Record<string, unknown>;
type Call = {
  method: string;
  args: unknown[];
  chain: Array<[string, unknown[]]>;
};
type Stored = {
  users?: Row[];
  members?: Row[];
  ledger?: Row[];
  indexes?: unknown[];
};
type Failing = 'users' | 'left' | 'ledger' | 'paid';

const OCT_1 = new Date('2026-10-01T03:00:00.000Z');
const OCT_2 = new Date('2026-10-02T03:00:00.000Z');
const IN_MONTH = new Date('2026-10-05T03:00:00.000Z');
const LAST_MONTH = new Date('2026-09-20T03:00:00.000Z');
const LATER = new Date('2026-11-20T03:00:00.000Z');
const TIMED_OUT = Object.assign(new Error('operation exceeded time limit'), {
  code: 50,
  codeName: 'MaxTimeMSExpired',
});

// 24 hex digits: a kind (a0 account, b0 tier, c0 membership row), then n.
const oid = (kind: string, n: number) =>
  new Types.ObjectId(`${kind}${String(n).padStart(22, '0')}`);
const U = (n: number) => oid('a0', n);
const GOGOPASS_TIER = oid('b0', 1);
const LEGACY_TIER = oid('b0', 2);

function same(value: unknown, expected: unknown): boolean {
  if (expected instanceof Types.ObjectId) {
    return value instanceof Types.ObjectId && value.equals(expected);
  }
  if (expected instanceof Date) {
    return value instanceof Date && value.getTime() === expected.getTime();
  }
  return value === expected;
}

/** As MongoDB: only two dates or two numbers order against each other. */
function order(value: unknown, bound: unknown): number | null {
  if (value instanceof Date && bound instanceof Date) {
    return value.getTime() - bound.getTime();
  }
  if (typeof value === 'number' && typeof bound === 'number') {
    return value - bound;
  }
  return null;
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$and') {
      return (condition as Row[]).every((branch) => matches(row, branch));
    }
    if (key === '$or') {
      return (condition as Row[]).some((branch) => matches(row, branch));
    }
    if (key.startsWith('$')) throw new Error(`fake: unsupported ${key}`);
    const value = row[key];
    // As MongoDB: `{ field: null }` also matches a missing field.
    if (condition === null) return value == null;
    if (
      typeof condition !== 'object' ||
      condition instanceof Date ||
      condition instanceof Types.ObjectId
    ) {
      return same(value, condition);
    }
    const ops = condition as Row;
    return Object.entries(ops).every(([op, arg]) => {
      const diff = order(value, arg);
      switch (op) {
        case '$in':
          // As MongoDB: null in `$in` also matches a missing field.
          return (arg as unknown[]).some((item) =>
            item === null ? value == null : same(value, item),
          );
        case '$ne':
          // As MongoDB: `$ne` also matches a missing field.
          return arg === null ? value != null : !same(value, arg);
        case '$gt':
          return diff !== null && diff > 0;
        case '$gte':
          return diff !== null && diff >= 0;
        case '$lt':
          return diff !== null && diff < 0;
        case '$lte':
          return diff !== null && diff <= 0;
        case '$regex':
          return (
            typeof value === 'string' &&
            new RegExp(arg as string, (ops.$options as string) ?? '').test(
              value,
            )
          );
        case '$options':
          return true;
        default:
          throw new Error(`fake: unsupported operator ${op}`);
      }
    });
  });
}

const CHAIN_METHODS = [
  'select',
  'lean',
  'maxTimeMS',
  'limit',
  'skip',
  'sort',
  'populate',
  'session',
  'hint',
  'read',
  'collation',
  'allowDiskUse',
  'option',
];

/*
 * A query as Mongoose answers it: chainable, settled by `exec()`. Every
 * chained method is recorded with its arguments (and is otherwise a no-op),
 * so the reads pins see any cap, skip, sort or bound.
 */
function recorded(
  calls: Call[],
  method: string,
  args: unknown[],
  run: () => unknown,
) {
  const call: Call = { method, args, chain: [] };
  calls.push(call);
  const query: Record<string, unknown> = {};
  for (const name of CHAIN_METHODS) {
    query[name] = (...chained: unknown[]) => {
      call.chain.push([name, chained]);
      return query;
    };
  }
  query.exec = async () => {
    call.chain.push(['exec', []]);
    return run();
  };
  return query;
}

/** The driver's index list once the migration has run: `_id_` and the writer's four. */
function builtIndexes(): Row[] {
  return [
    { v: 2, key: { _id: 1 }, name: '_id_' },
    ...GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES.map((index) => ({
      v: 2,
      key: { ...index.key },
      name: index.name,
      ...(index.unique ? { unique: true } : {}),
      ...(index.partialFilterExpression
        ? { partialFilterExpression: index.partialFilterExpression }
        : {}),
    })),
  ];
}

function makeStores(stored: Stored = {}, failing?: Failing) {
  const users = stored.users ?? [];
  const memberships = createFakeCollection(MembershipSchema);
  const billing = createFakeCollection(GoGoPassBillingEventSchema);
  for (const member of stored.members ?? []) memberships.insert(member);
  for (const event of stored.ledger ?? []) billing.insert(event);
  const members = memberships.rows;
  const ledger = billing.rows;
  const userCalls: Call[] = [];
  const memberCalls: Call[] = [];
  const ledgerCalls: Call[] = [];
  const timeOut = (which: Failing) => {
    if (failing === which) throw TIMED_OUT;
  };
  const userModel = {
    find: jest.fn((filter: Row, ...rest: unknown[]) =>
      recorded(userCalls, 'find', [filter, ...rest], () => {
        timeOut('users');
        return users.filter((row) => matches(row, filter));
      }),
    ),
  };
  // The summary counts the left frame first and the paid frame second.
  let counted = 0;
  const membershipModel = {
    countDocuments: jest.fn((filter: Row, ...rest: unknown[]) => {
      const nth = counted++;
      return recorded(memberCalls, 'countDocuments', [filter, ...rest], () => {
        timeOut(nth === 0 ? 'left' : 'paid');
        return members.filter((row) => matches(row, filter)).length;
      });
    }),
    find: jest.fn((filter: Row, ...rest: unknown[]) =>
      recorded(memberCalls, 'find', [filter, ...rest], () =>
        members.filter((row) => matches(row, filter)),
      ),
    ),
  };
  const indexes = jest.fn(async () => stored.indexes ?? builtIndexes());
  const ledgerModel = {
    collection: { indexes },
    aggregate: jest.fn((pipeline: Row[], ...rest: unknown[]) =>
      recorded(ledgerCalls, 'aggregate', [pipeline, ...rest], () => {
        timeOut('ledger');
        const [match, group, ...more] = pipeline;
        const spec = (group?.$group ?? {}) as Row;
        const id = spec._id;
        if (
          more.length > 0 ||
          !match?.$match ||
          Object.keys(spec).length !== 1 ||
          typeof id !== 'string' ||
          !id.startsWith('$')
        ) {
          throw new Error('fake: unexpected pipeline');
        }
        const field = id.slice(1);
        const keys: unknown[] = [];
        for (const row of ledger) {
          if (!matches(row, match.$match as Row)) continue;
          // As MongoDB: a missing field groups under null.
          const key = row[field] ?? null;
          const seen = keys.some((known) =>
            known === null ? key === null : same(key, known),
          );
          if (!seen) keys.push(key);
        }
        return keys.map((_id) => ({ _id }));
      }),
    ),
  };
  const service = new MembershipSummaryService(
    new MongoMembershipSummaryAdapter(
      membershipModel as never,
      ledgerModel as never,
    ),
    new MongoUserReadAdapter(userModel as never),
  );
  const list = new MembershipService(
    new MongoMembershipAdapter(
      userModel as never,
      {} as never,
      membershipModel as never,
    ),
    {} as never,
    {} as never,
    new MongoTransactionAdapter({} as never),
  );
  return {
    service,
    list,
    userModel,
    membershipModel,
    ledgerModel,
    indexes,
    userCalls,
    memberCalls,
    ledgerCalls,
  };
}

const account = (n: number, fields: Row = {}): Row => ({
  _id: U(n),
  email: `member${n}@example.com`,
  username: `member${n}`,
  market: 'TH',
  ...fields,
});
/** A membership row: one per member (unique `user_id`). */
const member = (n: number, fields: Row = {}): Row => ({
  _id: oid('c0', n),
  user_id: U(n),
  tier_id: GOGOPASS_TIER,
  source: 'revenuecat',
  status: 'active',
  start_date: LAST_MONTH,
  end_date: LATER,
  cancelled_at: null,
  ...fields,
});
const active = (n: number, fields: Row = {}) =>
  member(n, { will_renew: true, ...fields });
/** The GoGoPass sync's expiry: status expired, end_date the store expiry. */
const expired = (n: number, end: Date | undefined, fields: Row = {}) =>
  member(n, { status: 'expired', end_date: end, will_renew: false, ...fields });
/** An admin cancel of a legacy admin-granted row: end_date stays as it was. */
const cancelled = (n: number, at: Date | undefined, fields: Row = {}) =>
  member(n, {
    source: 'admin',
    tier_id: LEGACY_TIER,
    status: 'cancelled',
    cancelled_at: at,
    cancellation_reason: 'support request',
    ...fields,
  });
/** A ledger row: a THB 49 renewal for member n, in production, this month. */
const charge = (
  n: number | null,
  { event_type = 'renewal', ...fields }: Row = {},
): Row => ({
  event_id: `synthetic-event-${n}-${String(event_type)}`,
  // An initial purchase and a renewal have separate transactions. A refund
  // can share the renewal's transaction because its event type differs.
  store_transaction_id: `synthetic-transaction-${n}${event_type === 'initial' ? '-initial' : ''}`,
  event_type,
  period_type: 'normal',
  environment: 'production',
  price_minor: 4900,
  currency: 'THB',
  store: 'play_store',
  purchased_at: IN_MONTH,
  observed_at: IN_MONTH,
  ...(n === null ? {} : { user_id: U(n), app_user_id: `rc-member-${n}` }),
  ...fields,
});

/*
 * Nine accounts in five countries (2 has no market, read as TH). Left this
 * month: 1, 2 (an admin cancel), 3 and 5. Charged this month: 4, 5 and 7
 * (7 twice), plus a charge with no member link and one for account 9, which
 * has no membership row. 6 has a sandbox charge only; 8 left and paid last
 * month.
 */
const FIX: Stored = {
  users: [
    account(1, { email: 'nok@example.com', username: 'nok' }),
    account(2, { market: undefined, username: 'pim' }),
    account(3, { market: 'VN', username: 'nokia' }),
    account(4, { market: 'LA', username: 'noknoi' }),
    account(5, { market: 'SG' }),
    account(6, { market: 'PH' }),
    account(7, { username: 'somchai' }),
    account(8, { market: 'VN' }),
    account(9),
  ],
  members: [
    expired(1, IN_MONTH),
    cancelled(2, IN_MONTH),
    expired(3, IN_MONTH),
    active(4),
    expired(5, IN_MONTH),
    active(6),
    active(7),
    expired(8, LAST_MONTH),
  ],
  ledger: [
    charge(4),
    charge(5, { purchased_at: OCT_2, observed_at: OCT_2 }),
    charge(6, { environment: 'sandbox' }),
    charge(7, {
      event_type: 'initial',
      purchased_at: OCT_1,
      observed_at: OCT_1,
    }),
    charge(7),
    charge(8, { purchased_at: LAST_MONTH, observed_at: LAST_MONTH }),
    charge(null),
    charge(9),
  ],
};
/** FIX where every membership that ended, ended this month (the list cannot filter by month). */
const ENDED_THIS_MONTH: Stored = {
  ...FIX,
  members: FIX.members!.filter(
    (row) => !(row.user_id as Types.ObjectId).equals(U(8)),
  ),
};

// ---- end of shared fakes ----

const PATH = ADMIN_V2_SUMMARY_PATHS.membership;
const LIST = '/admin/membership/users';
const ANSWER = {
  summary: {
    counts: { left_this_month: 3, paid_this_month: null },
    totals: {},
    items: {},
    asOf: '2026-10-15T05:00:00.000Z',
  },
};
const LISTED = {
  data: [],
  meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
};
const HQ_ADMIN = { sub: 'hq-admin', role: 'superadmin', scope: { kind: 'hq' } };
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const VN_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};
const UNAVAILABLE = 'The membership counts are unavailable right now.';

const standIn = (who: () => Record<string, unknown>) => ({
  canActivate: (context: {
    switchToHttp(): { getRequest(): Record<string, unknown> };
  }) => {
    context.switchToHttp().getRequest().user = { ...who() };
    return true;
  },
});

async function boot(
  providers: Provider[],
  who: () => Record<string, unknown>,
): Promise<INestApplication> {
  const allow = standIn(who);
  const moduleRef = await Test.createTestingModule({
    controllers: [MembershipController],
    providers: [Reflector, ...providers],
  })
    .overrideGuard(AuthAdminGuard)
    .useValue(allow)
    .overrideGuard(RolesGuard)
    .useValue(allow)
    .compile();
  const app = moduleRef.createNestApplication();
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  return app;
}

describe('GET /admin/membership/users/summary over HTTP (#4361)', () => {
  let app: INestApplication;
  let errorLog: jest.SpyInstance;
  const members = {
    getMembers: jest.fn(async (..._args: unknown[]) => LISTED),
  };
  const service = { summary: jest.fn(async (..._args: unknown[]) => ANSWER) };
  // Answers by the request it is given, like the real service: this admin's
  // session resolves to head office; any other request resolves to Thailand.
  const scope = {
    resolveFromRequest: jest.fn(async (req: { user?: { sub?: string } }) =>
      req?.user?.sub === HQ_ADMIN.sub ? HQ_ACCESS : TH_ONLY,
    ),
  };

  beforeAll(async () => {
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    app = await boot(
      [
        { provide: MembershipService, useValue: members },
        { provide: MembershipSummaryService, useValue: service },
        { provide: AdminScopeService, useValue: scope },
      ],
      () => HQ_ADMIN,
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    errorLog.mockRestore();
  });

  beforeEach(() => jest.clearAllMocks());

  it("routes /users/summary to the counts with the list's query, in the scope of its own request", async () => {
    const query = {
      search: 'nok',
      tierId: '65f0c0ffee1234567890abcd',
      status: 'expired',
      autoRenew: 'false',
      page: '2',
      limit: '5',
    };
    const res = await request(app.getHttpServer())
      .get(PATH)
      .query(query)
      .expect(200);
    expect(res.body).toEqual(ANSWER);
    expect(service.summary).toHaveBeenCalledTimes(1);
    const [passed, access, asOf] = service.summary.mock.calls[0];
    expect(passed).toEqual(query);
    expect(access).toBe(HQ_ACCESS);
    expect(asOf).toBeInstanceOf(Date);
    expect(members.getMembers).not.toHaveBeenCalled();
    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(scope.resolveFromRequest).toHaveBeenCalledWith(
      expect.objectContaining({ user: HQ_ADMIN }),
    );
  });

  it('still routes the list to the list, never to the counts (PIN)', async () => {
    const res = await request(app.getHttpServer()).get(LIST).expect(200);
    expect(res.body).toEqual(LISTED);
    expect(members.getMembers).toHaveBeenCalledTimes(1);
    expect(service.summary).not.toHaveBeenCalled();
  });

  it('answers 404 for another GET path under users, and counts nothing (PIN)', async () => {
    await request(app.getHttpServer())
      .get(`${LIST}/65f0c0ffee1234567890abcd`)
      .expect(404);
    expect(service.summary).not.toHaveBeenCalled();
    expect(members.getMembers).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a key the list does not take',
      { market: 'TH' },
      'property market should not exist',
    ],
    [
      'an auto-renew value the list does not take',
      { autoRenew: 'yes' },
      'autoRenew must be one of the following values: true, false',
    ],
    [
      'a page that is not a number',
      { page: 'two' },
      'page must be a number string',
    ],
  ])(
    'refuses %s with 400 like the list, before anything is counted',
    async (_label, query, message) => {
      const res = await request(app.getHttpServer())
        .get(PATH)
        .query(query)
        .expect(400);
      expect(JSON.stringify(res.body)).toContain(message);
      expect(service.summary).not.toHaveBeenCalled();
    },
  );

  it('a read that times out answers 500 and no counts, never zeros', async () => {
    service.summary.mockRejectedValueOnce(TIMED_OUT);
    const res = await request(app.getHttpServer()).get(PATH);
    expect(res.status).toBe(500);
    expect(res.body.summary).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('exceeded time limit');
  });
});

describe('The membership counts for every kind of admin, through the real scope, summary and list services (#4361)', () => {
  let app: INestApplication;
  let user: Record<string, unknown> = HQ_ADMIN;
  const switchBefore = process.env.GOGOPASS_BILLING_LEDGER_ENABLED;
  const stores = makeStores(ENDED_THIS_MONTH);
  // The admin_regions store behind the real scope service: the boot seed
  // (updateOne) and listRegions (find), with a region that has Thailand and
  // one that does not.
  const regionModel = {
    updateOne: jest.fn(() => ({
      exec: jest.fn().mockResolvedValue(undefined),
    })),
    find: jest.fn(() => ({
      sort: () => ({
        lean: () => ({
          exec: () =>
            Promise.resolve([
              { slug: 'mekong', label: 'Mekong', countryCodes: ['VN', 'LA'] },
              {
                slug: 'sea',
                label: 'Southeast Asia',
                countryCodes: ['TH', 'VN', 'PH', 'LA'],
              },
            ]),
        }),
      }),
    })),
  };
  const userAdminModel = { findById: jest.fn() };
  const SEES: Array<[string, Record<string, unknown>, number, number]> = [
    ['head office', HQ_ADMIN, 4, 3],
    [
      'a country admin with Thailand',
      {
        sub: 'th-admin',
        role: 'superadmin',
        scope: { kind: 'country', countryCodes: ['TH'] },
      },
      2,
      1,
    ],
    [
      'a country admin with Vietnam only',
      {
        sub: 'vn-admin',
        role: 'superadmin',
        scope: { kind: 'country', countryCodes: ['VN'] },
      },
      1,
      0,
    ],
    [
      'a region admin whose region has Thailand',
      {
        sub: 'sea-admin',
        role: 'superadmin',
        scope: { kind: 'region', regionIds: ['sea'] },
      },
      3,
      2,
    ],
    [
      'a region admin whose region lacks Thailand',
      {
        sub: 'mekong-admin',
        role: 'superadmin',
        scope: { kind: 'region', regionIds: ['mekong'] },
      },
      1,
      1,
    ],
  ];
  const EMPTY: Array<[string, Record<string, unknown>]> = [
    [
      'an admin with an empty country assignment',
      {
        sub: 'none-admin',
        role: 'superadmin',
        scope: { kind: 'country', countryCodes: [] },
      },
    ],
    [
      'a region admin whose region record is gone',
      {
        sub: 'gone-admin',
        role: 'superadmin',
        scope: { kind: 'region', regionIds: ['gone'] },
      },
    ],
  ];

  // The fixtures are October 2026 dates and the controller reads the clock
  // for the month, so Date is frozen inside that month. Only Date is faked:
  // the timers stay real for supertest and Nest.
  beforeAll(async () => {
    jest.useFakeTimers({
      now: new Date('2026-10-15T05:00:00.000Z'),
      doNotFake: [
        'nextTick',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
        'queueMicrotask',
        'hrtime',
        'performance',
      ],
    });
    app = await boot(
      [
        AdminScopeService,
        ADMIN_SCOPE_PORT_PROVIDER,
        { provide: getModelToken(AdminRegion.name), useValue: regionModel },
        { provide: getModelToken(UserAdmin.name), useValue: userAdminModel },
        { provide: MembershipService, useValue: stores.list },
        { provide: MembershipSummaryService, useValue: stores.service },
      ],
      () => user,
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    jest.useRealTimers();
    if (switchBefore === undefined) {
      delete process.env.GOGOPASS_BILLING_LEDGER_ENABLED;
    } else {
      process.env.GOGOPASS_BILLING_LEDGER_ENABLED = switchBefore;
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
    user = HQ_ADMIN;
    process.env.GOGOPASS_BILLING_LEDGER_ENABLED = '1';
  });

  it.each(SEES)(
    "gives %s the counts of its own members; its left count equals its list's expired plus cancelled rows",
    async (_label, token, left, paid) => {
      user = token;
      const res = await request(app.getHttpServer()).get(PATH).expect(200);
      expect(res.body.summary.counts).toEqual({
        left_this_month: left,
        paid_this_month: paid,
      });
      // The real scope service resolved this request from its own session.
      expect(regionModel.find).toHaveBeenCalledTimes(1);
      expect(userAdminModel.findById).not.toHaveBeenCalled();
      const total = async (status: string) =>
        (
          await request(app.getHttpServer())
            .get(LIST)
            .query({ status })
            .expect(200)
        ).body.meta.total as number;
      expect((await total('expired')) + (await total('cancelled'))).toBe(left);
    },
  );

  it.each(EMPTY)(
    'gives %s zeros, as its list lists no rows, with no member or ledger row read',
    async (_label, token) => {
      user = token;
      const res = await request(app.getHttpServer()).get(PATH).expect(200);
      expect(res.body.summary.counts).toEqual({
        left_this_month: 0,
        paid_this_month: 0,
      });
      expect(stores.userModel.find).not.toHaveBeenCalled();
      expect(stores.membershipModel.countDocuments).not.toHaveBeenCalled();
      expect(stores.ledgerModel.aggregate).not.toHaveBeenCalled();
      const listed = await request(app.getHttpServer()).get(LIST).expect(200);
      expect(listed.body.meta.total).toBe(0);
    },
  );

  it('answers paid_this_month null in the JSON while the billing switch is off, and reads no ledger', async () => {
    delete process.env.GOGOPASS_BILLING_LEDGER_ENABLED;
    const res = await request(app.getHttpServer()).get(PATH).expect(200);
    expect(res.body.summary.counts).toEqual({
      left_this_month: 4,
      paid_this_month: null,
    });
    expect(stores.indexes).not.toHaveBeenCalled();
    expect(stores.ledgerModel.aggregate).not.toHaveBeenCalled();
  });

  it("refuses a status the list does not take with the list's words, before any member row is read", async () => {
    const res = await request(app.getHttpServer())
      .get(PATH)
      .query({ status: 'paused' })
      .expect(400);
    expect(JSON.stringify(res.body)).toContain(
      'The status you provided is not valid.',
    );
    expect(stores.membershipModel.countDocuments).not.toHaveBeenCalled();
  });
});

describe('MembershipController.getMembersSummary (#4361)', () => {
  const LOST = new Error('admin_regions read failed');
  const QUERY = { search: 'nok', status: 'expired' };
  const build = (scope?: unknown) => {
    const members = { getMembers: jest.fn() };
    const service = {
      summary: jest.fn(async (..._args: unknown[]) => ANSWER),
    };
    const controller =
      scope === undefined
        ? new MembershipController(members as never, service as never)
        : new MembershipController(
            members as never,
            service as never,
            scope as never,
          );
    return { controller, members, service };
  };

  it('resolves the scope from this very request and hands the counts its query, that scope and now', async () => {
    const req = { user: { sub: 'vn-admin', role: 'superadmin' } };
    // Vietnam for this very object; any other object (an empty one, a copy)
    // resolves to head office, as the real service does with no session.
    const scope = {
      resolveFromRequest: jest.fn(async (asked: unknown) =>
        asked === req ? VN_ONLY : HQ_ACCESS,
      ),
    };
    const { controller, members, service } = build(scope);
    const before = Date.now();
    await expect(
      controller.getMembersSummary(QUERY as never, req as never),
    ).resolves.toBe(ANSWER);
    const after = Date.now();
    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(scope.resolveFromRequest.mock.calls[0][0]).toBe(req);
    expect(service.summary).toHaveBeenCalledTimes(1);
    const [query, access, asOf] = service.summary.mock.calls[0];
    expect(query).toBe(QUERY);
    expect(access).toBe(VN_ONLY);
    expect((asOf as Date).getTime()).toBeGreaterThanOrEqual(before);
    expect((asOf as Date).getTime()).toBeLessThanOrEqual(after);
    expect(members.getMembers).not.toHaveBeenCalled();
  });

  it('refuses a session with no admin identity (401) before the scope or a read', async () => {
    const scope = { resolveFromRequest: jest.fn(async () => HQ_ACCESS) };
    const { controller, service } = build(scope);
    await expect(
      controller.getMembersSummary(
        {} as never,
        { user: { role: 'superadmin' } } as never,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(scope.resolveFromRequest).not.toHaveBeenCalled();
    expect(service.summary).not.toHaveBeenCalled();
  });

  it('fails closed with no scope service: 403 with its words, nothing counted as head office', async () => {
    const { controller, service } = build();
    const refused = controller.getMembersSummary(
      {} as never,
      { user: { ...HQ_ADMIN } } as never,
    );
    await expect(refused).rejects.toBeInstanceOf(ForbiddenException);
    await expect(refused).rejects.toThrow(UNAVAILABLE);
    expect(service.summary).not.toHaveBeenCalled();
  });

  it('checks the identity before the missing scope service: no identity and no scope service is 401', async () => {
    const { controller, service } = build();
    await expect(
      controller.getMembersSummary(
        {} as never,
        { user: { role: 'superadmin' } } as never,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(service.summary).not.toHaveBeenCalled();
  });

  it('fails when the scope cannot be read: never head office, nothing counted', async () => {
    const scope = {
      resolveFromRequest: jest.fn(async () => {
        throw LOST;
      }),
    };
    const { controller, service } = build(scope);
    await expect(
      controller.getMembersSummary(
        {} as never,
        { user: { ...HQ_ADMIN } } as never,
      ),
    ).rejects.toBe(LOST);
    expect(service.summary).not.toHaveBeenCalled();
  });
});

describe('GET /admin/membership/users/summary with no scope service (#4361)', () => {
  let app: INestApplication;
  let user: Record<string, unknown> = HQ_ADMIN;
  const service = { summary: jest.fn(async (..._args: unknown[]) => ANSWER) };

  beforeAll(async () => {
    app = await boot(
      [
        { provide: MembershipService, useValue: { getMembers: jest.fn() } },
        { provide: MembershipSummaryService, useValue: service },
      ],
      () => user,
    );
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    user = HQ_ADMIN;
  });

  it('answers a session with no admin identity 401 first, and counts nothing', async () => {
    user = { role: 'superadmin' };
    await request(app.getHttpServer()).get(PATH).expect(401);
    expect(service.summary).not.toHaveBeenCalled();
  });

  it('answers head office 403 with the exact words, and counts nothing', async () => {
    const res = await request(app.getHttpServer()).get(PATH).expect(403);
    expect(res.body.message).toBe(UNAVAILABLE);
    expect(service.summary).not.toHaveBeenCalled();
  });
});
