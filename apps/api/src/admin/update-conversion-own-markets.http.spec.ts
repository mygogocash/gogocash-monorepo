import 'reflect-metadata';
import { COMPILED_COUNTRY_CODES } from '@gogocash/contracts';
import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import mongoose from 'mongoose';
import request from 'supertest';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { ConversionSchema } from 'src/withdraw/schemas/conversion.schema';

import { AdminActivityService } from './activity/admin-activity.service';
import { AdminController } from './admin.controller';
import { AdminInviteService } from './admin-invite.service';
import { AdminService } from './admin.service';
import { ClosedBetaInviteService } from './closed-beta-invite.service';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { AdminMyCashbackClaimService } from './mycashback-claim/admin-mycashback-claim.service';
import { SEA_ADMIN_REGION } from './scope/admin-geo-scope';
import { AdminScopeService } from './scope/admin-scope.service';
import { MongoAdminScopeAdapter } from './scope/admin-scope.mongo.adapter';
import { AdminSessionService } from './session/admin-session.service';
import { UserAdminService } from './user-admin/user-admin-service';

/*
 * #5211 (founder decision, 4 Nov 2026, "Admin's own markets"): the single-ID
 * re-read, PATCH /admin/update-conversion/:id, behind the classic Conversions
 * page's "Sync now" and "Re-sync" and page 20's "Read again from the
 * partner", is limited to the admin's own markets. A country team or a region
 * lead re-reads only a stored conversion in one of its markets; an ID not
 * stored yet has no market, so it is head office's; head office is unchanged.
 *
 * The order is the role, then the market, then the reconciliation switch, all
 * before the partner is asked. A refused request reads nothing but the one
 * stored row's market and writes nothing.
 *
 * The real route table, the real RolesGuard, the real SanitisedExceptionFilter,
 * the real AdminScopeService over a stand-in region list (so a region lead's
 * countries come from its region, as in production) and the real AdminService
 * method, over a stand-in conversion collection that reads like Mongo: the
 * filter is cast by the real conversion schema and must match, and only the
 * projected fields come back. Only the sign-in is a stand-in: it sets the
 * admin the test names, as AuthAdminGuard does from the database.
 */

const OUT_OF_MARKETS = 'This record is outside your assigned markets.';
const SWITCH_OFF =
  'Involve reconciliation is switched off on this server (INVOLVE_RECONCILIATION_ENABLED=false).';
const NO_PERMISSION =
  "You don't have permission for this action. Ask an administrator if you need access.";

const TH_ID = 670041412;
const VN_ID = 670041413;
const PH_ID = 670041414;
const NO_MARKET_ID = 670041415;
const LA_ID = 670041416;
const MY_ID = 670041417;
const NOT_STORED_ID = 670041499;
const MEMBER = '66f1c2a9e4b07d3a1c5e8f20';

/** The conversions we hold. Each carries member data the read must not take. */
const STORED: ReadonlyArray<Record<string, unknown>> = [
  {
    conversion_id: TH_ID,
    source: 'involve',
    market: 'TH',
    user_id: MEMBER,
    aff_sub1: MEMBER,
    payout: '64.50',
    conversion_status: 'pending',
  },
  // A legacy Involve row: no `source`.
  {
    conversion_id: VN_ID,
    market: 'VN',
    user_id: MEMBER,
    aff_sub1: MEMBER,
    payout: '24.95',
    conversion_status: 'pending',
  },
  {
    conversion_id: PH_ID,
    source: 'involve',
    market: 'PH',
    user_id: MEMBER,
    aff_sub1: MEMBER,
    payout: '12.00',
    conversion_status: 'approved',
  },
  // Stored before markets were recorded, or not linked to a member yet.
  {
    conversion_id: NO_MARKET_ID,
    source: 'involve',
    aff_sub1: '',
    payout: '9.00',
    conversion_status: 'pending',
  },
  {
    conversion_id: LA_ID,
    source: 'involve',
    market: 'LA',
    user_id: MEMBER,
    aff_sub1: MEMBER,
    payout: '3.00',
    conversion_status: 'pending',
  },
  // A market the default region does not list: a country the registry gained
  // after the region was seeded.
  {
    conversion_id: MY_ID,
    source: 'involve',
    market: 'MY',
    user_id: MEMBER,
    aff_sub1: MEMBER,
    payout: '5.00',
    conversion_status: 'pending',
  },
];

