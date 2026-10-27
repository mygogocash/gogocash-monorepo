import { buildReferralReceipt } from './referral-receipt';

/**
 * The receipt behind one referral row: every conversion of that friend's that
 * paid the inviter, and the arithmetic that produced each bonus.
 *
 * MONEY (R0), read-only. It cannot move a baht, but it is the screen someone
 * opens to decide whether a payout was right — so a line that does not add up,
 * or a total that disagrees with the table it opened from, sends an operator
 * hunting a bug in the payout engine that is really a bug here.
 *
 * The totals are therefore summed from the same lines that are displayed. There
 * is no second source to drift from.
 */

function payout(over: Record<string, unknown> = {}) {
  return {
    source_conversion_id: 4419023,
    source_net_cashback: 280,
    percent: 15,
    bonus_amount: 42,
    createdAt: new Date('2026-09-08T02:00:00.000Z'),
    ...over,
  };
}

describe('buildReferralReceipt > totals (#3106)', () => {
  it('adds the shown lines in whole satang and never rounds the total up', () => {
    const out = buildReferralReceipt([
      payout({ bonus_amount: 0.1, source_net_cashback: 35.6545 }),
      payout({ bonus_amount: 0.2, source_net_cashback: 0.005 }),
    ]);
    expect(out.totals.earned).toBe(0.3);
    // An uncut legacy line counts cut: 35.65 + 0.00, not a rounded 35.66.
    expect(out.totals.friend_received).toBe(35.65);
  });
});

/*
 * #3484 S2b: each line shows the state of its bonus row. Only a paid line has a
 * paid date, and only paid lines are totalled, because the receipt is opened to
 * check what was paid.
 */
/*
 * #3484 S2b (M2): the receipt's "N of 10" is the friend's slots, as the row it opens
 * from counts them: every bonus but a voided one. The paid count stays beside the
 * paid money.
 */
describe('buildReferralReceipt > the slots and the paid count (#3484 S2b M2)', () => {
  it('counts a waiting bonus as a slot and a voided one as none, and keeps the paid count on the paid money', () => {
    const out = buildReferralReceipt(
      [
        payout({
          idempotency_key: 'paid-key',
          source_conversion_id: 1,
          bonus_amount: 42,
        }),
        payout({
          idempotency_key: 'waiting-key',
          source_conversion_id: 2,
          bonus_amount: 20,
        }),
        payout({
          idempotency_key: 'waiting-key-2',
          source_conversion_id: 3,
          bonus_amount: 9,
        }),
        payout({
          idempotency_key: 'voided-key',
          source_conversion_id: 4,
          bonus_amount: 5,
        }),
      ],
      new Map([
        ['paid-key', { conversion_status: 'approved' }],
        ['waiting-key', { conversion_status: 'pending' }],
        ['waiting-key-2', { conversion_status: 'pending' }],
        ['voided-key', { conversion_status: 'rejected' }],
      ]),
    );

    expect(out.totals).toMatchObject({ slots: 3, conversions: 1, earned: 42 });
  });
});

describe('buildReferralReceipt > given bonuses in each state (#3484 S2b)', () => {
  const SETTLED = new Date('2026-10-30T02:00:00.000Z');
  const bonuses = new Map([
    [
      'paid-key',
      { conversion_status: 'approved', referral_bonus_settled_at: SETTLED },
    ],
    ['waiting-key', { conversion_status: 'pending' }],
    ['voided-key', { conversion_status: 'rejected' }],
  ]);
  const lines = () =>
    buildReferralReceipt(
      [
        payout({
          idempotency_key: 'paid-key',
          source_conversion_id: 1,
          bonus_amount: 42,
        }),
        payout({
          idempotency_key: 'waiting-key',
          source_conversion_id: 2,
          bonus_amount: 20,
        }),
        payout({
          idempotency_key: 'voided-key',
          source_conversion_id: 3,
          bonus_amount: 9,
        }),
      ],
      bonuses,
    ).lines;

  it('dates a paid line from its settlement, not from the mint', () => {
    const paid = lines().find((line) => line.conversion_id === '1');

    expect(paid).toMatchObject({
      state: 'paid',
      paid_at: SETTLED.toISOString(),
    });
  });

  it('shows a waiting line as pending, with no paid date', () => {
    const waiting = lines().find((line) => line.conversion_id === '2');

    expect(waiting).toMatchObject({ state: 'pending', paid_at: null });
  });

  it('shows a voided line as voided, with no paid date', () => {
    const voided = lines().find((line) => line.conversion_id === '3');

    expect(voided).toMatchObject({ state: 'voided', paid_at: null });
  });

  it('totals only the paid lines, in the conversions, the earned and the friend received', () => {
    const out = buildReferralReceipt(
      [
        payout({
          idempotency_key: 'paid-key',
          source_conversion_id: 1,
          bonus_amount: 42,
        }),
        payout({
          idempotency_key: 'waiting-key',
          source_conversion_id: 2,
          bonus_amount: 20,
        }),
        payout({
          idempotency_key: 'voided-key',
          source_conversion_id: 3,
          bonus_amount: 9,
        }),
      ],
      bonuses,
    );

    expect(out.totals).toEqual({
      slots: 2,
      conversions: 1,
      friend_received: 280,
      earned: 42,
    });
  });
});

