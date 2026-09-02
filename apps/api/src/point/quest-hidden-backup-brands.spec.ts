import {
  hideBackupBrand,
  normalizeHiddenBackupOfferIds,
  withoutHiddenBackupOffers,
} from './quest-hidden-backup-brands';

/**
 * Backup brands are the shop rows a customer sees when the quest has no task
 * of its own for that merchant. They are computed from the Offer catalogue,
 * not stored on the quest, so "remove this one" cannot be a delete — it has to
 * be a list of brands this quest suppresses.
 *
 * The list is read by BOTH the catalogue (what the customer sees) and the
 * scorer (what the customer earns). Those two must never disagree: a brand
 * that stops rendering but keeps paying is money moving with nothing on screen
 * to explain it.
 */
const OFFER_A = '68e360b9d1a55e0e7f455bb9';
const OFFER_B = '68e360b9d1a55e0e7f455bba';

describe('normalizeHiddenBackupOfferIds', () => {
  it('given ids from the database > then they survive', () => {
    expect(normalizeHiddenBackupOfferIds([OFFER_A, OFFER_B])).toEqual([
      OFFER_A,
      OFFER_B,
    ]);
  });

  it('given a missing field > then it reads as nothing hidden', () => {
    // A quest saved before this feature has no field at all, and must keep
    // showing every backup brand rather than none of them.
    expect(normalizeHiddenBackupOfferIds(undefined)).toEqual([]);
    expect(normalizeHiddenBackupOfferIds(null)).toEqual([]);
  });

  it('given a value that is not a list > then it reads as nothing hidden', () => {
    expect(normalizeHiddenBackupOfferIds('all of them')).toEqual([]);
  });

  it('given the same brand twice > then it is listed once', () => {
    expect(normalizeHiddenBackupOfferIds([OFFER_A, OFFER_A])).toEqual([
      OFFER_A,
    ]);
  });

  it('given anything that is not an offer id > then it is dropped', () => {
    // The list reaches a Mongo query. A value that is not an ObjectId would
    // throw there, taking down the customer catalogue for everyone.
    expect(
      normalizeHiddenBackupOfferIds([OFFER_A, 'legacy:offer:oops', '', 42, {}]),
    ).toEqual([OFFER_A]);
  });

  it('given more brands than the catalogue can hold > then the list is capped', () => {
    const many = Array.from(
      { length: 250 },
      (_, i) => `68e360b9d1a55e0e7f45${String(i).padStart(4, '0')}`,
    );
    expect(normalizeHiddenBackupOfferIds(many)).toHaveLength(100);
  });
});

describe('withoutHiddenBackupOffers', () => {
  const offers = [{ _id: OFFER_A }, { _id: OFFER_B }];

  it('given a hidden brand > then it is not offered', () => {
    expect(withoutHiddenBackupOffers(offers, [OFFER_A])).toEqual([
      { _id: OFFER_B },
    ]);
  });

  it('given nothing hidden > then the same list comes back', () => {
    expect(withoutHiddenBackupOffers(offers, [])).toEqual(offers);
  });

  it('given an id stored as an ObjectId rather than a string > then it still matches', () => {
    // Mongo hands back ObjectId instances; the hidden list is strings.
    const asObjectId = [{ _id: { toString: () => OFFER_A } }];
    expect(withoutHiddenBackupOffers(asObjectId, [OFFER_A])).toEqual([]);
  });
});

describe('hideBackupBrand', () => {
  it('given a brand to hide > then it joins the list', () => {
    expect(hideBackupBrand([], OFFER_A)).toEqual([OFFER_A]);
  });

  it('given a brand already hidden > then the list does not grow', () => {
    expect(hideBackupBrand([OFFER_A], OFFER_A)).toEqual([OFFER_A]);
  });

  it('given something that is not an offer id > then the list is unchanged', () => {
    expect(hideBackupBrand([OFFER_A], 'legacy:points-threshold:300')).toEqual([
      OFFER_A,
    ]);
  });
});
