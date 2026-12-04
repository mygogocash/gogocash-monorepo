import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { DataAccessModule } from 'src/data-access/data-access.module';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';

import {
  UserAdmin,
  UserAdminSchema,
} from '../user-admin/schemas/user-admin.schema';
import { AdminRoleRecord, AdminRoleRecordSchema } from './admin-role.schema';
import { AdminRoleService } from './admin-role.service';
import { ADMIN_ROLES_PORT_PROVIDER } from './admin-roles.mongo.adapter';

@Module({
  imports: [
    DataAccessModule,
    MongooseModule.forFeature([
      { name: AdminRoleRecord.name, schema: AdminRoleRecordSchema },
      // Holder counts for adminCount / delete-in-use (#4262).
      { name: UserAdmin.name, schema: UserAdminSchema },
    ]),
  ],
  // The catalog behind the roles port (#6402 Part 18); a change and its
  // activity row in one transaction (#5862 R-M2).
  providers: [
    AdminRoleService,
    ADMIN_ROLES_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
  ],
  exports: [AdminRoleService],
})
export class AdminRoleModule {}
