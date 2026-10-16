import { FavoriteOfferSchema } from './favorite-offer.schema';

describe('FavoriteOfferSchema indexes', () => {
  it('indexes the per-member list and toggle lookups', () => {
    // GET /offer/favorite runs on every app open (FavoriteBrandsProvider);
    // without this both its find and its count scanned the collection.
    expect(FavoriteOfferSchema.indexes()).toContainEqual([
      { user_id: 1, offer_id: 1 },
      expect.objectContaining({ name: 'favorite_user_offer_v1' }),
    ]);
  });
});
