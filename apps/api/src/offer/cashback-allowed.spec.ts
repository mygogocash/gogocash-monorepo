import { ACTIVE_OFFER_FILTER } from './active-offer-filter';
import { ConflictException } from '@nestjs/common';
import {
  assertCashbackAllowedAnswered,
  CASHBACK_ALLOWED_ALREADY_ANSWERED,
  CASHBACK_ALLOWED_CLAUSE,
  cashbackAllowedAnswerToSave,
  CASHBACK_ALLOWED_UNANSWERED,
  isCashbackAllowedAnswered,
  isCashbackAllowedOffer,
  KNOWN_CASHBACK_DISALLOWED_PROGRAMMES,
} from './cashback-allowed';
import { OfferSchema } from './schemas/offer.schema';
import {
  multiLinkBrands,
  type MultiLinkCandidate,
} from 'src/affiliate/multi-link-brands';

/*
 * #2874: Involve lets us promote Shopee TH KOL (5030) on social media only.
 * Cashback is not allowed. `cashback_allowed: false` on an offer must keep it
 * out of every surface that serves or mints a cashback link, so switching the
 * programme back on by mistake cannot put cashback traffic on it again.
 */

describe('cashback_allowed guard (#2874)', () => {
  it('is an optional Boolean on the offer schema, so legacy rows need no migration', () => {
    const path = OfferSchema.path('cashback_allowed');
    expect(path).toBeDefined();
    expect(path.instance).toBe('Boolean');
    expect(path.isRequired).toBeFalsy();
    expect(
      (path as unknown as { defaultValue?: unknown }).defaultValue,
    ).toBeUndefined();
  });

  it('is part of the one liveness rule every browse and mint query spreads', () => {
    expect(ACTIVE_OFFER_FILTER).toMatchObject({
      cashback_allowed: { $ne: false },
    });
    expect(CASHBACK_ALLOWED_CLAUSE).toEqual({
      cashback_allowed: { $ne: false },
    });
  });

  // #3112 leaves serving as it was: a new partner row is born null, but also
  // pending_review and switched off, so it is never served; the go-live gate
  // below, not this clause, keeps it out until an admin answers.
  it.each([
    [{}, true],
    [{ cashback_allowed: undefined }, true],
    [{ cashback_allowed: null }, true],
    [{ cashback_allowed: true }, true],
    [{ cashback_allowed: false }, false],
  ])('treats %p as allowed=%p, matching the $ne:false query', (offer, ok) => {
    expect(isCashbackAllowedOffer(offer)).toBe(ok);
  });

  it.each([
    [true, true],
    [false, true],
    [null, false],
    [undefined, false],
    ['true', false],
  ])('counts %p as answered=%p (#3112)', (value, answered) => {
    expect(isCashbackAllowedAnswered(value)).toBe(answered);
  });

  it('refuses to approve or switch on an unanswered programme with a 409 and a code (#3112)', () => {
    for (const value of [null, undefined]) {
      let thrown: unknown;
      try {
        assertCashbackAllowedAnswered(value);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ConflictException);
      const response = (thrown as ConflictException).getResponse();
      expect(response).toMatchObject({
        statusCode: 409,
        code: CASHBACK_ALLOWED_UNANSWERED,
        message: expect.stringContaining('Partner allows cashback'),
      });
    }
    expect(() => assertCashbackAllowedAnswered(true)).not.toThrow();
    expect(() => assertCashbackAllowedAnswered(false)).not.toThrow();
  });

  // #3112 review M1: approve and attach may record the answer only while
  // none is stored. Changing a stored Yes/No is a brand page edit.
  it.each([
    [true, null, true],
    [false, null, false],
    [true, undefined, true],
    [true, true, undefined],
    [false, false, undefined],
    [undefined, null, undefined],
    [undefined, false, undefined],
    ['true', null, undefined],
  ])(
    'given the answer %p sent and %p stored > then it saves %p',
    (sent, stored, saved) => {
      expect(cashbackAllowedAnswerToSave(stored, sent)).toBe(saved);
    },
  );

  it.each([
    [true, false],
    [false, true],
  ])(
    'given the answer %p sent and a different %p stored > then it refuses with 409 and points to the brand page',
    (sent, stored) => {
      let thrown: unknown;
      try {
        cashbackAllowedAnswerToSave(stored, sent);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ConflictException);
      expect((thrown as ConflictException).getResponse()).toEqual({
        statusCode: 409,
        code: CASHBACK_ALLOWED_ALREADY_ANSWERED,
        message:
          'Change "Partner allows cashback" on the brand page. Approving or attaching cannot change an answer that is already saved.',
      });
    },
  );

  it('keeps a disallowed link out of the multi-link auto-pick groups', () => {
    const base = {
      source: 'involve',
      countries_iso: ['TH'],
      merchant_domains: ['shopee.co.th'],
      status: 'approved',
    };
    const offers: MultiLinkCandidate[] = [
      { ...base, _id: 'a', offer_id: 5031, offer_name: 'Shopee TH - CPS' },
      {
        ...base,
        _id: 'b',
        offer_id: 5030,
        offer_name: 'Shopee TH (KOL) - CPS',
        cashback_allowed: false,
      },
      { ...base, _id: 'c', offer_id: 6000, offer_name: 'Shopee TH (App)' },
    ];
    const ids = multiLinkBrands(offers).flatMap((brand) =>
      brand.offers.map((offer) => offer.offer_id),
    );
    expect(ids).toContain(5031);
    expect(ids).not.toContain(5030);
  });

  it('records Shopee TH KOL (Involve 5030) as a known disallowed programme for the dry run', () => {
    expect(KNOWN_CASHBACK_DISALLOWED_PROGRAMMES).toContainEqual(
      expect.objectContaining({ source: 'involve', offer_id: 5030 }),
    );
  });
});
