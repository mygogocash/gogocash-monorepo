import {
  memberConversionStatusWord,
  memberHoldFactsProjection,
  memberPaidOnlyFactsProjection,
} from './member-conversion-status';

/**
 * #3107 follow-up 5: the one member word rule. Pending, Confirmed (sent as
 * `approved`) or Rejected; a held order reads Rejected only when the shop
 * rejected it, otherwise Pending (owner rule D1, 12 Nov 2026).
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

  it('given a hold the shop rejected > then it reads rejected (owner rule D1, 12 Nov 2026)', () => {
    for (const original of [
      'rejected',
      ' Reversed ',
      'declined',
      'cancelled',
      'failed',
    ]) {
      expect(
        memberConversionStatusWord(
          {
            conversion_status: 'quarantined',
            original_conversion_status: original,
          },
          RELEASABLE,
          undefined,
          null,
        ),
      ).toBe('rejected');
    }
  });

  it('given any other hold, even one no release can pay > then it reads pending, never On hold (owner rule D1, 12 Nov 2026)', () => {
    const others: Array<
      [Record<string, unknown>, Record<string, unknown> | undefined]
    > = [
      [
        {
          conversion_status: 'quarantined',
          original_conversion_status: 'approved',
        },
        { flag_reason: 'order_compensated' },
      ],
      [
        {
          conversion_status: 'quarantined',
          original_conversion_status: 'approved',
        },
        {
          flag_reason: 'unmatched_attribution',
          release_refused_reason: 'lifecycle_quarantined',
        },
      ],
      [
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
      ],
      [
        {
          conversion_status: 'quarantined',
          original_conversion_status: 'approved',
        },
        undefined,
      ],
      [
        {
          conversion_status: ' Quarantined ',
          original_conversion_status: 'approved',
        },
        RELEASABLE,
      ],
      [{ conversion_status: 'quarantined' }, RELEASABLE],
    ];
    for (const [row, facts] of others) {
      expect(memberConversionStatusWord(row, facts, undefined, null)).toBe(
        'pending',
      );
    }
  });

  it('given a hold the shop already paid, held for a missing click > then it reads pending, like an approved one', () => {
    for (const paid of ['paid']) {
      expect(
        memberConversionStatusWord(
          {
            conversion_status: 'quarantined',
            original_conversion_status: paid,
          },
          RELEASABLE,
          undefined,
          null,
        ),
      ).toBe('pending');
    }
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
  it('memberHoldFactsProjection > reads the three hold facts and the two held-order facts (#3108 item 4)', () => {
    expect(memberHoldFactsProjection()).toEqual({
      flag_reason: '$flag_reason',
      release_refused_reason: '$raw.release_refused_reason',
      hold_release: '$hold_release',
      flagged: '$flagged',
      partner_reversal_open_at: '$partner_reversal_open_at',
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

describe('memberConversionStatusWord: held (flagged) orders (#3108 item 4)', () => {
  const OPEN_AT = new Date('2026-10-20T03:00:00.000Z');
  let previousSwitch: string | undefined;

  beforeEach(() => {
    previousSwitch = process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED;
    // The rule is opt-in: these cases turn it on unless they say otherwise.
    process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED = '1';
  });

  afterEach(() => {
    if (previousSwitch === undefined) {
      delete process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED;
    } else {
      process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED = previousSwitch;
    }
  });

  it('given the switch on and an approved or legacy paid order with the flag set > then it reads pending (no On hold, owner rule D1), with or without the cut-over', () => {
    for (const status of ['approved', 'paid', ' Paid ']) {
      for (const from of [null, FROM]) {
        expect(
          memberConversionStatusWord(
            { conversion_status: status },
            { flagged: true, flag_reason: 'missing_merchant_id' },
            { ...WAITING, partner_paid_at: AFTER },
            from,
          ),
        ).toBe('pending');
      }
    }
  });

  it('given the switch on and a flagged order with an open take-back line > then it keeps its Confirmed word', () => {
    expect(
      memberConversionStatusWord(
        { conversion_status: 'approved' },
        { flagged: true, partner_reversal_open_at: OPEN_AT },
        undefined,
        null,
      ),
    ).toBe('approved');
  });

  it('given the switch on and a released order, no flag, or a flag that is not exactly true > then an approved order reads approved', () => {
    for (const facts of [
      { flagged: false, flag_reason: 'unmatched_attribution' },
      {},
      undefined,
      null,
      { flagged: 'true' },
      { flagged: null },
    ]) {
      expect(
        memberConversionStatusWord(
          { conversion_status: 'approved' },
          facts,
          undefined,
          null,
        ),
      ).toBe('approved');
    }
  });

  it('given the switch on and a flagged pending, rejected or releasable quarantined order > then its word is unchanged', () => {
    expect(
      memberConversionStatusWord(
        { conversion_status: 'pending' },
        { flagged: true },
        undefined,
        null,
      ),
    ).toBe('pending');
    expect(
      memberConversionStatusWord(
        { conversion_status: 'rejected' },
        { flagged: true },
        undefined,
        null,
      ),
    ).toBe('rejected');
    expect(
      memberConversionStatusWord(
        {
          conversion_status: 'quarantined',
          original_conversion_status: 'approved',
        },
        { flagged: true, flag_reason: 'unmatched_attribution' },
        undefined,
        null,
      ),
    ).toBe('pending');
  });

  it('given the switch unset or false, or heldOrdersExcluded false > then a flagged approved order reads approved, as before', () => {
    for (const value of [undefined, 'false']) {
      if (value === undefined) {
        delete process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED;
      } else {
        process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED = value;
      }
      expect(
        memberConversionStatusWord(
          { conversion_status: 'approved' },
          { flagged: true },
          undefined,
          null,
        ),
      ).toBe('approved');
    }
    process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED = '1';
    expect(
      memberConversionStatusWord(
        { conversion_status: 'approved' },
        { flagged: true },
        undefined,
        null,
        false,
      ),
    ).toBe('approved');
  });

  it('given heldOrdersExcluded true with the switch unset > then the argument wins and the order reads pending', () => {
    delete process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED;
    expect(
      memberConversionStatusWord(
        { conversion_status: 'approved' },
        { flagged: true },
        undefined,
        null,
        true,
      ),
    ).toBe('pending');
  });
});
