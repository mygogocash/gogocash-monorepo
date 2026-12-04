import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Request, Response } from 'express';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { UserAdminService } from './user-admin/user-admin-service';
import { AdminInviteService } from './admin-invite.service';
import { ClosedBetaInviteService } from './closed-beta-invite.service';
import { AdminSessionService } from './session/admin-session.service';
import { AdminScopeService } from './scope/admin-scope.service';
import { AdminMyCashbackClaimService } from './mycashback-claim/admin-mycashback-claim.service';
import { AdminActivityService } from './activity/admin-activity.service';
import { OFFER_PROGRAMME_AUDIT_FIELDS } from './activity/offer-programme-activity';
import { HQ_ACCESS } from './scope/admin-geo-scope';
import {
  ADMIN_READ_OPERATION_KEY,
  AuthAdminGuard,
} from './jwt-auth-admin.guard';
import { RolesGuard } from './roles.guard';
import { ListMyCashbackUsersDto } from './dto/update-admin.dto';
import { ROLES_KEY } from './roles.decorator';
import { PERMISSIONS_KEY } from './permissions.decorator';
import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { AdminLoginLockedException } from './user-admin/admin-login-lockout';
import { markMoneyApprover } from './money-approval';

/**
 * AdminController is a thin delegation layer over three injected services. The
 * behaviour worth pinning is NOT "does it call a method" for its own sake, but
 * the argument transformation it performs before delegating — money-field
 * coercion (commission_store/max_cap), string->bool flags, multipart file
 * unwrapping, query-param Number() defaults, and deriving the acting admin id
 * from the authenticated request. Those are the places a regression silently
 * corrupts data or attributes an action to the wrong admin.
 *
 * We instantiate the REAL controller against fully-mocked services (no Nest DI,
 * no guards, no DB/network), so the suite runs in milliseconds with zero open
 * handles.
 */
