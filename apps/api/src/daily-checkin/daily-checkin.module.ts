import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { RewardedAdsDoubleModule } from 'src/ads/rewarded-ads-double.module';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { DAILY_CHECKIN_MEMBER_PORT_PROVIDER } from './daily-checkin-member.mongo.adapter';
import {
  DAILY_CHECKIN_STORE_PORT_PROVIDER,
  POINT_STORE_PORT_PROVIDER,
} from './daily-checkin-store.providers';
import { DailyCheckinController } from './daily-checkin.controller';
import { DailyCheckinService } from './daily-checkin.service';
import {
  DailyCheckinFence,
  DailyCheckinFenceSchema,
} from './schemas/daily-checkin-fence.schema';
import {
  DailyCheckin,
  DailyCheckinSchema,
} from './schemas/daily-checkin.schema';

/**
 * Daily Rewards. Imported by AppModule.
 *
 * Production port (design mix): v2's module also provides the Day-7 coupon
 * issuer (`DailyCheckinCouponIssuer`, writes withdraw-fee coupons), its D8
 * budget alert and a read-only `RewardedAdPermit` model for the ad boost.
 * The coupon issuer and alert are not ported; the boost is read through
 * `RewardedAdsDoubleModule` (the rewarded-ad double, read side only). Beside
 * it the module registers only the check-in rows, the Point schema the Point
 * port's adapter reads and writes in the claim's transaction, and the users its
 * member port reads to refuse a deleted member (#6403 Part 8r). The PDPA side lives in
 * `DailyCheckinDataModule`, so PdpaModule and UserModule never mount the
 * routes.
 *
 * The claim's three ports (the transaction, the check-in rows and the Point
 * row) follow `DATA_STORE` together: MongoDB unless it is `postgres`, then
 * all three on the one Postgres pool (`daily-checkin-store.providers.ts`).
 * The member port stays on MongoDB, where the users are.
 */
@Module({
  imports: [
    DataAccessModule,
    RewardedAdsDoubleModule,
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    MongooseModule.forFeature([
      { name: DailyCheckin.name, schema: DailyCheckinSchema },
      { name: DailyCheckinFence.name, schema: DailyCheckinFenceSchema },
      { name: Point.name, schema: PointSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [DailyCheckinController],
  providers: [
    DailyCheckinService,
    DAILY_CHECKIN_MEMBER_PORT_PROVIDER,
    DAILY_CHECKIN_STORE_PORT_PROVIDER,
    POINT_STORE_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    FirebaseAuthGuard,
    RateLimitGuard,
  ],
})
export class DailyCheckinModule {}
