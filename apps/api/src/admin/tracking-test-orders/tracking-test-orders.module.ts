import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from '../activity/admin-activity.module';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { AdminRoleModule } from '../roles/admin-role.module';
import { RolesGuard } from '../roles.guard';
import { AdminScopeModule } from '../scope/admin-scope.module';
import {
  TrackingTestOrder,
  TrackingTestOrderSchema,
} from './schemas/tracking-test-order.schema';
import { TrackingTestOrdersAdminController } from './tracking-test-orders-admin.controller';
import { TrackingTestOrdersService } from './tracking-test-orders.service';
import { TRACKING_TEST_ORDERS_PORT_PROVIDER } from './tracking-test-orders.mongo.adapter';

/**
 * #3133 B4: the admin test-order log, /admin/tracking-test-orders/*.
 * Self-contained like PartnerListsModule: it registers only the
 * tracking_test_orders model.
 */
@Module({
  imports: [
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    AdminActivityModule,
    AdminRoleModule,
    AdminScopeModule,
    MongooseModule.forFeature([
      { name: TrackingTestOrder.name, schema: TrackingTestOrderSchema },
    ]),
  ],
  controllers: [TrackingTestOrdersAdminController],
  providers: [
    TrackingTestOrdersService,
    TRACKING_TEST_ORDERS_PORT_PROVIDER,
    AuthAdminGuard,
    RolesGuard,
  ],
})
export class TrackingTestOrdersModule {}
