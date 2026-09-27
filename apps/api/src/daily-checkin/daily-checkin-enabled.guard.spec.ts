import { HttpException, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';

import { classifyRouteSecurity } from 'src/audit/api-route-inventory';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';

import { DAILY_CHECKIN_ENABLED_ENV } from './daily-checkin-enabled';
import { DailyCheckinEnabledGuard } from './daily-checkin-enabled.guard';
import { DailyCheckinController } from './daily-checkin.controller';

describe('DailyCheckinEnabledGuard', () => {
  let previous: string | undefined;

  beforeAll(() => {
    previous = process.env[DAILY_CHECKIN_ENABLED_ENV];
  });

  afterAll(() => {
    if (previous === undefined) delete process.env[DAILY_CHECKIN_ENABLED_ENV];
    else process.env[DAILY_CHECKIN_ENABLED_ENV] = previous;
  });

  it('lets the request through only while the switch is the literal "1"', () => {
    process.env[DAILY_CHECKIN_ENABLED_ENV] = '1';
    expect(new DailyCheckinEnabledGuard().canActivate()).toBe(true);
  });

  it.each([undefined, '0', 'true'])(
    'answers 404 DAILY_CHECKIN_DISABLED while the switch is %p',
    (value) => {
      if (value === undefined) delete process.env[DAILY_CHECKIN_ENABLED_ENV];
      else process.env[DAILY_CHECKIN_ENABLED_ENV] = value;
      let error: unknown;
      try {
        new DailyCheckinEnabledGuard().canActivate();
      } catch (caught: unknown) {
        error = caught;
      }
      expect(error).toBeInstanceOf(NotFoundException);
      expect(
        ((error as HttpException).getResponse() as { code?: string }).code,
      ).toBe('DAILY_CHECKIN_DISABLED');
    },
  );

  it('is the controller-level guard, so Nest runs it before every method guard', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, DailyCheckinController),
    ).toEqual([DailyCheckinEnabledGuard]);
  });

  // The route inventory refuses any guard it cannot classify. The switch is a
  // supplemental guard: it never authenticates, so it must not change a
  // route's classification.
  it('is classified by the route inventory without changing the route class', () => {
    expect(
      classifyRouteSecurity({
        guardMetadata: [
          DailyCheckinEnabledGuard,
          FirebaseAuthGuard,
          TermsAcceptanceGuard,
          RateLimitGuard,
        ],
        rolesMetadata: undefined,
        isPublic: false,
      }),
    ).toEqual({
      classification: 'authenticated',
      guards: [
        'DailyCheckinEnabledGuard',
        'FirebaseAuthGuard',
        'TermsAcceptanceGuard',
        'RateLimitGuard',
      ],
      roles: [],
    });
    expect(
      classifyRouteSecurity({
        guardMetadata: [DailyCheckinEnabledGuard, RateLimitGuard],
        rolesMetadata: undefined,
        isPublic: false,
      }).classification,
    ).toBe('public');
  });
});
