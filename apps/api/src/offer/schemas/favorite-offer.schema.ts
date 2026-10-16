import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type FavoriteOfferDocument = HydratedDocument<FavoriteOffer>;

@Schema({ timestamps: true })
export class FavoriteOffer {
  @Prop({ type: Types.ObjectId, ref: 'Offer' })
  offer_id: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User' })
  user_id: Types.ObjectId;
}

export const FavoriteOfferSchema = SchemaFactory.createForClass(FavoriteOffer);
/**
 * Serves the per-member list (`{ user_id }`, every app open) and the toggle
 * lookup (`{ user_id, offer_id }`); the collection had no index at all. Not
 * unique: existing duplicate rows would fail the build at deploy.
 */
FavoriteOfferSchema.index(
  { user_id: 1, offer_id: 1 },
  { name: 'favorite_user_offer_v1' },
);
