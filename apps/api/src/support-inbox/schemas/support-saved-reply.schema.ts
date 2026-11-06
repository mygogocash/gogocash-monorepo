import {
  ADMIN_V2_INBOX_SAVED_REPLY_BODY_MAX_LENGTH,
  ADMIN_V2_INBOX_SAVED_REPLY_TITLE_MAX_LENGTH,
} from '@gogocash/contracts';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

/**
 * #4273 slice 2 (BE-08, page 12): a saved reply, shared by the team across
 * markets. Staff words, not member data. At most
 * `ADMIN_V2_INBOX_SAVED_REPLIES_MAX` exist, so the list needs no index.
 */
@Schema({
  collection: 'support_saved_replies',
  timestamps: true,
  autoIndex: false,
})
export class SupportSavedReply {
  @Prop({
    type: String,
    required: true,
    maxlength: ADMIN_V2_INBOX_SAVED_REPLY_TITLE_MAX_LENGTH,
  })
  title: string;

  @Prop({
    type: String,
    required: true,
    maxlength: ADMIN_V2_INBOX_SAVED_REPLY_BODY_MAX_LENGTH,
  })
  body: string;

  /** The admin who saved it last, as Platform activity names admins. */
  @Prop({ type: String, required: true })
  updated_by_admin_id: string;

  @Prop({ type: String, required: true })
  updated_by_label: string;

  createdAt?: Date;
  updatedAt?: Date;
}

export type SupportSavedReplyDocument = HydratedDocument<SupportSavedReply>;

export const SupportSavedReplySchema =
  SchemaFactory.createForClass(SupportSavedReply);
