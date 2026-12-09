import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { DataAccessModule } from 'src/data-access/data-access.module';

import {
  UserAdmin,
  UserAdminSchema,
} from '../user-admin/schemas/user-admin.schema';
import { AdminRegion, AdminRegionSchema } from './admin-region.schema';
import { ADMIN_SCOPE_PORT_PROVIDER } from './admin-scope.mongo.adapter';
import { AdminScopeService } from './admin-scope.service';

@Module({
  imports: [
    DataAccessModule,
    MongooseModule.forFeature([
      { name: AdminRegion.name, schema: AdminRegionSchema },
      { name: UserAdmin.name, schema: UserAdminSchema },
    ]),
  ],
  // The regions and the stored admin behind the scope port (#6402 Part 18b).
  // The models stay exported: the countries adapter reads AdminRegion.
  providers: [AdminScopeService, ADMIN_SCOPE_PORT_PROVIDER],
  exports: [AdminScopeService, MongooseModule],
})
export class AdminScopeModule {}
