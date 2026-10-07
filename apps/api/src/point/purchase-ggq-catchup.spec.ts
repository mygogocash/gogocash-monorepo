import { legacyPurchasePointKey } from '../tasks/legacy-reward-identity';
import {
  estimatePurchaseGgqPoints,
  planPurchaseGgqCatchup,
  planPurchaseGgqCatchupRow,
  purchaseGgqCatchupCandidateFilter,
  runPurchaseGgqCatchup,
} from './purchase-ggq-catchup';

const NOW = new Date('2026-10-07T00:00:00.000Z');
const THB_PER_USD = 35;

function conversion(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: 'c1',
    conversion_id: 991,
    source: 'involve',
    provider_account: 'default',
    user_id: '507f1f77bcf86cd799439011',
    offer_name: 'Shopee TH',
    payout: 1000,
    sale_amount: 250,
    currency: 'THB',
    conversion_status: 'approved',
    lifecycle_occurred_at: new Date('2026-05-01T12:00:00.000Z'),
    ...overrides,
  };
}

describe('purchaseGgqCatchupCandidateFilter', () => {
  it('given the catch-up filter > then it has no approval-date window', () => {
    // The nightly repair ages out at 90 days. Catch-up must not.
    const filter = purchaseGgqCatchupCandidateFilter();
    expect(JSON.stringify(filter)).not.toContain('lifecycle_occurred_at');
    expect(JSON.stringify(filter)).not.toContain('datetime_conversion');
  });

  it('given the catch-up filter > then synthetic payouts and guests are out', () => {
    const filter = purchaseGgqCatchupCandidateFilter();
    const text = JSON.stringify(filter);
    expect(text).toContain('reward_conversion_quest');
    expect(text).toContain('referral_bonus_conversion');
    expect(text).toContain('user_id:guest');
  });
});

describe('estimatePurchaseGgqPoints', () => {
  it('given a frozen amount > then it uses the freeze, not sale_amount', () => {
    expect(
      estimatePurchaseGgqPoints(
        { legacy_point_amount: 120, sale_amount: 999, currency: 'THB' },
        THB_PER_USD,
      ),
    ).toBe(120);
  });

  it('given USD sale_amount > then it floors through the FX rate', () => {
    expect(
      estimatePurchaseGgqPoints(
        { sale_amount: 10.9, currency: 'USD' },
        THB_PER_USD,
      ),
    ).toBe(381);
  });
});

describe('planPurchaseGgqCatchupRow', () => {
  it('given an unstamped member purchase older than 90 days > then it is owed and flagged', () => {
    const planned = planPurchaseGgqCatchupRow(conversion(), {
      now: NOW,
      thbPerUsd: THB_PER_USD,
    });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(planned.row).toMatchObject({
      conversionId: 991,
      memberUserId: '507f1f77bcf86cd799439011',
      shop: 'Shopee TH',
      pointsDue: 250,
      needsStamp: true,
      olderThanRepairWindow: true,
    });
    expect(planned.row.payoutKey).toBe(legacyPurchasePointKey(conversion()));
  });

  it('given a purchase already stamped ready but unpaid > then it still owes points', () => {
    // The nightly award window left this behind after stamping.
    const row = conversion({
      legacy_point_reconciliation_status: 'ready',
      legacy_point_reconciliation_version: 1,
      legacy_point_payout_key: legacyPurchasePointKey(conversion()),
      lifecycle_occurred_at: new Date('2026-09-20T00:00:00.000Z'),
    });
    const planned = planPurchaseGgqCatchupRow(row, {
      now: NOW,
      thbPerUsd: THB_PER_USD,
    });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(planned.row.needsStamp).toBe(false);
    expect(planned.row.olderThanRepairWindow).toBe(false);
  });

  it('given a guest click > then it is skipped, not paid', () => {
    const planned = planPurchaseGgqCatchupRow(
      conversion({
        user_id: undefined,
        aff_sub1: 'user_id:guest',
      }),
      { now: NOW, thbPerUsd: THB_PER_USD },
    );
    expect(planned).toEqual({
      ok: false,
      skip: {
        conversionMongoId: 'c1',
        conversionId: 991,
        reason: 'no_member',
      },
    });
  });

  it('given a row with no member > then it is skipped', () => {
    const planned = planPurchaseGgqCatchupRow(
      conversion({ user_id: undefined, aff_sub1: undefined }),
      { now: NOW, thbPerUsd: THB_PER_USD },
    );
    expect(planned).toMatchObject({
      ok: false,
      skip: { reason: 'no_member' },
    });
  });

  it('given an already paid purchase > then it is skipped', () => {
    const planned = planPurchaseGgqCatchupRow(conversion({ add_point: true }), {
      now: NOW,
      thbPerUsd: THB_PER_USD,
    });
    expect(planned).toMatchObject({
      ok: false,
      skip: { reason: 'already_paid' },
    });
  });
});

describe('runPurchaseGgqCatchup', () => {
  it('given dry-run > then it lists owed rows and writes nothing', async () => {
    const stamp = jest.fn();
    const award = jest.fn();
    const report = await runPurchaseGgqCatchup(
      [conversion(), conversion({ _id: 'c2', conversion_id: 992 })],
      { apply: false },
      {
        now: NOW,
        thbPerUsd: THB_PER_USD,
        stamp,
        award,
      },
    );

    expect(report.mode).toBe('dry-run');
    expect(report.owed).toBe(2);
    expect(report.olderThanRepairWindow).toBe(2);
    expect(report.rows).toHaveLength(2);
    expect(stamp).not.toHaveBeenCalled();
    expect(award).not.toHaveBeenCalled();
  });

  it('given apply > then it stamps then awards points with no referral hook', async () => {
    const stamp = jest.fn().mockResolvedValue(true);
    const award = jest.fn().mockResolvedValue({ ok: true });
    const report = await runPurchaseGgqCatchup(
      [conversion()],
      { apply: true },
      {
        now: NOW,
        thbPerUsd: THB_PER_USD,
        stamp,
        award,
      },
    );

    expect(report.mode).toBe('apply');
    expect(report.stamped).toBe(1);
    expect(report.awarded).toBe(1);
    expect(report.rows).toEqual([]);
    expect(stamp).toHaveBeenCalledTimes(1);
    expect(award).toHaveBeenCalledTimes(1);
  });

  it('given apply with a referral hook > then it refuses before any write', async () => {
    await expect(
      runPurchaseGgqCatchup(
        [conversion()],
        { apply: true },
        {
          now: NOW,
          thbPerUsd: THB_PER_USD,
          stamp: jest.fn(),
          award: jest.fn(),
          referralBonus: jest.fn() as never,
        },
      ),
    ).rejects.toThrow(/refuses a referral bonus hook/);
  });

  it('given a second apply on already-paid rows > then the plan is empty (idempotent)', async () => {
    const { rows } = planPurchaseGgqCatchup([conversion({ add_point: true })], {
      now: NOW,
      thbPerUsd: THB_PER_USD,
    });
    expect(rows).toEqual([]);
  });
});
