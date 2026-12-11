import 'reflect-metadata';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { StoredMediaService } from 'src/media/stored-media.service';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';

import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { MyCashbackClaimService } from './mycashback-claim.service';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { User } from './schemas/user.schema';
import { UserController } from './user.controller';
import { UserService } from './user.service';
import { USER_ACCOUNT_PORT_PROVIDER } from './user-account.mongo.adapter';
import { MongoUserErasureAdapter } from './user-erasure.mongo.adapter';
import { UserErasurePort } from './user-erasure.port';
import { USER_SERVICE_AUX_PORT_PROVIDER } from './user-service-aux.mongo.adapter';

/*
 * #4703: GET /user over HTTP with the real global ValidationPipe, the real
 * controller and the real UserService on a stub model. The pipe hands the
 * service `+value` (`limit=abc` is NaN, `limit=` is 0) and MongoDB reads a
 * limit of 0 as no limit. Every answer reads at most 100 rows from a real
 * page, the access-log entry names the size served, and the extra filters
 * the admin members table sends are still accepted (no strict schema).
 */

const TOTAL = 250;
const ROWS = Array.from({ length: 12 }, (_, i) => ({
  _id: `65f00000000000000000${String(i).padStart(4, '0')}`,
  username: `member-${i}`,
}));

describe('GET /user row cap over HTTP (#4703)', () => {
  let app: INestApplication;
  const chain = {
    select: jest.fn(),
    skip: jest.fn(),
    limit: jest.fn(),
    exec: jest.fn(),
  };
  const find = jest.fn();
  const countDocuments = jest.fn();
  const appendRead = jest.fn();

  beforeAll(async () => {
    const asViewer = {
      canActivate: (context: {
        switchToHttp(): { getRequest(): Record<string, unknown> };
      }) => {
        context.switchToHttp().getRequest().user = {
          sub: 'admin-1',
          email: 'ops@gogocash.co',
          role: 'viewer',
        };
        return true;
      },
    };
    const allow = { canActivate: () => true };
    const moduleRef = await Test.createTestingModule({
      controllers: [UserController],
      providers: [
        UserService,
        USER_ACCOUNT_PORT_PROVIDER,
        { provide: UserErasurePort, useClass: MongoUserErasureAdapter },
        USER_SERVICE_AUX_PORT_PROVIDER,
        {
          provide: getModelToken(User.name),
          useValue: { find, countDocuments },
        },
        { provide: getModelToken(UserMyCashback.name), useValue: {} },
        { provide: getModelToken(QuestTaskActivity.name), useValue: {} },
        { provide: getModelToken(WithdrawMethod.name), useValue: {} },
        { provide: StoredMediaService, useValue: {} },
        { provide: GoGoPassAccountLifecycleService, useValue: {} },
        { provide: MyCashbackClaimService, useValue: {} },
        { provide: AdminActivityService, useValue: { appendRead } },
        // #5862 R-L7: no scope service is a 403 now; this admin is head
        // office.
        {
          provide: AdminScopeService,
          useValue: { resolveFromRequest: jest.fn(async () => HQ_ACCESS) },
        },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(asViewer)
      .overrideGuard(RolesGuard)
      .useValue(allow)
      .overrideGuard(RateLimitGuard)
      .useValue(allow)
      .overrideGuard(FirebaseAuthGuard)
      .useValue(allow)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(allow)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    chain.select.mockReturnValue(chain);
    chain.skip.mockReturnValue(chain);
    chain.limit.mockReturnValue(chain);
    chain.exec.mockResolvedValue(ROWS);
    find.mockReturnValue(chain);
    countDocuments.mockReturnValue({
      exec: jest.fn().mockResolvedValue(TOTAL),
    });
    appendRead.mockResolvedValue(undefined);
  });

  it.each([
    ['limit=0', '/user?limit=0', 10],
    ['limit=1000000', '/user?limit=1000000', 100],
    ['limit=abc', '/user?limit=abc', 10],
    ['an empty limit', '/user?limit=', 10],
    ['limit=-1000000', '/user?limit=-1000000', 1],
    ['page=0', '/user?page=0', 10],
    ['page=-1', '/user?page=-1', 10],
    ['page=abc', '/user?page=abc', 10],
  ])(
    'given %s > then it reads at most 100 rows from page 1 and logs that size',
    async (_label, url, limit) => {
      const res = await request(app.getHttpServer()).get(url).expect(200);

      expect(chain.limit).toHaveBeenCalledWith(limit);
      expect(chain.skip).toHaveBeenCalledWith(0);
      expect(res.body.pagination).toEqual({
        page: 1,
        limit,
        total: TOTAL,
        totalPages: Math.ceil(TOTAL / limit),
      });
      expect(appendRead).toHaveBeenCalledTimes(1);
      expect(appendRead.mock.calls[0][0]).toMatchObject({
        action: 'user.list_viewed',
        metadata: { page: 1, limit },
      });
    },
  );

  it('the members table request, extra filters and all, still reads its 12 rows (PIN)', async () => {
    const res = await request(app.getHttpServer())
      .get(
        '/user?limit=12&page=2&search=ann&role=viewer&status=active&sort=newest&tier=gold&membership=Basic&subscription=plus&market=SEA',
      )
      .expect(200);

    expect(chain.limit).toHaveBeenCalledWith(12);
    expect(chain.skip).toHaveBeenCalledWith(12);
    expect(res.body.data).toHaveLength(12);
    expect(res.body.pagination).toEqual({
      page: 2,
      limit: 12,
      total: TOTAL,
      totalPages: 21,
    });
    // An unknown market is still ignored: not refused, not folded to TH.
    expect(find.mock.calls[0][0]).not.toHaveProperty('market');
  });

  it.each([
    ['the product-access picker', '/user?search=ann&page=1&limit=10', 10],
    ['the dashboard search', '/user?search=ann&limit=5&page=1', 5],
    ['the admin MCP search_users', '/user?page=1&search=ann', 10],
  ])('%s still reads its rows (PIN)', async (_label, url, limit) => {
    chain.exec.mockResolvedValue(ROWS.slice(0, limit));

    const res = await request(app.getHttpServer()).get(url).expect(200);

    expect(chain.limit).toHaveBeenCalledWith(limit);
    expect(res.body.data).toHaveLength(limit);
  });
});
