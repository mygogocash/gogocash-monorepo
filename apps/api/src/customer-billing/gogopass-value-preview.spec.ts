import { parseGoGoPassValuePreviewResponse } from '@gogocash/contracts';
import {
  computeGoGoPassValuePreview,
  GOGOPASS_VALUE_PREVIEW_WINDOW_DAYS,
  resolveGoGoPassValuePreviewWindow,
  type GoGoPassValuePreviewQuestLedgerRow,
  type GoGoPassValuePreviewWithdrawal,
} from './gogopass-value-preview';

const DAY_MS = 24 * 60 * 60 * 1000;
const now = new Date('2026-09-27T12:00:00.000Z');
// The hypothetical membership is anchored at the window start, 90 days back.
const windowStart = new Date(now.getTime() - 90 * DAY_MS); // 2026-06-29T12:00Z
const oldAccount = new Date('2025-01-01T00:00:00.000Z');

function daysAfterStart(days: number): Date {
  return new Date(windowStart.getTime() + days * DAY_MS);
}

function withdrawal(
  overrides: Partial<
    Record<keyof GoGoPassValuePreviewWithdrawal, unknown>
  > = {},
): GoGoPassValuePreviewWithdrawal {
  return {
    createdAt: daysAfterStart(1),
    currency: 'THB',
    status: 'approved',
    withdraw_fee_base: 15,
    withdraw_fee_discount: 0,
    ...overrides,
  };
}

function questAward(
  overrides: Partial<
    Record<keyof GoGoPassValuePreviewQuestLedgerRow, unknown>
  > = {},
): GoGoPassValuePreviewQuestLedgerRow {
  return {
    action: 'quest_task_v2',
    createdAt: daysAfterStart(2),
    idempotency_key: `quest:65f0c0ffee1234567890abcd:task:t1:user:u1:epoch:0`,
    point: 100,
    type: 'add',
    ...overrides,
  };
}

function compute(input: {
  accountCreatedAt?: Date;
  questLedger?: GoGoPassValuePreviewQuestLedgerRow[];
  withdrawals?: GoGoPassValuePreviewWithdrawal[];
}) {
  return computeGoGoPassValuePreview({
    accountCreatedAt: input.accountCreatedAt ?? oldAccount,
    now,
    questLedger: input.questLedger ?? [],
    withdrawals: input.withdrawals ?? [],
  });
}

describe('resolveGoGoPassValuePreviewWindow', () => {
  it('is the trailing 90 days ending now', () => {
    expect(GOGOPASS_VALUE_PREVIEW_WINDOW_DAYS).toBe(90);
    expect(resolveGoGoPassValuePreviewWindow(now)).toEqual({
      endsAt: now,
      startsAt: windowStart,
    });
  });
});

