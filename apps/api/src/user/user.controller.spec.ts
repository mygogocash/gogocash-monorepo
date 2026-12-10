import 'reflect-metadata';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';
import sharp from 'sharp';
import { crc32, deflateSync } from 'node:zlib';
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
    findPendingDeletions: jest.fn().mockResolvedValue({
      data: [{ _id: 'bbbbbbbbbbbbbbbbbbbbbbbb' }],
      pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
      truncated: false,
    }),
    getBalanceMyCashback: jest.fn().mockResolvedValue({ available: 0 }),
    getReferrerCard: jest.fn().mockResolvedValue(null),
    recordReferralLinkOpen: jest.fn().mockResolvedValue(undefined),
    nameMyInviter: jest.fn().mockResolvedValue({ named: true }),
    ownReferralBonusEligible: jest.fn().mockResolvedValue(false),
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
        // #5862 R-L7: no scope service is a 403 now; this admin is head
        // office.
        {
          provide: AdminScopeService,
          useValue: { resolveFromRequest: jest.fn(async () => HQ_ACCESS) },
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

    // Founder, 10 Dec 2026: the admin's deletion requests list.
    describe('given deletion=pending', () => {
      const req = {
        user: { sub: 'admin-1', email: 'ops@gogocash.com' },
      } as unknown as Request;

      it('findAll > then it serves the pending deletions with the admin scope, not the whole list', async () => {
        const result = await controller.findAll(
          10,
          2,
          'ann',
          'TH',
          req,
          'pending',
        );

        expect(userService.findPendingDeletions).toHaveBeenCalledWith(
          2,
          10,
          'ann',
          'TH',
          HQ_ACCESS,
        );
        expect(userService.findAll).not.toHaveBeenCalled();
        expect(result).toEqual(expect.objectContaining({ truncated: false }));
      });

      it('findAll > then it writes one read row naming the members it showed', async () => {
        await controller.findAll(10, 1, undefined, undefined, req, 'pending');

        expect(adminActivity.appendRead).toHaveBeenCalledTimes(1);
        expect(adminActivity.appendRead).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'user.list_viewed',
            entity_type: 'user',
            summary: 'Viewed account deletion requests',
            metadata: expect.objectContaining({
              subject_ids: ['bbbbbbbbbbbbbbbbbbbbbbbb'],
            }),
          }),
        );
      });

      it('findAll > given an audit write failure > then the list does not succeed', async () => {
        adminActivity.appendRead.mockRejectedValueOnce(new Error('mongo down'));

        await expect(
          controller.findAll(10, 1, undefined, undefined, req, 'pending'),
        ).rejects.toThrow('mongo down');
      });

      it('findAll > given any other deletion value > then it refuses instead of serving every member', async () => {
        await expect(
          controller.findAll(10, 1, undefined, undefined, req, 'pendng'),
        ).rejects.toThrow(BadRequestException);
        expect(userService.findAll).not.toHaveBeenCalled();
        expect(userService.findPendingDeletions).not.toHaveBeenCalled();
        expect(adminActivity.appendRead).not.toHaveBeenCalled();
      });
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
    const reqFor = (id = new Types.ObjectId()) =>
      ({ user: { sub: id.toString() } }) as unknown as Request;
    const upload = (
      buffer: Buffer | undefined,
      mimetype: string,
      originalname = 'avatar.bin',
    ) =>
      ({
        buffer,
        mimetype,
        originalname,
        size: buffer?.length ?? 0,
      }) as Express.Multer.File;
    const solid = (format: 'jpeg' | 'png' | 'webp' | 'gif') =>
      sharp({
        create: {
          width: 8,
          height: 6,
          channels: 3,
          background: { r: 200, g: 40, b: 40 },
        },
      })
        .toFormat(format)
        .toBuffer();
    const storedFile = (): Express.Multer.File =>
      userService.uploadProfileAvatar.mock.calls[0][1];

    it('uploadProfileAvatar > given a non-image file > then rejects with BadRequestException', async () => {
      await expect(
        controller.uploadProfileAvatar(reqFor(), {
          mimetype: 'application/pdf',
        } as Express.Multer.File),
      ).rejects.toThrow(BadRequestException);
      expect(userService.uploadProfileAvatar).not.toHaveBeenCalled();
    });

    it('uploadProfileAvatar > given a JPEG > then stores a re-encoded WebP and returns avatar_url', async () => {
      userService.uploadProfileAvatar.mockResolvedValue({
        avatar_url: 'local-media:avatar.webp',
      });

      await expect(
        controller.uploadProfileAvatar(
          reqFor(),
          upload(await solid('jpeg'), 'image/jpeg', 'me.jpg'),
        ),
      ).resolves.toEqual({ avatar_url: 'local-media:avatar.webp' });

      expect(userService.uploadProfileAvatar).toHaveBeenCalledWith(
        expect.any(Types.ObjectId),
        expect.objectContaining({ mimetype: 'image/webp' }),
      );
      const stored = storedFile();
      expect(stored.originalname).toBe('me.webp');
      expect(stored.size).toBe(stored.buffer.length);
      const meta = await sharp(stored.buffer).metadata();
      expect(meta.format).toBe('webp');
      expect([meta.width, meta.height]).toEqual([8, 6]);
    });

    it.each(['png', 'webp'] as const)(
      'uploadProfileAvatar > given a %s > then accepts it',
      async (format) => {
        userService.uploadProfileAvatar.mockResolvedValue({ avatar_url: 'x' });

        await controller.uploadProfileAvatar(
          reqFor(),
          upload(await solid(format), `image/${format}`, `me.${format}`),
        );

        expect(storedFile().mimetype).toBe('image/webp');
      },
    );

    it('uploadProfileAvatar > given PNG bytes with a generic client label > then trusts the bytes', async () => {
      userService.uploadProfileAvatar.mockResolvedValue({ avatar_url: 'x' });

      await controller.uploadProfileAvatar(
        reqFor(),
        upload(await solid('png'), 'application/octet-stream', 'blob'),
      );

      expect(storedFile().mimetype).toBe('image/webp');
    });

    it('uploadProfileAvatar > given SVG markup labelled image/svg+xml > then rejects it', async () => {
      const svg = Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>',
        'utf8',
      );

      await expect(
        controller.uploadProfileAvatar(
          reqFor(),
          upload(svg, 'image/svg+xml', 'a.svg'),
        ),
      ).rejects.toThrow(BadRequestException);
      expect(userService.uploadProfileAvatar).not.toHaveBeenCalled();
    });

    it('uploadProfileAvatar > given SVG markup labelled image/png > then rejects it', async () => {
      const svg = Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg"><rect width="8" height="8"/></svg>',
        'utf8',
      );

      await expect(
        controller.uploadProfileAvatar(
          reqFor(),
          upload(svg, 'image/png', 'a.png'),
        ),
      ).rejects.toThrow(BadRequestException);
      expect(userService.uploadProfileAvatar).not.toHaveBeenCalled();
    });

    it('uploadProfileAvatar > given a GIF > then rejects it', async () => {
      await expect(
        controller.uploadProfileAvatar(
          reqFor(),
          upload(await solid('gif'), 'image/gif', 'a.gif'),
        ),
      ).rejects.toThrow(BadRequestException);
      expect(userService.uploadProfileAvatar).not.toHaveBeenCalled();
    });

    it('uploadProfileAvatar > given a truncated JPEG > then rejects it', async () => {
      const jpeg = await solid('jpeg');

      await expect(
        controller.uploadProfileAvatar(
          reqFor(),
          upload(jpeg.subarray(0, 12), 'image/jpeg', 'a.jpg'),
        ),
      ).rejects.toThrow(BadRequestException);
      expect(userService.uploadProfileAvatar).not.toHaveBeenCalled();
    });

    it('uploadProfileAvatar > given an image over the input pixel cap > then rejects it', async () => {
      // 1-bit greyscale PNG claiming 9000x5000 (45M px) in a few KB.
      const chunk = (type: string, data: Buffer): Buffer => {
        const length = Buffer.alloc(4);
        length.writeUInt32BE(data.length, 0);
        const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
        const checksum = Buffer.alloc(4);
        checksum.writeUInt32BE(crc32(typed) >>> 0, 0);
        return Buffer.concat([length, typed, checksum]);
      };
      const header = Buffer.alloc(13);
      header.writeUInt32BE(9000, 0);
      header.writeUInt32BE(5000, 4);
      header[8] = 1;
      const rows = deflateSync(Buffer.alloc((1 + Math.ceil(9000 / 8)) * 5000), {
        level: 9,
      });
      const bomb = Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', header),
        chunk('IDAT', rows),
        chunk('IEND', Buffer.alloc(0)),
      ]);

      await expect(
        controller.uploadProfileAvatar(
          reqFor(),
          upload(bomb, 'image/png', 'a.png'),
        ),
      ).rejects.toThrow(BadRequestException);
      expect(userService.uploadProfileAvatar).not.toHaveBeenCalled();
    }, 30_000);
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

  describe('POST /user/referral-inviter', () => {
    const FRIEND = '6a78a0fa0b79a708a0801222';
    const req = { user: { sub: FRIEND } } as unknown as Request;

    it.each(['post_signup', 'referral_page'] as const)(
      'given source %s > then the service is told where the answer came from',
      async (source) => {
        await controller.nameMyInviter({ code: 'ABC234', source }, req);

        expect(userService.nameMyInviter).toHaveBeenCalledWith({
          code: 'ABC234',
          source,
          userId: FRIEND,
        });
      },
    );

    it('given no source > then the service gets none and the reply is unchanged', async () => {
      userService.nameMyInviter.mockResolvedValueOnce({
        named: false,
        reason: 'referral_cycle',
      });

      await expect(
        controller.nameMyInviter({ code: 'ABC234' }, req),
      ).resolves.toEqual({ named: false, reason: 'referral_cycle' });
      expect(userService.nameMyInviter).toHaveBeenCalledWith({
        code: 'ABC234',
        source: undefined,
        userId: FRIEND,
      });
      expect(userService.ownReferralBonusEligible).not.toHaveBeenCalled();
    });

    it('given a named answer > then it carries the bearer own bonus eligibility (#3101)', async () => {
      userService.ownReferralBonusEligible.mockResolvedValueOnce(true);

      await expect(
        controller.nameMyInviter({ code: 'ABC234' }, req),
      ).resolves.toEqual({ bonus_eligible: true, named: true, reason: null });
      expect(userService.ownReferralBonusEligible).toHaveBeenCalledWith(FRIEND);
    });
  });
});
