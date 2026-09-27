import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { DailyCheckinModule } from 'src/daily-checkin/daily-checkin.module';
import { PointModule } from 'src/point/point.module';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { RewardedAdsController } from './rewarded-ads.controller';
import { RewardedAdsService } from './rewarded-ads.service';
import { RewardedAdsSsvVerifier } from './rewarded-ads-ssv-verifier';
import {
  RewardedAdPermit,
  RewardedAdPermitSchema,
} from './schemas/rewarded-ad-permit.schema';

/**
 * Rewarded ads: the legacy 5-a-day `daily_bonus` and the Daily Rewards boost.
 * DailyCheckinModule supplies `todayBoostQuote`, the claim state a boost
 * permit is issued against. It does not import this module back (it registers
 * the permit schema itself, read-only), so there is no cycle.
 */
@Module({
  imports: [
    PointModule,
    DailyCheckinModule,
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    MongooseModule.forFeature([
      { name: RewardedAdPermit.name, schema: RewardedAdPermitSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [RewardedAdsController],
  providers: [
    RewardedAdsService,
    RewardedAdsSsvVerifier,
    RateLimitGuard,
    FirebaseAuthGuard,
  ],
})
export class RewardedAdsModule {}
