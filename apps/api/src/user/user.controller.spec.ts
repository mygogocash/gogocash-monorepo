import 'reflect-metadata';
import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';
import { Request, Response } from 'express';
import { UserController } from './user.controller';
import { UserService } from './user.service';
import { MyCashbackClaimService } from './mycashback-claim.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { MyCashbackLinkingClosedGuard } from './mycashback-linking-closed.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';

const BEACON_CONSENT_ID = 'c_m1x2y3_abcdef123456';

/** The shape the beacon really arrives in: headers only, no session. */
function beaconRequest() {
  return {
    headers: {
      'user-agent':
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
      'x-pdpa-consent-id': BEACON_CONSENT_ID,
    },
  } as never;
}

describe('UserController', () => {
  let controller: UserController;
  const userService = {
    updateProfile: jest.fn().mockResolvedValue({}),
    update: jest.fn().mockResolvedValue({}),
    findOne: jest.fn(),
    uploadProfileAvatar: jest.fn(),
    streamProfileAvatar: jest.fn(),
    updateLocale: jest.fn().mockResolvedValue({ locale: 'th' }),
    findAll: jest.fn().mockResolvedValue({
      data: [{ _id: 'aaaaaaaaaaaaaaaaaaaaaaaa' }],
      pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
    }),
    getBalanceMyCashback: jest.fn().mockResolvedValue({ available: 0 }),
    getReferrerCard: jest.fn().mockResolvedValue(null),
    recordReferralLinkOpen: jest.fn().mockResolvedValue(undefined),
  };
  const adminActivity = {
    appendRead: jest.fn().mockResolvedValue(undefined),
  };
  // #810 claim routes live on this controller; the service kill switch is
  // covered by mycashback-claim.service.spec.ts, so this only satisfies DI.
  const myCashbackClaimService = {
    requestEmailClaim: jest.fn().mockResolvedValue({ success: true }),
    verifyEmailClaim: jest.fn().mockResolvedValue({ success: true }),
    claimByPhoneToken: jest.fn().mockResolvedValue({ success: true }),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [UserController],
      providers: [
        { provide: UserService, useValue: userService },
        {
          provide: MyCashbackClaimService,
          useValue: myCashbackClaimService,
        },
        {
          provide: AdminActivityService,
          useValue: adminActivity,
        },
      ],
    })
      .overrideGuard(FirebaseAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(AuthAdminGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(TermsAcceptanceGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = moduleRef.get<UserController>(UserController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('GET /user (admin list)', () => {
    it('findAll > writes a user.list_viewed audit row without the search term', async () => {
      const req = {
        user: { sub: 'admin-1', email: 'ops@gogocash.com' },
      } as unknown as Request;

      await controller.findAll(10, 1, 'alice@example.com', undefined, req);

      expect(userService.findAll).toHaveBeenCalled();
      expect(adminActivity.appendRead).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_id: 'admin-1',
          action: 'user.list_viewed',
          entity_type: 'user',
          metadata: expect.objectContaining({
            query_kind: 'email',
            subject_ids: ['aaaaaaaaaaaaaaaaaaaaaaaa'],
          }),
        }),
      );
      expect(JSON.stringify(adminActivity.appendRead.mock.calls)).not.toContain(
        'alice@example.com',
      );
    });

    it('findAll > given an audit write failure > then the list does not succeed', async () => {
      adminActivity.appendRead.mockRejectedValueOnce(new Error('mongo down'));
      const req = {
        user: { sub: 'admin-1', email: 'ops@gogocash.com' },
      } as unknown as Request;

      await expect(
        controller.findAll(10, 1, undefined, undefined, req),
      ).rejects.toThrow('mongo down');
    });
  });

  describe('GET /user/balance/me/mycashback/admin/:id', () => {
    it('balanceMyCashbackAdmin > writes a user.balance_viewed audit row for the subject', async () => {
      const req = {
        user: { sub: 'admin-1', email: 'ops@gogocash.com' },
      } as unknown as Request;

      await controller.balanceMyCashbackAdmin('user-9', req);

      expect(userService.getBalanceMyCashback).toHaveBeenCalled();
      expect(adminActivity.appendRead).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'user.balance_viewed',
          entity_type: 'user',
          entity_id: 'user-9',
        }),
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Authorization wiring (V-4). GET /user/balance/me/mycashback/admin/:id had
  // NO guard, so anyone could read ANY user's cashback balance + use the route
  // as an existence oracle by ObjectId. Pin the guard so a future edit dropping
  // it fails CI instead of silently re-opening the leak.
  // ---------------------------------------------------------------------------
  describe('authorization wiring (V-4)', () => {
    const proto = UserController.prototype as unknown as Record<
      string,
      unknown
    >;
    const guardsOf = (method: string): unknown[] =>
      (Reflect.getMetadata(
        '__guards__',
        proto[method] as object,
      ) as unknown[]) ?? [];

    it('balanceMyCashbackAdmin > is protected by AuthAdminGuard (no unauthenticated balance/PII leak)', () => {
      expect(guardsOf('balanceMyCashbackAdmin')).toContain(AuthAdminGuard);
    });

    it('balanceMyCashback (self) > stays protected by FirebaseAuthGuard', () => {
      expect(guardsOf('balanceMyCashback')).toContain(FirebaseAuthGuard);
    });

    it.each([
      'requestMyCashbackEmailClaim',
      'verifyMyCashbackEmailClaim',
      'claimMyCashbackByPhone',
    ])(
      '%s > authenticates first, then rejects before DTO validation',
      (method) => {
        expect(guardsOf(method)).toEqual([
          FirebaseAuthGuard,
          TermsAcceptanceGuard,
          MyCashbackLinkingClosedGuard,
        ]);
      },
    );
  });

  describe('PATCH /user/:id', () => {
    it('update > given a different user id in the URL > then it edits the callers own record, not the targeted one (no IDOR)', async () => {
      const selfId = new Types.ObjectId();
      const req = { user: { sub: selfId.toString() } } as unknown as Request;

      await controller.update(
        '0123456789abcdef01234567', // a DIFFERENT user's id
        { username: 'x' } as never,
        req,
      );

      // Must route through the allowlisted self-service path with the caller's
      // own id, never the attacker-supplied param id.
      expect(userService.updateProfile).toHaveBeenCalledTimes(1);
      const calledId = userService.updateProfile.mock
        .calls[0][0] as Types.ObjectId;
      expect(calledId.toString()).toBe(selfId.toString());
      expect(calledId.toString()).not.toBe('0123456789abcdef01234567');
    });
  });

  describe('PATCH /user/locale', () => {
    it('updateLocale > given a body locale > then it writes the TOKEN subject, not a body id', async () => {
      const selfId = new Types.ObjectId().toString();
      const req = {
        user: { sub: selfId },
        // A hostile client may add anything; only the token subject is read.
        body: { _id: '0123456789abcdef01234567' },
      } as unknown as Request;

      await expect(
        controller.updateLocale(req, { locale: 'th' } as never),
      ).resolves.toEqual({ locale: 'th' });

      expect(userService.updateLocale).toHaveBeenCalledWith(selfId, 'th');
    });

    it('updateLocale > given no token subject > then it passes no identity for the service to reject', async () => {
      const req = { user: undefined } as unknown as Request;

      await controller.updateLocale(req, { locale: 'en' } as never);

      // Empty string rather than a fallback identity: the service rejects it as
      // an invalid id, so a request without a verified subject can never write
      // to someone's document.
      expect(userService.updateLocale).toHaveBeenCalledWith('', 'en');
    });

    it('updateLocale > is registered BEFORE the :id wildcard so the route is reachable', () => {
      // Nest resolves in declaration order. If `locale` moved below `@Patch(':id')`,
      // every locale sync would silently be handled by the profile updater.
      const methods = Object.getOwnPropertyNames(UserController.prototype);
      expect(methods.indexOf('updateLocale')).toBeLessThan(
        methods.indexOf('update'),
      );
    });
  });

  describe('POST /user/profile/avatar', () => {
    it('uploadProfileAvatar > given a non-image file > then rejects with BadRequestException', async () => {
      const req = {
        user: { sub: new Types.ObjectId().toString() },
      } as unknown as Request;

      await expect(
        controller.uploadProfileAvatar(req, {
          mimetype: 'application/pdf',
        } as Express.Multer.File),
      ).rejects.toThrow(BadRequestException);
      expect(userService.uploadProfileAvatar).not.toHaveBeenCalled();
    });

    it('uploadProfileAvatar > given an image file > then returns avatar_url from the service', async () => {
      const id = new Types.ObjectId();
      const req = { user: { sub: id.toString() } } as unknown as Request;
      userService.uploadProfileAvatar.mockResolvedValue({
        avatar_url: 'local-media:avatar.jpg',
      });

      await expect(
        controller.uploadProfileAvatar(req, {
          mimetype: 'image/jpeg',
        } as Express.Multer.File),
      ).resolves.toEqual({ avatar_url: 'local-media:avatar.jpg' });

      expect(userService.uploadProfileAvatar).toHaveBeenCalledWith(
        expect.any(Types.ObjectId),
        expect.objectContaining({ mimetype: 'image/jpeg' }),
      );
    });
  });

  describe('GET /user/profile/avatar/stream', () => {
    it('streamProfileAvatar > given empty ref > then rejects with BadRequestException', async () => {
      const req = {
        user: { sub: new Types.ObjectId().toString() },
      } as unknown as Request;
      const res = { setHeader: jest.fn() } as unknown as Response;

      await expect(
        controller.streamProfileAvatar(req, '', res),
      ).rejects.toThrow(BadRequestException);
      expect(userService.streamProfileAvatar).not.toHaveBeenCalled();
    });

    it('streamProfileAvatar > given a stored ref > then pipes the stream with content type', async () => {
      const id = new Types.ObjectId();
      const req = { user: { sub: id.toString() } } as unknown as Request;
      const pipe = jest.fn();
      userService.streamProfileAvatar.mockResolvedValue({
        contentType: 'image/png',
        stream: { pipe },
      });

      const res = {
        setHeader: jest.fn(),
      } as unknown as Response;

      await controller.streamProfileAvatar(req, 'local-media:avatar.png', res);

      expect(userService.streamProfileAvatar).toHaveBeenCalledWith(
        expect.any(Types.ObjectId),
        'local-media:avatar.png',
      );
      expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'image/png');
      expect(pipe).toHaveBeenCalledWith(res);
    });
  });

  /**
   * #2739 — the client reports opens, because the server cannot see them.
   *
   * `GET /user/referrer/:code` re-fires from persisted state on every
   * auth-screen mount, so counting card reads counted mounts; and the route
   * never receives the link shape, so LINE arrivals were filed as `ref`.
   */
  describe('POST /user/referral-link-open', () => {
    /*
     * The consent id arrives on the install header the whole app already sends.
     * It reaches the service raw because only a consent LOOKUP may use it; what
     * gets written down is the view id derived beside it.
     */
    it('takes the install identity off the headers, not the body', async () => {
      await controller.recordReferralLinkOpen(
        { value: 'K7M2QX', link_shape: 'ref' },
        beaconRequest(),
      );

      const [call] = userService.recordReferralLinkOpen.mock.calls[0];
      expect(call.consentId).toBe(BEACON_CONSENT_ID);
      expect(call.userAgent).toContain('iPhone');
      expect(call.viewId).toEqual(expect.stringMatching(/^c:/));
    });

    /*
     * An unauthenticated caller must not be able to name itself. A consent id
     * in the body is a claim about who you are on an open endpoint, and the one
     * claim that would hand the claimant the full behavioural trail.
     */
    it('ignores an identity the body tries to assert', async () => {
      await controller.recordReferralLinkOpen(
        {
          value: 'K7M2QX',
          link_shape: 'ref',
          consentId: 'c_forged_aaaaaaaaaaaa',
          viewId: 'c:forged',
        } as never,
        beaconRequest(),
      );

      const [call] = userService.recordReferralLinkOpen.mock.calls[0];
      expect(call.consentId).toBe(BEACON_CONSENT_ID);
      expect(call.viewId).not.toBe('c:forged');
    });

    it('sends no identity at all when the caller sends no consent header', async () => {
      await controller.recordReferralLinkOpen(
        { value: 'K7M2QX', link_shape: 'ref' },
        { headers: {} } as never,
      );

      const [call] = userService.recordReferralLinkOpen.mock.calls[0];
      expect(call.consentId).toBeNull();
      expect(call.viewId).toBeNull();
    });

    it('forwards the value and the shape only the client can know', async () => {
      await controller.recordReferralLinkOpen(
        { value: 'K7M2QX', link_shape: 'liff_state' },
        beaconRequest(),
      );

      expect(userService.recordReferralLinkOpen).toHaveBeenCalledWith(
        expect.objectContaining({
          value: 'K7M2QX',
          linkShape: 'liff_state',
        }),
      );
    });

    /**
     * Whether a code matches a member is the server's own fact, and the most
     * valuable column in the table — a run of `false` on one code means that
     * code is dead in the wild. Accepting it from an unauthenticated body would
     * let anyone write whichever answer they liked into the funnel.
     */
    it('ignores a resolved flag supplied by the caller', async () => {
      await controller.recordReferralLinkOpen(
        { value: 'ZZZZZZ', link_shape: 'ref', resolved: true } as never,
        beaconRequest(),
      );

      expect(userService.recordReferralLinkOpen).toHaveBeenCalledWith(
        expect.not.objectContaining({ resolved: expect.anything() }),
      );
    });

    it('drops a shape outside the contract rather than passing it through', async () => {
      await controller.recordReferralLinkOpen(
        { value: 'K7M2QX', link_shape: 'qr_poster' },
        beaconRequest(),
      );

      expect(userService.recordReferralLinkOpen).toHaveBeenCalledWith(
        expect.objectContaining({ linkShape: null }),
      );
    });

    /*
     * A beacon, not a query. The friend is mid-signup; a funnel write must not
     * be able to show them an error, and must not tell a caller anything about
     * whether a code exists.
     */
    it('answers with nothing useful, even when the service throws', async () => {
      userService.recordReferralLinkOpen.mockRejectedValueOnce(
        new Error('mongo unreachable'),
      );

      await expect(
        controller.recordReferralLinkOpen(
          { value: 'K7M2QX', link_shape: 'ref' },
          beaconRequest(),
        ),
      ).resolves.toEqual({ recorded: true });
    });

    it('is public and rate limited, like the landing card beside it', () => {
      const guards =
        (Reflect.getMetadata(
          '__guards__',
          UserController.prototype.recordReferralLinkOpen as object,
        ) as unknown[]) ?? [];

      // Unauthenticated by necessity: the friend has no account yet. The
      // limiter is therefore the only thing standing in front of it.
      expect(guards).not.toContain(FirebaseAuthGuard);
      expect(guards.length).toBeGreaterThan(0);
    });
  });
});
