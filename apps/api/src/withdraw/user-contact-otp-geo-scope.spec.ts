import { ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';

import { UserContactOtpService } from './user-contact-otp.service';
import { MongoUserContactOtpAdapter } from './user-contact-otp.mongo.adapter';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const EMPTY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

const USER_ID = new Types.ObjectId().toHexString();

function makeService(market: string | null) {
  const otpModel = {
    findOneAndUpdate: jest.fn(),
    findOne: jest.fn(),
    deleteOne: jest.fn(),
  };
  const userModel = {
    findById: jest.fn().mockReturnValue({
      exec: jest
        .fn()
        .mockResolvedValue(
          market === null
            ? { _id: USER_ID, email: 'old@example.com' }
            : { _id: USER_ID, email: 'old@example.com', market },
        ),
    }),
    findOneAndUpdate: jest.fn(),
    findOne: jest.fn(),
  };
  const service = new UserContactOtpService(
    new MongoUserContactOtpAdapter(
      otpModel as never,
      userModel as never,
      { find: jest.fn() } as never,
    ),
    { sendOtp: jest.fn() } as never,
    { dispatch: jest.fn() } as never,
    { incrementSessionVersion: jest.fn().mockResolvedValue(1) } as never,
  );
  return { service, otpModel, userModel };
}

describe('UserContactOtpService leftover write geo', () => {
  it('blocks sending OTP for a Vietnam member to a Thailand token', async () => {
    const { service, otpModel } = makeService('VN');

    await expect(
      service.sendOtp(
        { userId: USER_ID, channel: 'email', target: 'new@example.com' },
        TH_ACCESS,
      ),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
    expect(otpModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('blocks verifying OTP for a member with no market', async () => {
    const { service, otpModel } = makeService(null);

    await expect(
      service.verifyOtp(
        {
          userId: USER_ID,
          channel: 'email',
          target: 'new@example.com',
          otp: '123456',
        },
        TH_ACCESS,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(otpModel.findOne).not.toHaveBeenCalled();
  });

  it('blocks an empty assignment from rewriting the withdraw contact', async () => {
    const { service, userModel } = makeService('TH');

    await expect(
      service.updateWithdrawUser(
        { userId: USER_ID, emails: ['new@example.com'] },
        EMPTY_ACCESS,
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
  });
});
