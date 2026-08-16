import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from '../admin/activity/admin-activity.module';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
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
    ]),
    AdminActivityModule,
  ],
  controllers: [AdminMarketAvailabilityController],
  providers: [MarketAvailabilityService, AuthAdminGuard, RolesGuard],
  exports: [MarketAvailabilityService],
})
export class MarketAvailabilityModule {}
