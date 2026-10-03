import 'reflect-metadata';

import {
  ConflictException,
  HttpException,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import request from 'supertest';

import {
  ADMIN_MCP_READ_KEY,
  ADMIN_MCP_WRITE_KEY,
} from 'src/admin/admin-mcp-write';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from 'src/admin/permissions.decorator';
import { ROLES_KEY } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import {
  ADMIN_MCP_SESSION_FLAG,
  ADMIN_MCP_SESSION_GENERATION_FLAG,
  ADMIN_MCP_WRITES_FLAG,
} from 'src/admin/session/admin-mcp-session';
import {
  ADMIN_ACCESS_TOKEN_TYPE,
  ADMIN_MCP_SESSION_CHANNEL,
  ADMIN_WEB_SESSION_CHANNEL,
} from 'src/admin/session/admin-session.service';
import { USER_ADMIN_COLLECTION } from 'src/admin/user-admin/schemas/user-admin.schema';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { SolanaAdminActionsService } from './solana-admin-actions.service';
import { SolanaAdminController } from './solana-admin.controller';
import { SOLANA_ADMIN_RAIL_CONTEXT } from './solana-admin-rail-context';
import { SolanaAllowlistService } from './solana-allowlist.service';

/**
 * #3123 — the two allowlist routes, and #2991 the row and rail actions, over
 * real HTTP, with the real admin guards, the production ValidationPipe
 * options and the global exception filter, so what is asserted is what an
 * admin console receives (contract v0 §7.3).
 */
const ADMIN_SECRET = 'test-only-admin-secret-not-a-real-credential';
const SUPERADMIN_ID = new Types.ObjectId().toHexString();
const COUNTRY_SUPERADMIN_ID = new Types.ObjectId().toHexString();
const APPROVER_ID = new Types.ObjectId().toHexString();
const COUNTRY_APPROVER_ID = new Types.ObjectId().toHexString();
const VIEWER_ID = new Types.ObjectId().toHexString();
const MEMBER = '64f0000000000000004a9011';
const WITHDRAWAL = 'cddbbad6db231771bc0060be';
const PAYOUT_ID = 'ab'.repeat(32);
const REASON = 'Colosseum judge slot 1, devnet pilot';
const MCP_GENERATION = 'gen-test-1';
const COUNTRY_ADMINS = new Set([COUNTRY_SUPERADMIN_ID, COUNTRY_APPROVER_ID]);

const ADMIN_ROWS = new Map(
  (
    [
      [SUPERADMIN_ID, 'superadmin'],
      [COUNTRY_SUPERADMIN_ID, 'superadmin'],
      [APPROVER_ID, 'approver'],
      [COUNTRY_APPROVER_ID, 'approver'],
      [VIEWER_ID, 'viewer'],
    ] as const
  ).map(([id, role]) => [
    id,
    {
      _id: new Types.ObjectId(id),
      email: `${id.slice(-4)}@example.test`,
      username: `${role === 'superadmin' ? 'root' : role}-${id.slice(-4)}`,
      role,
      session_version: 0,
    },
  ]),
);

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

describe('SolanaAdminController (contract v0 §7.3)', () => {
  let app: INestApplication;
  let jwt: JwtService;
  let previousSecret: string | undefined;

  const allowlist = {
    addEntry: jest.fn(),
    removeEntry: jest.fn(),
  };
  const railContext = jest.fn(() => ({
    cluster: 'devnet' as const,
    railAddresses: ['4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'],
  }));
  const actions = {
    rail: jest.fn(),
    view: jest.fn(),
    reverify: jest.fn(),
    retry: jest.fn(),
    resume: jest.fn(),
  };
  const adminScope = {
    resolveFromRequest: jest.fn((req: { user?: { sub?: string } }) =>
      Promise.resolve(
        COUNTRY_ADMINS.has(req.user?.sub ?? '')
          ? {
              scope: { kind: 'country', countryCode: 'TH' },
              countrySet: ['TH'],
            }
          : HQ_ACCESS,
      ),
    ),
  };

  beforeAll(async () => {
    previousSecret = process.env.JWT_ADMIN_SECRET;
    process.env.JWT_ADMIN_SECRET = ADMIN_SECRET;

    const moduleRef = await Test.createTestingModule({
      imports: [JwtModule.register({ secret: ADMIN_SECRET })],
      controllers: [SolanaAdminController],
      providers: [
        AuthAdminGuard,
        RolesGuard,
        { provide: SolanaAllowlistService, useValue: allowlist },
        { provide: SolanaAdminActionsService, useValue: actions },
        { provide: AdminScopeService, useValue: adminScope },
        { provide: SOLANA_ADMIN_RAIL_CONTEXT, useValue: railContext },
        { provide: getConnectionToken(), useValue: connectionStub },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
    jwt = moduleRef.get(JwtService);
  });

  afterAll(async () => {
    await app?.close();
    if (previousSecret === undefined) delete process.env.JWT_ADMIN_SECRET;
    else process.env.JWT_ADMIN_SECRET = previousSecret;
  });

  beforeEach(() => {
    jest.clearAllMocks();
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

  const post = (body: unknown, token = tokenFor(SUPERADMIN_ID)) =>
    request(app.getHttpServer())
      .post('/withdraw/solana/admin/allowlist')
      .set('authorization', `Bearer ${token}`)
      .send(body as object);

  const del = (
    userId: string,
    body: unknown,
    token = tokenFor(SUPERADMIN_ID),
  ) =>
    request(app.getHttpServer())
      .delete(`/withdraw/solana/admin/allowlist/${userId}`)
      .set('authorization', `Bearer ${token}`)
      .send(body as object);

  describe('route metadata', () => {
    const reflector = new Reflector();
    const resolved = (key: string, handler: string) =>
      reflector.getAllAndOverride(key, [
        (
          SolanaAdminController.prototype as unknown as Record<
            string,
            (...args: unknown[]) => unknown
          >
        )[handler],
        SolanaAdminController,
      ]);

    it.each(['addAllowlistEntry', 'removeAllowlistEntry'])(
      '%s resolves to superadmin, with no catalog permission a custom role could use to pass, and no MCP opt-in',
      (handler) => {
        expect(resolved(ROLES_KEY, handler)).toEqual(['superadmin']);
        expect(resolved(PERMISSIONS_KEY, handler)).toBeUndefined();
        expect(resolved(ADMIN_MCP_WRITE_KEY, handler)).toBeUndefined();
        expect(resolved(ADMIN_MCP_READ_KEY, handler)).toBeUndefined();
      },
    );
  });

  describe('POST /withdraw/solana/admin/allowlist', () => {
    it('201 with the stored entry; the cluster comes from the rail and the actor from the session', async () => {
      const stored = {
        user_id: MEMBER,
        wallet: null,
        added_by: SUPERADMIN_ID,
        added_at: '2026-10-02T06:20:00.000Z',
        reason: REASON,
      };
      allowlist.addEntry.mockResolvedValueOnce(stored);

      const response = await post({ user_id: MEMBER, reason: REASON });

      expect(response.status).toBe(201);
      expect(response.body).toEqual(stored);
      expect(allowlist.addEntry).toHaveBeenCalledWith({
        cluster: 'devnet',
        railAddresses: ['4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'],
        userId: MEMBER,
        wallet: undefined,
        reason: REASON,
        actor: {
          id: SUPERADMIN_ID,
          label: `root-${SUPERADMIN_ID.slice(-4)}`,
          role: 'superadmin',
        },
      });
    });

    it('passes a present wallet through untouched, case and all', async () => {
      allowlist.addEntry.mockResolvedValueOnce({});
      const wallet = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';

      await post({ user_id: MEMBER, wallet, reason: REASON });

      expect(allowlist.addEntry).toHaveBeenCalledWith(
        expect.objectContaining({ wallet }),
      );
    });

    it('refuses an unknown body field with the code-less ValidationPipe 400', async () => {
      const response = await post({
        user_id: MEMBER,
        reason: REASON,
        cluster: 'mainnet',
      });

      expect(response.status).toBe(400);
      expect(response.body.code).toBeUndefined();
      expect(allowlist.addEntry).not.toHaveBeenCalled();
    });

    it('keeps the service’s §7.3 code through the global filter', async () => {
      allowlist.addEntry.mockRejectedValueOnce(
        new ConflictException({
          statusCode: 409,
          code: 'SOLANA_ALLOWLIST_ENTRY_EXISTS',
          message: 'The member is already on the USDC allowlist.',
        }),
      );

      const response = await post({ user_id: MEMBER, reason: REASON });

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({
        statusCode: 409,
        code: 'SOLANA_ALLOWLIST_ENTRY_EXISTS',
      });
    });

    it('refuses a superadmin without HQ access with 403, before the service', async () => {
      const response = await post(
        { user_id: MEMBER, reason: REASON },
        tokenFor(COUNTRY_SUPERADMIN_ID),
      );

      expect(response.status).toBe(403);
      expect(allowlist.addEntry).not.toHaveBeenCalled();
    });

    it('refuses a request with no admin session with 401', async () => {
      const response = await request(app.getHttpServer())
        .post('/withdraw/solana/admin/allowlist')
        .send({ user_id: MEMBER, reason: REASON });

      expect(response.status).toBe(401);
      expect(allowlist.addEntry).not.toHaveBeenCalled();
    });
  });

  describe('DELETE /withdraw/solana/admin/allowlist/:user_id', () => {
    it('204 with an empty body, passing the path id and the reason', async () => {
      allowlist.removeEntry.mockResolvedValueOnce(undefined);

      const response = await del(MEMBER, { reason: REASON });

      expect(response.status).toBe(204);
      expect(response.text).toBe('');
      expect(allowlist.removeEntry).toHaveBeenCalledWith({
        cluster: 'devnet',
        userId: MEMBER,
        reason: REASON,
        actor: expect.objectContaining({ id: SUPERADMIN_ID }),
      });
    });

    it('keeps 409 SOLANA_ACTIVE_CLAIM through the global filter', async () => {
      allowlist.removeEntry.mockRejectedValueOnce(
        new ConflictException({
          statusCode: 409,
          code: 'SOLANA_ACTIVE_CLAIM',
          message: 'The member has a USDC withdrawal in progress.',
          active_withdrawal_id: 'cddbbad6db231771bc0060be',
        }),
      );

      const response = await del(MEMBER, { reason: REASON });

      expect(response.status).toBe(409);
      expect(response.body.code).toBe('SOLANA_ACTIVE_CLAIM');
    });

    it('refuses an unknown body field with 400', async () => {
      const response = await del(MEMBER, { reason: REASON, force: true });

      expect(response.status).toBe(400);
      expect(allowlist.removeEntry).not.toHaveBeenCalled();
    });

    it('refuses a superadmin without HQ access with 403', async () => {
      const response = await del(
        MEMBER,
        { reason: REASON },
        tokenFor(COUNTRY_SUPERADMIN_ID),
      );

      expect(response.status).toBe(403);
      expect(allowlist.removeEntry).not.toHaveBeenCalled();
    });
  });

  describe('#2991 row and rail actions: route metadata', () => {
    const reflector = new Reflector();
    const resolved = (key: string, handler: string) =>
      reflector.getAllAndOverride(key, [
        (
          SolanaAdminController.prototype as unknown as Record<
            string,
            (...args: unknown[]) => unknown
          >
        )[handler],
        SolanaAdminController,
      ]);

    it.each([
      'getRail',
      'getWithdrawal',
      'reverifyWithdrawal',
      'retryWithdrawal',
      'resumeRail',
    ])('%s is approver + withdraw:approve, with no MCP opt-in', (handler) => {
      expect(resolved(ROLES_KEY, handler)).toEqual(['approver']);
      expect(resolved(PERMISSIONS_KEY, handler)).toEqual(['withdraw:approve']);
      expect(resolved(ADMIN_MCP_WRITE_KEY, handler)).toBeUndefined();
      expect(resolved(ADMIN_MCP_READ_KEY, handler)).toBeUndefined();
    });
  });

  describe('#2991 GET /withdraw/solana/admin/rail', () => {
    const get = (token: string) =>
      request(app.getHttpServer())
        .get('/withdraw/solana/admin/rail')
        .set('authorization', `Bearer ${token}`);

    it('200 with the rail body for an HQ approver', async () => {
      actions.rail.mockResolvedValueOnce({ latch: { halted: false } });
      const response = await get(tokenFor(APPROVER_ID));
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ latch: { halted: false } });
    });

    it('403 for an approver without HQ access (rail-level action), before the service', async () => {
      const response = await get(tokenFor(COUNTRY_APPROVER_ID));
      expect(response.status).toBe(403);
      expect(actions.rail).not.toHaveBeenCalled();
    });

    it('403 for a viewer', async () => {
      const response = await get(tokenFor(VIEWER_ID));
      expect(response.status).toBe(403);
      expect(actions.rail).not.toHaveBeenCalled();
    });
  });

  describe('#2991 GET /withdraw/solana/admin/withdrawals/:id', () => {
    it('200 with the row view; the path id and the admin’s market scope reach the service', async () => {
      actions.view.mockResolvedValueOnce({ withdrawal_id: WITHDRAWAL });
      const response = await request(app.getHttpServer())
        .get(`/withdraw/solana/admin/withdrawals/${WITHDRAWAL}`)
        .set('authorization', `Bearer ${tokenFor(COUNTRY_APPROVER_ID)}`);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ withdrawal_id: WITHDRAWAL });
      expect(actions.view).toHaveBeenCalledWith({
        id: WITHDRAWAL,
        countrySet: ['TH'],
      });
    });

    it('keeps 404 SOLANA_WITHDRAWAL_NOT_FOUND through the global filter', async () => {
      actions.view.mockRejectedValueOnce(
        new HttpException(
          {
            statusCode: 404,
            code: 'SOLANA_WITHDRAWAL_NOT_FOUND',
            message: 'Not found.',
          },
          404,
        ),
      );
      const response = await request(app.getHttpServer())
        .get(`/withdraw/solana/admin/withdrawals/${WITHDRAWAL}`)
        .set('authorization', `Bearer ${tokenFor(APPROVER_ID)}`);
      expect(response.status).toBe(404);
      expect(response.body.code).toBe('SOLANA_WITHDRAWAL_NOT_FOUND');
    });
  });

  describe('#2991 POST /withdraw/solana/admin/withdrawals/:id/reverify', () => {
    const post = (body: unknown, token = tokenFor(APPROVER_ID)) =>
      request(app.getHttpServer())
        .post(`/withdraw/solana/admin/withdrawals/${WITHDRAWAL}/reverify`)
        .set('authorization', `Bearer ${token}`)
        .send(body as object);

    it('200 with the row view; actor, reason and scope reach the service', async () => {
      actions.reverify.mockResolvedValueOnce({ claim_state: 'finalized' });
      const response = await post({ reason: REASON });
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ claim_state: 'finalized' });
      expect(actions.reverify).toHaveBeenCalledWith({
        id: WITHDRAWAL,
        reason: REASON,
        actor: expect.objectContaining({ id: APPROVER_ID }),
        countrySet: 'all',
      });
    });

    it('refuses an unknown body field with the code-less 400', async () => {
      const response = await post({ reason: REASON, force: true });
      expect(response.status).toBe(400);
      expect(response.body.code).toBeUndefined();
      expect(actions.reverify).not.toHaveBeenCalled();
    });

    it('keeps 409 SOLANA_ADMIN_STATE_CONFLICT and its claim_state through the global filter', async () => {
      actions.reverify.mockRejectedValueOnce(
        new HttpException(
          {
            statusCode: 409,
            code: 'SOLANA_ADMIN_STATE_CONFLICT',
            message: 'A lease is live.',
            claim_state: 'sending',
          },
          409,
        ),
      );
      const response = await post({ reason: REASON });
      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({
        code: 'SOLANA_ADMIN_STATE_CONFLICT',
        claim_state: 'sending',
      });
    });

    it('keeps 503 SOLANA_OUTCOME_UNKNOWN and its withdrawal_id through the global filter', async () => {
      actions.reverify.mockRejectedValueOnce(
        new HttpException(
          {
            statusCode: 503,
            code: 'SOLANA_OUTCOME_UNKNOWN',
            message: 'The chain could not be read.',
            withdrawal_id: WITHDRAWAL,
          },
          503,
        ),
      );
      const response = await post({ reason: REASON });
      expect(response.status).toBe(503);
      expect(response.body).toMatchObject({
        code: 'SOLANA_OUTCOME_UNKNOWN',
        withdrawal_id: WITHDRAWAL,
      });
    });

    it('403 for a viewer', async () => {
      const response = await post({ reason: REASON }, tokenFor(VIEWER_ID));
      expect(response.status).toBe(403);
      expect(actions.reverify).not.toHaveBeenCalled();
    });
  });

  describe('#2991 POST /withdraw/solana/admin/withdrawals/:id/retry', () => {
    const post = (body: unknown, token = tokenFor(APPROVER_ID)) =>
      request(app.getHttpServer())
        .post(`/withdraw/solana/admin/withdrawals/${WITHDRAWAL}/retry`)
        .set('authorization', `Bearer ${token}`)
        .send(body as object);

    it('200 with the row view; the acknowledged payout id passes through untouched', async () => {
      actions.retry.mockResolvedValueOnce({ claim_state: 'reserved' });
      const response = await post({
        acknowledged_payout_id: PAYOUT_ID,
        reason: REASON,
      });
      expect(response.status).toBe(200);
      expect(actions.retry).toHaveBeenCalledWith({
        id: WITHDRAWAL,
        acknowledgedPayoutId: PAYOUT_ID,
        reason: REASON,
        actor: expect.objectContaining({ id: APPROVER_ID }),
        countrySet: 'all',
      });
    });

    it('keeps 503 SOLANA_RAIL_UNAVAILABLE and its unavailable_reason through the global filter', async () => {
      actions.retry.mockRejectedValueOnce(
        new HttpException(
          {
            statusCode: 503,
            code: 'SOLANA_RAIL_UNAVAILABLE',
            message: 'Paused.',
            unavailable_reason: 'paused',
          },
          503,
        ),
      );
      const response = await post({
        acknowledged_payout_id: PAYOUT_ID,
        reason: REASON,
      });
      expect(response.status).toBe(503);
      expect(response.body).toMatchObject({
        code: 'SOLANA_RAIL_UNAVAILABLE',
        unavailable_reason: 'paused',
      });
    });

    it('refuses an unknown body field with the code-less 400', async () => {
      const response = await post({
        acknowledged_payout_id: PAYOUT_ID,
        reason: REASON,
        attempt_limit: 99,
      });
      expect(response.status).toBe(400);
      expect(actions.retry).not.toHaveBeenCalled();
    });
  });

  describe('#2991 POST /withdraw/solana/admin/rail/resume', () => {
    const post = (body: unknown, token = tokenFor(APPROVER_ID)) =>
      request(app.getHttpServer())
        .post('/withdraw/solana/admin/rail/resume')
        .set('authorization', `Bearer ${token}`)
        .send(body as object);

    it('200 with the rail body for an HQ approver', async () => {
      actions.resume.mockResolvedValueOnce({ latch: { halted: false } });
      const response = await post({ acknowledged_version: 3, reason: REASON });
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ latch: { halted: false } });
      expect(actions.resume).toHaveBeenCalledWith({
        acknowledgedVersion: 3,
        reason: REASON,
        actor: expect.objectContaining({ id: APPROVER_ID }),
      });
    });

    it('403 for an approver without HQ access (rail-level action), before the service', async () => {
      const response = await post(
        { acknowledged_version: 3, reason: REASON },
        tokenFor(COUNTRY_APPROVER_ID),
      );
      expect(response.status).toBe(403);
      expect(actions.resume).not.toHaveBeenCalled();
    });

    it.each([
      ['a string', '3'],
      ['a fraction', 3.5],
      ['negative', -1],
      ['missing', undefined],
    ])(
      'refuses an acknowledged_version that is %s with the code-less 400',
      async (_label, version) => {
        const response = await post({
          acknowledged_version: version,
          reason: REASON,
        });
        expect(response.status).toBe(400);
        expect(response.body.code).toBeUndefined();
        expect(actions.resume).not.toHaveBeenCalled();
      },
    );

    it('keeps 409 SOLANA_LATCH_NOT_SET through the global filter', async () => {
      actions.resume.mockRejectedValueOnce(
        new HttpException(
          {
            statusCode: 409,
            code: 'SOLANA_LATCH_NOT_SET',
            message: 'The latch is clear.',
          },
          409,
        ),
      );
      const response = await post({ acknowledged_version: 3, reason: REASON });
      expect(response.status).toBe(409);
      expect(response.body.code).toBe('SOLANA_LATCH_NOT_SET');
    });
  });

  describe('admin MCP sessions', () => {
    const saved: Record<string, string | undefined> = {};
    const flags = {
      [ADMIN_MCP_SESSION_FLAG]: 'true',
      [ADMIN_MCP_SESSION_GENERATION_FLAG]: MCP_GENERATION,
      [ADMIN_MCP_WRITES_FLAG]: 'true',
    };

    beforeAll(() => {
      for (const [key, value] of Object.entries(flags)) {
        saved[key] = process.env[key];
        process.env[key] = value;
      }
    });

    afterAll(() => {
      for (const key of Object.keys(flags)) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    });

    const mcpToken = () =>
      tokenFor(SUPERADMIN_ID, {
        session_channel: ADMIN_MCP_SESSION_CHANNEL,
        session_generation: MCP_GENERATION,
      });

    it('refuses both routes to a superadmin MCP session, even with MCP writes on', async () => {
      const added = await post({ user_id: MEMBER, reason: REASON }, mcpToken());
      const removed = await del(MEMBER, { reason: REASON }, mcpToken());

      for (const response of [added, removed]) {
        expect(response.status).toBe(403);
        // The guard's own refusal (its code is not on the filter allowlist).
        expect(response.body.message).toBe(
          'This admin MCP write is not allowlisted.',
        );
      }
      expect(allowlist.addEntry).not.toHaveBeenCalled();
      expect(allowlist.removeEntry).not.toHaveBeenCalled();
    });

    it('#2991 refuses every row and rail action and read to a superadmin MCP session', async () => {
      const server = () => request(app.getHttpServer());
      const auth = `Bearer ${mcpToken()}`;
      const responses = [
        await server()
          .get('/withdraw/solana/admin/rail')
          .set('authorization', auth),
        await server()
          .get(`/withdraw/solana/admin/withdrawals/${WITHDRAWAL}`)
          .set('authorization', auth),
        await server()
          .post(`/withdraw/solana/admin/withdrawals/${WITHDRAWAL}/reverify`)
          .set('authorization', auth)
          .send({ reason: REASON }),
        await server()
          .post(`/withdraw/solana/admin/withdrawals/${WITHDRAWAL}/retry`)
          .set('authorization', auth)
          .send({ acknowledged_payout_id: PAYOUT_ID, reason: REASON }),
        await server()
          .post('/withdraw/solana/admin/rail/resume')
          .set('authorization', auth)
          .send({ acknowledged_version: 1, reason: REASON }),
      ];
      for (const response of responses) {
        expect(response.status).toBe(403);
      }
      for (const method of Object.values(actions)) {
        expect(method).not.toHaveBeenCalled();
      }
    });
  });
});
