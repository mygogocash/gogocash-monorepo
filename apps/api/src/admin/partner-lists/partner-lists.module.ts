import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import {
  PartnerFeedBaseline,
  PartnerFeedBaselineSchema,
} from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';

import { AdminActivityModule } from '../activity/admin-activity.module';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { AdminRoleModule } from '../roles/admin-role.module';
import { RolesGuard } from '../roles.guard';
import { AdminScopeModule } from '../scope/admin-scope.module';
import { PartnerListsController } from './partner-lists.controller';
import { MongoPartnerListsAdapter } from './partner-lists.mongo.adapter';
import { PartnerListsPort } from './partner-lists.port';
import { PostgresPartnerListsAdapter } from './partner-lists.postgres.adapter';
import { PartnerListsService } from './partner-lists.service';

/**
 * #3112 "accept this list": /admin/partner-lists/*. Self-contained, like
 * BrandGroupingModule: its own controller, service and guards. It registers
 * only the `partner_feed_baselines` model (the same connection-bound model
 * the Involve and Optimise syncs use), so it has no way to hide or show a
 * programme. #6402 Part 31: the service reads and writes the baselines
 * through `PartnerListsPort` (its MongoDB adapter is the only holder of the
 * model), and an accept runs in the transaction port, whose store the data
 * access module chooses.
 */
@Module({
  imports: [
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    AdminActivityModule,
    AdminRoleModule,
    AdminScopeModule,
    DataAccessModule,
    MongooseModule.forFeature([
      { name: PartnerFeedBaseline.name, schema: PartnerFeedBaselineSchema },
    ]),
  ],
  controllers: [PartnerListsController],
  providers: [
    PartnerListsService,
    ...createStorePortProvider(
      PartnerListsPort,
      MongoPartnerListsAdapter,
      (pool) => new PostgresPartnerListsAdapter(pool),
    ),
    TRANSACTION_PORT_PROVIDER,
    AuthAdminGuard,
    RolesGuard,
  ],
})
export class PartnerListsModule {}
