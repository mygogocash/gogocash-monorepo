import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';

import { ProgrammeRulesController } from './programme-rules.controller';
import { PROGRAMME_RULES_PORT_PROVIDER } from './programme-rules.mongo.adapter';
import { ProgrammeRulesService } from './programme-rules.service';
import {
  ProgrammeRulesRecord,
  ProgrammeRulesRecordSchema,
} from './schemas/programme-rules-record.schema';

/**
 * #3130 slice D: dated promotion-rules records per partner programme.
 * Imported by the go-live entry points (AdminModule, BrandModule,
 * InvolveModule for the unhide gate, #3825) and the partner sync seam
 * (AffiliateModule). Depends only on leaf modules, so it adds no import cycle.
 */
@Module({
  imports: [
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    AdminActivityModule,
    AdminScopeModule,
    AdminRoleModule,
    OpsAlertModule,
    MongooseModule.forFeature([
      { name: ProgrammeRulesRecord.name, schema: ProgrammeRulesRecordSchema },
      { name: Offer.name, schema: OfferSchema },
    ]),
  ],
  controllers: [ProgrammeRulesController],
  providers: [
    PROGRAMME_RULES_PORT_PROVIDER,
    ProgrammeRulesService,
    AuthAdminGuard,
    RolesGuard,
  ],
  exports: [ProgrammeRulesService],
})
export class ProgrammeRulesModule {}
