import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { SpendController } from './spend.controller';
import { SpendImportService } from './spend-import.service';
import { SpendService } from './spend.service';
import {
  SpendCategory,
  SpendCategorySchema,
} from './schemas/spend-category.schema';
import {
  SpendImportJob,
  SpendImportJobSchema,
} from './schemas/spend-import-job.schema';
import { SpendTx, SpendTxSchema } from './schemas/spend-tx.schema';
import { SpendWallet, SpendWalletSchema } from './schemas/spend-wallet.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';

/**
 * JwtModule + FirebaseAuthGuard + User model live here: Nest resolves
 * route guards against the controller's host module. Do not import
 * UserModule — UserModule already imports SpendModule for PDPA purge.
 */
@Module({
  imports: [
    LegalDocumentModule,
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: SpendWallet.name, schema: SpendWalletSchema },
      { name: SpendCategory.name, schema: SpendCategorySchema },
      { name: SpendTx.name, schema: SpendTxSchema },
      { name: SpendImportJob.name, schema: SpendImportJobSchema },
      { name: Offer.name, schema: OfferSchema },
    ]),
  ],
  controllers: [SpendController],
  providers: [
    SpendService,
    SpendImportService,
    RateLimitGuard,
    FirebaseAuthGuard,
  ],
  exports: [SpendImportService, SpendService],
})
export class SpendModule {}
