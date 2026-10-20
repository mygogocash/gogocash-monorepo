import { ACTIVE_OFFER_FILTER } from './active-offer-filter';
import {
  customerLiveOfferClauses,
  customerLiveOfferFilter,
} from './customer-live-offer-filter';
import { OfferSchema } from './schemas/offer.schema';
import {
  CASHBACK_ALLOWED_CLAUSE,
  isCashbackAllowedOffer,
  KNOWN_CASHBACK_DISALLOWED_PROGRAMMES,
} from './cashback-allowed';

/*
 * #2874: Involve lets us promote Shopee TH KOL (5030) on social media only.
 * Cashback is not allowed. `cashback_allowed: false` on an offer must keep it
 * out of every surface that serves or mints a cashback link, so switching the
 * programme back on by mistake cannot put cashback traffic on it again.
 *
 * The clause is written out literally here, not read from the module, so this
 * file pins the query shape the guard sends.
 */
const CLAUSE = { cashback_allowed: { $ne: false } };

describe('cashback_allowed guard (#2874)', () => {
  it('is an optional Boolean on the offer schema with no default, so legacy rows need no migration', () => {
    const path = OfferSchema.path('cashback_allowed');
    expect(path).toBeDefined();
    expect(path.instance).toBe('Boolean');
    expect(path.isRequired).toBeFalsy();
    expect(
      (path as unknown as { defaultValue?: unknown }).defaultValue,
    ).toBeUndefined();
  });

  it('is part of the shared liveness rule every browse and mint query spreads', () => {
    expect(ACTIVE_OFFER_FILTER).toMatchObject(CLAUSE);
    expect(CASHBACK_ALLOWED_CLAUSE).toEqual(CLAUSE);
  });

  it('is part of the customer catalogue rule that browse and GoGoTrack list from', () => {
    expect(customerLiveOfferClauses()).toMatchObject(CLAUSE);
    expect(customerLiveOfferFilter('TH')).toMatchObject(CLAUSE);
    expect(customerLiveOfferFilter(null)).toMatchObject(CLAUSE);
  });

  it('adds only the one clause: the rest of the liveness rule is unchanged', () => {
    expect(ACTIVE_OFFER_FILTER).toEqual({
      disabled: { $ne: true },
      status: { $nin: ['pending_review', 'rejected'] },
      partner_availability: { $ne: 'unavailable' },
      ...CLAUSE,
    });
    expect(customerLiveOfferClauses()).toEqual({
      disabled: { $ne: true },
      status: { $nin: ['pending_review', 'rejected'] },
      partner_availability: { $ne: 'unavailable' },
      ...CLAUSE,
    });
  });

  it.each([
    [{}, true],
    [{ cashback_allowed: undefined }, true],
    [{ cashback_allowed: null }, true],
    [{ cashback_allowed: true }, true],
    [{ cashback_allowed: false }, false],
  ])('treats %p as allowed=%p, matching the $ne:false query', (offer, ok) => {
    expect(isCashbackAllowedOffer(offer)).toBe(ok);
  });

  it('records Shopee TH KOL (Involve 5030) as confirmed, and the #3118 reports as unconfirmed', () => {
    expect(KNOWN_CASHBACK_DISALLOWED_PROGRAMMES).toContainEqual(
      expect.objectContaining({
        source: 'involve',
        offer_id: 5030,
        confirmed: true,
      }),
    );
    const reported = KNOWN_CASHBACK_DISALLOWED_PROGRAMMES.filter(
      (programme) => !programme.confirmed,
    ).map((programme) => programme.offer_id);
    expect(reported.sort((a, b) => a - b)).toEqual([
      1732, 3337, 4406, 4635, 4648,
    ]);
  });
});
