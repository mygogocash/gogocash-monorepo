import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { CountriesModule } from 'src/countries/countries.module';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { MediaModule } from 'src/media/media.module';

import { FloatingWidgetAdminController } from './floating-widget-admin.controller';
import { FloatingWidgetController } from './floating-widget.controller';
import { MongoFloatingWidgetAdapter } from './floating-widget.mongo.adapter';
import { FloatingWidgetPort } from './floating-widget.port';
import { PostgresFloatingWidgetAdapter } from './floating-widget.postgres.adapter';
import { FloatingWidgetService } from './floating-widget.service';
import {
  FloatingWidgetSet,
  FloatingWidgetSetSchema,
} from './schemas/floating-widget-set.schema';

/**
 * v2 Home floating widget (plan S15). Self-contained: registering it on the
 * root AppModule is one import line, owned by the I-api integrator.
 */
@Module({
  imports: [
    DataAccessModule,
    // AuthAdminGuard verifies with JWT_ADMIN_SECRET explicitly; JwtModule
    // supplies its JwtService.
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    MongooseModule.forFeature([
      { name: FloatingWidgetSet.name, schema: FloatingWidgetSetSchema },
    ]),
    AdminActivityModule,
    // RolesGuard resolves custom-role permissions through AdminRoleService.
    AdminRoleModule,
    AdminScopeModule,
    CountriesModule,
    // StoredMediaService (optimise + R2 + archive) for still art;
    // R2ObjectStorageService for byte-identical animated art.
    MediaModule,
  ],
  controllers: [FloatingWidgetController, FloatingWidgetAdminController],
  providers: [
    FloatingWidgetService,
    ...createStorePortProvider(
      FloatingWidgetPort,
      MongoFloatingWidgetAdapter,
      (pool) => new PostgresFloatingWidgetAdapter(pool),
    ),
    TRANSACTION_PORT_PROVIDER,
    AuthAdminGuard,
    RolesGuard,
    RateLimitGuard,
  ],
})
export class FloatingWidgetModule {}
