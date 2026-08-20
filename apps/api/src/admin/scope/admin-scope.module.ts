import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import {
  UserAdmin,
  UserAdminSchema,
} from '../user-admin/schemas/user-admin.schema';
import { AdminRegion, AdminRegionSchema } from './admin-region.schema';
import { AdminScopeService } from './admin-scope.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: AdminRegion.name, schema: AdminRegionSchema },
      { name: UserAdmin.name, schema: UserAdminSchema },
    ]),
  ],
  providers: [AdminScopeService],
  exports: [AdminScopeService, MongooseModule],
})
export class AdminScopeModule {}
