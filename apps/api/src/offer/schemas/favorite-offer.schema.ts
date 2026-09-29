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
 * Hot-query read index (2026-09 audit): this collection had no index beyond
 * `_id`. `OfferService.favoriteOfferByUser` toggles with `findOne` and
 * `deleteOne` on `{ user_id, offer_id }`, and `getFavoriteOfferByUser` pages and
 * counts on `{ user_id }` (the prefix).
 *
 * NOT unique. A unique index would change toggle behaviour under a double tap
 * and could not build over any duplicate pair already written; that needs its
 * own audit. Auto-indexed schema: the owner builds it first with
 * `npm run migrate:hot-query-indexes`, and the explicit name keeps the later
 * autoIndex pass a no-op.
 */
export const FAVORITE_OFFER_USER_OFFER_INDEX = {
  name: 'favorite_offer_user_offer_v1',
  key: { user_id: 1, offer_id: 1 },
} as const;
FavoriteOfferSchema.index(FAVORITE_OFFER_USER_OFFER_INDEX.key, {
  name: FAVORITE_OFFER_USER_OFFER_INDEX.name,
});