describe('AdminController', () => {
  let controller: AdminController;
  let adminService: jest.Mocked<Pick<AdminService, never>> &
    Record<string, jest.Mock>;
  let userAdminService: Record<string, jest.Mock>;
  let adminInviteService: Record<string, jest.Mock>;
  let closedBetaInviteService: Record<string, jest.Mock>;
  let adminSessions: Record<string, jest.Mock>;
  let adminScope: Record<string, jest.Mock>;
  let adminMyCashbackClaim: Record<string, jest.Mock>;
  let adminActivity: { appendRead: jest.Mock };

  const RETURN = Symbol('service-return');
  // A non-HQ access, so a test that asserts it was forwarded fails if the
  // controller hard-codes HQ_ACCESS instead of resolving the caller's scope.
  const TH_ACCESS = {
    scope: { kind: 'country', countryCodes: ['TH'] },
    countrySet: ['TH'],
  };
  const adminRequest = (user?: Record<string, unknown>) =>
    ({
      user: {
        sub: 'admin-root',
        email: 'root@gogocash.co',
        ...user,
      },
    }) as unknown as Request;

  beforeEach(() => {
    // Every service method returns the same sentinel so we can assert the
    // controller passes the result straight through without reshaping it.
    const stub = () => jest.fn().mockReturnValue(RETURN);

    adminService = {
      getCreatedConversions: stub(),
      getTopBrands: stub(),
      saveTopBrands: stub(),
      getLandingRails: stub(),
      saveLandingRails: stub(),
      create: stub(),
      getWithdrawAll: stub(),
      getConversionAll: stub(),
      getConversionInWithdraw: stub(),
      getFeeRate: stub(),
      updateFeeRate: stub(),
      getFeeRateHistory: stub(),
      getOfferTermsHistory: stub(),
      updateRequestWithdraw: stub(),
      update: stub(),
      remove: stub(),
      findAll: stub(),
      updateOffer: stub(),
      approveOffer: stub(),
      getOfferMemberRateCheck: stub(),
      rejectOffer: stub(),
      createCategory: stub(),
      updateCategory: stub(),
      updateUser: stub(),
      getMyCashBackUser: stub(),
      listMyCashbackUsers: stub(),
      updateBannerHome: stub(),
      getBannerHome: stub(),
      updateAllBrandBanner: stub(),
      getAllBrandBanner: stub(),
      updateSpecificPageBanner: stub(),
      getSpecificPageBanner: stub(),
      updateConversionDataByConversionId: stub(),
      getDeepLinkList: stub(),
    };

    userAdminService = {
      login: stub(),
      register: stub(),
      findById: stub(),
      updateOwnProfile: stub(),
      changeOwnPassword: stub(),
    };

    adminInviteService = {
      invite: stub(),
      acceptInvite: stub(),
      forgotPassword: stub(),
      resetPassword: stub(),
    };

    closedBetaInviteService = {
      sendInvites: stub(),
    };

    adminSessions = {
      startSession: jest
        .fn()
        .mockResolvedValue({ accessToken: 'a', refreshToken: 'r' }),
    };

    adminScope = {
      presentUser: jest.fn(async (user: unknown) => user),
      listRegions: jest.fn().mockResolvedValue([]),
      resolveFromRequest: jest.fn().mockResolvedValue({
        scope: { kind: 'hq' },
        countrySet: 'all',
      }),
    };

    adminMyCashbackClaim = {
      requestClaim: stub(),
      verifyClaim: stub(),
    };

    adminActivity = {
      appendRead: jest.fn().mockResolvedValue(undefined),
    };

    controller = new AdminController(
      adminService as unknown as AdminService,
      userAdminService as unknown as UserAdminService,
      adminInviteService as unknown as AdminInviteService,
      closedBetaInviteService as unknown as ClosedBetaInviteService,
      adminSessions as unknown as AdminSessionService,
      adminScope as unknown as AdminScopeService,
      adminMyCashbackClaim as unknown as AdminMyCashbackClaimService,
      adminActivity as unknown as AdminActivityService,
    );
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  // ─── Auth / invite delegation ───────────────────────────────────────────

  describe('login', () => {
    const responseSpy = () =>
      ({ cookie: jest.fn() }) as unknown as Response & {
        cookie: jest.Mock;
      };

    it('login > given credentials > then it delegates to UserAdminService.login and returns its result', async () => {
      const dto = { email: 'admin@gogocash.co', password: 'secret' };
      const result = await controller.login(dto as never, responseSpy(), {
        headers: {},
      } as Request);

      expect(userAdminService.login).toHaveBeenCalledWith(
        dto,
        expect.any(String),
      );
      // The RESPONSE BODY is unchanged. The current Next.js admin stores this
      // token through NextAuth for 7-30 days and knows nothing about
      // /admin/session/refresh, so reshaping or shortening it here would sign
      // every operator out mid-session.
      expect(result).toBe(RETURN);
    });

    it('login > given a user payload > then it attaches permissions for the role', async () => {
      userAdminService.login.mockResolvedValue({
        email: 'lead@gogocash.co',
        role: 'approver',
        token: 't',
      });

      const result = await controller.login(
        { email: 'lead@gogocash.co', password: 'secret' } as never,
        responseSpy(),
      );

      expect(result).toEqual(
        expect.objectContaining({
          role: 'approver',
          permissions: expect.arrayContaining(['brands:manage', 'legal:view']),
        }),
      );
    });

    it('login > then it also sets the httpOnly refresh cookie the SPA will use', async () => {
      const response = responseSpy();
      await controller.login(
        { email: 'admin@gogocash.co', password: 'secret' } as never,
        response,
      );

      expect(adminSessions.startSession).toHaveBeenCalledWith(
        RETURN,
        expect.objectContaining({ channel: 'web' }),
      );
      const [name, value, options] = response.cookie.mock.calls[0] as [
        string,
        string,
        Record<string, unknown>,
      ];
      expect(name).toBe('admin_refresh_token');
      expect(value).toBe('r');
      expect(options.httpOnly).toBe(true);
      expect(options.sameSite).toBe('strict');
      expect(options.path).toBe('/admin/session');
    });

    // FE-1: one client flooding bad logins must not spend another client's
    // budget, so the bucket is (client, normalized email) with a per-client
    // ceiling across emails.
    it('login > is limited per client and email, with a per-client ceiling', () => {
      expect(
        Reflect.getMetadata(RATE_LIMIT_KEY, AdminController.prototype.login),
      ).toEqual({
        windowMs: 60_000,
        max: 5,
        bodySubject: { field: 'email', maxPerClient: 20 },
      });
    });

    it('login > passes the rate-limit client identity so the backoff is per client', async () => {
      const original = process.env.ADMIN_FORWARDER_SECRET;
      process.env.ADMIN_FORWARDER_SECRET = 'forwarder-secret';
      try {
        const dto = { email: 'admin@gogocash.co', password: 'secret' };
        await controller.login(dto as never, responseSpy(), {
          headers: {
            'x-admin-forwarder': 'forwarder-secret',
            'x-admin-client-ip': '203.0.113.7',
          },
        } as unknown as Request);

        expect(userAdminService.login).toHaveBeenCalledWith(
          dto,
          'fwd:203.0.113.7',
        );
      } finally {
        if (original === undefined) delete process.env.ADMIN_FORWARDER_SECRET;
        else process.env.ADMIN_FORWARDER_SECRET = original;
      }
    });

    it('login > given a backed-off account > then it sets Retry-After and rethrows the 429', async () => {
      const locked = new AdminLoginLockedException(120);
      userAdminService.login.mockRejectedValue(locked);
      const response = {
        cookie: jest.fn(),
        setHeader: jest.fn(),
      } as unknown as Response & { setHeader: jest.Mock };

      await expect(
        controller.login(
          { email: 'admin@gogocash.co', password: 'secret' } as never,
          response,
        ),
      ).rejects.toBe(locked);
      expect(response.setHeader).toHaveBeenCalledWith('Retry-After', 120);
      expect(adminSessions.startSession).not.toHaveBeenCalled();
    });

    it('login > then the refresh token never appears in the response body', async () => {
      // A real object here, not the Symbol sentinel: the point of this test is
      // to inspect the SERIALISED body, and JSON.stringify(Symbol) is undefined,
      // which would make the assertion vacuously pass.
      const body = { _id: 'admin-1', email: 'a@b.co', token: 'long-lived' };
      userAdminService.login.mockReturnValue(body);
      const response = responseSpy();

      const result = await controller.login(
        { email: 'admin@gogocash.co', password: 'secret' } as never,
        response,
      );

      // The whole point of the cookie is that page scripts cannot read the
      // refresh token. Echoing it in the body would hand it straight back and
      // undo the design.
      expect(JSON.stringify(result)).not.toContain('refresh');
      expect(result).not.toHaveProperty('refreshToken');
      expect(result).toBe(body);
    });
  });

  describe('invite', () => {
    // The invite route is the privilege-escalation seam: the controller must
    // forward exactly the email + role the (already superadmin-gated) caller
    // supplied, not a reshaped or defaulted value.
    it('invite > given an email and role > then it forwards both to AdminInviteService.invite', async () => {
      await controller.invite(
        { email: 'new@gogocash.co', role: 'support' } as never,
        adminRequest(),
      );

      expect(adminInviteService.invite).toHaveBeenCalledWith(
        'new@gogocash.co',
        'support',
        { id: 'admin-root', label: 'root@gogocash.co' },
        undefined,
        { scope: { kind: 'hq' }, countrySet: 'all' },
      );
    });
  });

  describe('inviteClosedBeta', () => {
    it('inviteClosedBeta > given a closed-beta batch body > then it forwards the body to ClosedBetaInviteService', () => {
      const body = {
        url: 'https://play.google.com/apps/testing/co.gogocash.app',
        appVersion: '0.3.1',
        dryRun: true,
        recipients: [{ email: 't@example.com', locale: 'th' }],
      };

      const result = controller.inviteClosedBeta(body as never);

      expect(closedBetaInviteService.sendInvites).toHaveBeenCalledWith(body);
      expect(result).toBe(RETURN);
    });
  });

  describe('acceptInvite', () => {
    it('acceptInvite > given an accept-invite body > then it passes the whole body through', async () => {
      const body = {
        token: 't',
        email: 'a@gogocash.co',
        password: 'longenough',
      };
      await controller.acceptInvite(body as never);

      expect(adminInviteService.acceptInvite).toHaveBeenCalledWith(body);
    });
  });

  describe('forgotPassword', () => {
    it('forgotPassword > given an email > then it forwards only the email', async () => {
      await controller.forgotPassword({ email: 'a@gogocash.co' } as never);

      expect(adminInviteService.forgotPassword).toHaveBeenCalledWith(
        'a@gogocash.co',
      );
    });
  });

  describe('resetPassword', () => {
    it('resetPassword > given a reset body > then it passes the whole body through', async () => {
      const body = {
        token: 't',
        email: 'a@gogocash.co',
        password: 'longenough',
      };
      await controller.resetPassword(body as never);

      expect(adminInviteService.resetPassword).toHaveBeenCalledWith(body);
    });
  });

  describe('getProfile', () => {
    // The profile endpoint must resolve the admin from the *authenticated*
    // token subject, never from a client-supplied id.
    it('getProfile > given an authenticated request > then it looks up by the token subject (req.user.sub)', async () => {
      const req = { user: { sub: 'admin-123' } } as unknown as Request;
      await controller.getProfile(req);

      expect(userAdminService.findById).toHaveBeenCalledWith('admin-123');
      expect(adminScope.presentUser).toHaveBeenCalled();
    });

    it('getProfile > given a request with no user > then it refuses instead of looking up undefined', async () => {
      const req = {} as unknown as Request;

      await expect(controller.getProfile(req)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(userAdminService.findById).not.toHaveBeenCalled();
    });

    it('updateOwnProfile > given an authenticated request > then it writes the token subject, not a client id', async () => {
      const req = adminRequest({ sub: 'admin-123' });
      await controller.updateOwnProfile(req, { username: 'Kunanon' });

      expect(userAdminService.updateOwnProfile).toHaveBeenCalledWith(
        'admin-123',
        'Kunanon',
        expect.objectContaining({ id: 'admin-123' }),
      );
      expect(adminScope.presentUser).toHaveBeenCalled();
    });

    it('changeOwnPassword > given an authenticated request > then it uses the token subject', async () => {
      const req = adminRequest({ sub: 'admin-123' });
      await controller.changeOwnPassword(req, {
        currentPassword: 'old-secret',
        password: 'new-secret-1',
      });

      expect(userAdminService.changeOwnPassword).toHaveBeenCalledWith(
        'admin-123',
        'old-secret',
        'new-secret-1',
        expect.objectContaining({ id: 'admin-123' }),
      );
    });

    it('requestMyCashbackClaim > given an authenticated request > then it uses the token actor and geo access', async () => {
      const req = adminRequest({ sub: 'admin-123' });
      const body = {
        userId: '507f1f77bcf86cd799439011',
        channel: 'email' as const,
        target: 'owner@gogocash.co',
      };
      await controller.requestMyCashbackClaim(req, body);

      expect(adminMyCashbackClaim.requestClaim).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'admin-123' }),
        body,
        expect.objectContaining({ countrySet: 'all' }),
      );
    });

    it('verifyMyCashbackClaim > given an authenticated request > then it uses the token actor', async () => {
      const req = adminRequest({ sub: 'admin-123' });
      const body = {
        userId: '507f1f77bcf86cd799439011',
        channel: 'email' as const,
        target: 'owner@gogocash.co',
        code: '123456',
      };
      await controller.verifyMyCashbackClaim(req, body);

      expect(adminMyCashbackClaim.verifyClaim).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'admin-123' }),
        body,
        expect.objectContaining({ countrySet: 'all' }),
      );
    });
  });

  describe('getRoles', () => {
    it('getRoles > given an authenticated admin > then it returns built-in admin role metadata', async () => {
      const result = await controller.getRoles();

      expect(result.data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'super_admin',
            label: 'Super Admin',
            system: true,
            adminCount: 0,
          }),
          expect.objectContaining({
            id: 'viewer',
            label: 'Viewer',
            system: true,
            adminCount: 0,
          }),
        ]),
      );
      for (const role of result.data) {
        expect(typeof role.adminCount).toBe('number');
      }
    });

    it('getRoles > given built-in roles > then catalog/inventory/orders permissions are present', async () => {
      const result = await controller.getRoles();
      const viewer = result.data.find((role) => role.id === 'viewer');
      const superAdmin = result.data.find((role) => role.id === 'super_admin');

      expect(viewer?.permissions).toEqual(
        expect.arrayContaining([
          'catalog:view',
          'inventory:view',
          'orders:view',
          'payments:view',
          'activity:view',
        ]),
      );
      expect(superAdmin?.permissions).toEqual(
        expect.arrayContaining([
          'catalog:manage',
          'payments:refund',
          'partner:credentials',
          'legal:publish',
        ]),
      );
      // #3113 (founder decision 2026-10-03): approval moved to the Accountant.
      expect(superAdmin?.permissions).not.toContain('withdraw:approve');
    });

    it('getRoles > lists the built-in Accountant, the only built-in holding withdraw:approve', async () => {
      const result = await controller.getRoles();
      const accountant = result.data.find((role) => role.id === 'accountant');

      expect(accountant).toMatchObject({ label: 'Accountant', system: true });
      expect(accountant?.permissions).toEqual(
        expect.arrayContaining(['withdraw:approve', 'withdraw:view']),
      );
      expect(
        result.data
          .filter((role) => role.system)
          .filter((role) => role.permissions.includes('withdraw:approve'))
          .map((role) => role.id),
      ).toEqual(['accountant']);
    });

    it('getRoles > given built-in roles > then partner and legal view are present', async () => {
      const result = await controller.getRoles();
      const viewer = result.data.find((role) => role.id === 'viewer');
      const admin = result.data.find((role) => role.id === 'admin');

      expect(viewer?.permissions).toEqual(
        expect.arrayContaining(['partner:view']),
      );
      expect(admin?.permissions).toEqual(
        expect.arrayContaining(['legal:view', 'partner:view']),
      );
    });
  });

  describe('register', () => {
    it('register > given a register dto > then it delegates with the actor and the resolved geo scope', async () => {
      adminScope.resolveFromRequest.mockResolvedValueOnce(TH_ACCESS);
      const dto = { email: 'x@gogocash.co' };
      const req = adminRequest();
      await controller.register(dto as never, req);

      expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
      expect(userAdminService.register).toHaveBeenCalledWith(
        dto,
        { id: 'admin-root', label: 'root@gogocash.co' },
        TH_ACCESS,
      );
    });
  });

  // ─── Query-param coercion ───────────────────────────────────────────────

  describe('getCreatedConversions', () => {
    it('getCreatedConversions > given numeric limit/page > then they are coerced via Number()', async () => {
      await controller.getCreatedConversions(25 as never, 3 as never);

      expect(adminService.getCreatedConversions).toHaveBeenCalledWith(25, 3, {
        scope: { kind: 'hq' },
        countrySet: 'all',
      });
    });

    // Pagination params arrive as raw query strings; bad/empty input must fall
    // back to safe defaults (10 per page, page 1) rather than NaN.
    it('getCreatedConversions > given missing params > then it defaults to limit 10, page 1', async () => {
      await controller.getCreatedConversions();

      expect(adminService.getCreatedConversions).toHaveBeenCalledWith(10, 1, {
        scope: { kind: 'hq' },
        countrySet: 'all',
      });
    });

    it('getCreatedConversions > given a non-numeric limit string > then NaN falls back to the default', async () => {
      await controller.getCreatedConversions('abc' as never, '0' as never);

      // Number('abc') -> NaN -> || 10; Number('0') -> 0 -> || 1
      expect(adminService.getCreatedConversions).toHaveBeenCalledWith(10, 1, {
        scope: { kind: 'hq' },
        countrySet: 'all',
      });
    });
  });

  describe('getConversionAll', () => {
    // Guards the argument ORDER, which differs from the query-param order: the
    // service signature is (page, limit, search, key, status) but the query is
    // declared (page, limit, search, status, key). A re-ordering regression here
    // would silently filter by the wrong field.
    it('getConversionAll > given all query params > then page/limit are numeric and key/status are passed in service order', async () => {
      await controller.getConversionAll('2', '50', 'nike', 'approved', 'mykey');

      expect(adminService.getConversionAll).toHaveBeenCalledWith(
        2,
        50,
        'nike',
        'mykey',
        'approved',
        undefined,
        { scope: { kind: 'hq' }, countrySet: 'all' },
      );
    });

    // #1890 — `market` is the LAST service argument, after status. Its slot is
    // pinned here because the query-param order and the service order already
    // disagree once (search/status/key), so an appended argument is exactly the
    // kind of thing a later edit slides into the wrong position.
    it('getConversionAll > given a market param > then it is forwarded last, after status', async () => {
      await controller.getConversionAll(
        '1',
        '10',
        undefined,
        'approved',
        undefined,
        'VN',
      );

      expect(adminService.getConversionAll).toHaveBeenCalledWith(
        1,
        10,
        undefined,
        undefined,
        'approved',
        'VN',
        { scope: { kind: 'hq' }, countrySet: 'all' },
      );
    });

    // Regression (beta 2026-07-19): absent page/limit became Number(undefined)
    // === NaN, which DEFEATS the service's default parameters and reaches the
    // aggregation as { $skip: NaN } → Mongo 500. Absent params must resolve to
    // the same defaults the service declares (page 1, limit 10).
    it('getConversionAll > given no query params > then the service receives numeric defaults, never NaN', async () => {
      await controller.getConversionAll();

      expect(adminService.getConversionAll).toHaveBeenCalledWith(
        1,
        10,
        undefined,
        undefined,
        undefined,
        undefined,
        { scope: { kind: 'hq' }, countrySet: 'all' },
      );
    });
  });

  describe('withdrawAll', () => {
    // The query is declared (limit, page, search) but the service expects
    // (page, limit, search) — the controller swaps the first two. This pins
    // that order so a regression doesn't paginate by the wrong axis.
    it('withdrawAll > given (limit, page, search) > then getWithdrawAll receives (page, limit, search)', async () => {
      await controller.withdrawAll(
        20 as never,
        2 as never,
        'term',
        undefined,
        undefined,
        undefined,
        undefined,
        adminRequest(),
      );

      expect(adminService.getWithdrawAll).toHaveBeenCalledWith(
        2,
        20,
        'term',
        undefined,
        undefined,
        undefined,
        undefined,
        { scope: { kind: 'hq' }, countrySet: 'all' },
      );
    });

    // #5291: the queue is read in the scope resolved from that request, never
    // as head office.
    it('withdrawAll > given a country admin > then getWithdrawAll receives that scope', async () => {
      adminScope.resolveFromRequest.mockResolvedValueOnce(TH_ACCESS);
      const req = adminRequest();
      await controller.withdrawAll(
        20 as never,
        2 as never,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        req,
      );

      expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
      expect(adminService.getWithdrawAll).toHaveBeenCalledWith(
        2,
        20,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        TH_ACCESS,
      );
    });

    // The admin UI's Status/Method dropdowns send `status`/`method` query
    // params; without binding them here they are silently dropped and the
    // filter appears to do nothing (#25).
    it('withdrawAll > given status + method > then getWithdrawAll receives them', async () => {
      await controller.withdrawAll(
        20 as never,
        2 as never,
        'term',
        'approved' as never,
        'bank_transfer' as never,
        undefined,
        undefined,
        adminRequest(),
      );

      expect(adminService.getWithdrawAll).toHaveBeenCalledWith(
        2,
        20,
        'term',
        'approved',
        'bank_transfer',
        undefined,
        undefined,
        { scope: { kind: 'hq' }, countrySet: 'all' },
      );
    });

    // The withdraw screen's "already handled" table asks for everything except
    // pending. Unbound, the param is silently dropped and that table shows the
    // pending rows a second time, duplicating the queue above it.
    it('withdrawAll > given excludeStatus > then getWithdrawAll receives it after market', async () => {
      await controller.withdrawAll(
        20 as never,
        2 as never,
        'term',
        undefined,
        'bank_transfer' as never,
        'VN' as never,
        'pending' as never,
        adminRequest(),
      );

      expect(adminService.getWithdrawAll).toHaveBeenCalledWith(
        2,
        20,
        'term',
        undefined,
        'bank_transfer',
        'VN',
        'pending',
        { scope: { kind: 'hq' }, countrySet: 'all' },
      );
    });

    // #1890 — the market <select> must reach the service, in the last slot.
    it('withdrawAll > given a market param > then getWithdrawAll receives it after method', async () => {
      await controller.withdrawAll(
        20 as never,
        2 as never,
        'term',
        'approved' as never,
        'bank_transfer' as never,
        'VN' as never,
        undefined,
        adminRequest(),
      );

      expect(adminService.getWithdrawAll).toHaveBeenCalledWith(
        2,
        20,
        'term',
        'approved',
        'bank_transfer',
        'VN',
        undefined,
        { scope: { kind: 'hq' }, countrySet: 'all' },
      );
    });
  });

  describe('findAll', () => {
    it('findAll > given pagination/search > then it forwards page, limit, search and HQ access', async () => {
      await controller.findAll(10 as never, 1 as never, 'q');

      expect(adminService.findAll).toHaveBeenCalledWith(1, 10, 'q', HQ_ACCESS);
    });
  });

  describe('getConversionInWithdraw', () => {
    it('getConversionInWithdraw > given a { data } envelope > then it unwraps the id array', async () => {
      await controller.getConversionInWithdraw({ data: [1, 2, 3] });

      expect(adminService.getConversionInWithdraw).toHaveBeenCalledWith(
        [1, 2, 3],
        { scope: { kind: 'hq' }, countrySet: 'all' },
      );
    });
  });

  // ─── Fee rate (money config) ────────────────────────────────────────────

  describe('updateFeeRate', () => {
    // Fee-rate is money config; the controller must pass the dto + the path id
    // (in that order) so the right fee document is updated.
    it('updateFeeRate > given an id and dto > then it forwards (dto, id, access, acting admin)', async () => {
      const dto = { system: 5, store: 2 };
      await controller.updateFeeRate(
        'fee-1',
        dto as never,
        adminRequest({ username: 'ploy.k', role: 'superadmin' }),
      );

      expect(adminService.updateFeeRate).toHaveBeenCalledWith(
        dto,
        'fee-1',
        { scope: { kind: 'hq' }, countrySet: 'all' },
        { id: 'admin-root', label: 'ploy.k', role: 'superadmin' },
      );
    });

    it('updateFeeRate > given a session with no identity > then it refuses before the service runs (#3962)', async () => {
      await expect(
        controller.updateFeeRate(
          'fee-1',
          { system: 5 } as never,
          {
            user: {},
          } as unknown as Request,
        ),
      ).rejects.toThrow(UnauthorizedException);
      expect(adminService.updateFeeRate).not.toHaveBeenCalled();
    });

    it('updateFeeRate > requires superadmin rank plus fee:manage', () => {
      expect(
        Reflect.getMetadata(ROLES_KEY, AdminController.prototype.updateFeeRate),
      ).toEqual(['superadmin']);
      expect(
        Reflect.getMetadata(
          PERMISSIONS_KEY,
          AdminController.prototype.updateFeeRate,
        ),
      ).toEqual(['fee:manage']);
    });
  });

  describe('getFeeRateHistory', () => {
    it('getFeeRateHistory > given a page > then it forwards the query and returns the service result', () => {
      expect(controller.getFeeRateHistory({ page: 2, limit: 10 })).toBe(RETURN);
      expect(adminService.getFeeRateHistory).toHaveBeenCalledWith({
        page: 2,
        limit: 10,
      });
    });

    it('getFeeRateHistory > is gated like get-fee-rate (viewer and up)', () => {
      expect(
        Reflect.getMetadata(
          ROLES_KEY,
          AdminController.prototype.getFeeRateHistory,
        ),
      ).toEqual(
        Reflect.getMetadata(ROLES_KEY, AdminController.prototype.getFeeRate),
      );
      expect(
        Reflect.getMetadata(
          ROLES_KEY,
          AdminController.prototype.getFeeRateHistory,
        ),
      ).toEqual(['viewer']);
    });
  });

  describe('saveTopBrands', () => {
    it('saveTopBrands > given a brands body > then it forwards the full DTO', async () => {
      const body = {
        brands: [{ offerId: 'offer-1', cashback: '5%' }],
        brandsDesktop: [{ offerId: 'offer-1', cashback: '5%' }],
        brandsMobile: [{ offerId: 'offer-2', cashback: '5%' }],
      };
      await controller.saveTopBrands(body);

      expect(adminService.saveTopBrands).toHaveBeenCalledWith(
        body,
        undefined,
        {
          scope: { kind: 'hq' },
          countrySet: 'all',
        },
        undefined,
      );
    });
  });

  describe('landing rails', () => {
    it('getLandingRails > then it delegates to the service', async () => {
      adminService.getLandingRails.mockReturnValue(RETURN);
      await expect(controller.getLandingRails()).resolves.toBe(RETURN);
      expect(adminService.getLandingRails).toHaveBeenCalledWith(undefined, {
        scope: { kind: 'hq' },
        countrySet: 'all',
      });
    });

    it('saveLandingRails > given a rails body > then it forwards the full DTO', async () => {
      const body = {
        rails: [
          {
            railId: 'trending',
            title: 'Trending Brands',
            brandsDesktop: [{ offerId: 'offer-1', cashback: '5%' }],
          },
        ],
      };
      await controller.saveLandingRails(body);

      expect(adminService.saveLandingRails).toHaveBeenCalledWith(
        body,
        undefined,
        { scope: { kind: 'hq' }, countrySet: 'all' },
        undefined,
      );
    });
  });

  // ─── Admin record management ────────────────────────────────────────────

  describe('update', () => {
    it('update > given id and dto > then it forwards the verified actor and geo scope', async () => {
      adminScope.resolveFromRequest.mockResolvedValueOnce(TH_ACCESS);
      const dto = { role: 'viewer' };
      const req = adminRequest();
      await controller.update('admin-9', dto as never, req);

      expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
      expect(adminService.update).toHaveBeenCalledWith(
        'admin-9',
        dto,
        { id: 'admin-root', label: 'root@gogocash.co' },
        TH_ACCESS,
      );
    });
  });

  describe('remove', () => {
    it('remove > given an id > then it forwards the verified actor and geo scope', async () => {
      adminScope.resolveFromRequest.mockResolvedValueOnce(TH_ACCESS);
      const req = adminRequest();
      await controller.remove('admin-9', req);

      expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
      expect(adminService.remove).toHaveBeenCalledWith(
        'admin-9',
        { id: 'admin-root', label: 'root@gogocash.co' },
        TH_ACCESS,
      );
    });
  });

  describe('updateUser', () => {
    it('updateUser > given an id and dto > then it forwards the mobile, geo scope and actor', async () => {
      adminScope.resolveFromRequest.mockResolvedValueOnce(TH_ACCESS);
      const req = adminRequest();
      await controller.updateUser(
        'user-7',
        { mobile: '0812345678' } as never,
        req,
      );

      expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
      expect(adminService.updateUser).toHaveBeenCalledWith(
        'user-7',
        '0812345678',
        TH_ACCESS,
        expect.objectContaining({ id: 'admin-root' }),
      );
    });
  });

  // ─── updateOffer: the high-value transformation logic ───────────────────

  describe('updateOfferUpsize (#6498)', () => {
    it('updateOfferUpsize > given upsize fields and a stray commission_store > then only the upsize fields reach the save', async () => {
      const req = { user: { sub: 'admin-7', username: 'ops' } } as never;
      await controller.updateOfferUpsize(
        'offer-1',
        {
          upsize_start_date: '2026-11-20',
          upsize_end_date: '2026-11-30',
          upsize_start_time: '',
          upsize_end_time: '',
          upsize_special_commission: '5',
          upsize_max_cap: '',
          upsize_all_product_types: 'true',
          upsize_product_types: '[]',
          commission_store: 12,
          tracking_link: 'https://evil.example',
        } as never,
        req,
      );

      expect(adminService.updateOffer).toHaveBeenCalledTimes(1);
      const [id, data] = adminService.updateOffer.mock.calls[0];
      expect(id).toBe('offer-1');
      expect(Object.keys(data).every((k) => k.startsWith('upsize_'))).toBe(
        true,
      );
      expect(data).toEqual(
        expect.objectContaining({
          upsize_start_date: '2026-11-20',
          upsize_end_date: '2026-11-30',
          upsize_special_commission: 5,
          upsize_max_cap: null,
          upsize_all_product_types: true,
          upsize_product_types: [],
        }),
      );
      expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
    });
  });

  describe('updateOffer', () => {
    // commission_store and max_cap are cashback economics. The controller only
    // forwards them when the multipart value is a real value ("undefined" is a
    // sentinel the multipart layer can send). Missing fields must remain
    // undefined so partial saves preserve the existing economics.
    it('updateOffer > given real commission_store/max_cap > then they are forwarded as-is', async () => {
      await controller.updateOffer(
        'offer-1',
        {
          commission_store: 12 as never,
          max_cap: 500 as never,
          offer_name_display: 'Nike',
        } as never,
        {},
        // #3112 S4: a rate save is flagged with who saved it.
        { user: { sub: 'admin-7', username: 'ops' } } as never,
      );

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(adminService.updateOffer.mock.calls[0][0]).toBe('offer-1');
      expect(arg.commission_store).toBe(12);
      expect(arg.max_cap).toBe(500);
    });

    it('updateOffer > given the literal "undefined" string for money fields > then they are omitted', async () => {
      await controller.updateOffer(
        'offer-1',
        {
          commission_store: 'undefined' as never,
          max_cap: 'undefined' as never,
        } as never,
        {},
      );

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.commission_store).toBeUndefined();
      expect(arg.max_cap).toBeUndefined();
    });

    // #3112: the brand page sends the "Partner allows cashback" answer as a
    // multipart string; anything but a clear yes/no leaves it unchanged.
    it.each([
      ['true', true],
      ['false', false],
      [undefined, undefined],
      ['', undefined],
      ['maybe', undefined],
    ])(
      'updateOffer > given cashback_allowed=%p > then it forwards %p',
      async (raw, forwarded) => {
        await controller.updateOffer(
          'offer-1',
          { cashback_allowed: raw } as never,
          {},
          { user: { sub: 'admin-7', username: 'ops' } } as never,
        );

        const arg = adminService.updateOffer.mock.calls[0][1];
        expect(arg.cashback_allowed).toBe(forwarded);
        // The answer is audited with who saved it. Every other save from a
        // session that names an admin carries that admin too, so a brand-terms
        // version records who saved it (#3106).
        expect(adminService.updateOffer.mock.calls[0][3]).toEqual({
          id: 'admin-7',
          label: 'ops',
        });
      },
    );

    // #3112 S4: a member rate above partner x 70% is flagged in the activity
    // log with who saved it, so a rate save passes the admin to the service.
    it.each([
      ['commission_store', { commission_store: 4.9 }],
      ['product_types', { product_types: '[]' }],
    ])(
      'updateOffer > given %s > then the admin is passed for the member-rate flag',
      async (_label, body) => {
        await controller.updateOffer('offer-1', body as never, {}, {
          user: { sub: 'admin-7', username: 'ops' },
        } as never);

        expect(adminService.updateOffer.mock.calls[0][3]).toEqual({
          id: 'admin-7',
          label: 'ops',
        });
      },
    );

    it('updateOffer > given a rate from a session with no identity > then it is refused before any save (#3112 S4)', async () => {
      await expect(
        controller.updateOffer(
          'offer-1',
          { commission_store: 4.9 } as never,
          {},
          { user: {} } as never,
        ),
      ).rejects.toThrow('missing an identity');
      expect(adminService.updateOffer).not.toHaveBeenCalled();
    });

    // #3054: the Shop now page rides the same multipart save. "" clears it,
    // absent leaves it alone, so an unrelated section save never wipes it.
    it.each([
      [
        ' https://shop.tiktok.com/view/product/1729384756102938475 ',
        'https://shop.tiktok.com/view/product/1729384756102938475',
      ],
      ['', null],
      ['undefined', undefined],
      [undefined, undefined],
    ])(
      'updateOffer > given shop_now_url %j > then it forwards %j',
      async (sent, forwarded) => {
        await controller.updateOffer(
          'offer-1',
          { shop_now_url: sent } as never,
          {},
        );

        const arg = adminService.updateOffer.mock.calls[0][1];
        expect(arg.shop_now_url).toBe(forwarded);
      },
    );

    // #4365, review round 3, finding L1 (mutant R3-09): the upsize Max cap
    // currency reaches the service, which checks it against the cap, so the
    // check runs on the real route. "" is a sent empty currency (null), which
    // the check refuses with a positive cap; absent or "undefined" sends none.
    it.each([
      [' usd ', 'usd'],
      ['USD', 'USD'],
      ['', null],
      ['undefined', undefined],
      [undefined, undefined],
    ])(
      'updateOffer > given upsize_max_cap_currency %j with a cap > then it forwards %j with the cap',
      async (sent, forwarded) => {
        await controller.updateOffer(
          'offer-1',
          { upsize_max_cap: '500', upsize_max_cap_currency: sent } as never,
          {},
        );

        const arg = adminService.updateOffer.mock.calls[0][1];
        expect(arg.upsize_max_cap).toBe(500);
        expect(arg.upsize_max_cap_currency).toBe(forwarded);
      },
    );

    // #4969 (BE-26 fee): the GoGoCash fee mode reaches the service with the
    // Cashback save; a save that sends none leaves the stored mode alone.
    it.each([
      ['manual', 'manual'],
      ['auto', 'auto'],
    ])(
      'updateOffer > given fee_mode %j > then it forwards %j',
      async (sent, forwarded) => {
        await controller.updateOffer(
          'offer-1',
          { commission_store: '3', fee_mode: sent } as never,
          {},
          { user: { sub: 'admin-7', username: 'ops' } } as never,
        );

        const arg = adminService.updateOffer.mock.calls[0][1];
        expect(arg.commission_store).toBe(3);
        expect(arg).toHaveProperty('fee_mode', forwarded);
      },
    );

    // #4969 review round 1, finding 1: a save that sends no mode forwards no
    // mode key at all, so nothing downstream can read it as a change to Auto.
    it('updateOffer > given no fee_mode > then it forwards no fee_mode key', async () => {
      await controller.updateOffer(
        'offer-1',
        { commission_store: '3' } as never,
        {},
        { user: { sub: 'admin-7', username: 'ops' } } as never,
      );

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.commission_store).toBe(3);
      expect(arg).not.toHaveProperty('fee_mode');
    });

    // #4969 review round 1, finding 1: the brand change history compares only
    // the fields a save sends, and "not sent" reaches the service as
    // undefined. A section save (here the Live toggle) must not forward an
    // unsent programme field as null, or the history reads it as cleared.
    it('updateOffer > given a Live toggle save > then every other programme history field is forwarded as undefined, never null', async () => {
      await controller.updateOffer(
        'offer-1',
        { disabled: 'true' } as never,
        {},
        { user: { sub: 'admin-7', username: 'ops' } } as never,
      );

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.disabled).toBe(true);
      const sentOtherwise = OFFER_PROGRAMME_AUDIT_FIELDS.filter(
        (field) => field !== 'disabled' && arg[field] !== undefined,
      );
      expect(sentOtherwise).toEqual([]);
    });

    // #4969 review round 1, finding 5: a mode change is written to the brand
    // change history with who saved it, so a save that sends one needs the
    // admin's identity, like a rate or a cashback answer.
    it('updateOffer > given a fee_mode from a session with no identity > then it is refused before any save', async () => {
      await expect(
        controller.updateOffer('offer-1', { fee_mode: 'manual' } as never, {}, {
          user: {},
        } as never),
      ).rejects.toThrow('missing an identity');
      expect(adminService.updateOffer).not.toHaveBeenCalled();
    });

    it('updateOffer > given a cashback answer from a session with no identity > then it is refused before any save (#3112)', async () => {
      await expect(
        controller.updateOffer(
          'offer-1',
          { cashback_allowed: 'false' } as never,
          {},
          { user: {} } as never,
        ),
      ).rejects.toThrow('missing an identity');
      expect(adminService.updateOffer).not.toHaveBeenCalled();
    });

    it('updateOffer > given missing money fields > then they stay undefined (no accidental overwrite)', async () => {
      await controller.updateOffer('offer-1', {} as never, {});

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.commission_store).toBeUndefined();
      expect(arg.max_cap).toBeUndefined();
    });

    it('updateOffer > given zero commission_store/max_cap > then zero is forwarded as an explicit value', async () => {
      await controller.updateOffer(
        'offer-1',
        { commission_store: 0 as never, max_cap: 0 as never } as never,
        {},
        { user: { sub: 'admin-7', username: 'ops' } } as never,
      );

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.commission_store).toBe(0);
      expect(arg.max_cap).toBe(0);
    });

    it('updateOffer > given tracking_days "21" and confirm_days "45" as multipart strings > then they are forwarded as numbers', async () => {
      await controller.updateOffer(
        'offer-1',
        {
          tracking_period_mode: 'manual' as never,
          tracking_days: '21' as never,
          confirm_days: '45' as never,
        } as never,
        {},
      );

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.tracking_period_mode).toBe('manual');
      expect(arg.tracking_days).toBe(21);
      expect(arg.confirm_days).toBe(45);
    });

    it('updateOffer > given an out-of-range confirm_days "9999" > then it rejects instead of silently dropping', async () => {
      await expect(
        controller.updateOffer(
          'offer-1',
          { confirm_days: '9999' as never } as never,
          {},
        ),
      ).rejects.toThrow('Invalid confirm_days');
    });

    it('updateOffer > given no tracking-period fields > then they are forwarded as undefined', async () => {
      await controller.updateOffer('offer-1', {} as never, {});

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.tracking_period_mode).toBeUndefined();
      expect(arg.tracking_days).toBeUndefined();
      expect(arg.confirm_days).toBeUndefined();
      expect(arg.flow_type).toBeUndefined();
      expect(arg.tracking_subtitle).toBeUndefined();
      expect(arg.confirm_subtitle).toBeUndefined();
    });

    it('updateOffer > given flow_type and step subtitles > then they are forwarded (subtitles keep empty-string clears)', async () => {
      await controller.updateOffer(
        'offer-1',
        {
          flow_type: 'two_step' as never,
          tracking_subtitle: 'after the return window closes' as never,
          confirm_subtitle: '' as never,
        } as never,
        {},
      );

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.flow_type).toBe('two_step');
      expect(arg.tracking_subtitle).toBe('after the return window closes');
      // Empty string = explicit clear back to the default subtitle.
      expect(arg.confirm_subtitle).toBe('');
    });

    it('updateOffer > given the "undefined" sentinel for subtitles > then they are omitted', async () => {
      await controller.updateOffer(
        'offer-1',
        {
          tracking_subtitle: 'undefined' as never,
          confirm_subtitle: 'undefined' as never,
        } as never,
        {},
      );

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.tracking_subtitle).toBeUndefined();
      expect(arg.confirm_subtitle).toBeUndefined();
    });

    it('updateOffer > given terms-and-conditions fields > then policy/custom terms/note are forwarded (regression: admin T&C saves silently no-oped)', async () => {
      await controller.updateOffer(
        'offer-1',
        {
          policy_category_id: '68345f00aa11bb22cc33dd99' as never,
          custom_terms: '1. Custom term' as never,
          note_to_user: 'Flash sale this week only.' as never,
        } as never,
        {},
      );

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.policy_category_id).toBe('68345f00aa11bb22cc33dd99');
      expect(arg.custom_terms).toBe('1. Custom term');
      expect(arg.note_to_user).toBe('Flash sale this week only.');
    });

    it('updateOffer > given the form\'s "custom" policy sentinel > then it is persisted so the mode can be inferred on reopen', async () => {
      await controller.updateOffer(
        'offer-1',
        { policy_category_id: 'custom' as never } as never,
        {},
      );

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.policy_category_id).toBe('custom');
    });

    // disabled/extra_store arrive as multipart strings; only the exact string
    // "true" enables them. "false" explicitly disables them, while absent stays
    // undefined so partial saves never rewrite existing flags.
    it('updateOffer > given disabled "true" and extra_store "true" > then both become boolean true', async () => {
      await controller.updateOffer(
        'offer-1',
        { disabled: 'true' as never, extra_store: 'true' } as never,
        {},
      );

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.disabled).toBe(true);
      expect(arg.extra_store).toBe(true);
    });

    it('updateOffer > given disabled "false" and extra_store omitted > then disabled is false and extra_store is preserved', async () => {
      await controller.updateOffer(
        'offer-1',
        { disabled: 'false' as never } as never,
        {},
      );

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.disabled).toBe(false);
      expect(arg.extra_store).toBeUndefined();
    });

    it('updateOffer > given disabled and extra_store omitted > then both stay undefined for partial-save preservation', async () => {
      await controller.updateOffer('offer-1', {} as never, {});

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.disabled).toBeUndefined();
      expect(arg.extra_store).toBeUndefined();
    });

    it('updateOffer > given tracking_link > then it forwards the customer redirect link', async () => {
      await controller.updateOffer(
        'offer-1',
        { tracking_link: 'https://track.example/brand' } as never,
        {},
      );

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.tracking_link).toBe('https://track.example/brand');
    });

    // #1203 — partner-info save always posts these; dropping them at the
    // controller made Affiliate brand name / network edits look successful
    // while Mongo stayed unchanged (service tests bypassed this seam).
    it('updateOffer > given affiliate_network_id and deeplink_store_id > then both forward to the service', async () => {
      await controller.updateOffer(
        'offer-1',
        {
          affiliate_network_id: 'accesstrade',
          deeplink_store_id: 'global',
        } as never,
        {},
      );

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.affiliate_network_id).toBe('accesstrade');
      expect(arg.deeplink_store_id).toBe('global');
    });

    it('updateOffer > given reviewed merchant domains > then forwards a trimmed host list', async () => {
      await controller.updateOffer(
        'offer-1',
        { merchant_domains: ' shopee.co.th, seller.shopee.co.th\n' } as never,
        {},
      );

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.merchant_domains).toEqual([
        'shopee.co.th',
        'seller.shopee.co.th',
      ]);
    });

    it('updateOffer > given lookup_value > then it forwards the slug for persistence', async () => {
      await controller.updateOffer(
        'offer-1',
        { lookup_value: 'shopee_th' } as never,
        {},
      );

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.lookup_value).toBe('shopee_th');
    });

    it('updateOffer > given competitor_rates JSON > then it forwards parsed rows', async () => {
      await controller.updateOffer(
        'offer-1',
        {
          competitor_rates: JSON.stringify([
            {
              platform: 'shopback',
              net_rate_percent: 8,
              as_of: '2026-08-31',
              caveat: 'in_app_only',
            },
          ]),
        } as never,
        {},
      );

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.competitor_rates).toEqual([
        {
          platform: 'shopback',
          net_rate_percent: 8,
          as_of: '2026-08-31',
          caveat: 'in_app_only',
        },
      ]);
    });

    it('updateOffer > given an unknown competitor platform > then it 400s', async () => {
      await expect(
        controller.updateOffer(
          'offer-1',
          {
            competitor_rates: JSON.stringify([
              {
                platform: 'rakuten',
                net_rate_percent: 8,
                as_of: '2026-08-31',
                caveat: 'none',
              },
            ]),
          } as never,
          {},
        ),
      ).rejects.toThrow(/shopback or magpie/);
    });

    it('updateOffer > given offer_display_tags JSON > then it forwards normalized tags', async () => {
      await controller.updateOffer(
        'offer-1',
        {
          offer_display_tags: JSON.stringify({
            brand_category_enabled: true,
            brand_category_label: 'Shopping',
            grab_coupon_tag: true,
          }),
        } as never,
        {},
      );

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.offer_display_tags).toEqual({
        brand_category_enabled: true,
        brand_category_label: 'Shopping',
        extra_cashback_tag: false,
        grab_coupon_tag: true,
        expire_in_days_enabled: false,
        expire_in_days: null,
      });
    });

    // Multipart files arrive as single-element arrays per field; the controller
    // unwraps [0]. A missing field must become null, not undefined, so the
    // service can treat "no new image" consistently.
    it('updateOffer > given uploaded file arrays > then each is unwrapped to its first element', async () => {
      const logo = { originalname: 'logo.png' } as Express.Multer.File;
      const banner = { originalname: 'banner.png' } as Express.Multer.File;

      await controller.updateOffer('offer-1', {} as never, {
        logo_desktop: [logo],
        banner: [banner],
      });

      const arg = adminService.updateOffer.mock.calls[0][1];
      expect(arg.logo_desktop).toBe(logo);
      expect(arg.banner).toBe(banner);
      // Fields with no upload must be null, not undefined.
      expect(arg.logo_mobile).toBeNull();
      expect(arg.banner_mobile).toBeNull();
      expect(arg.logo_circle).toBeNull();
    });

    // #3106: a Max-cap-only save names who saved it, for the brand-terms history.
    it('updateOffer > given a Max-cap-only save from a signed-in admin > then it passes who saved, for the terms history (#3106)', async () => {
      await controller.updateOffer(
        'offer-1',
        { max_cap: 10 as never } as never,
        {},
        { user: { sub: 'admin-7', username: 'ops' } } as never,
      );

      expect(adminService.updateOffer.mock.calls[0][3]).toEqual({
        id: 'admin-7',
        label: 'ops',
      });
    });

    it('updateOffer > given a Max-cap-only save from a session with no identity > then it still saves, with no actor', async () => {
      await controller.updateOffer(
        'offer-1',
        { max_cap: 10 as never } as never,
        {},
        { user: {} } as never,
      );

      expect(adminService.updateOffer).toHaveBeenCalledTimes(1);
      expect(adminService.updateOffer.mock.calls[0][3]).toBeUndefined();
    });
  });

  // ─── Approve / reject offer: admin attribution ──────────────────────────

  describe('approveOffer', () => {
    // The acting admin id must come from the authenticated token subject so the
    // approval is attributed correctly in the audit trail.
    it('approveOffer > given an authenticated request > then it passes the offer id and req.user.sub', async () => {
      const req = { user: { sub: 'admin-77' } } as unknown as Request;
      await controller.approveOffer('offer-5', {} as never, req);

      expect(adminService.approveOffer).toHaveBeenCalledWith(
        'offer-5',
        'admin-77',
        { scope: { kind: 'hq' }, countrySet: 'all' },
        { cashbackAllowed: undefined },
      );
    });

    it('approveOffer > given a request with no subject > then the admin id falls back to "unknown"', async () => {
      const req = { user: {} } as unknown as Request;
      await controller.approveOffer('offer-5', {} as never, req);

      expect(adminService.approveOffer).toHaveBeenCalledWith(
        'offer-5',
        'unknown',
        { scope: { kind: 'hq' }, countrySet: 'all' },
        { cashbackAllowed: undefined },
      );
    });

    // #3112: the review page sends the "Partner allows cashback" answer with
    // the approval, so the two are saved together.
    it('approveOffer > given a cashback answer in the body > then it is passed to the service', async () => {
      const req = { user: { sub: 'admin-77' } } as unknown as Request;
      await controller.approveOffer(
        'offer-5',
        { cashback_allowed: false },
        req,
      );

      expect(adminService.approveOffer).toHaveBeenCalledWith(
        'offer-5',
        'admin-77',
        { scope: { kind: 'hq' }, countrySet: 'all' },
        { cashbackAllowed: false },
      );
    });
  });

  // #3112 S4: the brand page's member-rate warning, read only.
  describe('getOfferMemberRateCheck', () => {
    it('getOfferMemberRateCheck > given an offer id > then it reads the check under the admin scope', async () => {
      const req = { user: { sub: 'admin-77' } } as unknown as Request;
      await controller.getOfferMemberRateCheck('offer-5', req);

      expect(adminService.getOfferMemberRateCheck).toHaveBeenCalledWith(
        'offer-5',
        { scope: { kind: 'hq' }, countrySet: 'all' },
      );
    });
  });

  describe('getOfferTermsHistory', () => {
    it("getOfferTermsHistory > given an offer id > then it reads with the caller's resolved geo scope (#3106)", async () => {
      adminScope.resolveFromRequest.mockResolvedValueOnce(TH_ACCESS);
      const req = adminRequest();
      await expect(
        controller.getOfferTermsHistory('66f1c2a9e4b07d3a1c5e8f20', req),
      ).resolves.toBe(RETURN);
      expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
      expect(adminService.getOfferTermsHistory).toHaveBeenCalledWith(
        '66f1c2a9e4b07d3a1c5e8f20',
        TH_ACCESS,
      );
    });
  });

  describe('rejectOffer', () => {
    it('rejectOffer > given a reason and authenticated request > then it forwards id, admin id, and reason', async () => {
      const req = { user: { sub: 'admin-77' } } as unknown as Request;
      await controller.rejectOffer('offer-5', { reason: 'low quality' }, req);

      expect(adminService.rejectOffer).toHaveBeenCalledWith(
        'offer-5',
        'admin-77',
        'low quality',
        { scope: { kind: 'hq' }, countrySet: 'all' },
      );
    });

    it('rejectOffer > given no token subject > then the admin id falls back to "unknown"', async () => {
      const req = {} as unknown as Request;
      await controller.rejectOffer('offer-5', { reason: 'spam' }, req);

      expect(adminService.rejectOffer).toHaveBeenCalledWith(
        'offer-5',
        'unknown',
        'spam',
        { scope: { kind: 'hq' }, countrySet: 'all' },
      );
    });
  });

  // ─── Category create + rename ───────────────────────────────────────────

  describe('createCategory', () => {
    // The admin UI's fetcherPost tuple quirk wraps the JSON body as
    // `{ data: { name } }`; a plain `{ name }` body must work too.
    it('createCategory > given the axios tuple body shape { data: { name } } > then it forwards the trimmed name', async () => {
      const result = await controller.createCategory({
        data: { name: '  Fashion  ' },
      } as never);

      expect(adminService.createCategory).toHaveBeenCalledWith(
        'Fashion',
        undefined,
        { scope: { kind: 'hq' }, countrySet: 'all' },
      );
      expect(result).toBe(RETURN);
    });

    it('createCategory > given a flat { name } body > then it forwards the trimmed name', async () => {
      await controller.createCategory({ name: ' Travel ' } as never);

      expect(adminService.createCategory).toHaveBeenCalledWith(
        'Travel',
        undefined,
        { scope: { kind: 'hq' }, countrySet: 'all' },
      );
    });

    it('createCategory > given no name in either shape > then it rejects with 400 before hitting the service', async () => {
      await expect(controller.createCategory({} as never)).rejects.toThrow(
        BadRequestException,
      );
      expect(adminService.createCategory).not.toHaveBeenCalled();
    });
  });

  // ─── Category + banner multipart unwrapping ─────────────────────────────

  describe('updateCategory', () => {
    const hqAccess = { scope: { kind: 'hq' }, countrySet: 'all' };

    it('updateCategory > given uploaded icon and banner arrays > then it unwraps both first files', async () => {
      const image = { originalname: 'cat.png' } as Express.Multer.File;
      const banner = { originalname: 'cat-wide.png' } as Express.Multer.File;
      await controller.updateCategory('cat-1', {} as never, {
        image: [image],
        banner: [banner],
      });

      expect(adminService.updateCategory).toHaveBeenCalledWith(
        'cat-1',
        {
          image,
          banner,
        },
        hqAccess,
        undefined,
      );
    });

    it('updateCategory > given no image > then image is null', async () => {
      await controller.updateCategory('cat-1', {} as never, {});

      expect(adminService.updateCategory).toHaveBeenCalledWith(
        'cat-1',
        {
          image: null,
          banner: null,
        },
        hqAccess,
        undefined,
      );
    });

    // The rename bug: PolicyTable PATCHes `{ name }` as JSON, but the
    // controller used to ignore the body entirely, silently dropping renames.
    it('updateCategory > given a JSON body with name > then it forwards the trimmed name', async () => {
      await controller.updateCategory('cat-1', { name: '  Electronics  ' }, {});

      expect(adminService.updateCategory).toHaveBeenCalledWith(
        'cat-1',
        {
          name: 'Electronics',
          image: null,
          banner: null,
        },
        hqAccess,
        undefined,
      );
    });

    it('updateCategory > given an image-only payload > then name stays undefined (no accidental rename)', async () => {
      const image = { originalname: 'cat.png' } as Express.Multer.File;
      await controller.updateCategory('cat-1', {} as never, { image: [image] });

      const arg = adminService.updateCategory.mock.calls[0][1];
      expect(arg.name).toBeUndefined();
    });

    it('updateCategory > given the multipart "undefined" sentinel or blank name > then name stays undefined', async () => {
      await controller.updateCategory('cat-1', { name: 'undefined' }, {});
      await controller.updateCategory('cat-2', { name: '   ' }, {});

      expect(adminService.updateCategory.mock.calls[0][1].name).toBeUndefined();
      expect(adminService.updateCategory.mock.calls[1][1].name).toBeUndefined();
    });
  });

  describe('updateBannerHome', () => {
    // The home banner mixes uploaded files (per-slot arrays, unwrapped to [0])
    // with text links. Present slots use the file/link; absent ones must be
    // null so an empty submission clears rather than corrupts the slot.
    it('updateBannerHome > given a mix of files and links > then files are unwrapped and missing slots are null', async () => {
      const image1 = { originalname: '1.png' } as Express.Multer.File;
      await controller.updateBannerHome({ image_1: [image1] }, {
        link_1: 'https://a.co',
        link_3: 'https://c.co',
      } as never);

      const dto = adminService.updateBannerHome.mock.calls[0][0];
      expect(dto.image_1).toBe(image1);
      expect(dto.link_1).toBe('https://a.co');
      expect(dto.link_3).toBe('https://c.co');
      // Unsubmitted slots collapse to null.
      expect(dto.image_2).toBeNull();
      expect(dto.image_5).toBeNull();
      expect(dto.link_2).toBeNull();
      expect(dto.link_5).toBeNull();
    });

    /*
     * #1412 follow-up — this mapper enumerates the DTO field by field and had
     * no `link_kind_N` entry, so the validated discriminator was dropped before
     * the service could persist it.
     */
    it('updateBannerHome > given a destination kind > then it reaches the service dto', async () => {
      await controller.updateBannerHome({}, {
        link_5: 'shop:6512ab34cd56ef7890123456',
        link_kind_5: 'app',
        link_1: 'https://a.co',
        link_kind_1: 'external',
      } as never);

      const dto = adminService.updateBannerHome.mock.calls[0][0];
      expect(dto.link_kind_5).toBe('app');
      expect(dto.link_kind_1).toBe('external');
      expect(dto.link_kind_3).toBeUndefined();
    });

    it('updateBannerHome > given schedule controls > then enabled and window fields pass through as-is', async () => {
      await controller.updateBannerHome({}, {
        enabled_1: false,
        enabled_2: true,
        start_date_1: '2026-06-01',
        end_date_1: '2026-06-30',
        end_date_2: '2026-07-15',
      } as never);

      const dto = adminService.updateBannerHome.mock.calls[0][0];
      expect(dto.enabled_1).toBe(false);
      expect(dto.enabled_2).toBe(true);
      expect(dto.start_date_1).toBe('2026-06-01');
      expect(dto.end_date_1).toBe('2026-06-30');
      expect(dto.end_date_2).toBe('2026-07-15');
      // Omitted optional schedule fields should remain undefined.
      expect(dto.enabled_5).toBeUndefined();
      expect(dto.start_date_3).toBeUndefined();
      expect(dto.end_date_5).toBeUndefined();
    });

    it('updateBannerHome > given multipart boolean strings > then enabled controls are coerced', async () => {
      await controller.updateBannerHome({}, {
        enabled_1: 'false',
        enabled_2: 'true',
      } as never);

      const dto = adminService.updateBannerHome.mock.calls[0][0];
      expect(dto.enabled_1).toBe(false);
      expect(dto.enabled_2).toBe(true);
    });

    it('updateBannerHome > given an empty submitted link > then the clear intent is forwarded', async () => {
      await controller.updateBannerHome({}, { link_1: '' } as never);

      const dto = adminService.updateBannerHome.mock.calls[0][0];
      expect(dto.link_1).toBe('');
      expect(dto.link_2).toBeNull();
    });
  });

  describe('updateAllBrandBanner', () => {
    it('given multipart slot data > then delegates the same banner contract to the all-brand service', async () => {
      const image1 = { originalname: 'brands.png' } as Express.Multer.File;

      await controller.updateAllBrandBanner({ image_1: [image1] }, {
        link_1: '/brand/promo',
        enabled_1: 'true',
      } as never);

      expect(adminService.updateAllBrandBanner).toHaveBeenCalledWith(
        expect.objectContaining({
          image_1: image1,
          link_1: '/brand/promo',
          enabled_1: true,
        }),
        expect.objectContaining({ countrySet: 'all' }),
        undefined,
      );
    });
  });

  describe('specific page banners', () => {
    it('given multipart slot data > then delegates target and slots 1-3 only', async () => {
      const image1 = { originalname: 'shops.png' } as Express.Multer.File;
      const image4 = { originalname: 'hidden.png' } as Express.Multer.File;

      await controller.updateSpecificPageBanner(
        'all-shops',
        { image_1: [image1], image_4: [image4] } as never,
        {
          link_1: '/shops/promo',
          enabled_1: 'true',
          link_4: '/must-not-forward',
        } as never,
      );

      expect(adminService.updateSpecificPageBanner).toHaveBeenCalledWith(
        'all-shops',
        expect.objectContaining({
          image_1: image1,
          link_1: '/shops/promo',
          enabled_1: true,
        }),
        expect.objectContaining({ countrySet: 'all' }),
        undefined,
        undefined,
      );
      const dto = adminService.updateSpecificPageBanner.mock.calls[0][1];
      expect(dto.image_4).toBeUndefined();
      expect(dto.link_4).toBeUndefined();
    });

    it('getSpecificPageBanner > then delegates the target unchanged', () => {
      expect(controller.getSpecificPageBanner('product-discovery')).toBe(
        RETURN,
      );
      expect(adminService.getSpecificPageBanner).toHaveBeenCalledWith(
        'product-discovery',
        undefined,
      );
    });

    it('getSpecificPageBanner > given market VN > then forwards the query', async () => {
      await controller.getSpecificPageBanner('all-shops', 'VN');
      expect(adminService.getSpecificPageBanner).toHaveBeenCalledWith(
        'all-shops',
        'VN',
      );
    });
  });

  // ─── Remaining read/passthrough endpoints ───────────────────────────────

  describe('passthrough read endpoints', () => {
    it('getTopBrands > then it delegates to the service', async () => {
      await expect(controller.getTopBrands()).resolves.toBe(RETURN);
      expect(adminService.getTopBrands).toHaveBeenCalledWith(undefined, {
        scope: { kind: 'hq' },
        countrySet: 'all',
      });
    });

    it('getFeeRate > then it delegates to the service', () => {
      expect(controller.getFeeRate()).toBe(RETURN);
      expect(adminService.getFeeRate).toHaveBeenCalledTimes(1);
    });

    it('getBannerHome > then it delegates to the service', () => {
      expect(controller.getBannerHome()).toBe(RETURN);
      expect(adminService.getBannerHome).toHaveBeenCalledTimes(1);
    });

    it('getAllBrandBanner > then it delegates to the separate service', () => {
      expect(controller.getAllBrandBanner()).toBe(RETURN);
      expect(adminService.getAllBrandBanner).toHaveBeenCalledTimes(1);
    });

    it('getDeepLinkList > then it passes the resolved geo scope and records the read', async () => {
      adminScope.resolveFromRequest.mockResolvedValueOnce(TH_ACCESS);
      adminService.getDeepLinkList.mockResolvedValue([
        { _id: 'dl-1', user_id: 'user-1', user: { email: 'a@example.com' } },
      ]);
      const req = adminRequest();

      await controller.getDeepLinkList(req);

      expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
      expect(adminService.getDeepLinkList).toHaveBeenCalledWith(TH_ACCESS);
      expect(adminActivity.appendRead).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'tracking_link.list_viewed',
          entity_type: 'tracking_link',
        }),
      );
    });

    it('viewMyCahsback > given a user id > then it delegates to getMyCashBackUser', async () => {
      await controller.viewMyCahsback('user-3', adminRequest());
      expect(adminService.getMyCashBackUser).toHaveBeenCalledWith(
        'user-3',
        HQ_ACCESS,
      );
      expect(adminActivity.appendRead).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'usermycashback.detail_viewed',
          entity_id: 'user-3',
        }),
      );
    });

    it('listMyCashbackUsers > given a body > then it forwards the body to the service', async () => {
      const body: ListMyCashbackUsersDto = {
        page: 2,
        limit: 12,
        search: 'alice',
        sort: 'name',
        status: 'active',
      };
      await controller.listMyCashbackUsers(body, adminRequest());
      expect(adminService.listMyCashbackUsers).toHaveBeenCalledWith(
        body,
        HQ_ACCESS,
      );
      expect(adminActivity.appendRead).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'usermycashback.list_viewed',
        }),
      );
    });

    it('marks the compatibility POST as read-only for the session gate', () => {
      expect(
        Reflect.getMetadata(
          ADMIN_READ_OPERATION_KEY,
          AdminController.prototype.listMyCashbackUsers,
        ),
      ).toBe(true);
    });

    it('listMyCashbackUsers > given no body > then it forwards an empty object', async () => {
      await controller.listMyCashbackUsers(undefined as never, adminRequest());
      expect(adminService.listMyCashbackUsers).toHaveBeenCalledWith(
        {},
        HQ_ACCESS,
      );
    });

    it('listMyCashbackUsersGet > given query params > then it forwards them to the same service', async () => {
      const query: ListMyCashbackUsersDto = {
        page: 1,
        limit: 12,
        search: 'bob',
        sort: 'balance',
        status: '',
      };
      await controller.listMyCashbackUsersGet(query, adminRequest());
      expect(adminService.listMyCashbackUsers).toHaveBeenCalledWith(
        query,
        HQ_ACCESS,
      );
    });

    // #5211 (founder, 4 Nov 2026): the re-read is limited to the admin's own
    // markets, so the service gets the caller's scope, never head office's.
    it("updateConversionDataByConversionId > given an id > then it forwards the id with the caller's markets (#5211)", async () => {
      const req = adminRequest();
      adminScope.resolveFromRequest.mockResolvedValueOnce(TH_ACCESS);

      const result = await controller.updateConversionDataByConversionId(
        'conv-1',
        req,
      );

      expect(
        adminService.updateConversionDataByConversionId,
      ).toHaveBeenCalledWith('conv-1', TH_ACCESS);
      expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
      expect(result).toBe(RETURN);
    });

    it('updateConversionDataByConversionId > requires approver rank plus conversion:manage', () => {
      expect(
        Reflect.getMetadata(
          ROLES_KEY,
          AdminController.prototype.updateConversionDataByConversionId,
        ),
      ).toEqual(['approver']);
      expect(
        Reflect.getMetadata(
          PERMISSIONS_KEY,
          AdminController.prototype.updateConversionDataByConversionId,
        ),
      ).toEqual(['conversion:manage']);
    });

    it('updateRequestWithdraw > given a file and dto > then it forwards the authenticated actor', async () => {
      const file = { originalname: 'slip.png' } as Express.Multer.File;
      const dto = { status: 'approved', id: 'w-1' };
      const req = {
        user: {
          sub: 'admin-7',
          email: 'approver@gogocash.co',
          username: 'Approver',
        },
      } as unknown as Request;
      await controller.updateRequestWithdraw(file, dto as never, req);
      expect(adminService.updateRequestWithdraw).toHaveBeenCalledWith(
        dto,
        file,
        // The admin's email rides along for the two-person rule (#3113).
        { id: 'admin-7', label: 'Approver', email: 'approver@gogocash.co' },
        HQ_ACCESS,
      );
    });

    // #3113: approved -> returned gives back money that already left
    // GoGoCash, so with WITHDRAW_APPROVAL_ACCOUNTANT_ONLY='1' it needs the
    // money approver (the Accountant) exactly like approved/paid.
    describe('updateRequestWithdraw > status returned with accountant-only approval', () => {
      const FLAG = 'WITHDRAW_APPROVAL_ACCOUNTANT_ONLY';
      const savedFlag = process.env[FLAG];
      afterEach(() => {
        if (savedFlag === undefined) delete process.env[FLAG];
        else process.env[FLAG] = savedFlag;
      });
      const requestFor = (approver: boolean | undefined) => {
        const req = {
          user: { sub: 'admin-7', username: 'Approver', role: 'superadmin' },
        } as unknown as Request;
        if (approver !== undefined) markMoneyApprover(req, approver);
        return req;
      };

      it.each([
        ['a caller RolesGuard did not mark as a money approver', false],
        ['a caller RolesGuard never vouched for', undefined],
      ])(
        'given the flag on and %s > then 403 and nothing is written',
        async (_label, approver) => {
          process.env[FLAG] = '1';
          await expect(
            controller.updateRequestWithdraw(
              undefined as never,
              { id: 'w-1', status: 'returned' } as never,
              requestFor(approver),
            ),
          ).rejects.toBeInstanceOf(ForbiddenException);
          expect(adminService.updateRequestWithdraw).not.toHaveBeenCalled();
        },
      );

      it('given the flag on and a money approver > then the return is forwarded', async () => {
        process.env[FLAG] = '1';
        await controller.updateRequestWithdraw(
          undefined as never,
          { id: 'w-1', status: 'returned' } as never,
          requestFor(true),
        );
        expect(adminService.updateRequestWithdraw).toHaveBeenCalledTimes(1);
      });

      it('given the flag unset > then the return is forwarded as today', async () => {
        delete process.env[FLAG];
        await controller.updateRequestWithdraw(
          undefined as never,
          { id: 'w-1', status: 'returned' } as never,
          requestFor(false),
        );
        expect(adminService.updateRequestWithdraw).toHaveBeenCalledTimes(1);
      });
    });

    it('updateRequestWithdraw > requires approver rank plus withdraw:manage', () => {
      expect(
        Reflect.getMetadata(
          ROLES_KEY,
          AdminController.prototype.updateRequestWithdraw,
        ),
      ).toEqual(['approver']);
      expect(
        Reflect.getMetadata(
          PERMISSIONS_KEY,
          AdminController.prototype.updateRequestWithdraw,
        ),
      ).toEqual(['withdraw:manage']);
    });

    it('update admin role > given an authenticated superadmin > then it forwards actor identity', async () => {
      adminScope.resolveFromRequest.mockResolvedValueOnce(TH_ACCESS);
      const dto = { role: 'support' };
      const req = {
        user: {
          sub: 'admin-root',
          email: 'root@gogocash.co',
        },
      } as unknown as Request;

      await controller.update('admin-target', dto as never, req);

      expect(adminService.update).toHaveBeenCalledWith(
        'admin-target',
        dto,
        { id: 'admin-root', label: 'root@gogocash.co' },
        TH_ACCESS,
      );
    });

    it('create > given a create dto > then it delegates to AdminService.create', () => {
      const dto = { name: 'stub' };
      controller.create(dto as never);
      expect(adminService.create).toHaveBeenCalledWith(dto);
    });
  });
});

/**
 * Security decision 05 (2026-10-25). The four pre-auth admin routes run
 * AdminForwarderGuard first, so a refused request never reaches the Mongo-backed
 * RateLimitGuard. Read as guard metadata: the guard's own behaviour is pinned in
 * admin-forwarder.guard.spec.ts.
 */
describe('AdminController pre-auth route guards (decision 05)', () => {
  it.each([
    'login',
    'acceptInvite',
    'forgotPassword',
    'resetPassword',
  ] as const)(
    '%s > given a pre-auth route > then AdminForwarderGuard runs before RateLimitGuard',
    (handler) => {
      expect(
        Reflect.getMetadata(
          GUARDS_METADATA,
          AdminController.prototype[handler],
        ),
      ).toEqual([AdminForwarderGuard, RateLimitGuard]);
    },
  );

  it('inviteClosedBeta > given a superadmin bearer route > then keeps its guards', () => {
    expect(
      Reflect.getMetadata(
        GUARDS_METADATA,
        AdminController.prototype.inviteClosedBeta,
      ),
    ).toEqual([RateLimitGuard, AuthAdminGuard, RolesGuard]);
  });
});
