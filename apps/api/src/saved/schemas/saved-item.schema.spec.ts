import {
  SAVED_ITEM_COLLECTION,
  SAVED_ITEM_KINDS,
  SavedItemSchema,
} from './saved-item.schema';

describe('SavedItemSchema', () => {
  it('SavedItemSchema > given the collection > then it is the explicit saved_items name', () => {
    expect(SAVED_ITEM_COLLECTION).toBe('saved_items');
    expect(SavedItemSchema.get('collection')).toBe('saved_items');
  });

  it('SavedItemSchema > given kinds > then only shop and product are allowed', () => {
    expect(SAVED_ITEM_KINDS).toEqual(['shop', 'product']);
    expect(SavedItemSchema.path('kind').options.enum).toEqual([
      'shop',
      'product',
    ]);
  });

  it('SavedItemSchema > given its indexes > then one save per member, kind and ref, and a newest-first read per kind', () => {
    expect(SavedItemSchema.indexes()).toEqual([
      [
        { user_id: 1, kind: 1, ref: 1 },
        expect.objectContaining({
          name: 'uniq_saved_item_user_kind_ref_v1',
          unique: true,
        }),
      ],
      [
        { user_id: 1, kind: 1, createdAt: -1 },
        expect.objectContaining({ name: 'saved_item_user_kind_created_v1' }),
      ],
    ]);
  });
});
