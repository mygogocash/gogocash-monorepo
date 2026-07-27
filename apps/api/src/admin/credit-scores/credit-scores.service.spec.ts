import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { NotFoundException } from '@nestjs/common';
import { CreditScoresService } from './credit-scores.service';
import { User } from 'src/user/schemas/user.schema';
import { CreditScoreConfig } from './schemas/credit-score-config.schema';
import { CreditScoreAudit } from './schemas/credit-score-audit.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { AdminActivityService } from '../activity/admin-activity.service';
import { Types } from 'mongoose';

describe('CreditScoresService', () => {
  let service: CreditScoresService;
  let userModel: any;
  let creditScoreConfigModel: any;
  let creditScoreAuditModel: any;
  let conversionModel: any;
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
        { provide: AdminActivityService, useValue: adminActivity },
      ],
    }).compile();

    service = module.get<CreditScoresService>(CreditScoresService);
  });

  it('creates default config when none exists', async () => {
    const config = await service.getConfig();
    expect(config).toBeDefined();
    expect(creditScoreConfigModel.create).toHaveBeenCalled();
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

  it('getOrRefreshCustomerRating > given missing user > throws NotFoundException', async () => {
    const validId = new Types.ObjectId().toHexString();
    userModel.findById.mockReturnValue({
      lean: () => ({ exec: jest.fn().mockResolvedValue(null) }),
    });
    await expect(service.getOrRefreshCustomerRating(validId)).rejects.toThrow(
      NotFoundException,
    );
  });
});
