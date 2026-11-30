import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import request from 'supertest';

import { WithdrawController } from './withdraw.controller';
import { WithdrawService } from './withdraw.service';
import { UserContactOtpService } from './user-contact-otp.service';
import { AdminMemberErasureService } from './admin-member-erasure.service';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER } from 'src/admin/user-admin/admin-guard-accounts.mongo.adapter';
import { RolesGuard } from 'src/admin/roles.guard';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { PlayIntegrityGuard } from 'src/play-integrity/play-integrity.guard';
import { USER_ADMIN_COLLECTION } from 'src/admin/user-admin/schemas/user-admin.schema';
import {
  ADMIN_ACCESS_TOKEN_TYPE,
  ADMIN_WEB_SESSION_CHANNEL,
} from 'src/admin/session/admin-session.service';

/**
 * The money-path RBAC gate, exercised through a REAL HTTP request against the
 * REAL controller with the REAL AuthAdminGuard + RolesGuard chain.
 *
 * Why this exists alongside the decorator specs. Every other RBAC test in this
 * repo asserts *metadata* — that `@Roles('superadmin')` is attached. That proves
 * the decorator is present; it does not prove the request is refused. The two
 * can diverge: a guard registered in the wrong order, a `@Roles` shadowed by a
 * class-level tier, or a `RolesGuard` that never sees `request.user` all leave
 * the metadata intact while admitting the caller. This spec asserts the status
 * code, which is the thing that actually protects the money.
 *
 * It is deliberately NOT in `apps/api/test/*.e2e-spec.ts`. Those gate on
 * `MONGO_URI ? describe : describe.skip` and therefore SKIP in CI, where no
 * Mongo is provisioned — a money-path gate that silently skips is not a gate.
 * The admin-session lookup is the only database touch in this path, so stubbing
 * that one collection read runs the whole chain in-process on every CI run.
 */
const ADMIN_SECRET = 'test-only-admin-secret-not-a-real-credential';
const VIEWER_ID = new Types.ObjectId().toHexString();
const SUPERADMIN_ID = new Types.ObjectId().toHexString();

type AdminRow = {
  _id: Types.ObjectId;
  email: string;
  username: string;
  role: string;
  session_version: number;
};

const ADMIN_ROWS = new Map<string, AdminRow>([
  [
    VIEWER_ID,
    {
      _id: new Types.ObjectId(VIEWER_ID),
      email: 'viewer@example.test',
      username: 'viewer',
      role: 'viewer',
      session_version: 0,
    },
  ],
  [
    SUPERADMIN_ID,
    {
      _id: new Types.ObjectId(SUPERADMIN_ID),
      email: 'root@example.test',
      username: 'root',
      role: 'superadmin',
      session_version: 0,
    },
  ],
]);

/** Stands in for the single `useradmins` read AuthAdminGuard performs. */
const connectionStub = {
  collection(name: string) {
    if (name !== USER_ADMIN_COLLECTION) {
      throw new Error(`unexpected collection read: ${name}`);
    }
    return {
      findOne: (filter: { _id: Types.ObjectId }) =>
        Promise.resolve(ADMIN_ROWS.get(filter._id.toHexString()) ?? null),
    };
  },
};

const passThroughGuard = { canActivate: () => true };

