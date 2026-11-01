import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AppChromeModule } from 'src/app-chrome/app-chrome.module';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { OptionalFirebaseAuthGuard } from 'src/auth/optional-firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { ProductAccessModule } from 'src/product-access/product-access.module';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { CompareController } from './compare.controller';
import { CompareService } from './compare.service';

@Module({
  imports: [
    AppChromeModule,
    ProductAccessModule,
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [CompareController],
  providers: [
    CompareService,
    RateLimitGuard,
    FirebaseAuthGuard,
    OptionalFirebaseAuthGuard,
  ],
})
export class CompareModule {}
