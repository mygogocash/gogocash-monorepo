import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';

import { RejectionReasonAdminController } from './rejection-reason-admin.controller';
import { RejectionReasonService } from './rejection-reason.service';
import {
  RejectionReasonNoteMap,
  RejectionReasonNoteMapSchema,
} from './schemas/rejection-reason-note-map.schema';
import {
  UnmappedRejectionNote,
  UnmappedRejectionNoteSchema,
} from './schemas/unmapped-rejection-note.schema';

@Module({
  imports: [
    // AuthAdminGuard on the HQ controller injects JwtService (admin secret).
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    AdminScopeModule,
    MongooseModule.forFeature([
      {
        name: UnmappedRejectionNote.name,
        schema: UnmappedRejectionNoteSchema,
      },
      {
        name: RejectionReasonNoteMap.name,
        schema: RejectionReasonNoteMapSchema,
      },
    ]),
  ],
  controllers: [RejectionReasonAdminController],
  providers: [RejectionReasonService, AuthAdminGuard, RolesGuard],
  exports: [RejectionReasonService],
})
export class RejectionReasonModule {}
