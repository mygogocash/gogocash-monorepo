import { MODULE_METADATA } from '@nestjs/common/constants';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';

import { DailyCheckinDataModule } from './daily-checkin-data.module';
import { DailyCheckinMemberDataService } from './daily-checkin-member-data.service';
import { DailyCheckinController } from './daily-checkin.controller';
import { DailyCheckinModule } from './daily-checkin.module';
import { DailyCheckinService } from './daily-checkin.service';
import {
  DAILY_CHECKIN_COLLECTION,
  DailyCheckinSchema,
} from './schemas/daily-checkin.schema';

describe('DailyCheckinModule', () => {
  it('wires the controller, the claim service and the guards', () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, DailyCheckinModule),
    ).toEqual([DailyCheckinController]);
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, DailyCheckinModule),
    ).toEqual(
      expect.arrayContaining([
        DailyCheckinService,
        FirebaseAuthGuard,
        RateLimitGuard,
      ]),
    );
  });

  // Production port: v2's Day-7 coupon issuer and its budget alert are not
  // ported (they write withdraw-fee coupons); pin that they stay out.
  it('provides nothing that issues coupons or alerts on them', () => {
    const providers = (
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, DailyCheckinModule) as {
        name: string;
      }[]
    ).map((provider) => provider.name);
    expect(providers).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/Coupon/)]),
    );
  });
});

describe('DailyCheckinDataModule', () => {
  it('exports the member-data service for the PDPA export and erasure, without routes', () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.EXPORTS, DailyCheckinDataModule),
    ).toEqual([DailyCheckinMemberDataService]);
    expect(
      Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, DailyCheckinDataModule),
    ).toBeUndefined();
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
