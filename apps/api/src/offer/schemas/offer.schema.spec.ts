import { OfferSchema } from './offer.schema';

describe('OfferSchema indexes', () => {
  const indexes = OfferSchema.indexes();

  it('serves the conversion → offer $lookup with a single-field offer_id index', () => {
    // The lookup matches `$eq: ['$offer_id', '$$oid']` and wraps `source` in
    // $ifNull, so the {source, offer_id} compound cannot serve it: every
    // joined conversion scanned the whole catalogue.
    expect(indexes).toContainEqual([
      { offer_id: 1 },
      expect.objectContaining({ name: 'offer_lookup_offer_id_v1' }),
    ]);
  });

  it('never names an index offer_id_1, which OfferService drops on boot', () => {
    expect(indexes.map(([, options]) => options?.name)).not.toContain(
      'offer_id_1',
    );
  });
});
