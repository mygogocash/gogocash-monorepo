import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminRoleRecord, AdminRoleRecordSchema } from './admin-role.schema';
import { AdminRoleService } from './admin-role.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: AdminRoleRecord.name, schema: AdminRoleRecordSchema },
    ]),
  ],
  providers: [AdminRoleService],
  exports: [AdminRoleService],
})
export class AdminRoleModule {}
