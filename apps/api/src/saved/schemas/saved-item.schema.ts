import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export const SAVED_ITEM_COLLECTION = 'saved_items';

/** What a member can save. A shop ref is `String(InvolveShop.shopId)`. */
export const SAVED_ITEM_KINDS = ['shop', 'product'] as const;
export type SavedItemKind = (typeof SAVED_ITEM_KINDS)[number];

export type SavedItemDocument = HydratedDocument<SavedItem>;

@Schema({ collection: SAVED_ITEM_COLLECTION, timestamps: true })
export class SavedItem {
  @Prop({ type: Types.ObjectId, required: true, ref: 'User' })
  user_id!: Types.ObjectId;

  @Prop({ type: String, required: true, enum: SAVED_ITEM_KINDS })
  kind!: SavedItemKind;

  @Prop({ type: String, required: true })
  ref!: string;

  createdAt?: Date;
  updatedAt?: Date;
}

export const SavedItemSchema = SchemaFactory.createForClass(SavedItem);

// autoIndex stays on: a new, empty collection whose unique fence must exist
// before the first save (same choice as `daily_checkins`). The fence is what
// makes PUT idempotent under a double tap: the loser's E11000 is a success.
SavedItemSchema.index(
  { user_id: 1, kind: 1, ref: 1 },
  { name: 'uniq_saved_item_user_kind_ref_v1', unique: true },
);

// GET /saved/{kind} pages newest first; also serves the per-kind cap count.
SavedItemSchema.index(
  { user_id: 1, kind: 1, createdAt: -1 },
  { name: 'saved_item_user_kind_created_v1' },
);
