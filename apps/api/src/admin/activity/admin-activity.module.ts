import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { AdminScopeModule } from '../scope/admin-scope.module';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from './schemas/admin-activity-event.schema';
import { ADMIN_ACTIVITY_PORT_PROVIDER } from './admin-activity.mongo.adapter';
import { AdminActivityService } from './admin-activity.service';
import { AdminActivityController } from './admin-activity.controller';

@Module({
  imports: [
    DataAccessModule,
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    AdminScopeModule,
    MongooseModule.forFeature([
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
  ],
  controllers: [AdminActivityController],
  providers: [
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    AuthAdminGuard,
    RolesGuard,
    RateLimitGuard,
  ],
  exports: [AdminActivityService],
})
export class AdminActivityModule {}
