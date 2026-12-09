import 'reflect-metadata';
import {
  ForbiddenException,
  INestApplication,
  Logger,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import {
  ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
  ADMIN_V2_SUMMARY_PATHS,
} from '@gogocash/contracts';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { AdminRegion } from '../scope/admin-region.schema';
import { AdminScopeService } from '../scope/admin-scope.service';
import { ADMIN_SCOPE_PORT_PROVIDER } from '../scope/admin-scope.mongo.adapter';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { WithdrawFeeCouponsController } from './withdraw-fee-coupons.controller';
import { WithdrawFeeCouponsService } from './withdraw-fee-coupons.service';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { MongoWithdrawFeeCouponsAdapter } from './withdraw-fee-coupons.mongo.adapter';

/*
 * #4361 (BE-02, page 49): the HTTP boundary of the fee coupon frames and
 * the coupon list. The real route table, the real global ValidationPipe and
 * the real SanitisedExceptionFilter, behind stand-in guards (who may reach
 * the routes is pinned in admin-rbac-guards.spec.ts). The reads are
 * Thailand only: head office, TH and a region that includes TH read them;
 * any other admin gets 403 before a model is read. Create, edit and switch
 * off are for head office and a region that includes TH: a country team (TH
 * included) and a region without TH get 403 before any read or write.
 */

const PATH = ADMIN_V2_SUMMARY_PATHS.feeCoupons;
const LIST = '/admin/withdraw-fee-coupons';
const ANSWER = {
  summary: {
    counts: { live: 6, ended: 1, used_this_month: 10 },
    totals: { waived_this_month: { amount: 119.34, currency: 'THB' } },
    items: {
      [`c0${'0'.repeat(21)}1`]: {
        counts: { used_this_month: 4 },
        totals: { waived: { amount: 80, currency: 'THB' } },
      },
    },
    asOf: '2026-11-15T05:00:00.000Z',
  },
};
const LIST_PAGE = { data: [], total: 0, page: 1, limit: 20 };
const HQ_ADMIN = { sub: 'hq-admin', role: 'viewer', scope: { kind: 'hq' } };
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const couponService = () => ({
  list: jest.fn(async (..._args: unknown[]) => LIST_PAGE),
  summary: jest.fn(async (..._args: unknown[]) => ANSWER),
});

const standIn = (who: () => Record<string, unknown>) => ({
  canActivate: (context: {
    switchToHttp(): { getRequest(): Record<string, unknown> };
  }) => {
    context.switchToHttp().getRequest().user = { ...who() };
    return true;
  },
});

describe('GET /admin/withdraw-fee-coupons/summary over HTTP (#4361)', () => {
  let app: INestApplication;
  let errorLog: jest.SpyInstance;
  const service = couponService();
  // Answers by the request it is given, like the real service: this admin's
  // token resolves to head office; any other request resolves to Thailand.
  const scope = {
    resolveFromRequest: jest.fn(async (req: { user?: { sub?: string } }) =>
      req?.user?.sub === HQ_ADMIN.sub ? HQ_ACCESS : TH_ONLY,
    ),
  };

  beforeAll(async () => {
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const allow = standIn(() => HQ_ADMIN);
    const moduleRef = await Test.createTestingModule({
      controllers: [WithdrawFeeCouponsController],
      providers: [
        Reflector,
        { provide: WithdrawFeeCouponsService, useValue: service },
        { provide: AdminScopeService, useValue: scope },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(allow)
      .overrideGuard(RolesGuard)
      .useValue(allow)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
    errorLog.mockRestore();
  });

  beforeEach(() => jest.clearAllMocks());

  it("routes /summary to the frames, never to the list, in its request's scope", async () => {
    const res = await request(app.getHttpServer()).get(PATH).expect(200);
    expect(res.body).toEqual(ANSWER);
    expect(service.summary).toHaveBeenCalledTimes(1);
    expect(service.list).not.toHaveBeenCalled();
    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(scope.resolveFromRequest).toHaveBeenCalledWith(
      expect.objectContaining({ user: HQ_ADMIN }),
    );
  });

  it('still routes the list to the list (PIN)', async () => {
    await request(app.getHttpServer()).get(LIST).expect(200);
    expect(service.list).toHaveBeenCalledTimes(1);
    expect(service.summary).not.toHaveBeenCalled();
  });

  it('answers 404 for any other GET path under the list, and counts nothing (PIN)', async () => {
    await request(app.getHttpServer()).get(`${LIST}/live`).expect(404);
    expect(service.summary).not.toHaveBeenCalled();
    expect(service.list).not.toHaveBeenCalled();
  });

  it("takes the list's own query: the search; page, limit and any other key are ignored, with no 400", async () => {
    const query = {
      search: 'free',
      page: '2',
      limit: '5',
      status: 'live',
      market: 'TH',
    };
    await request(app.getHttpServer()).get(PATH).query(query).expect(200);
    await request(app.getHttpServer()).get(LIST).query(query).expect(200);
    expect(service.summary.mock.calls).toEqual([
      ['free', expect.any(Date), HQ_ACCESS],
    ]);
    expect(service.list.mock.calls).toEqual([
      [{ page: 2, limit: 5, search: 'free' }, HQ_ACCESS],
    ]);
  });

  const READINGS: Array<[string, string, string | undefined]> = [
    ['no search', '', undefined],
    ['an empty search', 'search=', ''],
    ['a plain search', 'search=free', 'free'],
    [
      'a padded search, passed on untrimmed',
      'search=%20%20free%20%20',
      '  free  ',
    ],
    ['a repeated key', 'search=free&search=team', 'free,team'],
  ];

  it.each(READINGS)(
    'reads the search exactly as the list reads it (%s)',
    async (_label, query, expected) => {
      const suffix = query ? `?${query}` : '';
      await request(app.getHttpServer()).get(`${PATH}${suffix}`).expect(200);
      await request(app.getHttpServer()).get(`${LIST}${suffix}`).expect(200);
      expect(service.summary.mock.calls).toEqual([
        [expected, expect.any(Date), HQ_ACCESS],
      ]);
      expect(service.list.mock.calls[0][0]).toMatchObject({
        search: expected,
      });
    },
  );

  it('a read that times out answers 500 and no frames, never zeros', async () => {
    const timedOut = Object.assign(new Error('operation exceeded time limit'), {
      code: 50,
      codeName: 'MaxTimeMSExpired',
    });
    service.summary.mockRejectedValueOnce(timedOut);
    const res = await request(app.getHttpServer()).get(PATH);
    expect(res.status).toBe(500);
    expect(res.body.summary).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('exceeded time limit');
  });
});

describe('The fee coupon routes for every kind of admin, through the real scope service and the real service (#4361)', () => {
  let app: INestApplication;
  let user: Record<string, unknown> = HQ_ADMIN;
  // While false, every model read throws: a refused admin must never reach
  // the store.
  let storeOpen = true;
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
  // One live coupon with no use. The list awaits its query; the frames call
  // exec() on theirs.
  const COUPON = {
    _id: `c0${'0'.repeat(21)}1`,
    code: 'TEAM12',
    name: 'Team 12 free withdrawals',
    disabled: false,
    start_at: new Date('2026-01-01T00:00:00.000Z'),
    end_at: new Date('2099-12-31T16:59:59.000Z'),
    quantity_used: 0,
    unlimited_quantity: true,
  };
  const read = (what: string, rows: unknown[]) => {
    if (!storeOpen) throw new Error(`a refused admin read ${what}`);
    const query = {
      sort: () => query,
      skip: () => query,
      limit: () => query,
      lean: () => query,
      maxTimeMS: () => query,
      exec: () => Promise.resolve(rows),
      then: (
        resolve: (value: unknown[]) => unknown,
        reject?: (error: unknown) => unknown,
      ) => Promise.resolve(rows).then(resolve, reject),
    };
    return query;
  };
  const coupons = {
    find: jest.fn(() => read('the coupons', [COUPON])),
    countDocuments: jest.fn(() => {
      if (!storeOpen) throw new Error('a refused admin counted the coupons');
      return Promise.resolve(1);
    }),
    // The writes: create([row], { session }) and findById(id, null, ...).
    create: jest.fn(async (rows: Array<Record<string, unknown>>) => {
      if (!storeOpen) throw new Error('a refused admin created a coupon');
      return rows.map((row) => ({
        toObject: () => ({ _id: COUPON._id, ...row }),
      }));
    }),
    findById: jest.fn(async () => {
      if (!storeOpen) throw new Error('a refused admin read a coupon to edit');
      const doc: Record<string, unknown> = {
        ...COUPON,
        discount_mode: 'waive',
        discount_value: 0,
        save: jest.fn(async () => undefined),
      };
      doc.toObject = () => ({ name: doc.name, disabled: doc.disabled });
      return doc;
    }),
  };
  const session = {
    withTransaction: jest.fn(async (work: () => Promise<void>) => work()),
    endSession: jest.fn(async () => undefined),
  };
  const connection = {
    startSession: jest.fn(async () => {
      if (!storeOpen) throw new Error('a refused admin opened a transaction');
      return session;
    }),
  };
  const recordedSessions: unknown[] = [];
  const activity = {
    appendRequiredInTx: jest.fn(async (_entry: unknown, tx: unknown) => {
      if (!storeOpen) throw new Error('a refused admin wrote an activity row');
      if (tx && typeof tx === 'object' && 'kind' in tx) {
        recordedSessions.push(tx);
      }
    }),
  };
  const uses = { find: jest.fn(() => read('the uses', [])) };
  const withdrawals = { find: jest.fn(() => read('the withdrawals', [])) };
  const SEES: Array<[string, Record<string, unknown>]> = [
    ['head office', HQ_ADMIN],
    [
      'a country admin with Thailand',
      {
        sub: 'th-admin',
        role: 'viewer',
        scope: { kind: 'country', countryCodes: ['TH'] },
      },
    ],
    [
      'a region admin whose region has Thailand',
      {
        sub: 'sea-admin',
        role: 'viewer',
        scope: { kind: 'region', regionIds: ['sea'] },
      },
    ],
  ];
  const REFUSED: Array<[string, Record<string, unknown>]> = [
    [
      'a country admin without Thailand',
      {
        sub: 'vn-admin',
        role: 'viewer',
        scope: { kind: 'country', countryCodes: ['VN'] },
      },
    ],
    [
      'an admin with an empty assignment',
      {
        sub: 'none-admin',
        role: 'viewer',
        scope: { kind: 'country', countryCodes: [] },
      },
    ],
    [
      'a region admin whose region lacks Thailand',
      {
        sub: 'mekong-admin',
        role: 'viewer',
        scope: { kind: 'region', regionIds: ['mekong'] },
      },
    ],
  ];

  beforeAll(async () => {
    const asUser = standIn(() => user);
    const moduleRef = await Test.createTestingModule({
      controllers: [WithdrawFeeCouponsController],
      providers: [
        Reflector,
        AdminScopeService,
        ADMIN_SCOPE_PORT_PROVIDER,
        { provide: getModelToken(AdminRegion.name), useValue: regionModel },
        { provide: getModelToken(UserAdmin.name), useValue: userAdminModel },
        {
          provide: WithdrawFeeCouponsService,
          useValue: new WithdrawFeeCouponsService(
            new MongoWithdrawFeeCouponsAdapter(
              coupons as never,
              uses as never,
              withdrawals as never,
            ),
            activity as never,
            new MongoTransactionAdapter(connection as never),
          ),
        },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(asUser)
      .overrideGuard(RolesGuard)
      .useValue(asUser)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    user = HQ_ADMIN;
    storeOpen = true;
  });

  it.each(SEES)(
    'lets %s read the list and the frames through the real service',
    async (_label, token) => {
      user = token;
      const list = await request(app.getHttpServer()).get(LIST).expect(200);
      expect(list.body).toMatchObject({ total: 1, page: 1, limit: 20 });
      expect(list.body.data[0].code).toBe('TEAM12');
      const frames = await request(app.getHttpServer()).get(PATH).expect(200);
      expect(frames.body.summary.counts).toEqual({
        live: 1,
        ended: 0,
        used_this_month: 0,
      });
      expect(coupons.find).toHaveBeenCalledTimes(2);
      // The real scope service resolved each request from its token.
      expect(regionModel.find).toHaveBeenCalledTimes(2);
      expect(userAdminModel.findById).not.toHaveBeenCalled();
    },
  );

  it.each(REFUSED)(
    'refuses %s on the list and the frames with 403, before any read',
    async (_label, token) => {
      user = token;
      storeOpen = false;
      const list = await request(app.getHttpServer()).get(LIST).expect(403);
      expect(list.body.message).toBe(ADMIN_V2_OUT_OF_SCOPE_MESSAGE);
      const frames = await request(app.getHttpServer()).get(PATH).expect(403);
      expect(frames.body.message).toBe(ADMIN_V2_OUT_OF_SCOPE_MESSAGE);
      expect(coupons.find).not.toHaveBeenCalled();
      expect(coupons.countDocuments).not.toHaveBeenCalled();
      expect(uses.find).not.toHaveBeenCalled();
      expect(withdrawals.find).not.toHaveBeenCalled();
      expect(regionModel.find).toHaveBeenCalledTimes(2);
    },
  );

  // #4361: create, edit and switch off for the same six kinds of admin.
  // Every writer here is a superadmin, so only the scope decides.
  const COUNTRY_TEAMS = 'Country teams cannot change worldwide brand settings.';
  const NEW_COUPON = {
    code: 'TEAM13',
    name: 'Team 13 free withdrawals',
    discount_mode: 'waive',
    start_at: '2026-11-01T00:00:00.000Z',
    end_at: '2026-12-31T16:59:59.000Z',
  };
  const writer = (token: Record<string, unknown>) => ({
    ...token,
    role: 'superadmin',
  });

  it.each([SEES[0], SEES[2]])(
    'lets %s create, edit and switch off a coupon through the real service',
    async (_label, token) => {
      user = writer(token);
      const made = await request(app.getHttpServer())
        .post(LIST)
        .send(NEW_COUPON)
        .expect(201);
      expect(made.body).toMatchObject({ code: 'TEAM13', quantity_used: 0 });
      const off = await request(app.getHttpServer())
        .patch(`${LIST}/${COUPON._id}`)
        .send({ name: 'Team 12 off', disabled: true })
        .expect(200);
      expect(off.body).toEqual({ name: 'Team 12 off', disabled: true });
      expect(coupons.create).toHaveBeenCalledTimes(1);
      expect(coupons.findById).toHaveBeenCalledTimes(1);
      expect(connection.startSession).toHaveBeenCalledTimes(2);
      expect(activity.appendRequiredInTx).toHaveBeenCalledTimes(2);
      expect(regionModel.find).toHaveBeenCalledTimes(2);
    },
  );

  it.each<[string, Record<string, unknown>, string]>([
    [...SEES[1], COUNTRY_TEAMS],
    [...REFUSED[0], COUNTRY_TEAMS],
    [...REFUSED[1], COUNTRY_TEAMS],
    [...REFUSED[2], ADMIN_V2_OUT_OF_SCOPE_MESSAGE],
  ])(
    'refuses %s on create, edit and switch off with 403, before any read or write',
    async (_label, token, message) => {
      user = writer(token);
      storeOpen = false;
      const made = await request(app.getHttpServer())
        .post(LIST)
        .send(NEW_COUPON)
        .expect(403);
      expect(made.body.message).toBe(message);
      for (const body of [{}, { disabled: true }]) {
        const res = await request(app.getHttpServer())
          .patch(`${LIST}/${COUPON._id}`)
          .send(body)
          .expect(403);
        expect(res.body.message).toBe(message);
      }
      expect(coupons.create).not.toHaveBeenCalled();
      expect(coupons.findById).not.toHaveBeenCalled();
      expect(connection.startSession).not.toHaveBeenCalled();
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
      expect(regionModel.find).toHaveBeenCalledTimes(3);
    },
  );

  // #5216: an Admin switches off any coupon, through the real ValidationPipe
  // and the real service. findById answers a waiver with no limit, which
  // only a Super Admin may save.
  const SUPERADMIN_WORDS =
    'Unlimited, waive, fixed, and 100% fee coupons require a superadmin.';
  const NO_PERMISSION =
    "You don't have permission to manage withdraw fee coupons.";
  const withRole = (token: Record<string, unknown>, role: string) => ({
    ...token,
    role,
  });

  // HT1
  it.each<[string, Record<string, unknown>]>([
    ['an Admin at head office', withRole(HQ_ADMIN, 'approver')],
    [
      'an invited Admin in a region with Thailand',
      withRole(SEES[2][1], 'admin'),
    ],
  ])(
    'lets %s switch off a waiver with no limit: only disabled changes, logged with the actor (#5216)',
    async (_label, token) => {
      user = token;
      const off = await request(app.getHttpServer())
        .patch(`${LIST}/${COUPON._id}`)
        .send({ disabled: true })
        .expect(200);
      expect(off.body).toEqual({
        name: 'Team 12 free withdrawals',
        disabled: true,
      });
      expect(coupons.findById).toHaveBeenCalledTimes(1);
      const doc = (await coupons.findById.mock.results[0]!.value) as Record<
        string,
        unknown
      >;
      expect(doc.save).toHaveBeenCalledTimes(1);
      expect({ ...doc, save: undefined, toObject: undefined }).toEqual({
        ...COUPON,
        discount_mode: 'waive',
        discount_value: 0,
        disabled: true,
      });
      expect(activity.appendRequiredInTx).toHaveBeenCalledTimes(1);
      expect(activity.appendRequiredInTx).toHaveBeenCalledWith(
        {
          actor_type: 'admin',
          actor_id: token.sub,
          actor_label: token.sub,
          action: 'fee_coupon.updated',
          entity_type: 'withdraw_fee_coupon',
          entity_id: COUPON._id,
          summary: 'Updated fee coupon TEAM12',
          metadata: { code: 'TEAM12', disabled: true, discount_mode: 'waive' },
        },
        expect.objectContaining({ kind: 'transaction-token' }),
      );
    },
  );

  // HT2
  it.each<[string, Record<string, unknown>]>([
    ['switch on', { disabled: false }],
    [
      'switch off sending the stored name again',
      { disabled: true, name: 'Team 12 free withdrawals' },
    ],
    [
      'switch off sending the minimum withdrawal as null',
      { disabled: true, min_withdraw_amount: null },
    ],
    ['switch off and rename', { disabled: true, name: 'Team 12 off' }],
  ])(
    "refuses an Admin's %s on that waiver with the Super Admin rule, and writes nothing (#5216)",
    async (_label, body) => {
      user = withRole(HQ_ADMIN, 'approver');
      const res = await request(app.getHttpServer())
        .patch(`${LIST}/${COUPON._id}`)
        .send(body)
        .expect(403);
      expect(res.body.message).toBe(SUPERADMIN_WORDS);
      expect(coupons.findById).toHaveBeenCalledTimes(1);
      const doc = (await coupons.findById.mock.results[0]!.value) as Record<
        string,
        unknown
      >;
      expect(doc.save).not.toHaveBeenCalled();
      expect(doc).toMatchObject({
        name: 'Team 12 free withdrawals',
        disabled: false,
      });
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
    },
  );

  // HT3
  it.each<[string, string]>([
    ['an Editor', 'support'],
    ['an invited Editor', 'editor'],
    ['a viewer', 'viewer'],
    ['a custom role that manages coupons', 'coupon_manager'],
  ])(
    'refuses %s a switch off with 403, before any read or write (#5216)',
    async (_label, role) => {
      user = withRole(HQ_ADMIN, role);
      storeOpen = false;
      const res = await request(app.getHttpServer())
        .patch(`${LIST}/${COUPON._id}`)
        .send({ disabled: true })
        .expect(403);
      expect(res.body.message).toBe(NO_PERMISSION);
      expect(coupons.findById).not.toHaveBeenCalled();
      expect(connection.startSession).not.toHaveBeenCalled();
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
    },
  );
});

describe('WithdrawFeeCouponsController list and summary (#4361)', () => {
  // Answers by the request object it is given; any other object (an empty
  // one, a copy) resolves to head office, as the real service does.
  const scopeFor = (req: unknown) => ({
    resolveFromRequest: jest.fn(async (asked: unknown) =>
      asked === req ? TH_ONLY : HQ_ACCESS,
    ),
  });
  const ask = (
    controller: WithdrawFeeCouponsController,
    handler: 'list' | 'summary',
    req: unknown,
  ) =>
    handler === 'list'
      ? controller.list(undefined, undefined, 'free', req as never)
      : controller.summary('free', req as never);

  it('resolves the scope from this very request and hands the list that scope', async () => {
    const req = { user: { sub: 'th-admin', role: 'viewer' } };
    const service = couponService();
    const scope = scopeFor(req);
    const controller = new WithdrawFeeCouponsController(
      service as never,
      scope as never,
    );
    const page = await controller.list('2', '5', 'free', req as never);
    expect(page).toBe(LIST_PAGE);
    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(scope.resolveFromRequest.mock.calls[0][0]).toBe(req);
    expect(service.list.mock.calls).toEqual([
      [{ page: 2, limit: 5, search: 'free' }, TH_ONLY],
    ]);
  });

  it('resolves the scope from this very request and hands the frames that scope', async () => {
    const req = { user: { sub: 'th-admin', role: 'viewer' } };
    const service = couponService();
    const scope = scopeFor(req);
    const controller = new WithdrawFeeCouponsController(
      service as never,
      scope as never,
    );
    const answer = await controller.summary('free', req as never);
    expect(answer).toBe(ANSWER);
    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(scope.resolveFromRequest.mock.calls[0][0]).toBe(req);
    expect(service.summary.mock.calls).toEqual([
      ['free', expect.any(Date), TH_ONLY],
    ]);
  });

  it.each(['list', 'summary'] as const)(
    'refuses a session with no admin identity (401) on the %s, before the scope or a read',
    async (handler) => {
      const service = couponService();
      const scope = scopeFor(null);
      const controller = new WithdrawFeeCouponsController(
        service as never,
        scope as never,
      );
      const call = ask(controller, handler, { user: { role: 'viewer' } });
      await expect(call).rejects.toBeInstanceOf(UnauthorizedException);
      expect(scope.resolveFromRequest).not.toHaveBeenCalled();
      expect(service.list).not.toHaveBeenCalled();
      expect(service.summary).not.toHaveBeenCalled();
    },
  );

  it.each(['list', 'summary'] as const)(
    'fails closed with no scope service on the %s: nothing is read as head office',
    async (handler) => {
      const service = couponService();
      const controller = new WithdrawFeeCouponsController(service as never);
      const call = ask(controller, handler, { user: { ...HQ_ADMIN } });
      await expect(call).rejects.toBeInstanceOf(ForbiddenException);
      expect(service.list).not.toHaveBeenCalled();
      expect(service.summary).not.toHaveBeenCalled();
    },
  );

  it.each(['list', 'summary'] as const)(
    'fails the %s when the scope cannot be read: never head office, nothing read',
    async (handler) => {
      const service = couponService();
      const lost = new Error('admin_regions read failed');
      const scope = {
        resolveFromRequest: jest.fn(async () => {
          throw lost;
        }),
      };
      const controller = new WithdrawFeeCouponsController(
        service as never,
        scope as never,
      );
      await expect(
        ask(controller, handler, { user: { ...HQ_ADMIN } }),
      ).rejects.toBe(lost);
      expect(service.list).not.toHaveBeenCalled();
      expect(service.summary).not.toHaveBeenCalled();
    },
  );
});

describe('WithdrawFeeCouponsController create, edit and switch off (#4361)', () => {
  const ID = `c0${'0'.repeat(21)}1`;
  const DTO = { name: 'Team 12 off', disabled: true };
  const SEA: AdminGeoAccess = {
    scope: { kind: 'region', regionIds: ['sea'] },
    countrySet: ['TH', 'VN', 'PH', 'LA'],
  };
  const LOST = new Error('admin_regions read failed');
  const writes = () => ({
    create: jest.fn(async (..._args: unknown[]) => ({ code: 'TEAM13' })),
    update: jest.fn(async (..._args: unknown[]) => ({ code: 'TEAM12' })),
  });
  const write = (
    controller: WithdrawFeeCouponsController,
    handler: 'create' | 'update',
    req: unknown,
  ) =>
    handler === 'create'
      ? controller.create(DTO as never, req as never)
      : controller.update(ID, DTO as never, req as never);

  it.each(['create', 'update'] as const)(
    'resolves the scope from this very request and hands the %s that scope',
    async (handler) => {
      const req = { user: { sub: 'sea-admin', role: 'superadmin' } };
      const service = writes();
      // The region for this very object; any other reads as head office.
      const scope = {
        resolveFromRequest: jest.fn(async (asked: unknown) =>
          asked === req ? SEA : HQ_ACCESS,
        ),
      };
      const controller = new WithdrawFeeCouponsController(
        service as never,
        scope as never,
      );
      await write(controller, handler, req);
      expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
      expect(scope.resolveFromRequest.mock.calls[0][0]).toBe(req);
      const actor = expect.objectContaining({ id: 'sea-admin' });
      expect(service[handler].mock.calls).toEqual([
        handler === 'create' ? [DTO, actor, SEA] : [ID, DTO, actor, SEA],
      ]);
    },
  );

  it.each(['create', 'update'] as const)(
    'refuses a session with no admin identity (401) on %s, before the scope',
    async (handler) => {
      const service = writes();
      const scope = { resolveFromRequest: jest.fn(async () => HQ_ACCESS) };
      const controller = new WithdrawFeeCouponsController(
        service as never,
        scope as never,
      );
      await expect(
        write(controller, handler, { user: { role: 'superadmin' } }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(scope.resolveFromRequest).not.toHaveBeenCalled();
      expect(service.create).not.toHaveBeenCalled();
      expect(service.update).not.toHaveBeenCalled();
    },
  );

  it.each(['create', 'update'] as const)(
    'fails closed with no scope service on %s: nothing is written as head office',
    async (handler) => {
      const service = writes();
      const controller = new WithdrawFeeCouponsController(service as never);
      await expect(
        write(controller, handler, { user: { ...HQ_ADMIN } }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(service.create).not.toHaveBeenCalled();
      expect(service.update).not.toHaveBeenCalled();
    },
  );

  it.each(['create', 'update'] as const)(
    'fails %s when the scope cannot be read: never head office, nothing written',
    async (handler) => {
      const service = writes();
      const scope = {
        resolveFromRequest: jest.fn(async () => {
          throw LOST;
        }),
      };
      const controller = new WithdrawFeeCouponsController(
        service as never,
        scope as never,
      );
      await expect(
        write(controller, handler, { user: { ...HQ_ADMIN } }),
      ).rejects.toBe(LOST);
      expect(service.create).not.toHaveBeenCalled();
      expect(service.update).not.toHaveBeenCalled();
    },
  );
});
