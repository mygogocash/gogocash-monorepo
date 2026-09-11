import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { NotFoundException } from '@nestjs/common';
import { ReferralsService } from './referrals.service';
import { ReferralConfig } from './schemas/referral-config.schema';
import { User } from 'src/user/schemas/user.schema';
import { Point } from 'src/point/schemas/point.schema';
import { ReferralPayout } from 'src/point/schemas/referral-payout.schema';
import { ReferralProgrammeService } from 'src/point/referral-programme.service';
import { AdminActivityService } from '../activity/admin-activity.service';
import { Types } from 'mongoose';

describe('ReferralsService', () => {
  let service: ReferralsService;
  let referralConfigModel: any;
  let userModel: any;
  let pointModel: any;
  let adminActivity: any;

  beforeEach(async () => {
    referralConfigModel = {
      findOne: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({
        toObject: () => ({ enabled: true, reward_type: 'points' }),
      }),
      findOneAndUpdate: jest.fn().mockReturnThis(),
    };

    userModel = {
      find: jest.fn().mockReturnThis(),
      findOne: jest.fn().mockReturnThis(),
      findById: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
      countDocuments: jest.fn().mockReturnThis(),
    };

    pointModel = {
      findOne: jest.fn().mockReturnThis(),
      findOneAndUpdate: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(null),
    };

    adminActivity = {
      append: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReferralsService,
        {
          provide: getModelToken(ReferralConfig.name),
          useValue: referralConfigModel,
        },
        {
          provide: getModelToken(User.name),
          useValue: userModel,
        },
        {
          provide: getModelToken(Point.name),
          useValue: pointModel,
        },
        // The Referrals list joins the payout ledger and prints the inviter
        // reward limit. Neither is what this file tests, so both answer with
        // the quiet case: nobody has been paid, and the shipped limit stands.
        {
          provide: getModelToken(ReferralPayout.name),
          useValue: {
            find: jest.fn().mockReturnValue({
              lean: jest.fn().mockReturnThis(),
              exec: jest.fn().mockResolvedValue([]),
            }),
          },
        },
        {
          provide: ReferralProgrammeService,
          useValue: {
            rewardSettings: jest
              .fn()
              .mockResolvedValue({ inviter_max_conversions: 10 }),
          },
        },
        {
          provide: AdminActivityService,
          useValue: adminActivity,
        },
      ],
    }).compile();

    service = module.get<ReferralsService>(ReferralsService);
  });

  it('returns default config without writing on a viewer read', async () => {
    const config = await service.getConfig();
    expect(config).toMatchObject({ enabled: true, reward_type: 'points' });
    expect(referralConfigModel.create).not.toHaveBeenCalled();
  });

  it('approves referral payout and logs activity', async () => {
    const validId = new Types.ObjectId().toHexString();
    pointModel.exec.mockResolvedValue({
      _id: validId,
      action: 'referral',
      type: 'add',
    });

    const result = await service.approve(validId, {
      id: 'admin1',
      label: 'Admin One',
    });
    expect(result).toBeDefined();
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'referral.approved',
        entity_id: validId,
      }),
    );
  });

  it('throws NotFoundException when approving non-existent record', async () => {
    const validId = new Types.ObjectId().toHexString();
    pointModel.exec.mockResolvedValue(null);

    await expect(
      service.approve(validId, { id: 'admin1', label: 'Admin One' }),
    ).rejects.toThrow(NotFoundException);
  });
});
