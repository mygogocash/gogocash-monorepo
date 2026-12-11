import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { PointModule } from 'src/point/point.module';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoRewardedAdPermitAdapter } from './rewarded-ad-permit.mongo.adapter';
import { RewardedAdPermitPort } from './rewarded-ad-permit.port';
import { PostgresRewardedAdPermitAdapter } from './rewarded-ad-permit.postgres.adapter';
import { RewardedAdsController } from './rewarded-ads.controller';
import { RewardedAdsSettlementCron } from './rewarded-ads-settlement.cron';
import { RewardedAdsService } from './rewarded-ads.service';
import { RewardedAdsDoubleModule } from './rewarded-ads-double.module';
import { RewardedAdsSsvVerifier } from './rewarded-ads-ssv-verifier';
import {
  RewardedAdPermit,
  RewardedAdPermitSchema,
} from './schemas/rewarded-ad-permit.schema';

@Module({
  imports: [
    DataAccessModule,
    PointModule,
    RewardedAdsDoubleModule,
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    MongooseModule.forFeature([
      { name: RewardedAdPermit.name, schema: RewardedAdPermitSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [RewardedAdsController],
  providers: [
    RewardedAdsService,
    RewardedAdsSettlementCron,
    ...createStorePortProvider(
      RewardedAdPermitPort,
      MongoRewardedAdPermitAdapter,
      (pool) => new PostgresRewardedAdPermitAdapter(pool),
    ),
    RewardedAdsSsvVerifier,
    RateLimitGuard,
    FirebaseAuthGuard,
  ],
})
export class RewardedAdsModule {}