/** Who signs in, by the test's `x-test-admin` header. */
const ADMINS: Record<string, { sub: string; role: string; scope: unknown }> = {
  'hq-approver': {
    sub: '66f000000000000000000a01',
    role: 'approver',
    scope: { kind: 'hq' },
  },
  'th-approver': {
    sub: '66f000000000000000000a02',
    role: 'approver',
    scope: { kind: 'country', countryCodes: ['TH'] },
  },
  'th-super-admin': {
    sub: '66f000000000000000000a03',
    role: 'super_admin',
    scope: { kind: 'country', countryCodes: ['TH'] },
  },
  // A region lead: its countries come from the region, not from the token.
  'mekong-lead': {
    sub: '66f000000000000000000a04',
    role: 'admin',
    scope: { kind: 'region', regionIds: ['mekong'] },
  },
  'no-country-approver': {
    sub: '66f000000000000000000a05',
    role: 'approver',
    scope: { kind: 'country', countryCodes: [] },
  },
  'th-support': {
    sub: '66f000000000000000000a06',
    role: 'support',
    scope: { kind: 'country', countryCodes: ['TH'] },
  },
  // A lead of the default region, which holds every launch market (#5211 PR 5
  // review L2).
  'sea-lead': {
    sub: '66f000000000000000000a07',
    role: 'admin',
    scope: { kind: 'region', regionIds: ['sea'] },
  },
};

// The default region is the real record the API seeds, and the one the scope
// service falls back to when no region is stored: every launch market.
const REGIONS = [
  { slug: 'mekong', label: 'Mekong', countryCodes: ['TH', 'VN'] },
  SEA_ADMIN_REGION,
];

/**
 * A real model on the real conversion schema, only to cast a filter the way
 * Mongoose does before it queries. `cast` does no I/O; nothing connects.
 */
const CastingConversion = (mongoose.models
  .UpdateConversionOwnMarketsSpecConversion ??
  mongoose.model(
    'UpdateConversionOwnMarketsSpecConversion',
    ConversionSchema,
  )) as unknown as mongoose.Model<Record<string, unknown>>;

function sourceMatches(value: unknown, condition: unknown): boolean {
  if (condition === undefined) return true;
  if (condition && typeof condition === 'object' && '$in' in condition) {
    return (condition as { $in: unknown[] }).$in.includes(value ?? null);
  }
  return value === condition;
}

/** `findOne(filter, projection)` as Mongo answers it. */
function readStored(
  filter: Record<string, unknown>,
  projection?: Record<string, number>,
): Record<string, unknown> | null {
  const cast = CastingConversion.findOne(filter as never, projection).cast(
    CastingConversion,
  ) as Record<string, unknown>;
  const row = STORED.find(
    (stored) =>
      stored.conversion_id === cast.conversion_id &&
      sourceMatches(stored.source, cast.source),
  );
  if (!row) return null;
  if (!projection) return { ...row };
  const included = Object.keys(projection).filter(
    (field) => projection[field] === 1,
  );
  if (included.length === 0) {
    return Object.fromEntries(
      Object.entries(row).filter(([field]) => projection[field] !== 0),
    );
  }
  return Object.fromEntries(
    included
      .filter((field) => field in row)
      .map((field) => [field, row[field]]),
  );
}

