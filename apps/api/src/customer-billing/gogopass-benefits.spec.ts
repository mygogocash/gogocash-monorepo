import { createHmac } from 'node:crypto';
import {
  applyGoGoPassQuestBoost,
  applyGoGoPassRatingBoost,
  goGoPassPayoutAccountFingerprint,
  resolveGoGoPassBenefitAnchor,
  resolveGoGoPassBenefitMonth,
  resolveGoGoPassPeriodBenefits,
  resolveGoGoPassPilotGuardrail,
  resolveGoGoPassQuestBonusLedger,
  resolveGoGoPassBenefitEnvironment,
  resolveGoGoPassTrialBenefitPolicy,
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
    ).toEqual({
      discount: 20,
      discountSatang: 2_000,
      eligible: true,
      finalFee: 15,
      finalFeeSatang: 1_500,
      remainingAfterClaim: 0,
      slot: 2,
      trial: false,
    });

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
    ).toEqual({
      discount: 20,
      discountSatang: 2_000,
      eligible: true,
      finalFee: 0,
      finalFeeSatang: 0,
      remainingAfterClaim: 0,
      slot: 1,
      trial: false,
    });
  });

  it('computes the waiver in integer satang and keeps the baht view identical', () => {
    expect(
      resolveGoGoPassWithdrawWaiver({
        active: true,
        baseFee: 15.35,
        currency: 'thb',
        occupiedSlots: [],
      }),
    ).toEqual({
      discount: 15.35,
      discountSatang: 1_535,
      eligible: true,
      finalFee: 0,
      finalFeeSatang: 0,
      remainingAfterClaim: 1,
      slot: 1,
      trial: false,
    });

    expect(
      resolveGoGoPassWithdrawWaiver({
        active: true,
        baseFee: 35.5,
        currency: 'THB',
        occupiedSlots: [],
      }),
    ).toMatchObject({
      discountSatang: 2_000,
      finalFee: 15.5,
      finalFeeSatang: 1_550,
    });

    for (const baseFee of [0, 0.004, -5, Number.NaN, Infinity]) {
      expect(
        resolveGoGoPassWithdrawWaiver({
          active: true,
          baseFee,
          currency: 'THB',
          occupiedSlots: [],
        }),
      ).toMatchObject({ discount: 0, eligible: false });
    }
  });

  describe('free-trial benefit policy', () => {
    const limitedTrial = {
      benefitsBarred: false,
      policy: 'limited' as const,
      waiverAlreadyClaimed: false,
    };

    it('gives a limited trial exactly one waiver and reports none left', () => {
      expect(
        resolveGoGoPassWithdrawWaiver({
          active: true,
          baseFee: 25,
          currency: 'THB',
          occupiedSlots: [],
          periodType: 'trial',
          trial: limitedTrial,
        }),
      ).toEqual({
        discount: 20,
        discountSatang: 2_000,
        eligible: true,
        finalFee: 5,
        finalFeeSatang: 500,
        remainingAfterClaim: 0,
        slot: 1,
        trial: true,
      });

      expect(
        resolveGoGoPassWithdrawWaiver({
          active: true,
          baseFee: 25,
          currency: 'THB',
          occupiedSlots: [1],
          periodType: 'trial',
          trial: limitedTrial,
        }),
      ).toEqual({ discount: 0, eligible: false, finalFee: 25 });
    });

    it('refuses a second trial waiver claimed by this member or the same payout account', () => {
      expect(
        resolveGoGoPassWithdrawWaiver({
          active: true,
          baseFee: 25,
          currency: 'THB',
          occupiedSlots: [],
          periodType: 'trial',
          trial: { ...limitedTrial, waiverAlreadyClaimed: true },
        }),
      ).toEqual({ discount: 0, eligible: false, finalFee: 25 });
    });

    it('bars every trial benefit after repeated refunds, whatever the policy', () => {
      for (const policy of ['limited', 'full'] as const) {
        const trial = {
          benefitsBarred: true,
          policy,
          waiverAlreadyClaimed: false,
        };
        expect(
          resolveGoGoPassWithdrawWaiver({
            active: true,
            baseFee: 25,
            currency: 'THB',
            occupiedSlots: [],
            periodType: 'trial',
            trial,
          }),
        ).toMatchObject({ eligible: false });
        expect(
          resolveGoGoPassPeriodBenefits({ periodType: 'trial', trial }),
        ).toEqual({ boostsActive: false, trial: true, withdrawWaiverSlots: 0 });
      }
    });

    it('fails closed when a trial member arrives without the trial checks', () => {
      expect(
        resolveGoGoPassWithdrawWaiver({
          active: true,
          baseFee: 25,
          currency: 'THB',
          occupiedSlots: [],
          periodType: 'trial',
        }),
      ).toEqual({ discount: 0, eligible: false, finalFee: 25 });
      expect(resolveGoGoPassPeriodBenefits({ periodType: 'trial' })).toEqual({
        boostsActive: false,
        trial: true,
        withdrawWaiverSlots: 0,
      });
    });

    it('gives a full-policy trial the paid allowance', () => {
      const trial = {
        benefitsBarred: false,
        policy: 'full' as const,
        waiverAlreadyClaimed: true,
      };
      expect(
        resolveGoGoPassWithdrawWaiver({
          active: true,
          baseFee: 25,
          currency: 'THB',
          occupiedSlots: [1],
          periodType: 'trial',
          trial,
        }),
      ).toMatchObject({
        eligible: true,
        remainingAfterClaim: 0,
        slot: 2,
        trial: true,
      });
    });

    it.each([['normal'], ['intro'], [undefined]] as const)(
      'keeps the paid allowance for period %j (rows projected before trial mapping included)',
      (periodType) => {
        expect(
          resolveGoGoPassPeriodBenefits({ periodType, trial: limitedTrial }),
        ).toEqual({ boostsActive: true, trial: false, withdrawWaiverSlots: 2 });
        expect(
          resolveGoGoPassWithdrawWaiver({
            active: true,
            baseFee: 25,
            currency: 'THB',
            occupiedSlots: [1],
            periodType,
          }),
        ).toMatchObject({ eligible: true, slot: 2, trial: false });
      },
    );

    it('keeps the Quest and rating boosts in a limited trial', () => {
      expect(
        resolveGoGoPassPeriodBenefits({
          periodType: 'trial',
          trial: limitedTrial,
        }),
      ).toEqual({ boostsActive: true, trial: true, withdrawWaiverSlots: 1 });
    });

    it('defaults the trial policy to limited and accepts only an explicit full', () => {
      expect(resolveGoGoPassTrialBenefitPolicy({})).toBe('limited');
      expect(
        resolveGoGoPassTrialBenefitPolicy({
          GOGOPASS_TRIAL_BENEFIT_POLICY: ' FULL ',
        }),
      ).toBe('full');
      for (const raw of ['', 'unlimited', 'true', '1', 'limited']) {
        expect(
          resolveGoGoPassTrialBenefitPolicy({
            GOGOPASS_TRIAL_BENEFIT_POLICY: raw,
          }),
        ).toBe('limited');
      }
    });
  });

  describe('payout account fingerprint', () => {
    const secret = 's'.repeat(32);
    /** What the withdraw path holds: the account number and the typed bank. */
    const fingerprintOf = (accountNumber: string, bankName = 'KBank') => {
      const payoutAccount = { accountNumber, bankName, secret };
      return goGoPassPayoutAccountFingerprint(payoutAccount);
    };
    const hmacOfDigits = (digits: string) =>
      createHmac('sha256', secret)
        .update(`gogopass-trial-payout-account-v3\n${digits}`)
        .digest('hex');

    it('is a keyed HMAC of the canonical digits alone under the v3 domain, never the account number', () => {
      const fingerprint = fingerprintOf('123-4-56789-0', 'Kasikorn Bank');
      expect(fingerprint).toBe(hmacOfDigits('1234567890'));
      expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);
      expect(fingerprint).not.toContain('1234567890');
    });

    it('separates accounts and keys', () => {
      const fingerprint = fingerprintOf('1234567890');
      expect(fingerprintOf('1234567891')).not.toBe(fingerprint);
      expect(
        goGoPassPayoutAccountFingerprint({
          accountNumber: '1234567890',
          secret: 't'.repeat(32),
        }),
      ).not.toBe(fingerprint);
    });

    /*
     * Round 4 finding: the bank alias table split one real account by
     * spelling ('BKK Bank' read as Kasikorn because 'bkkbank' contains
     * 'kbank'; a branch suffix changed the match), so each spelling earned
     * another trial waiver. Owner rule: one trial waiver per payout bank
     * account, so the bank name is not part of the identity at all.
     */
    it('is one account whatever bank name, alias or branch travels with the same digits', () => {
      const canonical = fingerprintOf('1234567890', 'Bangkok Bank');
      for (const bankName of [
        'BKK Bank',
        'Bangkok Bank - Silom branch',
        'Bangkok Bank (สาขาสีลม)',
        'ธนาคารกรุงเทพ สาขาสีลม',
        'BBL',
        'Kasikorn Bank',
        'KBank',
        'SCB',
        'Deutsche Bank',
        'PromptPay (Phone)',
        ' ',
      ]) {
        expect({
          bankName,
          same: fingerprintOf('1234567890', bankName),
        }).toEqual({ bankName, same: canonical });
      }
    });

    it('maps every way a person can type the same account number to one fingerprint', () => {
      const canonical = fingerprintOf('1234567890');
      for (const accountNumber of [
        '123.456.7890',
        '123/4567890',
        '123-4-56789-0',
        '(123) 456 7890',
        'A/C 1234567890.',
        ' 1234567890 ',
        '１２３４５６７８９０',
        '๑๒๓๔๕๖๗๘๙๐',
        '12345๖๗๘๙๐',
        '١٢٣٤٥٦٧٨٩٠',
      ]) {
        expect({ accountNumber, same: fingerprintOf(accountNumber) }).toEqual({
          accountNumber,
          same: canonical,
        });
      }
    });

    it('reads a Thai mobile in its 10-digit form, so a PromptPay mobile shares the digits space of bank accounts', () => {
      const phone = fingerprintOf('0812345678', 'PromptPay (Phone)');
      for (const [accountNumber, bankName] of [
        ['+66 81 234 5678', 'PromptPay (Phone)'],
        ['66812345678', 'Prompt Pay'],
        ['812345678', 'พร้อมเพย์'],
        ['081-234-5678', 'PromptPay'],
        // The same digits typed as a bank account are the same identity.
        ['0812345678', 'KBank'],
        ['66812345678', 'KBank'],
      ]) {
        expect({
          accountNumber,
          bankName,
          same: fingerprintOf(accountNumber, bankName),
        }).toEqual({ accountNumber, bankName, same: phone });
      }
      expect(phone).toBe(hmacOfDigits('0812345678'));
      // Any other length is not a mobile and keeps its digits as typed.
      for (const digits of ['6612345678901', '123456789012', '8123456789']) {
        expect(fingerprintOf(digits, 'PromptPay (Citizen ID)')).toBe(
          hmacOfDigits(digits),
        );
      }
    });

    it('refuses an account it cannot read in full, so the caller fails closed instead of fingerprinting part of it', () => {
      for (const accountNumber of [
        '',
        ' - ',
        '123',
        '1'.repeat(21),
        // Devanagari digits: not mapped, so never silently dropped.
        '12345६७८९०',
      ]) {
        expect(() => fingerprintOf(accountNumber)).toThrow(
          /payout account number/,
        );
      }
    });

    it('refuses a short key so the caller fails closed', () => {
      expect(() =>
        goGoPassPayoutAccountFingerprint({
          accountNumber: '1234567890',
          secret: 'short',
        }),
      ).toThrow(/key of at least 32 characters/);
    });
  });

  describe('benefit month anchor', () => {
    const spanStartsAt = new Date('2026-03-01T00:00:00.000Z');

    it('keeps the recorded anchor through a plan switch so waiver slots do not reset', () => {
      expect(
        resolveGoGoPassBenefitAnchor({
          continuesMembership: true,
          existingAnchor: new Date('2026-01-15T09:00:00.000Z'),
          providerOriginalPurchaseAt: new Date('2026-03-20T00:00:00.000Z'),
          spanStartsAt,
        }),
      ).toEqual(new Date('2026-01-15T09:00:00.000Z'));
    });

    it('takes the provider original purchase for a new membership span', () => {
      expect(
        resolveGoGoPassBenefitAnchor({
          continuesMembership: false,
          existingAnchor: new Date('2025-01-15T09:00:00.000Z'),
          providerOriginalPurchaseAt: new Date('2026-02-20T00:00:00.000Z'),
          spanStartsAt,
        }),
      ).toEqual(new Date('2026-02-20T00:00:00.000Z'));
      expect(
        resolveGoGoPassBenefitAnchor({
          continuesMembership: false,
          spanStartsAt,
        }),
      ).toEqual(spanStartsAt);
    });

    it('ignores a malformed or later-than-span recorded anchor', () => {
      for (const existingAnchor of [
        new Date('not-a-date'),
        new Date('2026-03-01T00:00:00.001Z'),
        null,
      ]) {
        expect(
          resolveGoGoPassBenefitAnchor({
            continuesMembership: true,
            existingAnchor,
            providerOriginalPurchaseAt: new Date('2026-02-20T00:00:00.000Z'),
            spanStartsAt,
          }),
        ).toEqual(new Date('2026-02-20T00:00:00.000Z'));
      }
    });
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
