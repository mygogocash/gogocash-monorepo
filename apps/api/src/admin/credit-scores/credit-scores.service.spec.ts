import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { NotFoundException } from '@nestjs/common';
import { CreditScoresService } from './credit-scores.service';
import { User } from 'src/user/schemas/user.schema';
import { CreditScoreConfig } from './schemas/credit-score-config.schema';
import { CreditScoreAudit } from './schemas/credit-score-audit.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { AdminActivityService } from '../activity/admin-activity.service';
import { Membership } from '../membership/schemas/membership.schema';
import { Types } from 'mongoose';
import { REVENUECAT_OPTIONS } from 'src/customer-billing/revenuecat.types';

const revenueCatOptions = {
  acceptedEnvironment: 'production',
  apiBaseUrl: 'https://api.revenuecat.com/v1',
  apiKey: 'secret',
  enabled: true,
  entitlementId: 'gogopass',
  productIds: ['gogopass_annual_thb', 'gogopass_monthly_thb'],
  purchaseOpensAt: null,
  restoreBehavior: 'keep_original',
  tierId: '65f0c0ffee1234567890abce',
  webhookAuthorization: 'authorization',
  webhookHmacSecret: 'a'.repeat(64),
} as const;

describe('CreditScoresService', () => {
  let service: CreditScoresService;
  let userModel: any;
  let creditScoreConfigModel: any;
  let creditScoreAuditModel: any;
  let conversionModel: any;
  let membershipModel: any;
  let adminActivity: any;

  beforeEach(async () => {
    userModel = {
      find: jest.fn().mockReturnThis(),
      findById: jest.fn().mockReturnThis(),
      findByIdAndUpdate: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
      countDocuments: jest.fn().mockReturnThis(),
    };

    creditScoreConfigModel = {
      findOne: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({
        toObject: () => ({
          tiers: [{ name: 'Gold', min_score: 500, max_score: 1000 }],
          weights: {
            conversion_count: 0.25,
            total_spend: 0.25,
            referral_count: 0.25,
            account_age_days: 0.25,
          },
          max_score: 1000,
        }),
      }),
      findOneAndUpdate: jest.fn().mockReturnThis(),
    };

    creditScoreAuditModel = {
      find: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({
        toObject: () => ({ change_type: 'manual_override' }),
      }),
    };

    conversionModel = {
      countDocuments: jest.fn().mockReturnThis(),
      aggregate: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
    };

    membershipModel = {
      findOne: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(null),
    };

    adminActivity = {
      append: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CreditScoresService,
        { provide: getModelToken(User.name), useValue: userModel },
        {
          provide: getModelToken(CreditScoreConfig.name),
          useValue: creditScoreConfigModel,
        },
        {
          provide: getModelToken(CreditScoreAudit.name),
          useValue: creditScoreAuditModel,
        },
        { provide: getModelToken(Conversion.name), useValue: conversionModel },
        { provide: getModelToken(Membership.name), useValue: membershipModel },
        { provide: AdminActivityService, useValue: adminActivity },
        { provide: REVENUECAT_OPTIONS, useValue: revenueCatOptions },
      ],
    }).compile();

    service = module.get<CreditScoresService>(CreditScoresService);
  });

  it('returns the default config without writing on a viewer read', async () => {
    const config = await service.getConfig();
    expect(config).toBeDefined();
    expect(config.max_score).toBe(1000);
    expect(creditScoreConfigModel.create).not.toHaveBeenCalled();
  });

  it('throws NotFoundException when overriding score for missing user', async () => {
    const validId = new Types.ObjectId().toHexString();
    userModel.exec.mockResolvedValue(null);

    await expect(
      service.override(validId, 600, 'good performance', {
        id: 'admin1',
        label: 'Admin',
      }),
    ).rejects.toThrow(NotFoundException);
  });

  it('executes score override and logs audit activity', async () => {
    const validId = new Types.ObjectId().toHexString();
    userModel.exec.mockResolvedValue({
      _id: validId,
      credit_score: 100,
      credit_tier: 'Bronze',
    });

    const audit = await service.override(validId, 600, 'bonus adjustment', {
      id: 'admin1',
      label: 'Admin',
    });
    expect(audit).toBeDefined();
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'credit_score.overridden',
        entity_id: validId,
      }),
    );
  });

  it('getOrRefreshCustomerRating > given valid user > computes, persists, and returns rating payload', async () => {
    const validId = new Types.ObjectId().toHexString();
    const createdAt = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    creditScoreConfigModel.exec.mockResolvedValue({
      tiers: [
        { name: 'Bronze', min_score: 0, max_score: 200 },
        { name: 'Silver', min_score: 201, max_score: 500 },
        { name: 'Gold', min_score: 501, max_score: 800 },
        { name: 'Platinum', min_score: 801, max_score: 1000 },
      ],
      weights: {
        conversion_count: 0.25,
        total_spend: 0.25,
        referral_count: 0.25,
        account_age_days: 0.25,
      },
      max_score: 1000,
    });

    // findById used twice (user lookup in calculateScore + optional refresh path)
    userModel.findById.mockReturnValue({
      lean: () => ({
        exec: jest.fn().mockResolvedValue({
          _id: validId,
          credit_score: 0,
          credit_tier: 'none',
          email_verified: true,
          mobile: '+66810000000',
          username: 'demo',
          birthdate: '1990-01-01',
          createdAt,
        }),
      }),
    });
    userModel.findByIdAndUpdate.mockReturnValue({
      exec: jest.fn().mockResolvedValue({}),
    });
    userModel.countDocuments.mockReturnValue({
      exec: jest.fn().mockResolvedValue(2), // referrals
    });
    conversionModel.countDocuments.mockReturnValue({
      exec: jest.fn().mockResolvedValue(4),
    });
    conversionModel.aggregate.mockReturnValue({
      exec: jest.fn().mockResolvedValue([{ total: 5000 }]),
    });

    const result = await service.getOrRefreshCustomerRating(validId);

    expect(result.score).toBeGreaterThanOrEqual(0);
    expect(result.max_score).toBe(1000);
    expect(['Bronze', 'Silver', 'Gold', 'Platinum', 'none']).toContain(
      result.tier,
    );
    expect(result.breakdown).toEqual(
      expect.objectContaining({
        conversion_count: 4,
        total_spend: 5000,
        referral_count: 2,
      }),
    );
    expect(result.verification).toEqual({
      email_verified: true,
      phone_verified: true,
      profile_complete: true,
    });
    expect(userModel.findByIdAndUpdate).toHaveBeenCalled();
  });

  it('getOrRefreshCustomerRating > given an active provider membership > applies the 20% boost once to the freshly computed base score', async () => {
    const validId = new Types.ObjectId().toHexString();
    const baseBreakdown = {
      conversion_count: 4,
      total_spend: 5000,
      referral_count: 2,
      account_age_days: 10,
      weighted_conversion: 0.01,
      weighted_spend: 0.0125,
      weighted_referral: 0.01,
      weighted_age: 0.0068,
      raw_total: 0.501,
      final_score: 501,
    };
    jest.spyOn(service, 'getConfig').mockResolvedValue({
      tiers: [
        { name: 'Silver', min_score: 0, max_score: 500 },
        { name: 'Gold', min_score: 501, max_score: 800 },
        { name: 'Platinum', min_score: 801, max_score: 1000 },
      ],
      max_score: 1000,
    } as any);
    jest.spyOn(service, 'calculateScore').mockResolvedValue(baseBreakdown);
    userModel.findById.mockReturnValue({
      lean: () => ({
        exec: jest.fn().mockResolvedValue({
          _id: validId,
          credit_score: 0,
          credit_tier: 'none',
          email_verified: true,
          mobile: '+66810000000',
          username: 'member',
          birthdate: '1990-01-01',
        }),
      }),
    });
    userModel.findByIdAndUpdate.mockReturnValue({
      exec: jest.fn().mockResolvedValue({}),
    });
    conversionModel.countDocuments.mockReturnValue({
      exec: jest.fn().mockResolvedValue(0),
    });
    conversionModel.aggregate.mockReturnValue({
      exec: jest.fn().mockResolvedValue([]),
    });
    const ratingAt = new Date();
    membershipModel.findOne.mockReturnValue({
      lean: () => ({
        exec: jest.fn().mockResolvedValue({
          // last_verified_at must be strictly before the service's qualify
          // clock. Stamping `new Date()` inside lean() is 1ms *after* the
          // pre-query `now` on a loaded CI worker and drops the boost
          // (Depot CI / api · tests on #1977).
          end_date: new Date(ratingAt.getTime() + 86_400_000),
          last_verified_at: new Date(ratingAt.getTime() - 60_000),
          provider_entitlement_id: 'gogopass',
          provider_environment: 'production',
          provider_product_id: 'gogopass_monthly_thb',
          source: 'revenuecat',
          start_date: new Date(ratingAt.getTime() - 86_400_000),
          status: 'active',
          tier_id: revenueCatOptions.tierId,
        }),
      }),
    });

    const result = await service.getOrRefreshCustomerRating(validId);

    expect(membershipModel.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        last_verified_at: { $gte: expect.any(Date) },
        provider_entitlement_id: 'gogopass',
        provider_environment: 'production',
        provider_product_id: {
          $in: ['gogopass_annual_thb', 'gogopass_monthly_thb'],
        },
        tier_id: revenueCatOptions.tierId,
      }),
    );

    expect(result).toEqual(
      expect.objectContaining({
        score: 601,
        tier: 'Gold',
        breakdown: expect.objectContaining({
          base_score: 501,
          gogopass_bonus_score: 100,
          final_score: 601,
        }),
      }),
    );
    expect(userModel.findByIdAndUpdate).toHaveBeenCalledWith(
      expect.anything(),
      { $set: { credit_score: 601, credit_tier: 'Gold' } },
    );
  });

  /*
   * Round 2 finding: the rating boost read only the membership, so a trial
   * member barred by 2+ refunds, or any trial member while the billing
   * ledger is off, still got +20%. It follows the same trial policy as the
   * withdrawal waiver now.
   */
  describe('getOrRefreshCustomerRating > GoGoPass trial policy', () => {
    const trialEnv = {
      GOGOPASS_BILLING_LEDGER_ENABLED: 'true',
      GOGOPASS_PAYOUT_FINGERPRINT_SECRET: 'r'.repeat(32),
      GOGOPASS_TRIAL_BENEFIT_POLICY: undefined,
    };
    const saved: Record<string, string | undefined> = {};

    beforeEach(() => {
      for (const key of Object.keys(trialEnv)) saved[key] = process.env[key];
    });
    afterEach(() => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    async function ratingFor(
      periodType: 'normal' | 'trial',
      env: Record<string, string | undefined>,
      refunds = 0,
    ) {
      for (const [key, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      const validId = new Types.ObjectId().toHexString();
      jest.spyOn(service, 'getConfig').mockResolvedValue({
        tiers: [{ name: 'Gold', min_score: 0, max_score: 1000 }],
        max_score: 1000,
      } as any);
      jest.spyOn(service, 'calculateScore').mockResolvedValue({
        conversion_count: 0,
        total_spend: 0,
        referral_count: 0,
        account_age_days: 0,
        weighted_conversion: 0,
        weighted_spend: 0,
        weighted_referral: 0,
        weighted_age: 0,
        raw_total: 0.5,
        final_score: 500,
      });
      userModel.findById.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue({
            _id: validId,
            credit_score: 0,
            credit_tier: 'none',
          }),
        }),
      });
      userModel.findByIdAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });
      const ratingAt = new Date();
      membershipModel.findOne.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue({
            end_date: new Date(ratingAt.getTime() + 86_400_000),
            last_verified_at: new Date(ratingAt.getTime() - 60_000),
            provider_entitlement_id: 'gogopass',
            provider_environment: 'production',
            provider_period_type: periodType,
            provider_product_id: 'gogopass_monthly_thb',
            source: 'revenuecat',
            start_date: new Date(ratingAt.getTime() - 86_400_000),
            status: 'active',
            tier_id: revenueCatOptions.tierId,
          }),
        }),
      });
      const ledger = {
        countDocuments: jest.fn(async (filter: { event_type: string }) =>
          filter.event_type === 'refund' ? refunds : 0,
        ),
      };
      membershipModel.db = {
        collection: jest.fn((name: string) =>
          name === 'gogopass_trial_waiver_claims'
            ? { findOne: jest.fn().mockResolvedValue(null) }
            : ledger,
        ),
      };
      const result = await service.getOrRefreshCustomerRating(validId);
      return { breakdown: result.breakdown, db: membershipModel.db };
    }

    it('given a trial member in good standing with the policy wired > then the boost applies', async () => {
      const { breakdown } = await ratingFor('trial', trialEnv);

      expect(breakdown).toEqual(
        expect.objectContaining({
          gogopass_bonus_score: 100,
          final_score: 600,
        }),
      );
    });

    it('given a trial member with 2 refunds > then no rating boost', async () => {
      const { breakdown } = await ratingFor('trial', trialEnv, 2);

      expect(breakdown).toEqual(
        expect.objectContaining({ gogopass_bonus_score: 0, final_score: 500 }),
      );
    });

    it('given a trial member while the billing ledger is off > then no rating boost (fail closed)', async () => {
      const { breakdown } = await ratingFor('trial', {
        ...trialEnv,
        GOGOPASS_BILLING_LEDGER_ENABLED: undefined,
      });

      expect(breakdown).toEqual(
        expect.objectContaining({ gogopass_bonus_score: 0, final_score: 500 }),
      );
    });

    it('given a paid member with 2 refunds > then the boost applies and the trial policy is not read', async () => {
      const { breakdown, db } = await ratingFor('normal', trialEnv, 2);

      expect(breakdown).toEqual(
        expect.objectContaining({
          gogopass_bonus_score: 100,
          final_score: 600,
        }),
      );
      expect(db.collection).not.toHaveBeenCalled();
    });
  });

  it('getOrRefreshCustomerRating > given last_verified_at 1ms after the pre-query clock > still applies the boost', async () => {
    jest.useFakeTimers();
    const queryAt = new Date('2026-08-17T12:00:00.000Z');
    jest.setSystemTime(queryAt);

    const validId = new Types.ObjectId().toHexString();
    jest.spyOn(service, 'getConfig').mockResolvedValue({
      tiers: [
        { name: 'Silver', min_score: 0, max_score: 500 },
        { name: 'Gold', min_score: 501, max_score: 800 },
        { name: 'Platinum', min_score: 801, max_score: 1000 },
      ],
      max_score: 1000,
    } as any);
    jest.spyOn(service, 'calculateScore').mockResolvedValue({
      conversion_count: 4,
      total_spend: 5000,
      referral_count: 2,
      account_age_days: 10,
      weighted_conversion: 0.01,
      weighted_spend: 0.0125,
      weighted_referral: 0.01,
      weighted_age: 0.0068,
      raw_total: 0.501,
      final_score: 501,
    });
    userModel.findById.mockReturnValue({
      lean: () => ({
        exec: jest.fn().mockResolvedValue({
          _id: validId,
          credit_score: 0,
          credit_tier: 'none',
          email_verified: true,
          mobile: '+66810000000',
          username: 'member',
          birthdate: '1990-01-01',
        }),
      }),
    });
    userModel.findByIdAndUpdate.mockReturnValue({
      exec: jest.fn().mockResolvedValue({}),
    });
    membershipModel.findOne.mockImplementation(() => {
      jest.setSystemTime(new Date(queryAt.getTime() + 1));
      return {
        lean: () => ({
          exec: jest.fn().mockResolvedValue({
            end_date: new Date(queryAt.getTime() + 86_400_000),
            last_verified_at: new Date(),
            provider_entitlement_id: 'gogopass',
            provider_environment: 'production',
            provider_product_id: 'gogopass_monthly_thb',
            source: 'revenuecat',
            start_date: new Date(queryAt.getTime() - 86_400_000),
            status: 'active',
            tier_id: revenueCatOptions.tierId,
          }),
        }),
      };
    });

    try {
      const result = await service.getOrRefreshCustomerRating(validId);
      expect(result).toEqual(
        expect.objectContaining({
          score: 601,
          breakdown: expect.objectContaining({
            base_score: 501,
            gogopass_bonus_score: 100,
            final_score: 601,
          }),
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('getOrRefreshCustomerRating > given missing user > throws NotFoundException', async () => {
    const validId = new Types.ObjectId().toHexString();
    userModel.findById.mockReturnValue({
      lean: () => ({ exec: jest.fn().mockResolvedValue(null) }),
    });
    await expect(service.getOrRefreshCustomerRating(validId)).rejects.toThrow(
      NotFoundException,
    );
  });

  // #1426 — the config is round-tripped by the admin UI: it GETs this object and
  // PUTs it straight back. The schema has `timestamps: true`, so a raw lean()
  // document carries _id/__v/createdAt/updatedAt, none of which are on
  // UpdateCreditScoreConfigDto. With forbidNonWhitelisted: true that made every
  // save 400, so "admin-editable" never actually worked.
  describe('getConfig > round-trip safety', () => {
    const MONGO_METADATA = ['_id', '__v', 'createdAt', 'updatedAt'];

    it('given a stored config > then strips Mongo metadata so the admin PUT validates', async () => {
      creditScoreConfigModel.exec.mockResolvedValue({
        _id: new Types.ObjectId(),
        __v: 3,
        createdAt: new Date(),
        updatedAt: new Date(),
        tiers: [
          {
            name: 'Bronze',
            min_score: 0,
            max_score: 200,
            color: '#CD7F32',
            benefits: ['Basic cashback'],
            benefit_keys: ['cashback_every_purchase'],
          },
        ],
        weights: {
          conversion_count: 0.25,
          total_spend: 0.25,
          referral_count: 0.25,
          account_age_days: 0.25,
        },
        max_score: 1000,
      });

      const config = await service.getConfig();

      for (const key of MONGO_METADATA) {
        expect(config).not.toHaveProperty(key);
      }
      expect(Object.keys(config).sort()).toEqual([
        'max_score',
        'tiers',
        'weights',
      ]);
      // Nested tiers must be clean too — a sub-document _id would fail the same way.
      for (const tier of config.tiers) {
        for (const key of MONGO_METADATA) {
          expect(tier).not.toHaveProperty(key);
        }
      }
    });

    it('given a config seeded before benefit_keys existed > then backfills an empty list', async () => {
      creditScoreConfigModel.exec.mockResolvedValue({
        _id: new Types.ObjectId(),
        tiers: [
          {
            name: 'Bronze',
            min_score: 0,
            max_score: 200,
            color: '#CD7F32',
            benefits: ['Basic cashback'],
            // no benefit_keys — the pre-#1426 shape
          },
        ],
        weights: {},
        max_score: 1000,
      });

      const config = await service.getConfig();

      // Never undefined: the app maps over this, and a missing array would throw
      // rather than degrade to an empty ladder.
      expect(config.tiers[0].benefit_keys).toEqual([]);
    });
  });

  /**
   * #1426 P0 — updateConfig had ZERO coverage. It also had no validation, which
   * was harmless only because the PUT 400'd on unrelated grounds so nothing could
   * ever be saved. Now that a save can succeed, these are the guards standing
   * between an admin form and a silently mis-scored member base.
   */
  describe('updateConfig > guards (#1426)', () => {
    const ACTOR = { id: 'admin1', label: 'Admin' };
    const VALID_TIERS = [
      { name: 'Bronze', min_score: 0, max_score: 200, color: '#CD7F32' },
      { name: 'Silver', min_score: 201, max_score: 1000, color: '#C0C0C0' },
    ];

    beforeEach(() => {
      // Stored config the patch is validated and merged against.
      creditScoreConfigModel.exec.mockResolvedValue({
        _id: new Types.ObjectId(),
        tiers: [
          {
            name: 'Bronze',
            min_score: 0,
            max_score: 200,
            color: '#CD7F32',
            benefits: ['Basic cashback'],
            benefit_keys: ['cashback_every_purchase'],
          },
          {
            name: 'Silver',
            min_score: 201,
            max_score: 1000,
            color: '#C0C0C0',
            benefits: ['Priority support'],
            benefit_keys: ['priority_support'],
          },
        ],
        weights: {
          conversion_count: 0.25,
          total_spend: 0.25,
          referral_count: 0.25,
          account_age_days: 0.25,
        },
        max_score: 1000,
      });
      creditScoreConfigModel.findOneAndUpdate = jest.fn().mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue({
            tiers: VALID_TIERS,
            weights: {},
            max_score: 1000,
          }),
        }),
      });
    });

    it('given contiguous bands covering 0..max_score > then it saves', async () => {
      await expect(
        service.updateConfig({ tiers: VALID_TIERS }, ACTOR),
      ).resolves.toBeTruthy();
      expect(creditScoreConfigModel.findOneAndUpdate).toHaveBeenCalled();
    });

    it('given overlapping bands > then rejects instead of silently first-match-winning', async () => {
      // determineTier is inclusive on both bounds and returns the FIRST match in
      // stored order, so an overlap does not error — it just resolves to whichever
      // tier sits earlier in the array.
      await expect(
        service.updateConfig(
          {
            tiers: [
              {
                name: 'Bronze',
                min_score: 0,
                max_score: 300,
                color: '#CD7F32',
              },
              {
                name: 'Silver',
                min_score: 201,
                max_score: 1000,
                color: '#C0C0C0',
              },
            ],
          },
          ACTOR,
        ),
      ).rejects.toThrow(/overlap/i);
      expect(creditScoreConfigModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given a gap between bands > then rejects instead of resolving to the none sentinel', async () => {
      await expect(
        service.updateConfig(
          {
            tiers: [
              {
                name: 'Bronze',
                min_score: 0,
                max_score: 200,
                color: '#CD7F32',
              },
              {
                name: 'Silver',
                min_score: 250,
                max_score: 1000,
                color: '#C0C0C0',
              },
            ],
          },
          ACTOR,
        ),
      ).rejects.toThrow(/201-249/);
    });

    it('given bands that stop short of max_score > then rejects', async () => {
      await expect(
        service.updateConfig(
          {
            tiers: [
              {
                name: 'Bronze',
                min_score: 0,
                max_score: 900,
                color: '#CD7F32',
              },
            ],
          },
          ACTOR,
        ),
      ).rejects.toThrow(/highest tier must end at max_score/i);
    });

    it('given percentage-scale weights > then rejects the ~100x score inflation', async () => {
      // THE dangerous case. finalScore = round(rawTotal * max_score) where
      // rawTotal sums normalized 0-1 factors times their weights, so 40/35/25
      // passes @IsNumber(), looks reasonable in a form, and inflates every score
      // by ~100x. The admin panel's inputs read as percentages today.
      await expect(
        service.updateConfig(
          {
            weights: {
              conversion_count: 40,
              total_spend: 35,
              referral_count: 25,
              account_age_days: 0,
            },
          },
          ACTOR,
        ),
      ).rejects.toThrow(/0-1 fraction/i);
    });

    it('given weights that do not sum to 1 > then rejects so max_score stays the real ceiling', async () => {
      await expect(
        service.updateConfig(
          {
            weights: {
              conversion_count: 0.1,
              total_spend: 0.1,
              referral_count: 0.1,
              account_age_days: 0.1,
            },
          },
          ACTOR,
        ),
      ).rejects.toThrow(/sum to 1/i);
    });

    it('given a partial weight patch > then it is judged against the merged whole', async () => {
      // Every weight field is optional on the DTO. Swapping two halves while the
      // total stays 1 must be allowed.
      await expect(
        service.updateConfig(
          { weights: { conversion_count: 0.4, total_spend: 0.1 } },
          ACTOR,
        ),
      ).resolves.toBeTruthy();
    });

    it('given a tier PUT omitting benefit_keys > then it carries them forward instead of wiping', async () => {
      // `$set: { tiers }` is a whole-array replace, and benefit_keys drives the
      // customer app's ladder — losing it empties every member's benefits list.
      await service.updateConfig({ tiers: VALID_TIERS }, ACTOR);

      const [[, update]] = creditScoreConfigModel.findOneAndUpdate.mock.calls;
      const saved = update.$set.tiers;
      expect(saved[0].benefit_keys).toEqual(['cashback_every_purchase']);
      expect(saved[0].benefits).toEqual(['Basic cashback']);
      expect(saved[1].benefit_keys).toEqual(['priority_support']);
    });

    it('given an explicit benefit_keys value > then the caller wins over the stored one', async () => {
      await service.updateConfig(
        {
          tiers: [
            {
              name: 'Bronze',
              min_score: 0,
              max_score: 200,
              color: '#CD7F32',
              benefit_keys: ['all_quests'],
            },
            {
              name: 'Silver',
              min_score: 201,
              max_score: 1000,
              color: '#C0C0C0',
            },
          ],
        },
        ACTOR,
      );

      const [[, update]] = creditScoreConfigModel.findOneAndUpdate.mock.calls;
      expect(update.$set.tiers[0].benefit_keys).toEqual(['all_quests']);
    });

    it('given a max_score raised without new tiers > then rejects because the bands no longer cover it', async () => {
      await expect(
        service.updateConfig({ max_score: 2000 }, ACTOR),
      ).rejects.toThrow(/highest tier must end at max_score/i);
    });
  });

  describe('getOrRefreshCustomerRating > tier ladder (#1426)', () => {
    it('given a config > then exposes tiers with keys and WITHOUT untranslatable prose', async () => {
      const validId = new Types.ObjectId().toHexString();
      creditScoreConfigModel.exec.mockResolvedValue({
        _id: new Types.ObjectId(),
        tiers: [
          {
            name: 'Bronze',
            min_score: 0,
            max_score: 200,
            color: '#CD7F32',
            benefits: ['Basic cashback'],
            benefit_keys: ['cashback_every_purchase', 'standard_payout'],
          },
          {
            name: 'Silver',
            min_score: 201,
            max_score: 500,
            color: '#C0C0C0',
            benefits: ['Basic cashback', 'Priority support'],
            benefit_keys: ['cashback_every_purchase', 'priority_support'],
          },
        ],
        weights: {
          conversion_count: 0.25,
          total_spend: 0.25,
          referral_count: 0.25,
          account_age_days: 0.25,
        },
        max_score: 1000,
      });
      userModel.findById.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue({
            _id: new Types.ObjectId(validId),
            email: 'a@b.co',
            email_verified: true,
            mobile: '+66800000000',
            username: 'someone',
            birthdate: '1990-01-01',
            createdAt: new Date(),
          }),
        }),
      });

      const result = await service.getOrRefreshCustomerRating(validId);

      expect(result.tiers).toHaveLength(2);
      expect(result.tiers[0]).toEqual({
        name: 'Bronze',
        min_score: 0,
        max_score: 200,
        color: '#CD7F32',
        benefit_keys: ['cashback_every_purchase', 'standard_payout'],
      });
      // THE POINT OF THE KEYS. `benefits` is admin-authored prose living in
      // Mongo, so it is outside the app's build-time translation catalog — 5 of
      // the 7 seeded values have no catalog entry and would render English to a
      // Thai member. It must never cross this boundary.
      for (const tier of result.tiers) {
        expect(tier).not.toHaveProperty('benefits');
      }
    });
  });
});