describe('buildReferralReceipt', () => {
  it('given no payouts > then the receipt is empty and every total is zero', () => {
    const out = buildReferralReceipt([]);

    expect(out.lines).toEqual([]);
    expect(out.totals).toEqual({
      slots: 0,
      conversions: 0,
      friend_received: 0,
      earned: 0,
    });
  });

  it('given one payout > then the line carries the id, the date, the cashback, the rate and the bonus', () => {
    const out = buildReferralReceipt([payout()]);

    expect(out.lines).toEqual([
      {
        conversion_id: '4419023',
        state: 'paid',
        paid_at: '2026-09-08T02:00:00.000Z',
        friend_received: 280,
        percent: 15,
        bonus: 42,
      },
    ]);
  });

  it('given several payouts > then the newest is first', () => {
    const out = buildReferralReceipt([
      payout({
        source_conversion_id: 1,
        createdAt: new Date('2026-08-21T00:00:00.000Z'),
      }),
      payout({
        source_conversion_id: 2,
        createdAt: new Date('2026-09-08T00:00:00.000Z'),
      }),
      payout({
        source_conversion_id: 3,
        createdAt: new Date('2026-09-01T00:00:00.000Z'),
      }),
    ]);

    expect(out.lines.map((l) => l.conversion_id)).toEqual(['2', '3', '1']);
  });

  it('given several payouts > then the totals are the sum of the lines shown', () => {
    const out = buildReferralReceipt([
      payout({ source_net_cashback: 280, bonus_amount: 42 }),
      payout({ source_net_cashback: 340, bonus_amount: 51 }),
      payout({ source_net_cashback: 120, bonus_amount: 18 }),
    ]);

    expect(out.totals).toEqual({
      slots: 3,
      conversions: 3,
      friend_received: 740,
      earned: 111,
    });
  });

  /*
   * `source_net_cashback` only started being recorded on 2026-09-10, when the
   * bonus became a share of the friend's cashback. Older rows hold the brand's
   * raw payout under a different field — a bigger number, and a lie under this
   * heading. Null is the only honest answer, and the screen prints a dash.
   */
  it('given a payout from before the cashback was recorded > then it reads null, not a wrong number', () => {
    const out = buildReferralReceipt([
      payout({ source_net_cashback: undefined, source_amount: 999 }),
    ]);

    expect(out.lines[0].friend_received).toBeNull();
  });

  it('given a payout with no cashback recorded > then it does not drag the total down', () => {
    const out = buildReferralReceipt([
      payout({ source_net_cashback: 280, bonus_amount: 42 }),
      payout({ source_net_cashback: undefined, bonus_amount: 30 }),
    ]);

    expect(out.totals.friend_received).toBe(280);
    expect(out.totals.earned).toBe(72);
    expect(out.totals.conversions).toBe(2);
  });

  /*
   * The conversion id reaches the screen as a string it can print and copy.
   * Newer networks namespace theirs (`opt:1234`), so it is not always a number.
   */
  it('given a namespaced conversion id > then it survives as written', () => {
    const out = buildReferralReceipt([
      payout({ source_conversion_id: 'opt:8891' }),
    ]);

    expect(out.lines[0].conversion_id).toBe('opt:8891');
  });

  it('given an unreadable amount > then the line still appears and contributes nothing', () => {
    const out = buildReferralReceipt([
      payout({ bonus_amount: 'nonsense', source_net_cashback: null }),
    ]);

    expect(out.lines[0].bonus).toBe(0);
    expect(out.lines[0].friend_received).toBeNull();
    expect(out.totals.conversions).toBe(1);
  });

  it('given fractional bonuses > then the total is not left with floating-point dust', () => {
    const out = buildReferralReceipt([
      payout({ bonus_amount: 0.1, source_net_cashback: 0.1 }),
      payout({ bonus_amount: 0.2, source_net_cashback: 0.2 }),
    ]);

    expect(out.totals.earned).toBe(0.3);
    expect(out.totals.friend_received).toBe(0.3);
  });

  it('given a missing date > then the line still renders rather than disappearing', () => {
    const out = buildReferralReceipt([payout({ createdAt: undefined })]);

    expect(out.lines).toHaveLength(1);
    expect(out.lines[0].paid_at).toBeNull();
  });
});
