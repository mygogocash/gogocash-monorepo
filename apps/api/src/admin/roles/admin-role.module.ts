import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import {
  UserAdmin,
  UserAdminSchema,
} from '../user-admin/schemas/user-admin.schema';
import { AdminRoleRecord, AdminRoleRecordSchema } from './admin-role.schema';
import { AdminRoleService } from './admin-role.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: AdminRoleRecord.name, schema: AdminRoleRecordSchema },
      // Holder counts for adminCount / delete-in-use (#4262).
      { name: UserAdmin.name, schema: UserAdminSchema },
    ]),
  ],
  providers: [AdminRoleService],
  exports: [AdminRoleService],
})
export class AdminRoleModule {}
