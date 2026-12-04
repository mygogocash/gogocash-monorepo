import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from '../admin/activity/admin-activity.module';
import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import { CountriesModule } from '../countries/countries.module';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import {
  LegalDocument,
  LegalDocumentSchema,
} from '../legal-documents/schemas/legal-document.schema';
import { User, UserSchema } from '../user/schemas/user.schema';
import { FeeRate, FeeRateSchema } from '../withdraw/schemas/feeRate.schema';
import { Withdraw, WithdrawSchema } from '../withdraw/schemas/withdraw.schema';
import { AdminMarketAvailabilityController } from './admin-market-availability.controller';
import { MARKET_AVAILABILITY_PORT_PROVIDER } from './market-availability.mongo.adapter';
import { MarketAvailabilityService } from './market-availability.service';
import { MARKETS_SUMMARY_PORT_PROVIDER } from './markets-summary.mongo.adapter';
import { MarketsSummaryService } from './markets-summary.service';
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
      // module never writes either collection. Only the market-availability
      // adapter injects them (#6396 Part 9).
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: LegalDocument.name, schema: LegalDocumentSchema },
      // Read-only, for the market counts (#4361): members and sign-ups per
      // market, and the withdrawals waiting for review. Never written here.
      // Only the markets-summary adapter injects them (#6396 Part 9).
      { name: User.name, schema: UserSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
    ]),
    AdminActivityModule,
    AdminScopeModule,
    CountriesModule,
  ],
  controllers: [AdminMarketAvailabilityController],
  providers: [
    MARKET_AVAILABILITY_PORT_PROVIDER,
    MarketAvailabilityService,
    MARKETS_SUMMARY_PORT_PROVIDER,
    MarketsSummaryService,
    AuthAdminGuard,
    RolesGuard,
  ],
  exports: [MarketAvailabilityService],
})
export class MarketAvailabilityModule {}
