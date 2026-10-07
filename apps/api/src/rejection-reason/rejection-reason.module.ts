import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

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
  providers: [RejectionReasonService],
  exports: [RejectionReasonService],
})
export class RejectionReasonModule {}
