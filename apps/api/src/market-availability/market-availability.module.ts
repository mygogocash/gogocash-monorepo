import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from '../admin/activity/admin-activity.module';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import {
  LegalDocument,
  LegalDocumentSchema,
} from '../legal-documents/schemas/legal-document.schema';
import { FeeRate, FeeRateSchema } from '../withdraw/schemas/feeRate.schema';
import { AdminMarketAvailabilityController } from './admin-market-availability.controller';
import { MarketAvailabilityService } from './market-availability.service';
import {
  MarketAvailabilityEntry,
  MarketAvailabilityEntrySchema,
} from './schemas/market-availability.schema';

/**
 * One admin controller and one service. The service is exported because the
 * withdraw gate and registration placement will read it once the source of
 * truth moves off env — see the rollout note in `market-availability.ts`.
 */
@Module({
  imports: [
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    MongooseModule.forFeature([
      {
        name: MarketAvailabilityEntry.name,
        schema: MarketAvailabilityEntrySchema,
      },
      // Read-only, for the readiness report: does each market actually have a
      // withdrawal fee rule, and does it carry its own legal variants? This
      // module never writes either collection.
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: LegalDocument.name, schema: LegalDocumentSchema },
    ]),
    AdminActivityModule,
  ],
  controllers: [AdminMarketAvailabilityController],
  providers: [MarketAvailabilityService, AuthAdminGuard, RolesGuard],
  exports: [MarketAvailabilityService],
})
export class MarketAvailabilityModule {}
