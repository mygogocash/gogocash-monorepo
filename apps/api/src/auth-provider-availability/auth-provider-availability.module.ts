import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from '../admin/activity/admin-activity.module';
import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { DataAccessModule } from '../data-access/data-access.module';
import { createStorePortProvider } from '../data-access/postgres/store-provider';
import { TRANSACTION_PORT_PROVIDER } from '../data-access/transaction.mongo.adapter';
import { AdminAuthProviderAvailabilityController } from './admin-auth-provider-availability.controller';
import { MongoAuthProviderAvailabilityAdapter } from './auth-provider-availability.mongo.adapter';
import { AuthProviderAvailabilityController } from './auth-provider-availability.controller';
import { AuthProviderAvailabilityPort } from './auth-provider-availability.port';
import { PostgresAuthProviderAvailabilityAdapter } from './auth-provider-availability.postgres.adapter';
import { AuthProviderAvailabilityService } from './auth-provider-availability.service';
import {
  AuthProviderAvailabilityEntry,
  AuthProviderAvailabilityEntrySchema,
} from './schemas/auth-provider-availability.schema';

/**
 * Two controllers, one service: the admin surface that writes the matrix and
 * the unauthenticated surface every client reads at startup. They are separate
 * controllers because their authorization differs absolutely — one is behind
 * superadmin, the other must be reachable before anyone can sign in.
 */
@Module({
  imports: [
    DataAccessModule,
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    MongooseModule.forFeature([
      {
        name: AuthProviderAvailabilityEntry.name,
        schema: AuthProviderAvailabilityEntrySchema,
      },
    ]),
    AdminActivityModule,
    AdminScopeModule,
  ],
  controllers: [
    AdminAuthProviderAvailabilityController,
    AuthProviderAvailabilityController,
  ],
  providers: [
    ...createStorePortProvider(
      AuthProviderAvailabilityPort,
      MongoAuthProviderAvailabilityAdapter,
      (pool) => new PostgresAuthProviderAvailabilityAdapter(pool),
    ),
    TRANSACTION_PORT_PROVIDER,
    AuthProviderAvailabilityService,
    AuthAdminGuard,
    RolesGuard,
  ],
  exports: [AuthProviderAvailabilityService],
})
export class AuthProviderAvailabilityModule {}
