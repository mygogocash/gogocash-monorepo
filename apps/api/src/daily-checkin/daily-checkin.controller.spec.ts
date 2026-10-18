import {
  BadRequestException,
  HttpException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { GUARDS_METADATA, HTTP_CODE_METADATA } from '@nestjs/common/constants';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RATE_LIMIT_KEY } from 'src/auth/rate-limit.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TERMS_ACCESS_KEY } from 'src/legal-documents/terms-access.decorator';

import { DailyCheckinController } from './daily-checkin.controller';
import { DailyCheckinService } from './daily-checkin.service';

const MEMBER = '64b000000000000000000001';
const KEY = 'daily-checkin:2026-09-27:3f6c1a';

function guardsOf(method: keyof DailyCheckinController): unknown[] {
  return (Reflect.getMetadata(
    GUARDS_METADATA,
    DailyCheckinController.prototype[method],
  ) ?? []) as unknown[];
}

describe('DailyCheckinController', () => {
  const getStatus = jest.fn();
  const getSchedule = jest.fn();
  const claim = jest.fn();
  const controller = new DailyCheckinController({
    getStatus,
    getSchedule,
    claim,
  } as unknown as DailyCheckinService);
  let previous: string | undefined;

  beforeAll(() => {
    previous = process.env.DAILY_CHECKIN_ENABLED;
  });

  beforeEach(() => {
    process.env.DAILY_CHECKIN_ENABLED = '1';
    getStatus.mockReset().mockResolvedValue({ day_key: '2026-09-27' });
    getSchedule.mockReset().mockReturnValue({ days: [], daily_point_cap: 50 });
    claim.mockReset().mockResolvedValue({ replayed: false });
  });

  afterAll(() => {
    if (previous === undefined) delete process.env.DAILY_CHECKIN_ENABLED;
    else process.env.DAILY_CHECKIN_ENABLED = previous;
  });

  describe('route security metadata', () => {
    it.each(['status', 'claim'] as const)(
      '%s runs FirebaseAuthGuard, then TermsAcceptanceGuard, then RateLimitGuard',
      (method) => {
        expect(guardsOf(method)).toEqual([
          FirebaseAuthGuard,
          TermsAcceptanceGuard,
          RateLimitGuard,
        ]);
      },
    );

    it('keeps the guest schedule preview public but rate limited', () => {
      expect(guardsOf('schedule')).toEqual([RateLimitGuard]);
      expect(
        Reflect.getMetadata(
          RATE_LIMIT_KEY,
          DailyCheckinController.prototype.schedule,
        ),
      ).toMatchObject({ windowMs: 60_000, max: 60 });
    });

    // Owner decision 2026-09-27: claiming Daily Rewards needs the latest
    // Terms. Resolved the way TermsAcceptanceGuard resolves it: the handler's
    // own classification first, then the controller's.
    it.each(['status', 'claim'] as const)(
      '%s requires the current Terms (428 when stale)',
      (method) => {
        const classification =
          Reflect.getMetadata(
            TERMS_ACCESS_KEY,
            DailyCheckinController.prototype[method],
          ) ?? Reflect.getMetadata(TERMS_ACCESS_KEY, DailyCheckinController);
        expect(classification).toBe('current_required');
      },
    );

    it('limits status to 30/min and claim to 10/min per member', () => {
      expect(
        Reflect.getMetadata(
          RATE_LIMIT_KEY,
          DailyCheckinController.prototype.status,
        ),
      ).toMatchObject({
        windowMs: 60_000,
        max: 30,
        authenticatedPrincipal: { maxPerClient: expect.any(Number) },
      });
      expect(
        Reflect.getMetadata(
          RATE_LIMIT_KEY,
          DailyCheckinController.prototype.claim,
        ),
      ).toMatchObject({
        windowMs: 60_000,
        max: 10,
        authenticatedPrincipal: { maxPerClient: expect.any(Number) },
      });
    });

    it('answers a claim (and its replay) with 200, not 201', () => {
      expect(
        Reflect.getMetadata(
          HTTP_CODE_METADATA,
          DailyCheckinController.prototype.claim,
        ),
      ).toBe(200);
    });
  });

  describe('kill switch', () => {
    it('answers 404 DAILY_CHECKIN_DISABLED before validating anything when off', async () => {
      delete process.env.DAILY_CHECKIN_ENABLED;
      for (const call of <Array<() => unknown>>[
        () => controller.status({ user: { sub: MEMBER } }),
        () => controller.schedule(),
        () => controller.claim({ user: { sub: MEMBER } }, undefined, {}),
      ]) {
        const error = await Promise.resolve()
          .then(call)
          .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(NotFoundException);
        expect(
          ((error as HttpException).getResponse() as { code?: string }).code,
        ).toBe('DAILY_CHECKIN_DISABLED');
      }
      expect(getStatus).not.toHaveBeenCalled();
      expect(getSchedule).not.toHaveBeenCalled();
      expect(claim).not.toHaveBeenCalled();
    });
  });

  describe('member identity', () => {
    it('takes the member from the session only', async () => {
      await controller.status({ user: { sub: MEMBER } });
      expect(getStatus).toHaveBeenCalledWith(MEMBER);
      await controller.claim({ user: { sub: ` ${MEMBER} ` } }, KEY, {});
      expect(claim).toHaveBeenCalledWith(MEMBER);
    });

    it('refuses a request whose session carries no member', async () => {
      await expect(controller.status({})).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      await expect(
        controller.claim({ user: { sub: '  ' } }, KEY, {}),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(claim).not.toHaveBeenCalled();
    });
  });

  describe('Idempotency-Key', () => {
    it.each([undefined, '', '   '])(
      'requires the header on a claim (%p)',
      async (key) => {
        await expect(
          controller.claim({ user: { sub: MEMBER } }, key, {}),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(claim).not.toHaveBeenCalled();
      },
    );

    it.each(['has space', 'semi;colon', 'x'.repeat(129), 'emoji-✓'])(
      'rejects a malformed key %p',
      async (key) => {
        await expect(
          controller.claim({ user: { sub: MEMBER } }, key, {}),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(claim).not.toHaveBeenCalled();
      },
    );

    it('accepts a UUID-style key and delegates', async () => {
      await expect(
        controller.claim(
          { user: { sub: MEMBER } },
          '0b8f3c1e-8a52-4f4e-9c1f-7f3e2d1c0b9a',
          {},
        ),
      ).resolves.toEqual({ replayed: false });
    });
  });
});
