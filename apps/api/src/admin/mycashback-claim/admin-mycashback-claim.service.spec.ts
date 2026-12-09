import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import * as crypto from 'crypto';
import { hashOtp, verifyOtpHash } from 'src/common/otp-hash';
import {
  codeInEmail,
  emailServiceWithFakeResend,
  settleOnFakeClock,
} from 'src/email/testing/fake-resend';
import { EmailDeliveryError } from 'src/email/email-delivery-error';
import { heldSends, otpRowStore } from 'src/test-support/otp-row-store';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { MongoAdminMyCashbackClaimAdapter } from './admin-mycashback-claim.mongo.adapter';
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
  const recordedSessions: unknown[] = [];
  const adminActivity = {
    append: jest.fn(),
    appendRequiredInTx: jest.fn(),
  };
  const withTransaction = jest.fn(async (work: () => Promise<void>) => work());
  const endSession = jest.fn().mockResolvedValue(undefined);
  const mongoSession = { withTransaction, endSession };
  const connection = {
    startSession: jest.fn().mockResolvedValue(mongoSession),
  };

  const service = new AdminMyCashbackClaimService(
    new MongoAdminMyCashbackClaimAdapter(
      otpModel as never,
      userModel as never,
      myCashbackModel as never,
    ),
    emailService as never,
    adminActivity as never,
    new MongoTransactionAdapter(connection as never),
    new MongoUserReadAdapter(userModel as never),
  );

  beforeEach(() => {
    jest.clearAllMocks();
    connection.startSession.mockResolvedValue(mongoSession);
    recordedSessions.length = 0;
    adminActivity.appendRequiredInTx.mockImplementation(
      async (_entry: unknown, tx: unknown) => {
        if (tx && typeof tx === 'object' && 'kind' in tx) {
          recordedSessions.push(mongoSessionOf(tx as never));
        }
      },
    );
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
    expect(adminActivity.appendRequiredInTx).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin_user.mycashback_linked',
        actor_id: actor.id,
      }),
      expect.objectContaining({ kind: 'transaction-token' }),
    );
    expect(recordedSessions).toEqual([mongoSession]);
    expect(
      JSON.stringify(adminActivity.appendRequiredInTx.mock.calls),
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
    adminActivity.appendRequiredInTx.mockRejectedValue(new Error('audit down'));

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
    adminActivity.appendRequiredInTx.mockResolvedValue(undefined);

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
    adminActivity.appendRequiredInTx.mockResolvedValue(undefined);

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

  /**
   * #5722 slice 1.3b (#5747 review L3): Resend took the code email, but its
   * answer did not come back inside the send's time limit. The member most
   * likely has the email, so the code must keep working, and the request is
   * recorded like any other code that is live.
   */
  describe('requestClaim > through the real EmailService and a fake Resend', () => {
    const request = () =>
      service.requestClaim(
        actor,
        { userId: USER_ID, channel: 'email', target: 'owner@gogocash.co' },
        HQ_ACCESS,
      );
    const stubMatchingAccount = () => {
      stubFind([
        { _id: new Types.ObjectId(ACCOUNT_ID), email: 'owner@gogocash.co' },
      ]);
      otpModel.findOneAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });
      otpModel.deleteOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ deletedCount: 1 }),
      });
      adminActivity.append.mockResolvedValue(undefined);
    };

    it('given Resend accepts the email and then times out > then the code is kept, still works, the request is recorded, and the answer says to check the inbox', async () => {
      stubMatchingAccount();
      const { emailService: real, requests } = emailServiceWithFakeResend(
        'accepts-then-times-out',
      );
      emailService.sendMyCashbackLinkOtp.mockImplementation(
        (opts: Parameters<typeof real.sendMyCashbackLinkOtp>[0]) =>
          real.sendMyCashbackLinkOtp(opts),
      );

      const outcome = await settleOnFakeClock(request);

      expect(requests.length).toBeGreaterThan(0);
      expect(otpModel.deleteOne).not.toHaveBeenCalled();
      const storedHash: string =
        otpModel.findOneAndUpdate.mock.calls[0][1].$set.otpHash;
      await expect(
        verifyOtpHash(codeInEmail(requests[0]), storedHash),
      ).resolves.toBe(true);
      expect(outcome.error).toBeInstanceOf(ServiceUnavailableException);
      expect((outcome.error as Error).message).toBe(
        'We could not confirm that the code email was sent to o***@gogocash.co. Ask the member to check that inbox and spam folder: if it arrived, the code works for 10 minutes. If it has not arrived, send the code again shortly.',
      );
      expect(adminActivity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'admin_user.mycashback_claim_requested',
          entity_id: USER_ID,
          metadata: {
            channel: 'email',
            delivery_hint: 'o***@gogocash.co',
            delivery: 'unconfirmed',
          },
        }),
      );
    });

    it.each([
      ['a 400 refusal', { statusCode: 400, name: 'validation_error' }],
      ['a used-up quota', { statusCode: 429, name: 'monthly_quota_exceeded' }],
      ['a missing key', { statusCode: 401, name: 'missing_api_key' }],
    ])(
      'given %s (the email was certainly not sent) > then the code is deleted, nothing is recorded, and the answer is the usual 503',
      async (_label, refuses) => {
        stubMatchingAccount();
        const { emailService: real } = emailServiceWithFakeResend({ refuses });
        emailService.sendMyCashbackLinkOtp.mockImplementation(
          (opts: Parameters<typeof real.sendMyCashbackLinkOtp>[0]) =>
            real.sendMyCashbackLinkOtp(opts),
        );

        const outcome = await settleOnFakeClock(request);

        // #5722 (#5765 review L3): only the code this request wrote.
        const storedHash: string =
          otpModel.findOneAndUpdate.mock.calls[0][1].$set.otpHash;
        expect(otpModel.deleteOne).toHaveBeenCalledWith({
          userId: new Types.ObjectId(USER_ID),
          channel: 'email',
          target: 'owner@gogocash.co',
          otpHash: storedHash,
        });
        expect(adminActivity.append).not.toHaveBeenCalled();
        expect((outcome.error as Error).message).toBe(
          'Email delivery is temporarily unavailable. Please try again, or contact an administrator if it continues.',
        );
      },
    );
  });

  /**
   * #5722 (#5765 review L3): a double submit. The first request's send is
   * still waiting on Resend when the second request replaces the code and
   * its email goes out. The first send then fails for certain, and its clean
   * up must not delete the newer code the member is holding.
   */
  describe('requestClaim > a double submit', () => {
    const serviceWith = (
      store: ReturnType<typeof otpRowStore>,
      sends: ReturnType<typeof heldSends>,
    ) =>
      new AdminMyCashbackClaimService(
        new MongoAdminMyCashbackClaimAdapter(
          {
            ...otpModel,
            findOneAndUpdate: store.findOneAndUpdate,
            deleteOne: store.deleteOne,
          } as never,
          userModel as never,
          myCashbackModel as never,
        ),
        {
          sendMyCashbackLinkOtp: jest.fn((opts: { otp: string }) =>
            sends.hold(opts.otp),
          ),
        } as never,
        adminActivity as never,
        new MongoTransactionAdapter(connection as never),
        new MongoUserReadAdapter(userModel as never),
      );
    const request = (claims: AdminMyCashbackClaimService) =>
      claims.requestClaim(
        actor,
        { userId: USER_ID, channel: 'email', target: 'owner@gogocash.co' },
        HQ_ACCESS,
      );

    beforeEach(() => {
      stubFind([
        { _id: new Types.ObjectId(ACCOUNT_ID), email: 'owner@gogocash.co' },
      ]);
      adminActivity.append.mockResolvedValue(undefined);
    });

    it('given the first send certainly failed after the second code was sent > then only the first code is given up, and the second code still works', async () => {
      const store = otpRowStore();
      const sends = heldSends();
      const claims = serviceWith(store, sends);

      const first = request(claims);
      await sends.waitFor(1);
      const second = request(claims);
      await sends.waitFor(2);
      sends.held[1].deliver();
      await expect(second).resolves.toMatchObject({ success: true });
      sends.held[0].fail(new EmailDeliveryError('rejected'));
      await expect(first).rejects.toBeInstanceOf(EmailDeliveryError);

      expect(store.rows).toHaveLength(1);
      expect(store.rows[0].otpHash).toBe(store.writes[1].otpHash);
      await expect(
        verifyOtpHash(sends.held[1].code, store.rows[0].otpHash as string),
      ).resolves.toBe(true);
    });

    it('given a single request whose send certainly failed > then its code is deleted', async () => {
      const store = otpRowStore();
      const sends = heldSends();
      const claims = serviceWith(store, sends);

      const only = request(claims);
      await sends.waitFor(1);
      sends.held[0].fail(new EmailDeliveryError('rejected'));
      await expect(only).rejects.toBeInstanceOf(EmailDeliveryError);

      expect(store.rows).toHaveLength(0);
    });
  });
});
