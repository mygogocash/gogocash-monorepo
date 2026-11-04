import { DEFAULT_MAX_CAP_ENFORCE_FROM } from 'src/withdraw/withdraw-conversion-cap';

import {
  conversionWithdrawable,
  memberCashbackOf,
  partnerPaymentOf,
  settleConversions,
  type SettlementPricing,
} from './missing-order-partner-settlement';

const cutoff = DEFAULT_MAX_CAP_ENFORCE_FROM;
const noOffer: SettlementPricing = {
  live: null,
  offerFor: () => null,
};

const liveFee: SettlementPricing = {
  live: {
    feeSystemPercent: 30,
    feeMaxCap: 1000,
    cutoff,
    upsizeEnforceFrom: null,
  },
  offerFor: () => ({ max_cap: 10 }),
};

describe('partner payment (#3502)', () => {
  it('reads a stored paid row as paid', () => {
    expect(partnerPaymentOf({ conversion_status: 'paid' })).toEqual({
      payment: 'paid',
      paymentKnown: true,
    });
  });

  it('reads the partner word kept on raw when the stored status was folded', () => {
    expect(
      partnerPaymentOf({
        conversion_status: 'approved',
        raw: { status: 'paid' },
      }),
    ).toEqual({ payment: 'paid', paymentKnown: true });
    expect(
      partnerPaymentOf({
        conversion_status: 'approved',
        raw: { status: 'validated' },
      }).payment,
    ).toBe('paid');
  });

  it('does not claim Paid when only the folded approved status remains', () => {
    expect(partnerPaymentOf({ conversion_status: 'approved' })).toEqual({
      payment: 'approved',
      paymentKnown: false,
    });
  });

  it('trusts an explicit approved word', () => {
    expect(
      partnerPaymentOf({
        conversion_status: 'approved',
        raw: { status: 'approved' },
      }),
    ).toEqual({ payment: 'approved', paymentKnown: true });
  });

  it('reads a rejection', () => {
    expect(partnerPaymentOf({ conversion_status: 'rejected' })).toEqual({
      payment: 'rejected',
      paymentKnown: true,
    });
  });
});

describe('member cashback (#3502)', () => {
  it('prices a row on its saved terms', () => {
    expect(
      memberCashbackOf(
        { payout: 100, terms_fee_percent: 30, currency: 'THB' },
        noOffer,
      ),
    ).toBe(70);
  });

  it('pays a GoGoCash-minted payout in full', () => {
    expect(
      memberCashbackOf(
        { payout: 12.5, offer_name: 'reward_conversion_quest' },
        noOffer,
      ),
    ).toBe(12.5);
  });

  it('leaves cashback unset when there is no Fee Structure and no saved terms', () => {
    expect(memberCashbackOf({ payout: 100 }, noOffer)).toBeNull();
  });

  it('uses the fee only for a purchase from before Max cap was shown', () => {
    expect(
      memberCashbackOf(
        {
          payout: 100,
          datetime_conversion: new Date('2020-01-01T00:00:00.000Z'),
        },
        liveFee,
      ),
    ).toBe(70);
  });

  it('caps a later purchase at the offer Max cap', () => {
    expect(
      memberCashbackOf(
        {
          payout: 100,
          datetime_conversion: new Date('2026-08-01T00:00:00.000Z'),
        },
        liveFee,
      ),
    ).toBe(10);
  });

  it('#2837 / D1: a saved cap of 0 is Off, so with no Fee Structure it cannot be priced', () => {
    expect(
      memberCashbackOf(
        {
          payout: 2000,
          terms_fee_percent: 30,
          terms_max_cap: 0,
          currency: 'THB',
        },
        noOffer,
      ),
    ).toBeNull();
  });

  it('#2837 / D1: a saved cap of 0 is Off, so with Fee Structure it pays the global limit', () => {
    expect(
      memberCashbackOf(
        {
          payout: 2000,
          terms_fee_percent: 30,
          terms_max_cap: 0,
          currency: 'THB',
        },
        liveFee,
      ),
    ).toBe(1000);
  });

  it('#2837 / D1: a saved cap above 0 prices with no Fee Structure', () => {
    expect(
      memberCashbackOf(
        {
          payout: 2000,
          terms_fee_percent: 30,
          terms_max_cap: 80,
          currency: 'THB',
        },
        noOffer,
      ),
    ).toBe(80);
  });

  describe('#3106 lock at Confirmed', () => {
    const previous = process.env.CASHBACK_LOCK_ENABLED;
    afterEach(() => {
      if (previous === undefined) delete process.env.CASHBACK_LOCK_ENABLED;
      else process.env.CASHBACK_LOCK_ENABLED = previous;
    });
    // Saved 30%: the partner's later 30 prices 21; the lock says 28.
    const locked = {
      payout: 30,
      terms_fee_percent: 30,
      currency: 'THB',
      locked_cashback: 28,
    };

    it('#3106 lock > shows the cashback locked at Confirmed while the switch is on', () => {
      process.env.CASHBACK_LOCK_ENABLED = '1';
      expect(memberCashbackOf(locked, noOffer)).toBe(28);
      expect(memberCashbackOf({ ...locked, payout: 'n/a' }, noOffer)).toBe(28);
    });

    it('#3106 lock > prices the partner amount on the saved terms while the switch is off, as before', () => {
      delete process.env.CASHBACK_LOCK_ENABLED;
      expect(memberCashbackOf(locked, noOffer)).toBe(21);
    });

    it('#3106 lock > pays a minted payout in full whatever lock it carries', () => {
      process.env.CASHBACK_LOCK_ENABLED = '1';
      expect(
        memberCashbackOf(
          {
            payout: 12.5,
            offer_name: 'reward_conversion_quest',
            locked_cashback: 1,
          },
          noOffer,
        ),
      ).toBe(12.5);
    });
  });
});

