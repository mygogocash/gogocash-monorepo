import { ADMIN_V2_INBOX_NOTE_MAX_LENGTH } from '@gogocash/contracts';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

import { SUPPORT_MEMBER_NOTE_INDEXES } from '../support-inbox-indexes';

/**
 * #4273 slice 2 (BE-08, page 12): a note for admins about a member, seen in
 * all their chats. The words are free text about a member: admins with
 * `inbox:view` in the member's markets read them (each read is logged), they
 * join the member's data export without the author, are deleted with the
 * member, and are never logged. How long they are kept is set in the PDPA
 * review (#4393, Phase 6 gate).
 */
@Schema({
  collection: 'support_member_notes',
  timestamps: true,
  autoIndex: false,
})
export class SupportMemberNote {
  // The schema type: `@Prop({ type: Types.ObjectId })` builds a Mixed path,
  // which casts nothing and would store a string id as a string.
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  user_id: Types.ObjectId;

  @Prop({
    type: String,
    required: true,
    maxlength: ADMIN_V2_INBOX_NOTE_MAX_LENGTH,
  })
  text: string;

  /** The admin who wrote it, as Platform activity names admins. */
  @Prop({ type: String, required: true })
  author_id: string;

  @Prop({ type: String, required: true })
  author_label: string;

  createdAt?: Date;
  updatedAt?: Date;
}

export type SupportMemberNoteDocument = HydratedDocument<SupportMemberNote>;

export const SupportMemberNoteSchema =
  SchemaFactory.createForClass(SupportMemberNote);
for (const spec of SUPPORT_MEMBER_NOTE_INDEXES) {
  SupportMemberNoteSchema.index({ ...spec.keys }, { ...(spec.options ?? {}) });
}
