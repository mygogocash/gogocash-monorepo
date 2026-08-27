import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { CompareController } from './compare.controller';
import { CompareService } from './compare.service';

@Module({
  imports: [
    LegalDocumentModule,
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
    ]),
  ],
  controllers: [CompareController],
  providers: [CompareService, RateLimitGuard, FirebaseAuthGuard],
})
export class CompareModule {}