describe('settleConversions (#3502)', () => {
  it('lets a paid line win, and sums the nets', () => {
    const settlement = settleConversions(
      [
        {
          conversion_id: 20,
          conversion_status: 'approved',
          raw: { status: 'approved' },
          payout: 100,
          terms_fee_percent: 30,
          currency: 'THB',
          lifecycle_occurred_at: new Date('2026-10-12T02:05:00.000Z'),
        },
        {
          conversion_id: 10,
          conversion_status: 'approved',
          raw: { status: 'paid' },
          payout: 50,
          terms_fee_percent: 30,
          currency: 'THB',
          lifecycle_occurred_at: new Date('2026-10-14T03:20:00.000Z'),
        },
      ],
      noOffer,
    );

    expect(settlement).toMatchObject({
      payment: 'paid',
      paymentKnown: true,
      partnerPaid: true,
      conversionIds: ['10', '20'],
      updatedAt: '2026-10-14T03:20:00.000Z',
      cashback: 105,
      currency: 'THB',
      withdrawable: true,
    });
  });

  it('holds a flagged line even when the partner paid', () => {
    expect(conversionWithdrawable({ conversion_status: 'paid' })).toBe(true);
    const settlement = settleConversions(
      [
        {
          conversion_id: 1,
          conversion_status: 'paid',
          payout: 10,
          terms_fee_percent: 0,
          flagged: true,
          currency: 'THB',
        },
      ],
      noOffer,
    );
    expect(settlement).toMatchObject({
      partnerPaid: true,
      withdrawable: false,
      cashback: 10,
    });
  });

  it('returns null when the order has no conversion', () => {
    expect(settleConversions([], noOffer)).toBeNull();
  });
});

describe('conversionWithdrawable with the paid-only cut-over (#3107 D3)', () => {
  const BEFORE = '2026-11-01T03:00:00.000Z';
  const AFTER = '2026-11-20T03:00:00.000Z';
  const CUT_OVER = '2026-11-10T00:00:00+07:00';
  const previous = process.env.PAID_ONLY_WITHDRAW_FROM;

  beforeEach(() => {
    delete process.env.PAID_ONLY_WITHDRAW_FROM;
  });

  afterEach(() => {
    if (previous === undefined) {
      delete process.env.PAID_ONLY_WITHDRAW_FROM;
    } else {
      process.env.PAID_ONLY_WITHDRAW_FROM = previous;
    }
  });

  /** Involve, approved after the cut-over, not yet paid by the partner. */
  const waiting = {
    source: 'involve',
    conversion_status: 'approved',
    partner_approved_at: new Date(AFTER),
    datetime_conversion: new Date(BEFORE),
  };

  it('with the cut-over set, a waiting Involve order is not withdrawable in the claim view', () => {
    process.env.PAID_ONLY_WITHDRAW_FROM = CUT_OVER;

    expect(conversionWithdrawable(waiting)).toBe(false);
  });

  it('with the cut-over set, a partner-paid order is withdrawable', () => {
    process.env.PAID_ONLY_WITHDRAW_FROM = CUT_OVER;

    expect(
      conversionWithdrawable({ ...waiting, partner_paid_at: new Date(AFTER) }),
    ).toBe(true);
  });

  it('with the cut-over unset, the claim view is unchanged', () => {
    expect(conversionWithdrawable(waiting)).toBe(true);
    expect(conversionWithdrawable({ ...waiting, flagged: true })).toBe(false);
  });
});
