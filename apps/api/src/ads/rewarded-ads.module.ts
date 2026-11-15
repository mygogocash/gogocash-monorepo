import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { PointModule } from 'src/point/point.module';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { REWARDED_AD_PERMIT_PORT_PROVIDER } from './rewarded-ad-permit.mongo.adapter';
import { RewardedAdsController } from './rewarded-ads.controller';
import { RewardedAdsService } from './rewarded-ads.service';
import { RewardedAdsDoubleModule } from './rewarded-ads-double.module';
import { RewardedAdsSsvVerifier } from './rewarded-ads-ssv-verifier';
import {
  RewardedAdPermit,
  RewardedAdPermitSchema,
} from './schemas/rewarded-ad-permit.schema';

@Module({
  imports: [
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
    REWARDED_AD_PERMIT_PORT_PROVIDER,
    RewardedAdsSsvVerifier,
    RateLimitGuard,
    FirebaseAuthGuard,
  ],
})
export class RewardedAdsModule {}
