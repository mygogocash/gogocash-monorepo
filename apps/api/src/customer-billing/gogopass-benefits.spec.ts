import {
  applyGoGoPassQuestBoost,
  applyGoGoPassRatingBoost,
  resolveGoGoPassBenefitMonth,
  resolveGoGoPassPilotGuardrail,
  resolveGoGoPassQuestBonusLedger,
  resolveGoGoPassBenefitEnvironment,
  resolveGoGoPassWithdrawWaiver,
} from './gogopass-benefits';

describe('GoGoPass benefit policy', () => {
  it('floors the 20% Quest bonus and includes it in the awarded total', () => {
    expect(applyGoGoPassQuestBoost(7, true)).toEqual({
      basePoints: 7,
      bonusPoints: 1,
      totalPoints: 8,
    });
    expect(applyGoGoPassQuestBoost(7, false)).toEqual({
      basePoints: 7,
      bonusPoints: 0,
      totalPoints: 7,
    });
  });

  it('snapshots a separate bonus row and reverses the original amount after expiry', () => {
    expect(
      resolveGoGoPassQuestBonusLedger({
        baseLedgerKey: 'quest:q1:task:t1:user:u1:epoch:0',
        basePoints: 7,
        entitledAtAward: true,
        ledgerType: 'add',
      }),
    ).toEqual({
      bonusLedgerKey: 'quest:q1:task:t1:user:u1:epoch:0:gogopass:v1',
      bonusPoints: 1,
      type: 'add',
    });

    expect(
      resolveGoGoPassQuestBonusLedger({
        baseLedgerKey: 'quest:q1:task:t1:user:u1:epoch:0:compensation',
        basePoints: 7,
        entitledAtAward: false,
        ledgerType: 'remove',
        originalBonusPoints: 1,
      }),
    ).toEqual({
      bonusLedgerKey:
        'quest:q1:task:t1:user:u1:epoch:0:compensation:gogopass:v1',
      bonusPoints: 1,
      originalBonusLedgerKey: 'quest:q1:task:t1:user:u1:epoch:0:gogopass:v1',
      type: 'remove',
    });
  });

  it('adds 20% to My Rating Score without exceeding the configured maximum', () => {
    expect(applyGoGoPassRatingBoost(501, 1_000, true)).toEqual({
      baseScore: 501,
      bonusScore: 100,
      effectiveScore: 601,
    });
    expect(applyGoGoPassRatingBoost(950, 1_000, true)).toEqual({
      baseScore: 950,
      bonusScore: 50,
      effectiveScore: 1_000,
    });
  });

  it('waives at most 20 THB for the first two THB withdrawals in a benefit month', () => {
    expect(
      resolveGoGoPassWithdrawWaiver({
        active: true,
        baseFee: 35,
        currency: 'THB',
        occupiedSlots: [1],
      }),
    ).toEqual({ eligible: true, discount: 20, finalFee: 15, slot: 2 });

    expect(
      resolveGoGoPassWithdrawWaiver({
        active: true,
        baseFee: 20,
        currency: 'THB',
        occupiedSlots: [1, 2],
      }),
    ).toEqual({ eligible: false, discount: 0, finalFee: 20 });

    expect(
      resolveGoGoPassWithdrawWaiver({
        active: true,
        baseFee: 1,
        currency: 'USD',
        occupiedSlots: [],
      }),
    ).toEqual({ eligible: false, discount: 0, finalFee: 1 });

    expect(
      resolveGoGoPassWithdrawWaiver({
        active: true,
        baseFee: 20,
        currency: 'THB',
        occupiedSlots: [2],
      }),
    ).toEqual({ eligible: true, discount: 20, finalFee: 0, slot: 1 });
  });

  it('resolveGoGoPassWithdrawWaiver > given a legacy fee past 2 decimals > then the base and the fee left are cut, never rounded (#3106 owner call 1)', () => {
    expect(
      resolveGoGoPassWithdrawWaiver({
        active: true,
        baseFee: 35.559,
        currency: 'THB',
        occupiedSlots: [],
      }),
    ).toEqual({ eligible: true, discount: 20, finalFee: 15.55, slot: 1 });
  });

  it('anchors annual-member allowances to monthly purchase anniversaries', () => {
    expect(
      resolveGoGoPassBenefitMonth(
        new Date('2026-01-31T10:30:00.000Z'),
        new Date('2026-02-28T12:00:00.000Z'),
      ),
    ).toEqual({
      startsAt: new Date('2026-02-28T10:30:00.000Z'),
      endsAt: new Date('2026-03-31T10:30:00.000Z'),
    });
  });

  it('allows the 100th pilot member, then closes enrollment at the 54k projection', () => {
    expect(resolveGoGoPassPilotGuardrail(99)).toMatchObject({
      enrollmentOpen: true,
      activeMembers: 99,
      projectedLiabilityThb: 53_460,
    });
    expect(resolveGoGoPassPilotGuardrail(100)).toMatchObject({
      enrollmentOpen: false,
      activeMembers: 100,
      projectedLiabilityThb: 54_000,
      reason: 'pilot_capacity_reached',
    });
  });

  it('uses sandbox benefits only outside production and fails production spend closed', () => {
    expect(
      resolveGoGoPassBenefitEnvironment({
        NODE_ENV: 'staging',
        REVENUECAT_ACCEPTED_ENVIRONMENT: 'sandbox',
      }),
    ).toBe('sandbox');
    expect(
      resolveGoGoPassBenefitEnvironment({
        NODE_ENV: 'production',
        REVENUECAT_ACCEPTED_ENVIRONMENT: 'sandbox',
      }),
    ).toBe('production');
    expect(
      resolveGoGoPassBenefitEnvironment({
        RAILWAY_ENVIRONMENT_NAME: 'production',
        REVENUECAT_ACCEPTED_ENVIRONMENT: 'sandbox',
      }),
    ).toBe('production');
    expect(
      resolveGoGoPassBenefitEnvironment({
        NODE_ENV: 'production',
        RAILWAY_ENVIRONMENT_NAME: 'staging',
        REVENUECAT_ACCEPTED_ENVIRONMENT: 'sandbox',
      }),
    ).toBe('sandbox');
  });
});