describe("PATCH /admin/update-conversion/:id: the admin's own markets (#5211)", () => {
  let app: INestApplication;
  const chained = { select: jest.fn(), populate: jest.fn() };
  const findOne = jest.fn(
    (filter: Record<string, unknown>, projection?: Record<string, number>) => {
      const run = async () => readStored(filter, projection);
      const chain = {
        lean: () => chain,
        select: (...args: unknown[]) => {
          chained.select(...args);
          return chain;
        },
        populate: (...args: unknown[]) => {
          chained.populate(...args);
          return chain;
        },
        exec: run,
        then: <R>(resolve: (value: Record<string, unknown> | null) => R) =>
          run().then(resolve),
      };
      return chain;
    },
  );
  /** Every other way to reach the collection: none may run. */
  const otherCalls = {
    find: jest.fn(),
    findById: jest.fn(),
    countDocuments: jest.fn(),
    aggregate: jest.fn(),
    updateOne: jest.fn(),
    updateMany: jest.fn(),
    findOneAndUpdate: jest.fn(),
    insertMany: jest.fn(),
    create: jest.fn(),
    bulkWrite: jest.fn(),
    deleteOne: jest.fn(),
  };
  const syncConversionByConversionId = jest.fn(async (_id: string) => ({
    fetched: 1,
  }));
  // The real re-read method, over the stand-ins it reads.
  const adminService = Object.assign(
    Object.create(AdminService.prototype) as AdminService,
    {
      conversionModel: { findOne, ...otherCalls },
      jobService: { syncConversionByConversionId },
    },
  );
  const regionModel = {
    find: () => ({
      sort: () => ({ lean: () => ({ exec: async () => REGIONS }) }),
    }),
    updateOne: () => ({ exec: async () => ({ acknowledged: true }) }),
  };
  const userAdminModel = {
    findById: () => ({ lean: () => ({ exec: async () => null }) }),
  };
  const scope = new AdminScopeService(
    new MongoAdminScopeAdapter(regionModel as never, userAdminModel as never),
  );
  const SWITCH_BEFORE = process.env.INVOLVE_RECONCILIATION_ENABLED;

  beforeAll(async () => {
    const signedIn = {
      canActivate: (context: ExecutionContext) => {
        const req = context.switchToHttp().getRequest<{
          headers: Record<string, string | undefined>;
          user?: unknown;
        }>();
        const admin = ADMINS[req.headers['x-test-admin'] ?? ''];
        req.user = {
          sub: admin.sub,
          username: `${req.headers['x-test-admin']}@gogocash.co`,
          role: admin.role,
          scope: admin.scope,
        };
        return true;
      },
    };
    const passThrough = { canActivate: () => true };
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminController],
      providers: [
        Reflector,
        { provide: AdminService, useValue: adminService },
        { provide: UserAdminService, useValue: {} },
        { provide: AdminInviteService, useValue: {} },
        { provide: ClosedBetaInviteService, useValue: {} },
        { provide: AdminSessionService, useValue: {} },
        { provide: AdminScopeService, useValue: scope },
        { provide: AdminMyCashbackClaimService, useValue: {} },
        { provide: AdminActivityService, useValue: {} },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(signedIn)
      .overrideGuard(RateLimitGuard)
      .useValue(passThrough)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new SanitisedExceptionFilter());
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.INVOLVE_RECONCILIATION_ENABLED;
  });

  afterEach(() => {
    if (SWITCH_BEFORE === undefined)
      delete process.env.INVOLVE_RECONCILIATION_ENABLED;
    else process.env.INVOLVE_RECONCILIATION_ENABLED = SWITCH_BEFORE;
  });

  const reread = (admin: string, id: string | number) =>
    request(app.getHttpServer())
      .patch(`/admin/update-conversion/${id}`)
      .set('x-test-admin', admin);

  /** What the client gets for a refusal: the status and the words, no code. */
  const refusal = (message: string, id: string | number) => ({
    statusCode: 403,
    message,
    timestamp: expect.any(String),
    path: `/admin/update-conversion/${id}`,
  });

  /** Asked of the partner, in order. */
  const askedOfPartner = () =>
    syncConversionByConversionId.mock.calls.map(([id]) => id);

  /** Nothing but `findOne` reached the collection. */
  const expectNoOtherCall = () => {
    for (const [name, call] of Object.entries(otherCalls)) {
      expect([name, call.mock.calls.length]).toEqual([name, 0]);
    }
    expect(chained.select).not.toHaveBeenCalled();
    expect(chained.populate).not.toHaveBeenCalled();
  };

  /**
   * #5211 PR 5 review L1: a request from anyone but head office read the
   * stored market only, once per ID, and nothing else reached the collection:
   * no other read and no write.
   */
  const expectOnlyMarketReads = (count: number) => {
    expect(findOne.mock.calls.map(([, projection]) => projection)).toEqual(
      Array.from({ length: count }, () => ({ market: 1, _id: 0 })),
    );
    expectNoOtherCall();
  };

  it('given head office > then the partner is asked for any ID, and no stored row is read first', async () => {
    for (const id of [VN_ID, NO_MARKET_ID, NOT_STORED_ID]) {
      const response = await reread('hq-approver', id);
      expect([id, response.status]).toEqual([id, 200]);
      expect(response.body).toEqual({ fetched: 1 });
    }

    expect(askedOfPartner()).toEqual([
      String(VN_ID),
      String(NO_MARKET_ID),
      String(NOT_STORED_ID),
    ]);
    expect(findOne).not.toHaveBeenCalled();
    expectNoOtherCall();
  });

  it('given head office with the switch off > then the switch words, and nothing is read', async () => {
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';

    const response = await reread('hq-approver', NOT_STORED_ID);

    expect(response.status).toBe(403);
    expect(response.body).toEqual(refusal(SWITCH_OFF, NOT_STORED_ID));
    expect(findOne).not.toHaveBeenCalled();
    expect(syncConversionByConversionId).not.toHaveBeenCalled();
  });

  it("given a Thailand approver and a Thailand conversion > then it reads only that row's market, then asks the partner", async () => {
    const response = await reread('th-approver', TH_ID);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ fetched: 1 });
    // One read, of the Involve row the re-read writes, taking the market only:
    // no member, amount or status.
    expect(findOne.mock.calls).toEqual([
      [
        { conversion_id: TH_ID, source: { $in: ['involve', null] } },
        { market: 1, _id: 0 },
      ],
    ]);
    expectNoOtherCall();
    expect(askedOfPartner()).toEqual([String(TH_ID)]);
  });

  it('given a Thailand approver and a Vietnam conversion > then 403 in the market words; it read only that market, asked the partner nothing and wrote nothing', async () => {
    const response = await reread('th-approver', VN_ID);

    expect(response.status).toBe(403);
    expect(response.body).toEqual(refusal(OUT_OF_MARKETS, VN_ID));
    expect(findOne).toHaveBeenCalledTimes(1);
    expect(findOne.mock.calls[0][1]).toEqual({ market: 1, _id: 0 });
    expectNoOtherCall();
    expect(syncConversionByConversionId).not.toHaveBeenCalled();
  });

  it('given a country approver and an ID not stored yet > then 403 in the same words: only head office reads an ID we do not hold', async () => {
    const response = await reread('th-approver', NOT_STORED_ID);

    expect(response.status).toBe(403);
    expect(response.body).toEqual(refusal(OUT_OF_MARKETS, NOT_STORED_ID));
    expect(findOne).toHaveBeenCalledTimes(1);
    expect(syncConversionByConversionId).not.toHaveBeenCalled();
    expectOnlyMarketReads(1);
  });

  it("given a country approver and a stored conversion with no market > then 403: a conversion with no market is head office's", async () => {
    const response = await reread('th-approver', NO_MARKET_ID);

    expect(response.status).toBe(403);
    expect(response.body).toEqual(refusal(OUT_OF_MARKETS, NO_MARKET_ID));
    expect(syncConversionByConversionId).not.toHaveBeenCalled();
    expectOnlyMarketReads(1);
  });

  it('given a region lead > then it re-reads a conversion in either country its region holds', async () => {
    const thai = await reread('mekong-lead', TH_ID);
    const vietnamese = await reread('mekong-lead', VN_ID);

    expect([thai.status, vietnamese.status]).toEqual([200, 200]);
    expect(askedOfPartner()).toEqual([String(TH_ID), String(VN_ID)]);
  });

  it('given a region lead > then a conversion outside its region, one with no market and an ID not stored yet are refused in the market words, and the partner is never asked', async () => {
    for (const id of [PH_ID, NO_MARKET_ID, NOT_STORED_ID]) {
      const response = await reread('mekong-lead', id);
      expect([id, response.status]).toEqual([id, 403]);
      expect(response.body).toEqual(refusal(OUT_OF_MARKETS, id));
    }

    expect(findOne).toHaveBeenCalledTimes(3);
    expect(syncConversionByConversionId).not.toHaveBeenCalled();
    expectOnlyMarketReads(3);
  });

  // #5211 PR 5 review L2: a lead of the default region holds every launch
  // market, and is still a region lead, never head office.
  it('given a lead of the default region (every launch market) > then it re-reads a stored conversion in any of them, reading its market first', async () => {
    await expect(
      scope.resolveFromRequest({ user: { scope: ADMINS['sea-lead'].scope } }),
    ).resolves.toEqual({
      scope: { kind: 'region', regionIds: ['sea'] },
      countrySet: [...COMPILED_COUNTRY_CODES],
    });

    for (const id of [TH_ID, VN_ID, PH_ID, LA_ID]) {
      const response = await reread('sea-lead', id);
      expect([id, response.status]).toEqual([id, 200]);
    }

    expectOnlyMarketReads(4);
    expect(askedOfPartner()).toEqual([TH_ID, VN_ID, PH_ID, LA_ID].map(String));
  });

  it('given a lead of the default region (every launch market) > then a conversion with no market, an ID not stored yet and a market its region does not list are refused: it reads first, is not head office and asks the partner nothing', async () => {
    for (const id of [NO_MARKET_ID, NOT_STORED_ID, MY_ID]) {
      const response = await reread('sea-lead', id);
      expect([id, response.status]).toEqual([id, 403]);
      expect(response.body).toEqual(refusal(OUT_OF_MARKETS, id));
    }

    expectOnlyMarketReads(3);
    expect(syncConversionByConversionId).not.toHaveBeenCalled();
  });

  it('given a country Super Admin > then it is held to its own markets too', async () => {
    const outside = await reread('th-super-admin', VN_ID);
    const inside = await reread('th-super-admin', TH_ID);

    expect(outside.status).toBe(403);
    expect(outside.body).toEqual(refusal(OUT_OF_MARKETS, VN_ID));
    expect(inside.status).toBe(200);
    expect(askedOfPartner()).toEqual([String(TH_ID)]);
  });

  it('given an admin whose assignment holds no country > then even a Thailand conversion is refused', async () => {
    const response = await reread('no-country-approver', TH_ID);

    expect(response.status).toBe(403);
    expect(response.body).toEqual(refusal(OUT_OF_MARKETS, TH_ID));
    expect(syncConversionByConversionId).not.toHaveBeenCalled();
  });

  it.each(['IA-670041413', '1e3', '9007199254740993'])(
    'given an ID no stored row can match (%p: not all digits, or past a safe integer) > then a country approver is refused without a read',
    async (id) => {
      const response = await reread('th-approver', id);

      expect(response.status).toBe(403);
      expect(response.body).toEqual(refusal(OUT_OF_MARKETS, id));
      expect(findOne).not.toHaveBeenCalled();
      expect(syncConversionByConversionId).not.toHaveBeenCalled();
    },
  );

  it('given an ID typed with spaces round it > then the market is read for the ID the partner is asked for', async () => {
    const response = await reread('th-approver', `%20${TH_ID}%20`);

    expect(response.status).toBe(200);
    expect(findOne.mock.calls).toEqual([
      [
        { conversion_id: TH_ID, source: { $in: ['involve', null] } },
        { market: 1, _id: 0 },
      ],
    ]);
    // The ID goes to the partner as typed; the re-read trims it there.
    expect(askedOfPartner()).toEqual([` ${TH_ID} `]);
  });

  it('with the switch off, a country approver asking for a conversion outside its markets still gets the market words first', async () => {
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';

    const response = await reread('th-approver', VN_ID);

    expect(response.status).toBe(403);
    expect(response.body).toEqual(refusal(OUT_OF_MARKETS, VN_ID));
    expect(syncConversionByConversionId).not.toHaveBeenCalled();
  });

  it('with the switch off, a country approver asking for a conversion in its markets gets the switch words, and the partner is not asked', async () => {
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';

    const response = await reread('th-approver', TH_ID);

    expect(response.status).toBe(403);
    expect(response.body).toEqual(refusal(SWITCH_OFF, TH_ID));
    expect(syncConversionByConversionId).not.toHaveBeenCalled();
  });

  it('given a support admin > then the role refusal comes first, and no stored row is read', async () => {
    const response = await reread('th-support', TH_ID);

    expect(response.status).toBe(403);
    expect(response.body).toEqual(refusal(NO_PERMISSION, TH_ID));
    expect(findOne).not.toHaveBeenCalled();
    expect(syncConversionByConversionId).not.toHaveBeenCalled();
  });
});
