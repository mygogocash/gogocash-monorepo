import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import * as crypto from 'crypto';
import { hashOtp } from 'src/common/otp-hash';
import { AdminMyCashbackClaimService } from './admin-mycashback-claim.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';

jest.mock('crypto', () => {
  const actual = jest.requireActual<typeof crypto>('crypto');
  return {
    ...actual,
    randomInt: jest.fn(() => 123456),
  };
});

const USER_ID = '507f1f77bcf86cd799439011';
const ACCOUNT_ID = '507f1f77bcf86cd799439012';
const OTHER_USER = '507f1f77bcf86cd799439013';
const actor = { id: 'admin-1', label: 'ops@gogocash.co' };

describe('AdminMyCashbackClaimService', () => {
  const otpModel = {
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
    deleteOne: jest.fn(),
    deleteMany: jest.fn(),
    updateOne: jest.fn(),
  };
  const userModel = {
    findById: jest.fn(),
    findOne: jest.fn(),
    updateOne: jest.fn(),
  };
  const myCashbackModel = {
    find: jest.fn(),
  };
  const emailService = {
    sendOtp: jest.fn(),
    sendMyCashbackLinkOtp: jest.fn(),
  };
  const adminActivity = {
    append: jest.fn(),
    appendRequired: jest.fn(),
  };
  const withTransaction = jest.fn(async (work: () => Promise<void>) => work());
  const endSession = jest.fn().mockResolvedValue(undefined);
  const mongoSession = { withTransaction, endSession };
  const connection = {
    startSession: jest.fn().mockResolvedValue(mongoSession),
  };

  const service = new AdminMyCashbackClaimService(
    otpModel as never,
    userModel as never,
    myCashbackModel as never,
    emailService as never,
    adminActivity as never,
    connection as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    connection.startSession.mockResolvedValue(mongoSession);
    withTransaction.mockImplementation(async (work: () => Promise<void>) =>
      work(),
    );
    userModel.findById.mockReturnValue({
      select: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue({
        _id: new Types.ObjectId(USER_ID),
        market: 'TH',
      }),
    });
    otpModel.findOne.mockReturnValue({
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(null),
    });
    otpModel.deleteMany.mockReturnValue({
      exec: jest.fn().mockResolvedValue({ deletedCount: 0 }),
    });
  });

  const stubFind = (docs: Array<Record<string, unknown>>) => {
    myCashbackModel.find.mockReturnValue({
      collation: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(docs),
    });
  };

  it('requestClaim > given an unknown email > then it 200s without sending a code', async () => {
    stubFind([]);

    const result = await service.requestClaim(
      actor,
      {
        userId: USER_ID,
        channel: 'email',
        target: 'missing@gogocash.co',
      },
      HQ_ACCESS,
    );
    expect(result.success).toBe(true);
    expect(emailService.sendOtp).not.toHaveBeenCalled();
    expect(emailService.sendMyCashbackLinkOtp).not.toHaveBeenCalled();
    expect(otpModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('requestClaim > given a matching email > then it emails the code and does not return it', async () => {
    stubFind([
      {
        _id: new Types.ObjectId(ACCOUNT_ID),
        email: 'owner@gogocash.co',
      },
    ]);
    otpModel.findOneAndUpdate.mockReturnValue({
      exec: jest.fn().mockResolvedValue({}),
    });
    emailService.sendMyCashbackLinkOtp.mockResolvedValue(undefined);
    adminActivity.append.mockResolvedValue(undefined);

    const result = await service.requestClaim(
      actor,
      {
        userId: USER_ID,
        channel: 'email',
        target: 'Owner@gogocash.co',
      },
      HQ_ACCESS,
    );

    expect(emailService.sendOtp).not.toHaveBeenCalled();
    expect(emailService.sendMyCashbackLinkOtp).toHaveBeenCalledWith({
      to: 'owner@gogocash.co',
      otp: '123456',
      userHint: expect.stringMatching(/…/),
      validForMinutes: 10,
    });
    expect(JSON.stringify(result)).not.toContain('123456');
    expect(result.success).toBe(true);
    expect(result.message).toMatch(/sent/i);
  });

  /**
   * #5722 review round 1 (L3): the email states the minutes the stored code
   * lives, from the one constant that sets the expiry, so the two cannot drift.
   */
  it('requestClaim > when it emails the code > then the minutes it states are the stored expiry', async () => {
    stubFind([
      {
        _id: new Types.ObjectId(ACCOUNT_ID),
        email: 'owner@gogocash.co',
      },
    ]);
    otpModel.findOneAndUpdate.mockReturnValue({
      exec: jest.fn().mockResolvedValue({}),
    });
    emailService.sendMyCashbackLinkOtp.mockResolvedValue(undefined);
    adminActivity.append.mockResolvedValue(undefined);

    const before = Date.now();
    await service.requestClaim(
      actor,
      { userId: USER_ID, channel: 'email', target: 'owner@gogocash.co' },
      HQ_ACCESS,
    );
    const after = Date.now();

    const { validForMinutes } =
      emailService.sendMyCashbackLinkOtp.mock.calls[0][0];
    const expiresAt: Date =
      otpModel.findOneAndUpdate.mock.calls[0][1].$set.expiresAt;
    expect(expiresAt.getTime()).toBeGreaterThanOrEqual(
      before + validForMinutes * 60_000,
    );
    expect(expiresAt.getTime()).toBeLessThanOrEqual(
      after + validForMinutes * 60_000,
    );
  });

  it('requestClaim > given a phone with a unique MyCashback email > then it emails the code', async () => {
    stubFind([
      {
        _id: new Types.ObjectId(ACCOUNT_ID),
        phoneNumber: '0812345678',
        email: 'owner@gogocash.co',
      },
    ]);
    otpModel.findOneAndUpdate.mockReturnValue({
      exec: jest.fn().mockResolvedValue({}),
    });
    emailService.sendMyCashbackLinkOtp.mockResolvedValue(undefined);
    adminActivity.append.mockResolvedValue(undefined);

    const result = await service.requestClaim(
      actor,
      {
        userId: USER_ID,
        channel: 'phone',
        target: '0812345678',
      },
      HQ_ACCESS,
    );

    expect(emailService.sendOtp).not.toHaveBeenCalled();
    expect(emailService.sendMyCashbackLinkOtp).toHaveBeenCalledWith({
      to: 'owner@gogocash.co',
      otp: '123456',
      userHint: expect.stringMatching(/…/),
      validForMinutes: 10,
    });
    expect(JSON.stringify(result)).not.toContain('123456');
  });

  it('requestClaim > given a phone with no MyCashback email > then it refuses without sending SMS', async () => {
    stubFind([
      {
        _id: new Types.ObjectId(ACCOUNT_ID),
        phoneNumber: '0812345678',
      },
    ]);

    await expect(
      service.requestClaim(
        actor,
        {
          userId: USER_ID,
          channel: 'phone',
          target: '0812345678',
        },
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(emailService.sendOtp).not.toHaveBeenCalled();
  });

  it('requestClaim > given a phone cluster with a blank-email sibling > then it refuses', async () => {
    stubFind([
      {
        _id: new Types.ObjectId(ACCOUNT_ID),
        phoneNumber: '0812345678',
        email: 'owner@gogocash.co',
      },
      {
        _id: new Types.ObjectId(OTHER_USER),
        phoneNumber: '0812345678',
      },
    ]);

    await expect(
      service.requestClaim(
        actor,
        {
          userId: USER_ID,
          channel: 'phone',
          target: '0812345678',
        },
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(emailService.sendOtp).not.toHaveBeenCalled();
    expect(otpModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('requestClaim > given a mixed-case stored email > then it still sends', async () => {
    stubFind([
      {
        _id: new Types.ObjectId(ACCOUNT_ID),
        email: 'Owner@gogocash.co',
      },
    ]);
    otpModel.findOneAndUpdate.mockReturnValue({
      exec: jest.fn().mockResolvedValue({}),
    });
    emailService.sendMyCashbackLinkOtp.mockResolvedValue(undefined);
    adminActivity.append.mockResolvedValue(undefined);

    await service.requestClaim(
      actor,
      {
        userId: USER_ID,
        channel: 'email',
        target: 'Owner@gogocash.co',
      },
      HQ_ACCESS,
    );

    expect(myCashbackModel.find).toHaveBeenCalledWith({
      email: { $in: ['owner@gogocash.co', 'Owner@gogocash.co'] },
    });
    expect(emailService.sendOtp).not.toHaveBeenCalled();
  });

  it('requestClaim > given a non-HQ operator > then it refuses without looking up contacts', async () => {
    await expect(
      service.requestClaim(
        actor,
        {
          userId: USER_ID,
          channel: 'email',
          target: 'owner@gogocash.co',
        },
        {
          scope: { kind: 'country', countryCodes: ['TH'] },
          countrySet: ['TH'],
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(myCashbackModel.find).not.toHaveBeenCalled();
    expect(emailService.sendMyCashbackLinkOtp).not.toHaveBeenCalled();
  });

  it('requestClaim > given a banned MyCashback account > then it 200s without sending', async () => {
    stubFind([
      {
        _id: new Types.ObjectId(ACCOUNT_ID),
        email: 'owner@gogocash.co',
        banned: true,
      },
    ]);

    const result = await service.requestClaim(
      actor,
      {
        userId: USER_ID,
        channel: 'email',
        target: 'owner@gogocash.co',
      },
      HQ_ACCESS,
    );
    expect(result.success).toBe(true);
    expect(emailService.sendMyCashbackLinkOtp).not.toHaveBeenCalled();
    expect(otpModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('requestClaim > given a disabled GoGoCash user > then it refuses', async () => {
    userModel.findById.mockReturnValue({
      select: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue({
        _id: new Types.ObjectId(USER_ID),
        market: 'TH',
        disabled: true,
      }),
    });

    await expect(
      service.requestClaim(
        actor,
        {
          userId: USER_ID,
          channel: 'email',
          target: 'owner@gogocash.co',
        },
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(myCashbackModel.find).not.toHaveBeenCalled();
  });

  it('requestClaim > given a live OTP for another user on the same contact > then it conflicts', async () => {
    stubFind([
      {
        _id: new Types.ObjectId(ACCOUNT_ID),
        email: 'owner@gogocash.co',
      },
    ]);
    otpModel.findOne.mockReturnValue({
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue({ _id: 'live' }),
    });

    await expect(
      service.requestClaim(
        actor,
        {
          userId: USER_ID,
          channel: 'email',
          target: 'owner@gogocash.co',
        },
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(emailService.sendMyCashbackLinkOtp).not.toHaveBeenCalled();
  });

  it('requestClaim > given lowercase typed against mixed-case stored email > then it still sends', async () => {
    stubFind([
      {
        _id: new Types.ObjectId(ACCOUNT_ID),
        email: 'Owner@gogocash.co',
      },
    ]);
    otpModel.findOneAndUpdate.mockReturnValue({
      exec: jest.fn().mockResolvedValue({}),
    });
    emailService.sendMyCashbackLinkOtp.mockResolvedValue(undefined);
    adminActivity.append.mockResolvedValue(undefined);

    await service.requestClaim(
      actor,
      {
        userId: USER_ID,
        channel: 'email',
        target: 'owner@gogocash.co',
      },
      HQ_ACCESS,
    );

    expect(myCashbackModel.find).toHaveBeenCalledWith({
      email: { $in: ['owner@gogocash.co'] },
    });
    expect(emailService.sendMyCashbackLinkOtp).toHaveBeenCalled();
  });

  it('verifyClaim > given a wrong code > then it refuses without writing a link', async () => {
    stubFind([
      {
        _id: new Types.ObjectId(ACCOUNT_ID),
        email: 'owner@gogocash.co',
      },
    ]);
    otpModel.findOne.mockReturnValue({
      exec: jest.fn().mockResolvedValue({
        userId: new Types.ObjectId(USER_ID),
        channel: 'email',
        target: 'owner@gogocash.co',
        deliveryEmail: 'owner@gogocash.co',
        otpHash: await hashOtp('123456'),
        expiresAt: new Date(Date.now() + 60_000),
        attempts: 0,
        verified: false,
        save: jest.fn(),
      }),
    });

    await expect(
      service.verifyClaim(
        actor,
        {
          userId: USER_ID,
          channel: 'email',
          target: 'owner@gogocash.co',
          code: '000000',
        },
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(userModel.updateOne).not.toHaveBeenCalled();
    expect(connection.startSession).not.toHaveBeenCalled();
  });

  it('verifyClaim > given an expired code > then it refuses without writing a link', async () => {
    otpModel.findOne.mockReturnValue({
      exec: jest.fn().mockResolvedValue({
        userId: new Types.ObjectId(USER_ID),
        channel: 'email',
        target: 'owner@gogocash.co',
        deliveryEmail: 'owner@gogocash.co',
        otpHash: 'hash',
        expiresAt: new Date(Date.now() - 1000),
        attempts: 0,
        verified: false,
        save: jest.fn(),
      }),
    });

    await expect(
      service.verifyClaim(
        actor,
        {
          userId: USER_ID,
          channel: 'email',
          target: 'owner@gogocash.co',
          code: '123456',
        },
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(connection.startSession).not.toHaveBeenCalled();
  });

  it('verifyClaim > given too many attempts > then it 429s without writing a link', async () => {
    otpModel.findOne.mockReturnValue({
      exec: jest.fn().mockResolvedValue({
        userId: new Types.ObjectId(USER_ID),
        channel: 'email',
        target: 'owner@gogocash.co',
        deliveryEmail: 'owner@gogocash.co',
        otpHash: 'hash',
        expiresAt: new Date(Date.now() + 60_000),
        attempts: 5,
        verified: false,
        save: jest.fn(),
      }),
    });

    await expect(
      service.verifyClaim(
        actor,
        {
          userId: USER_ID,
          channel: 'email',
          target: 'owner@gogocash.co',
          code: '123456',
        },
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(HttpException);
    expect(connection.startSession).not.toHaveBeenCalled();
  });

  it('verifyClaim > given a delivery-email drift > then it refuses without writing a link', async () => {
    stubFind([
      {
        _id: new Types.ObjectId(ACCOUNT_ID),
        email: 'owner@gogocash.co',
      },
    ]);
    otpModel.findOne.mockReturnValue({
      exec: jest.fn().mockResolvedValue({
        userId: new Types.ObjectId(USER_ID),
        channel: 'email',
        target: 'owner@gogocash.co',
        deliveryEmail: 'other@gogocash.co',
        otpHash: await hashOtp('123456'),
        expiresAt: new Date(Date.now() + 60_000),
        attempts: 0,
        verified: false,
        save: jest.fn(),
      }),
    });

    await expect(
      service.verifyClaim(
        actor,
        {
          userId: USER_ID,
          channel: 'email',
          target: 'owner@gogocash.co',
          code: '123456',
        },
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(userModel.updateOne).not.toHaveBeenCalled();
  });

  it('verifyClaim > given the code > then it links in a transaction and does not log the secret', async () => {
    stubFind([
      {
        _id: new Types.ObjectId(ACCOUNT_ID),
        email: 'owner@gogocash.co',
      },
    ]);
    const otpHash = await hashOtp('123456');
    const save = jest.fn().mockResolvedValue(undefined);
    otpModel.findOne.mockReturnValue({
      exec: jest.fn().mockResolvedValue({
        userId: new Types.ObjectId(USER_ID),
        channel: 'email',
        target: 'owner@gogocash.co',
        deliveryEmail: 'owner@gogocash.co',
        otpHash,
        expiresAt: new Date(Date.now() + 60_000),
        attempts: 0,
        verified: false,
        save,
      }),
    });
    userModel.findOne.mockReturnValue({
      select: jest.fn().mockReturnValue({
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(null),
        }),
      }),
    });
    userModel.updateOne.mockReturnValue({
      exec: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    });
    adminActivity.appendRequired.mockResolvedValue(undefined);

    const result = await service.verifyClaim(
      actor,
      {
        userId: USER_ID,
        channel: 'email',
        target: 'owner@gogocash.co',
        code: '123456',
      },
      HQ_ACCESS,
    );

    expect(result.linked).toEqual([ACCOUNT_ID]);
    expect(connection.startSession).toHaveBeenCalledTimes(1);
    expect(withTransaction).toHaveBeenCalledTimes(1);
    expect(endSession).toHaveBeenCalledTimes(1);
    expect(adminActivity.append).not.toHaveBeenCalled();
    expect(adminActivity.appendRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin_user.mycashback_linked',
        actor_id: actor.id,
      }),
      mongoSession,
    );
    expect(
      JSON.stringify(adminActivity.appendRequired.mock.calls),
    ).not.toContain('123456');
  });

  it('verifyClaim > given appendRequired failure > then it does not claim success', async () => {
    stubFind([
      {
        _id: new Types.ObjectId(ACCOUNT_ID),
        email: 'owner@gogocash.co',
      },
    ]);
    const otpHash = await hashOtp('123456');
    otpModel.findOne.mockReturnValue({
      exec: jest.fn().mockResolvedValue({
        userId: new Types.ObjectId(USER_ID),
        channel: 'email',
        target: 'owner@gogocash.co',
        deliveryEmail: 'owner@gogocash.co',
        otpHash,
        expiresAt: new Date(Date.now() + 60_000),
        attempts: 0,
        verified: false,
        save: jest.fn(),
      }),
    });
    userModel.findOne.mockReturnValue({
      select: jest.fn().mockReturnValue({
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(null),
        }),
      }),
    });
    userModel.updateOne.mockReturnValue({
      exec: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    });
    adminActivity.appendRequired.mockRejectedValue(new Error('audit down'));

    await expect(
      service.verifyClaim(
        actor,
        {
          userId: USER_ID,
          channel: 'email',
          target: 'owner@gogocash.co',
          code: '123456',
        },
        HQ_ACCESS,
      ),
    ).rejects.toThrow('audit down');
  });

  it('verifyClaim > given an account owned by another user > then it does not transfer', async () => {
    stubFind([
      {
        _id: new Types.ObjectId(ACCOUNT_ID),
        email: 'owner@gogocash.co',
      },
    ]);
    const otpHash = await hashOtp('123456');
    otpModel.findOne.mockReturnValue({
      exec: jest.fn().mockResolvedValue({
        userId: new Types.ObjectId(USER_ID),
        channel: 'email',
        target: 'owner@gogocash.co',
        deliveryEmail: 'owner@gogocash.co',
        otpHash,
        expiresAt: new Date(Date.now() + 60_000),
        attempts: 0,
        verified: false,
        save: jest.fn(),
      }),
    });
    userModel.findOne.mockReturnValue({
      select: jest.fn().mockReturnValue({
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({
            _id: new Types.ObjectId(OTHER_USER),
          }),
        }),
      }),
    });
    adminActivity.appendRequired.mockResolvedValue(undefined);

    const result = await service.verifyClaim(
      actor,
      {
        userId: USER_ID,
        channel: 'email',
        target: 'owner@gogocash.co',
        code: '123456',
      },
      HQ_ACCESS,
    );

    expect(result.conflicted).toEqual([ACCOUNT_ID]);
    expect(result.linked).toEqual([]);
    expect(userModel.updateOne).not.toHaveBeenCalled();
  });

  it('verifyClaim > given an account already linked to this user > then it reports alreadyLinked', async () => {
    stubFind([
      {
        _id: new Types.ObjectId(ACCOUNT_ID),
        email: 'owner@gogocash.co',
      },
    ]);
    const otpHash = await hashOtp('123456');
    otpModel.findOne.mockReturnValue({
      exec: jest.fn().mockResolvedValue({
        userId: new Types.ObjectId(USER_ID),
        channel: 'email',
        target: 'owner@gogocash.co',
        deliveryEmail: 'owner@gogocash.co',
        otpHash,
        expiresAt: new Date(Date.now() + 60_000),
        attempts: 0,
        verified: false,
        save: jest.fn(),
      }),
    });
    userModel.findOne.mockReturnValue({
      select: jest.fn().mockReturnValue({
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({
            _id: new Types.ObjectId(USER_ID),
          }),
        }),
      }),
    });
    adminActivity.appendRequired.mockResolvedValue(undefined);

    const result = await service.verifyClaim(
      actor,
      {
        userId: USER_ID,
        channel: 'email',
        target: 'owner@gogocash.co',
        code: '123456',
      },
      HQ_ACCESS,
    );

    expect(result.alreadyLinked).toEqual([ACCOUNT_ID]);
    expect(result.linked).toEqual([]);
    expect(userModel.updateOne).not.toHaveBeenCalled();
  });

  it('requestClaim > given too many matching accounts > then it conflicts without sending', async () => {
    stubFind(
      Array.from({ length: 21 }, (_, i) => ({
        _id: new Types.ObjectId(i.toString(16).padStart(24, '0')),
        email: 'owner@gogocash.co',
      })),
    );

    await expect(
      service.requestClaim(
        actor,
        {
          userId: USER_ID,
          channel: 'email',
          target: 'owner@gogocash.co',
        },
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(emailService.sendOtp).not.toHaveBeenCalled();
  });
});
