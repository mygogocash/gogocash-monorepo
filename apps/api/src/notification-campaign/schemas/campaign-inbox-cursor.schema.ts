import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type CampaignInboxCursorDocument = HydratedDocument<CampaignInboxCursor>;

/**
 * How far a member has read their "GoGoCash updates" feed.
 *
 * One row per member. Items delivered at or before `read_through_at` are read.
 * Written with `$max`, so the cursor only moves forward and a replayed or
 * out-of-order read request cannot mark newer items unread again.
 */
@Schema({
  timestamps: true,
  collection: 'campaign_inbox_cursors',
  autoIndex: false,
  autoCreate: false,
})
export class CampaignInboxCursor {
  @Prop({ type: Types.ObjectId, required: true, immutable: true, ref: 'User' })
  user_id: Types.ObjectId;

  @Prop({ type: Date, required: true })
  read_through_at: Date;
}

export const CampaignInboxCursorSchema =
  SchemaFactory.createForClass(CampaignInboxCursor);

CampaignInboxCursorSchema.index(
  { user_id: 1 },
  { name: 'uniq_campaign_inbox_cursor_user', unique: true },
);
