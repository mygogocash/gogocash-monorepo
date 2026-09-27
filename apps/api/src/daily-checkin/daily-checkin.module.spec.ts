import { MODULE_METADATA } from '@nestjs/common/constants';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { DailyCheckinCouponIssuer } from 'src/withdraw/daily-checkin-coupon-issuer';

import { DailyCheckinCouponBudgetAlert } from './daily-checkin-coupon-budget-alert';
import { DailyCheckinMemberDataService } from './daily-checkin-member-data.service';
import { DailyCheckinController } from './daily-checkin.controller';
import { DailyCheckinModule } from './daily-checkin.module';
import { DailyCheckinService } from './daily-checkin.service';
import {
  DAILY_CHECKIN_COLLECTION,
  DailyCheckinSchema,
} from './schemas/daily-checkin.schema';

describe('DailyCheckinModule', () => {
  it('wires the controller, the claim service, the S10 issuer and the guards', () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, DailyCheckinModule),
    ).toEqual([DailyCheckinController]);
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, DailyCheckinModule),
    ).toEqual(
      expect.arrayContaining([
        DailyCheckinService,
        DailyCheckinMemberDataService,
        DailyCheckinCouponIssuer,
        FirebaseAuthGuard,
        RateLimitGuard,
      ]),
    );
  });

  it('wires the D8 budget alert to the shared ops-alert mailbox', () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, DailyCheckinModule),
    ).toContain(DailyCheckinCouponBudgetAlert);
    expect(
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, DailyCheckinModule),
    ).toContain(OpsAlertModule);
  });

  it('exports what the ad boost (S12) and the PDPA wiring (I-api) consume', () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.EXPORTS, DailyCheckinModule),
    ).toEqual(
      expect.arrayContaining([
        DailyCheckinService,
        DailyCheckinMemberDataService,
      ]),
    );
  });
});

describe('daily_checkins schema', () => {
  it('keeps one row per member per Bangkok day with a unique index', () => {
    expect(DAILY_CHECKIN_COLLECTION).toBe('daily_checkins');
    const indexes = DailyCheckinSchema.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        [
          { user_id: 1, day_key: 1 },
          expect.objectContaining({
            unique: true,
            name: 'uniq_daily_checkin_user_day',
          }),
        ],
        [
          { user_id: 1, createdAt: -1 },
          expect.objectContaining({ name: 'daily_checkin_user_created' }),
        ],
      ]),
    );
  });

  it('bounds the stored cycle day and points', () => {
    const cycleDay = DailyCheckinSchema.path('cycle_day') as unknown as {
      options: { min?: number; max?: number };
    };
    const points = DailyCheckinSchema.path('points') as unknown as {
      options: { min?: number; max?: number };
    };
    expect(cycleDay.options).toMatchObject({ min: 1, max: 7 });
    expect(points.options).toMatchObject({ min: 1, max: 50 });
  });
});
