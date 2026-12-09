import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { CREDIT_SCORES_PORT_PROVIDER } from 'src/admin/credit-scores/credit-scores.mongo.adapter';
import { CreditScoresService } from 'src/admin/credit-scores/credit-scores.service';
import { UserRatingController } from 'src/admin/credit-scores/user-rating.controller';
import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import {
  CreditScoreConfig,
  CreditScoreConfigSchema,
} from 'src/admin/credit-scores/schemas/credit-score-config.schema';
import {
  CreditScoreAudit,
  CreditScoreAuditSchema,
} from 'src/admin/credit-scores/schemas/credit-score-audit.schema';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RevenueCatConfigurationModule } from 'src/customer-billing/revenuecat-configuration.module';
import { DataAccessModule } from 'src/data-access/data-access.module';

/**
 * Customer rating + shared CreditScoresService for admin.
 * Split out of AdminModule so User-facing GET /user/rating does not create
 * an AdminModule ↔ UserModule import cycle.
 *
 * JwtModule + FirebaseAuthGuard must live here: Nest resolves route guards
 * against the controller's host module, not a global AuthModule.
 */
@Module({
  imports: [
    DataAccessModule,
    AdminActivityModule,
    RevenueCatConfigurationModule,
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: Membership.name, schema: MembershipSchema },
      { name: CreditScoreConfig.name, schema: CreditScoreConfigSchema },
      { name: CreditScoreAudit.name, schema: CreditScoreAuditSchema },
    ]),
  ],
  controllers: [UserRatingController],
  // #6402 Part 23a: the service's reads go through `CreditScoresPort`.
  providers: [
    CreditScoresService,
    CREDIT_SCORES_PORT_PROVIDER,
    FirebaseAuthGuard,
  ],
  exports: [CreditScoresService],
})
export class RatingModule {}
