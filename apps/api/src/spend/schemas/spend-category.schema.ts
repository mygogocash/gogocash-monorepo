import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export type SpendCategoryDocument = HydratedDocument<SpendCategory>;

@Schema({ collection: 'spend_categories', timestamps: true, autoIndex: false })
export class SpendCategory {
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true, index: true })
  user_id: Types.ObjectId;

  @Prop({ type: String, required: true, trim: true })
  name: string;

  @Prop({ type: String, enum: ['expense', 'income'], required: true })
  type: 'expense' | 'income';

  @Prop({ type: String, default: 'manual' })
  source: string;
}

export const SpendCategorySchema = SchemaFactory.createForClass(SpendCategory);
SpendCategorySchema.index({ user_id: 1, name: 1, type: 1 }, { unique: true });
