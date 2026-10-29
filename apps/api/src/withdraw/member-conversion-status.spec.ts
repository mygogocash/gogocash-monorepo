import {
  memberConversionStatusWord,
  memberHoldFactsProjection,
  memberPaidOnlyFactsProjection,
} from './member-conversion-status';

/**
 * #3107 follow-up 5: the one member word rule. Pending, Confirmed (sent as
 * `approved`) or Rejected; a hold no release can pay keeps `quarantined`.
 */
const FROM = new Date('2026-11-09T17:00:00.000Z'); // 2026-11-10 00:00 Asia/Bangkok
const BEFORE = new Date('2026-11-01T03:00:00.000Z');
const AFTER = new Date('2026-11-20T03:00:00.000Z');

const RELEASABLE = { flag_reason: 'unmatched_attribution' };

/** An Involve order approved after the cut-over, not paid: it must wait. */
const WAITING = {
  conversion_status: 'approved',
  source: 'involve',
  offer_name: 'Shopee TH - CPS',
  datetime_conversion: AFTER,
  partner_approved_at: AFTER,
};

function wordOf(status: unknown): unknown {
  return memberConversionStatusWord(
    { conversion_status: status },
    undefined,
    undefined,
    null,
  );
}

describe('memberConversionStatusWord (#3107, #3095)', () => {
  it.each([
    ['approved', 'approved'],
    ['paid', 'approved'],
    ['  PAID ', 'approved'],
    ['Approved', 'approved'],
    ['pending', 'pending'],
    ['processing', 'pending'],
    ['PROCESSING', 'pending'],
    ['rejected', 'rejected'],
    ['reversed', 'rejected'],
    ['declined', 'rejected'],
    ['cancelled', 'rejected'],
    ['failed', 'rejected'],
    [' Declined ', 'rejected'],
  ])(
    'given the stored status %j > then the member word is %j',
    (stored, expected) => {
      expect(wordOf(stored)).toBe(expected);
    },
  );

  it('given no stored status > then nothing is invented', () => {
    expect(wordOf(undefined)).toBeUndefined();
    expect(wordOf(null)).toBeNull();
    expect(wordOf('')).toBe('');
    expect(wordOf('   ')).toBe('   ');
  });

  it('given a hold the team can still release > then it reads pending', () => {
    expect(
      memberConversionStatusWord(
        {
          conversion_status: 'quarantined',
          original_conversion_status: 'approved',
        },
        RELEASABLE,
        undefined,
        null,
      ),
    ).toBe('pending');
    expect(
      memberConversionStatusWord(
        {
          conversion_status: 'quarantined',
          original_conversion_status: 'pending',
        },
        {
          flag_reason: 'predates_mint',
          release_refused_reason: null,
          hold_release: null,
        },
        undefined,
        null,
      ),
    ).toBe('pending');
  });

  it('given a hold no release can pay > then it keeps quarantined', () => {
    expect(
      memberConversionStatusWord(
        {
          conversion_status: 'quarantined',
          original_conversion_status: 'rejected',
        },
        RELEASABLE,
        undefined,
        null,
      ),
    ).toBe('quarantined');
    expect(
      memberConversionStatusWord(
        {
          conversion_status: 'quarantined',
          original_conversion_status: 'approved',
        },
        { flag_reason: 'order_compensated' },
        undefined,
        null,
      ),
    ).toBe('quarantined');
    expect(
      memberConversionStatusWord(
        {
          conversion_status: 'quarantined',
          original_conversion_status: 'approved',
        },
        {
          flag_reason: 'unmatched_attribution',
          release_refused_reason: 'lifecycle_quarantined',
        },
        undefined,
        null,
      ),
    ).toBe('quarantined');
    expect(
      memberConversionStatusWord(
        {
          conversion_status: 'quarantined',
          original_conversion_status: 'approved',
        },
        {
          flag_reason: 'unmatched_attribution',
          hold_release: {
            at: '2026-10-20T03:00:00.000Z',
            by: 'ops-reviewer',
            reason: 'unmatched_attribution',
          },
        },
        undefined,
        null,
      ),
    ).toBe('quarantined');
    expect(
      memberConversionStatusWord(
        {
          conversion_status: 'quarantined',
          original_conversion_status: 'approved',
        },
        undefined,
        undefined,
        null,
      ),
    ).toBe('quarantined');
    expect(
      memberConversionStatusWord(
        {
          conversion_status: ' Quarantined ',
          original_conversion_status: 'approved',
        },
        RELEASABLE,
        undefined,
        null,
      ),
    ).toBe(' Quarantined ');
  });

  it('given the cut-over unset > then an Involve order approved after it reads approved', () => {
    expect(
      memberConversionStatusWord(
        { conversion_status: 'approved' },
        undefined,
        WAITING,
        null,
      ),
    ).toBe('approved');
  });

  it('given the cut-over > then an Involve order approved after it and not paid reads pending', () => {
    expect(
      memberConversionStatusWord(
        { conversion_status: 'approved' },
        undefined,
        WAITING,
        FROM,
      ),
    ).toBe('pending');
  });

  it('given the cut-over > then an order the partner has paid, one approved before it, and an AccessTrade order read approved', () => {
    expect(
      memberConversionStatusWord(
        { conversion_status: 'approved' },
        undefined,
        { ...WAITING, partner_paid_at: AFTER },
        FROM,
      ),
    ).toBe('approved');
    expect(
      memberConversionStatusWord(
        { conversion_status: 'approved' },
        undefined,
        {
          ...WAITING,
          partner_approved_at: BEFORE,
          datetime_conversion: BEFORE,
        },
        FROM,
      ),
    ).toBe('approved');
    expect(
      memberConversionStatusWord(
        { conversion_status: 'approved' },
        undefined,
        { ...WAITING, source: 'accesstrade', partner_status: 'success' },
        FROM,
      ),
    ).toBe('approved');
    expect(
      memberConversionStatusWord(
        { conversion_status: 'approved' },
        undefined,
        { ...WAITING, conversion_status: 'paid' },
        FROM,
      ),
    ).toBe('approved');
  });

  it('given the cut-over and no paid-only facts > then an approved row is never sent as Confirmed', () => {
    expect(
      memberConversionStatusWord(
        { conversion_status: 'approved' },
        undefined,
        undefined,
        FROM,
      ),
    ).toBe('pending');
  });

  it('given the cut-over > then a pending row reads pending and a rejected row reads rejected', () => {
    expect(
      memberConversionStatusWord(
        { conversion_status: 'pending' },
        undefined,
        { ...WAITING, conversion_status: 'pending' },
        FROM,
      ),
    ).toBe('pending');
    expect(
      memberConversionStatusWord(
        { conversion_status: 'reversed' },
        undefined,
        { ...WAITING, conversion_status: 'reversed' },
        FROM,
      ),
    ).toBe('rejected');
  });
});

describe('member fact projections (#3095, #3107)', () => {
  it('memberHoldFactsProjection > reads the three hold facts', () => {
    expect(memberHoldFactsProjection()).toEqual({
      flag_reason: '$flag_reason',
      release_refused_reason: '$raw.release_refused_reason',
      hold_release: '$hold_release',
    });
  });

  it('memberPaidOnlyFactsProjection > reads the nine facts isConfirmedConversion reads', () => {
    expect(memberPaidOnlyFactsProjection()).toEqual({
      conversion_status: '$conversion_status',
      source: '$source',
      offer_name: '$offer_name',
      quest_synthetic_reward: '$quest_synthetic_reward',
      datetime_conversion: '$datetime_conversion',
      partner_status: '$partner_status',
      partner_paid_at: '$partner_paid_at',
      partner_approved_at: '$partner_approved_at',
      partner_reversal_open_at: '$partner_reversal_open_at',
    });
  });

  it('each projection is built fresh on every call', () => {
    expect(memberHoldFactsProjection()).not.toBe(memberHoldFactsProjection());
    expect(memberPaidOnlyFactsProjection()).not.toBe(
      memberPaidOnlyFactsProjection(),
    );
  });
});
