import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { CreditScoresService } from 'src/admin/credit-scores/credit-scores.service';
import { UserRatingController } from 'src/admin/credit-scores/user-rating.controller';
import {
  CreditScoreConfig,
  CreditScoreConfigSchema,
} from 'src/admin/credit-scores/schemas/credit-score-config.schema';
import {
  CreditScoreAudit,
  CreditScoreAuditSchema,
} from 'src/admin/credit-scores/schemas/credit-score-audit.schema';

/**
 * Customer rating + shared CreditScoresService for admin.
 * Split out of AdminModule so User-facing GET /user/rating does not create
 * an AdminModule ↔ UserModule import cycle.
 */
@Module({
  imports: [
    AdminActivityModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: CreditScoreConfig.name, schema: CreditScoreConfigSchema },
      { name: CreditScoreAudit.name, schema: CreditScoreAuditSchema },
    ]),
  ],
  controllers: [UserRatingController],
  providers: [CreditScoresService],
  exports: [CreditScoresService],
})
export class RatingModule {}