describe('computeGoGoPassValuePreview', () => {
  it('reports integer satang and points over the trailing window, in the shared contract shape', () => {
    const result = compute({
      questLedger: [questAward({ point: 99 })],
      withdrawals: [withdrawal({ withdraw_fee_base: 12.5 })],
    });

    expect(result).toEqual({
      currency: 'THB',
      questAwardCount: 1,
      questBonusPoints: 19,
      windowDays: 90,
      windowEndAt: now.toISOString(),
      windowStartAt: windowStart.toISOString(),
      withdrawFeeSavingsSatang: 1250,
      withdrawFeeWaiverCount: 1,
    });
    expect(Number.isInteger(result?.withdrawFeeSavingsSatang)).toBe(true);
    expect(parseGoGoPassValuePreviewResponse({ preview: result })).toEqual({
      preview: result,
    });
  });

  it('waives min(fee, ฿20) per withdrawal, never more than the fee', () => {
    const result = compute({
      withdrawals: [
        withdrawal({ createdAt: daysAfterStart(1), withdraw_fee_base: 15 }),
        withdrawal({ createdAt: daysAfterStart(40), withdraw_fee_base: 35 }),
      ],
    });

    expect(result?.withdrawFeeSavingsSatang).toBe(1500 + 2000);
    expect(result?.withdrawFeeWaiverCount).toBe(2);
  });

  it('allows at most 2 waivers per membership-month window anchored at the window start', () => {
    const result = compute({
      withdrawals: [
        // Month 1 (days 0-30): three withdrawals, only two waived.
        withdrawal({ createdAt: daysAfterStart(1), withdraw_fee_base: 20 }),
        withdrawal({ createdAt: daysAfterStart(5), withdraw_fee_base: 20 }),
        withdrawal({ createdAt: daysAfterStart(10), withdraw_fee_base: 20 }),
        // Month 2: slots are fresh again.
        withdrawal({ createdAt: daysAfterStart(35), withdraw_fee_base: 20 }),
      ],
    });

    expect(result?.withdrawFeeWaiverCount).toBe(3);
    expect(result?.withdrawFeeSavingsSatang).toBe(6000);
  });

  it('allocates slots chronologically even when rows arrive unsorted', () => {
    const result = compute({
      withdrawals: [
        withdrawal({ createdAt: daysAfterStart(10), withdraw_fee_base: 5 }),
        withdrawal({ createdAt: daysAfterStart(1), withdraw_fee_base: 20 }),
        withdrawal({ createdAt: daysAfterStart(5), withdraw_fee_base: 20 }),
      ],
    });

    // The two earliest (฿20 each) take the slots; the later ฿5 does not.
    expect(result?.withdrawFeeSavingsSatang).toBe(4000);
    expect(result?.withdrawFeeWaiverCount).toBe(2);
  });

  it.each([
    ['pending', 'pending'],
    ['admin-rejected', 'rejected'],
    ['awaiting payout details', 'awaiting_payout_details'],
    // #3113: a returned transfer is read exactly like a rejection.
    ['bank-returned', 'returned'],
  ])(
    'lets an earlier %s request take a waiver slot without counting it as a saving',
    (_label, status) => {
      // The live waiver is claimed at request time and only an on-chain record
      // failure gives the slot back, so the earlier request would have used
      // one of the two slots.
      const result = compute({
        withdrawals: [
          withdrawal({ createdAt: daysAfterStart(1), status }),
          withdrawal({ createdAt: daysAfterStart(2), withdraw_fee_base: 20 }),
          withdrawal({ createdAt: daysAfterStart(3), withdraw_fee_base: 20 }),
        ],
      });

      expect(result?.withdrawFeeWaiverCount).toBe(1);
      expect(result?.withdrawFeeSavingsSatang).toBe(2000);
    },
  );

  it('does not let a coupon withdrawal take a waiver slot, because the two never stack', () => {
    const result = compute({
      withdrawals: [
        withdrawal({ coupon_id: 'c1', createdAt: daysAfterStart(1) }),
        withdrawal({ createdAt: daysAfterStart(2), withdraw_fee_base: 20 }),
        withdrawal({ createdAt: daysAfterStart(3), withdraw_fee_base: 20 }),
      ],
    });

    expect(result?.withdrawFeeWaiverCount).toBe(2);
    expect(result?.withdrawFeeSavingsSatang).toBe(4000);
  });

  it('counts a withdrawal that already carried a GoGoPass waiver at its pre-waiver fee', () => {
    const result = compute({
      withdrawals: [
        withdrawal({
          gogopass_fee_waiver: 15,
          withdraw_fee_base: 15,
          withdraw_fee_discount: 15,
        }),
      ],
    });

    expect(result?.withdrawFeeSavingsSatang).toBe(1500);
  });

  it('tolerates padded or mixed-case status and currency values', () => {
    const result = compute({
      withdrawals: [withdrawal({ currency: ' thb ', status: 'Paid ' })],
    });

    expect(result?.withdrawFeeSavingsSatang).toBe(1500);
  });

  it.each([
    ['a pending withdrawal (not charged yet)', { status: 'pending' }],
    ['a rejected withdrawal', { status: 'rejected' }],
    ['a status-less legacy row', { status: undefined }],
    ['a non-THB withdrawal', { currency: 'USDC' }],
    [
      'a coupon withdrawal (coupon and GoGoPass never stack)',
      { coupon_id: 'c1' },
    ],
    ['a coupon code withdrawal', { coupon_code: 'SAVE20' }],
    ['a withdrawal with a non-GoGoPass discount', { withdraw_fee_discount: 5 }],
    ['an internal MyCashback companion row', { parent_withdraw_id: 'w1' }],
    ['a legacy row without a recorded fee', { withdraw_fee_base: undefined }],
    ['a fee-free withdrawal', { withdraw_fee_base: 0 }],
    ['a negative fee', { withdraw_fee_base: -5 }],
    ['a non-numeric fee', { withdraw_fee_base: '15' }],
    ['a non-finite fee', { withdraw_fee_base: Number.POSITIVE_INFINITY }],
    [
      'a row before the window',
      { createdAt: new Date(windowStart.getTime() - 1) },
    ],
    ['a row after now', { createdAt: new Date(now.getTime() + 1) }],
    ['a row with an invalid date', { createdAt: new Date('invalid') }],
    ['a row with a string date', { createdAt: '2026-09-01T00:00:00.000Z' }],
  ])('does not claim a saving for %s', (_label, overrides) => {
    const result = compute({
      questLedger: [questAward({ point: 10 })],
      withdrawals: [withdrawal(overrides)],
    });

    expect(result?.withdrawFeeSavingsSatang).toBe(0);
    expect(result?.withdrawFeeWaiverCount).toBe(0);
  });

  it('adds floor(20%) per Quest award, summed per award rather than on the total', () => {
    const result = compute({
      questLedger: [
        questAward({ idempotency_key: 'quest:a:epoch:0', point: 99 }),
        questAward({ idempotency_key: 'quest:b:epoch:0', point: 5 }),
        questAward({ idempotency_key: 'quest:c:epoch:0', point: 4 }),
      ],
    });

    // 19 + 1 + 0 = 20, not floor(108 * 0.2) = 21.
    expect(result?.questBonusPoints).toBe(20);
    expect(result?.questAwardCount).toBe(2);
  });

  it('drops a Quest award that was later reversed', () => {
    const key = 'quest:65f0c0ffee1234567890abcd:task:t1:user:u1:epoch:0';
    const result = compute({
      questLedger: [
        questAward({ idempotency_key: key, point: 100 }),
        questAward({
          createdAt: daysAfterStart(3),
          idempotency_key: `${key}:compensation`,
          point: 100,
          type: 'remove',
        }),
        questAward({ idempotency_key: 'quest:other:epoch:1', point: 50 }),
      ],
    });

    expect(result?.questBonusPoints).toBe(10);
    expect(result?.questAwardCount).toBe(1);
  });

  it.each([
    ['a purchase point row', { action: 'purchase' }],
    ['a legacy referral row', { action: 'referral' }],
    ['a GoGoPass bonus row itself', { action: 'quest_task_v2_gogopass_bonus' }],
    ['a removal row', { type: 'remove' }],
    ['an award without an idempotency key', { idempotency_key: undefined }],
    ['a non-positive award', { point: 0 }],
    ['a negative award', { point: -50 }],
    ['a non-numeric award', { point: '100' }],
    [
      'an award before the window',
      { createdAt: new Date(windowStart.getTime() - 1) },
    ],
    ['an award after now', { createdAt: new Date(now.getTime() + 1) }],
  ])('does not claim Quest points for %s', (_label, overrides) => {
    const result = compute({
      questLedger: [questAward(overrides)],
      withdrawals: [withdrawal()],
    });

    expect(result?.questBonusPoints).toBe(0);
    expect(result?.questAwardCount).toBe(0);
  });

  it('returns null when there is nothing real to show', () => {
    expect(compute({})).toBeNull();
    expect(
      compute({
        questLedger: [questAward({ point: 4 })],
        withdrawals: [withdrawal({ status: 'rejected' })],
      }),
    ).toBeNull();
  });

  it('returns null while the account has under 30 days of history', () => {
    const history = {
      questLedger: [questAward()],
      withdrawals: [
        withdrawal({ createdAt: new Date(now.getTime() - DAY_MS) }),
      ],
    };

    expect(
      compute({
        ...history,
        accountCreatedAt: new Date(now.getTime() - 30 * DAY_MS + 1),
      }),
    ).toBeNull();
    expect(
      compute({
        ...history,
        accountCreatedAt: new Date(now.getTime() - 30 * DAY_MS),
      }),
    ).not.toBeNull();
  });

  it('returns null for an unusable account creation time rather than guessing', () => {
    expect(
      compute({
        accountCreatedAt: new Date('invalid'),
        withdrawals: [withdrawal()],
      }),
    ).toBeNull();
    expect(
      compute({
        accountCreatedAt: new Date(now.getTime() + DAY_MS),
        withdrawals: [withdrawal()],
      }),
    ).toBeNull();
  });
});
