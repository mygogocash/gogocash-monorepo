import {
  referralBonusPaidAt,
  referralBonusStateOf,
} from './referral-bonus-state';

/*
 * #3484 S2b: the state a referral bonus payout reads as. The bonus row is the
 * decision (pending, approved = paid, rejected = voided). The payout row only
 * says whether its friend slot was freed, and it decides the state only when no
 * bonus row exists for its key.
 */

const MINTED = new Date('2026-10-20T03:00:00.000Z');
const SETTLED = new Date('2026-10-30T02:00:00.000Z');
const OPEN_PAYOUT = { voided_at: null, createdAt: MINTED };

describe('referralBonusStateOf (#3484 S2b)', () => {
  it('reads a pending bonus as pending, even when its payout row is open', () => {
    expect(
      referralBonusStateOf({
        bonus: { conversion_status: 'pending' },
        payout: OPEN_PAYOUT,
      }),
    ).toBe('pending');
  });

  it('reads an approved bonus as paid', () => {
    expect(
      referralBonusStateOf({
        bonus: {
          conversion_status: 'approved',
          referral_bonus_settled_at: SETTLED,
        },
        payout: OPEN_PAYOUT,
      }),
    ).toBe('paid');
  });

  it('reads a bonus minted approved before the cut-over as paid, with no settlement stamp', () => {
    expect(
      referralBonusStateOf({
        bonus: { conversion_status: 'approved' },
        payout: OPEN_PAYOUT,
      }),
    ).toBe('paid');
  });

  it('reads a rejected bonus as voided, even while its payout slot is still open', () => {
    expect(
      referralBonusStateOf({
        bonus: { conversion_status: 'rejected' },
        payout: OPEN_PAYOUT,
      }),
    ).toBe('voided');
  });

  it('never reads a bonus in an unrecognised status as paid', () => {
    expect(
      referralBonusStateOf({
        bonus: { conversion_status: 'quarantined' },
        payout: OPEN_PAYOUT,
      }),
    ).toBe('pending');
  });

  it('reads a payout with no bonus row from its own void stamp', () => {
    expect(referralBonusStateOf({ bonus: null, payout: OPEN_PAYOUT })).toBe(
      'paid',
    );
    expect(
      referralBonusStateOf({
        bonus: null,
        payout: { voided_at: SETTLED, createdAt: MINTED },
      }),
    ).toBe('voided');
  });
});

describe('referralBonusPaidAt (#3484 S2b)', () => {
  it('dates a promoted bonus from its settlement, not from its mint', () => {
    expect(
      referralBonusPaidAt({
        bonus: {
          conversion_status: 'approved',
          referral_bonus_settled_at: SETTLED,
        },
        payout: OPEN_PAYOUT,
      }),
    ).toEqual(SETTLED);
  });

  it('dates a bonus minted approved before the cut-over from its mint', () => {
    expect(
      referralBonusPaidAt({
        bonus: { conversion_status: 'approved' },
        payout: OPEN_PAYOUT,
      }),
    ).toEqual(MINTED);
  });

  it('dates nothing for a pending or a voided bonus', () => {
    expect(
      referralBonusPaidAt({
        bonus: { conversion_status: 'pending' },
        payout: OPEN_PAYOUT,
      }),
    ).toBeNull();
    expect(
      referralBonusPaidAt({
        bonus: { conversion_status: 'rejected' },
        payout: OPEN_PAYOUT,
      }),
    ).toBeNull();
  });
});