describe('withdraw money-path RBAC (real request, real guards)', () => {
  let app: INestApplication;
  let jwt: JwtService;
  let previousSecret: string | undefined;

  const withdrawServiceStub = {
    adminAddRewardConversionForQuest: jest.fn().mockResolvedValue({ ok: true }),
    createRewardList: jest.fn().mockResolvedValue({ ok: true }),
    createConversionReward: jest.fn().mockResolvedValue({ ok: true }),
    distributeQuestRank: jest.fn().mockResolvedValue({ ok: true }),
    approveWithdrawRequest: jest.fn().mockResolvedValue({ ok: true }),
    markWithdrawPaid: jest.fn().mockResolvedValue({ ok: true }),
    checkWithdraw: jest.fn().mockResolvedValue({ ok: true }),
  };

  const erasureStub = {
    scheduleErasure: jest.fn().mockResolvedValue({
      status: 'scheduled',
      deletionScheduledFor: '2026-11-27T10:00:00.000Z',
      anonymizedAt: null,
    }),
  };

  beforeAll(async () => {
    previousSecret = process.env.JWT_ADMIN_SECRET;
    process.env.JWT_ADMIN_SECRET = ADMIN_SECRET;

    const moduleRef = await Test.createTestingModule({
      imports: [JwtModule.register({ secret: ADMIN_SECRET })],
      controllers: [WithdrawController],
      providers: [
        AuthAdminGuard,
        ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER,
        RolesGuard,
        { provide: WithdrawService, useValue: withdrawServiceStub },
        { provide: UserContactOtpService, useValue: {} },
        { provide: AdminMemberErasureService, useValue: erasureStub },
        {
          provide: AdminActivityService,
          useValue: { appendRead: jest.fn().mockResolvedValue(undefined) },
        },
        { provide: getConnectionToken(), useValue: connectionStub },
        // #5862 R-L7: no scope service is a 403 now, which would mask the
        // role check this spec proves; wire one that answers head office.
        {
          provide: AdminScopeService,
          useValue: { resolveFromRequest: jest.fn(async () => HQ_ACCESS) },
        },
      ],
    })
      // Guards attached with @UseGuards are registered as ENHANCERS, not
      // providers, so Nest constructs them from the class and a `useValue`
      // provider does not replace them. overrideGuard is the mechanism.
      //
      // Only the customer-facing guards on sibling routes are stubbed — they are
      // never exercised here, but Nest instantiates every enhancer in the
      // controller while building the route table. AuthAdminGuard and RolesGuard
      // are deliberately left REAL: replacing either would make this suite
      // assert nothing.
      .overrideGuard(FirebaseAuthGuard)
      .useValue(passThroughGuard)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(passThroughGuard)
      .overrideGuard(RateLimitGuard)
      .useValue(passThroughGuard)
      // Customer money routes only (Play Integrity v1); it never sits on an
      // admin route, and its store/Google dependencies are not built here.
      .overrideGuard(PlayIntegrityGuard)
      .useValue(passThroughGuard)
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
    jwt = moduleRef.get(JwtService);
  });

  afterAll(async () => {
    await app?.close();
    if (previousSecret === undefined) delete process.env.JWT_ADMIN_SECRET;
    else process.env.JWT_ADMIN_SECRET = previousSecret;
  });

  const tokenFor = (sub: string, claims: Record<string, unknown> = {}) =>
    jwt.sign(
      {
        sub,
        typ: ADMIN_ACCESS_TOKEN_TYPE,
        session_channel: ADMIN_WEB_SESSION_CHANNEL,
        session_version: 0,
        ...claims,
      },
      { secret: ADMIN_SECRET, expiresIn: '5m' },
    );

  /**
   * Each entry is a route that mints or moves money. A `viewer` reaching any of
   * these with 2xx is the live vulnerability this suite exists to prevent.
   */
  const MONEY_ROUTES: Array<{
    label: string;
    send: (agent: request.Agent, token: string) => request.Test;
  }> = [
    {
      label: 'POST /withdraw/create-reward-list (rewrites the payout schedule)',
      send: (agent, token) =>
        agent
          .post('/withdraw/create-reward-list')
          .set('authorization', `Bearer ${token}`)
          .send({ list: [] }),
    },
    {
      label: 'POST /withdraw/create-conversion-reward (mints a conversion)',
      send: (agent, token) =>
        agent
          .post('/withdraw/create-conversion-reward')
          .set('authorization', `Bearer ${token}`)
          .send({}),
    },
    {
      label: 'POST /withdraw/distribute-quest-rank (mints a rank prize)',
      send: (agent, token) =>
        agent
          .post('/withdraw/distribute-quest-rank')
          .set('authorization', `Bearer ${token}`)
          .send({}),
    },
    {
      label: 'PATCH /withdraw/admin/add-reward-conversion (rank payout run)',
      send: (agent, token) =>
        agent
          .patch('/withdraw/admin/add-reward-conversion')
          .set('authorization', `Bearer ${token}`)
          .send({}),
    },
    {
      label: 'PATCH /withdraw/:id/approve',
      send: (agent, token) =>
        agent
          .patch('/withdraw/wd-1/approve')
          .set('authorization', `Bearer ${token}`)
          .send({}),
    },
    {
      label: 'PATCH /withdraw/:id/mark-paid',
      send: (agent, token) =>
        agent
          .patch('/withdraw/wd-1/mark-paid')
          .set('authorization', `Bearer ${token}`)
          .send({ tx_hash: '0x' + '1'.repeat(64) }),
    },
  ];

  it.each(MONEY_ROUTES.map((r) => [r.label, r] as const))(
    'a viewer is refused with 403: %s',
    async (_label, route) => {
      const response = await route.send(
        request(app.getHttpServer()),
        tokenFor(VIEWER_ID),
      );

      // 403 specifically. A 404 would mean the route moved and this suite
      // stopped testing anything; a 401 would mean auth broke rather than
      // authorization refusing.
      expect(response.status).toBe(403);
    },
  );

  /**
   * POSITIVE CONTROL. Without this, a misconfigured module in which every
   * request 403s — or in which the routes do not exist — would make the block
   * above pass for entirely the wrong reason.
   */
  it('a superadmin is NOT refused, so the 403s above are the role check and not a broken app', async () => {
    const response = await request(app.getHttpServer())
      .post('/withdraw/create-reward-list')
      .set('authorization', `Bearer ${tokenFor(SUPERADMIN_ID)}`)
      .send({ list: [] });

    expect(response.status).not.toBe(403);
    expect(response.status).toBeLessThan(500);
    expect(withdrawServiceStub.createRewardList).toHaveBeenCalled();
  });

  it('POST /withdraw/delete-user-data (#4066): a viewer gets 403 and a Super Admin gets 201', async () => {
    const viewer = await request(app.getHttpServer())
      .post('/withdraw/delete-user-data')
      .set('authorization', `Bearer ${tokenFor(VIEWER_ID)}`)
      .send({ userId: '69520564e1e210338c1d2b87' });
    expect(viewer.status).toBe(403);
    expect(erasureStub.scheduleErasure).not.toHaveBeenCalled();

    const owner = await request(app.getHttpServer())
      .post('/withdraw/delete-user-data')
      .set('authorization', `Bearer ${tokenFor(SUPERADMIN_ID)}`)
      .send({ userId: '69520564e1e210338c1d2b87' });
    expect(owner.status).toBe(201);
    expect(erasureStub.scheduleErasure).toHaveBeenCalledTimes(1);
  });

  /**
   * The database is authoritative (jwt-auth-admin.guard.ts:136-143 overwrites
   * `request.user.role` from the stored row). So a token that CLAIMS a higher
   * tier must not obtain it — otherwise anyone able to mint a token for their
   * own account could self-promote.
   */
  it('a viewer token claiming role=superadmin is still refused', async () => {
    const response = await request(app.getHttpServer())
      .post('/withdraw/create-reward-list')
      .set(
        'authorization',
        `Bearer ${tokenFor(VIEWER_ID, { role: 'superadmin' })}`,
      )
      .send({ list: [] });

    expect(response.status).toBe(403);
  });

  /**
   * The reads stay open. Declaring `@Roles('viewer')` on the admin eligibility
   * checks must not have turned a working support workflow into a 403.
   */
  it('a viewer can still perform the admin read it is entitled to', async () => {
    const response = await request(app.getHttpServer())
      .post(`/withdraw/check-admin/${VIEWER_ID}`)
      .set('authorization', `Bearer ${tokenFor(VIEWER_ID)}`)
      .send({});

    expect(response.status).not.toBe(403);
    expect(withdrawServiceStub.checkWithdraw).toHaveBeenCalled();
  });
});
