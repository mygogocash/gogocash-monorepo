import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import request from 'supertest';

import { WithdrawController } from './withdraw.controller';
import { WithdrawService } from './withdraw.service';
import { WithdrawMethodService } from './withdraw-method.service';
import { UserContactOtpService } from './user-contact-otp.service';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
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
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { SolanaAdminActionsService } from './solana/solana-admin-actions.service';
import { SolanaAdminController } from './solana/solana-admin.controller';
import { SOLANA_ADMIN_RAIL_CONTEXT } from './solana/solana-admin-rail-context';
import { SolanaAllowlistService } from './solana/solana-allowlist.service';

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
const APPROVER_ID = new Types.ObjectId().toHexString();
const SUPERADMIN_ID = new Types.ObjectId().toHexString();
/** #2991 — an approver whose access is one market, not HQ. */
const COUNTRY_APPROVER_ID = new Types.ObjectId().toHexString();
const SOLANA_MEMBER_ID = '64f0000000000000004a9011';
const SOLANA_WITHDRAWAL_ID = 'cddbbad6db231771bc0060be';
const SOLANA_REASON = 'Colosseum judge slot 1, devnet pilot';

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
    APPROVER_ID,
    {
      // The console's "Admin": holds withdraw:approve, which must NOT reach
      // the superadmin-only Solana allowlist writes.
      _id: new Types.ObjectId(APPROVER_ID),
      email: 'approver@example.test',
      username: 'approver',
      role: 'approver',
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
  [
    COUNTRY_APPROVER_ID,
    {
      _id: new Types.ObjectId(COUNTRY_APPROVER_ID),
      email: 'approver-th@example.test',
      username: 'approver-th',
      role: 'approver',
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
  const solanaAllowlistStub = {
    addEntry: jest.fn().mockResolvedValue({ user_id: SOLANA_MEMBER_ID }),
    removeEntry: jest.fn().mockResolvedValue(undefined),
  };
  // #2991 — the Solana row and rail actions (contract v0 §7.3).
  const solanaActionsStub = {
    rail: jest.fn().mockResolvedValue({ latch: { halted: false } }),
    view: jest.fn().mockResolvedValue({ withdrawal_id: SOLANA_WITHDRAWAL_ID }),
    reverify: jest
      .fn()
      .mockResolvedValue({ withdrawal_id: SOLANA_WITHDRAWAL_ID }),
    retry: jest.fn().mockResolvedValue({ withdrawal_id: SOLANA_WITHDRAWAL_ID }),
    resume: jest.fn().mockResolvedValue({ latch: { halted: false } }),
  };

  beforeAll(async () => {
    previousSecret = process.env.JWT_ADMIN_SECRET;
    process.env.JWT_ADMIN_SECRET = ADMIN_SECRET;

    const moduleRef = await Test.createTestingModule({
      imports: [JwtModule.register({ secret: ADMIN_SECRET })],
      controllers: [WithdrawController, SolanaAdminController],
      providers: [
        AuthAdminGuard,
        RolesGuard,
        // #3123 — the Solana allowlist writes (contract v0 §7.3).
        { provide: SolanaAllowlistService, useValue: solanaAllowlistStub },
        { provide: SolanaAdminActionsService, useValue: solanaActionsStub },
        {
          provide: AdminScopeService,
          useValue: {
            resolveFromRequest: (req: { user?: { sub?: string } }) =>
              Promise.resolve(
                req.user?.sub === COUNTRY_APPROVER_ID
                  ? {
                      scope: { kind: 'country', countryCode: 'TH' },
                      countrySet: ['TH'],
                    }
                  : HQ_ACCESS,
              ),
          },
        },
        {
          provide: SOLANA_ADMIN_RAIL_CONTEXT,
          useValue: () => ({ cluster: 'devnet', railAddresses: [] }),
        },
        { provide: WithdrawService, useValue: withdrawServiceStub },
        { provide: WithdrawMethodService, useValue: {} },
        { provide: UserContactOtpService, useValue: {} },
        {
          provide: AdminActivityService,
          useValue: { appendRead: jest.fn().mockResolvedValue(undefined) },
        },
        { provide: getConnectionToken(), useValue: connectionStub },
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
   * #3123 — who may withdraw USDC at all (contract v0 §7.3). `superadmin`
   * only, so they are listed separately as well: an approver passes every
   * other approver-tier money route and must still be refused here.
   */
  const SOLANA_ALLOWLIST_ROUTES: Array<{
    label: string;
    send: (agent: request.Agent, token: string) => request.Test;
  }> = [
    {
      label: 'POST /withdraw/solana/admin/allowlist (grants the USDC rail)',
      send: (agent, token) =>
        agent
          .post('/withdraw/solana/admin/allowlist')
          .set('authorization', `Bearer ${token}`)
          .send({ user_id: SOLANA_MEMBER_ID, reason: SOLANA_REASON }),
    },
    {
      label:
        'DELETE /withdraw/solana/admin/allowlist/:user_id (unbinds the wallet)',
      send: (agent, token) =>
        agent
          .delete(`/withdraw/solana/admin/allowlist/${SOLANA_MEMBER_ID}`)
          .set('authorization', `Bearer ${token}`)
          .send({ reason: SOLANA_REASON }),
    },
  ];

  /**
   * #2991 — the Solana row actions (contract v0 §7.3): `approver` +
   * `withdraw:approve`, market-scoped to the row owner by the service.
   * Reverify can mark a payout paid; retry re-queues a payout for sending.
   */
  const SOLANA_ROW_ROUTES: Array<{
    label: string;
    send: (agent: request.Agent, token: string) => request.Test;
  }> = [
    {
      label: 'GET /withdraw/solana/admin/withdrawals/:id (admin row view)',
      send: (agent, token) =>
        agent
          .get(`/withdraw/solana/admin/withdrawals/${SOLANA_WITHDRAWAL_ID}`)
          .set('authorization', `Bearer ${token}`),
    },
    {
      label:
        'POST /withdraw/solana/admin/withdrawals/:id/reverify (can mark paid)',
      send: (agent, token) =>
        agent
          .post(
            `/withdraw/solana/admin/withdrawals/${SOLANA_WITHDRAWAL_ID}/reverify`,
          )
          .set('authorization', `Bearer ${token}`)
          .send({ reason: SOLANA_REASON }),
    },
    {
      label:
        'POST /withdraw/solana/admin/withdrawals/:id/retry (re-queues a payout)',
      send: (agent, token) =>
        agent
          .post(
            `/withdraw/solana/admin/withdrawals/${SOLANA_WITHDRAWAL_ID}/retry`,
          )
          .set('authorization', `Bearer ${token}`)
          .send({
            acknowledged_payout_id: 'ab'.repeat(32),
            reason: SOLANA_REASON,
          }),
    },
  ];

  /**
   * #2991 — the Solana rail-level actions: `approver` + `withdraw:approve`
   * AND HQ access. Resume clears the halt latch that stops every payout.
   */
  const SOLANA_RAIL_ROUTES: Array<{
    label: string;
    send: (agent: request.Agent, token: string) => request.Test;
  }> = [
    {
      label: 'GET /withdraw/solana/admin/rail (rail status)',
      send: (agent, token) =>
        agent
          .get('/withdraw/solana/admin/rail')
          .set('authorization', `Bearer ${token}`),
    },
    {
      label: 'POST /withdraw/solana/admin/rail/resume (clears the halt latch)',
      send: (agent, token) =>
        agent
          .post('/withdraw/solana/admin/rail/resume')
          .set('authorization', `Bearer ${token}`)
          .send({ acknowledged_version: 1, reason: SOLANA_REASON }),
    },
  ];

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
    ...SOLANA_ALLOWLIST_ROUTES,
    ...SOLANA_ROW_ROUTES,
    ...SOLANA_RAIL_ROUTES,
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

  it.each(SOLANA_ALLOWLIST_ROUTES.map((r) => [r.label, r] as const))(
    'an approver (holds withdraw:approve) is refused with 403: %s',
    async (_label, route) => {
      const response = await route.send(
        request(app.getHttpServer()),
        tokenFor(APPROVER_ID),
      );

      expect(response.status).toBe(403);
    },
  );

  it('a superadmin reaches both Solana allowlist routes (positive control)', async () => {
    const added = await SOLANA_ALLOWLIST_ROUTES[0].send(
      request(app.getHttpServer()),
      tokenFor(SUPERADMIN_ID),
    );
    const removed = await SOLANA_ALLOWLIST_ROUTES[1].send(
      request(app.getHttpServer()),
      tokenFor(SUPERADMIN_ID),
    );

    expect(added.status).toBe(201);
    expect(removed.status).toBe(204);
    expect(solanaAllowlistStub.addEntry).toHaveBeenCalledTimes(1);
    expect(solanaAllowlistStub.removeEntry).toHaveBeenCalledTimes(1);
  });

  it.each(
    [...SOLANA_ROW_ROUTES, ...SOLANA_RAIL_ROUTES].map(
      (r) => [r.label, r] as const,
    ),
  )(
    'an HQ approver (holds withdraw:approve) is allowed: %s',
    async (_label, route) => {
      const response = await route.send(
        request(app.getHttpServer()),
        tokenFor(APPROVER_ID),
      );

      expect(response.status).toBe(200);
    },
  );

  it.each(SOLANA_ROW_ROUTES.map((r) => [r.label, r] as const))(
    'a market-scoped approver reaches the row action, scoped to the row owner by the service: %s',
    async (_label, route) => {
      const response = await route.send(
        request(app.getHttpServer()),
        tokenFor(COUNTRY_APPROVER_ID),
      );

      expect(response.status).toBe(200);
    },
  );

  it.each(SOLANA_RAIL_ROUTES.map((r) => [r.label, r] as const))(
    'a market-scoped approver is refused the rail-level action with 403 (HQ only): %s',
    async (_label, route) => {
      solanaActionsStub.rail.mockClear();
      solanaActionsStub.resume.mockClear();
      const response = await route.send(
        request(app.getHttpServer()),
        tokenFor(COUNTRY_APPROVER_ID),
      );

      expect(response.status).toBe(403);
      expect(solanaActionsStub.rail).not.toHaveBeenCalled();
      expect(solanaActionsStub.resume).not.toHaveBeenCalled();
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
