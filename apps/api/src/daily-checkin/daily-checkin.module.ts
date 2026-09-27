import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import {
  RewardedAdPermit,
  RewardedAdPermitSchema,
} from 'src/ads/schemas/rewarded-ad-permit.schema';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { DailyCheckinCouponIssuer } from 'src/withdraw/daily-checkin-coupon-issuer';
import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from 'src/withdraw/schemas/withdraw-fee-coupon.schema';

import { DailyCheckinCouponBudgetAlert } from './daily-checkin-coupon-budget-alert';
import { DailyCheckinMemberDataService } from './daily-checkin-member-data.service';
import { DailyCheckinController } from './daily-checkin.controller';
import { DailyCheckinService } from './daily-checkin.service';
import {
  DailyCheckin,
  DailyCheckinSchema,
} from './schemas/daily-checkin.schema';

/**
 * Daily Rewards. Imported by AppModule in the I-api integration slice.
 *
 * Provides the S10 `DailyCheckinCouponIssuer` itself: the issuer writes inside
 * the claim's transaction, so it must share this module's connection and
 * models. `RewardedAdPermit` is registered read-only, for the boost's
 * `claimed` state; the ad-boost slice owns its writes.
 *
 * `OpsAlertModule` supplies the shared ops mailbox for the D8 coupon budget
 * alert (`DailyCheckinCouponBudgetAlert`); it imports nothing from here.
 *
 * Exports the claim service (the ad boost reads `todayBoostQuote`) and the
 * member-data service (PDPA export and account-deletion purge).
 */
@Module({
  imports: [
    AdminActivityModule,
    OpsAlertModule,
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    MongooseModule.forFeature([
      { name: DailyCheckin.name, schema: DailyCheckinSchema },
      { name: Point.name, schema: PointSchema },
      { name: User.name, schema: UserSchema },
      { name: WithdrawFeeCoupon.name, schema: WithdrawFeeCouponSchema },
      { name: RewardedAdPermit.name, schema: RewardedAdPermitSchema },
    ]),
  ],
  controllers: [DailyCheckinController],
  providers: [
    DailyCheckinService,
    DailyCheckinMemberDataService,
    DailyCheckinCouponIssuer,
    DailyCheckinCouponBudgetAlert,
    FirebaseAuthGuard,
    RateLimitGuard,
  ],
  exports: [DailyCheckinService, DailyCheckinMemberDataService],
})
export class DailyCheckinModule {}
