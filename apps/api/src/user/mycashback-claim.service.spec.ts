import { ForbiddenException } from '@nestjs/common';
import { verifyFirebaseIdToken } from 'src/auth/firebase-admin.provider';
import { MyCashbackClaimService } from './mycashback-claim.service';

jest.mock('src/auth/firebase-admin.provider', () => ({
  verifyFirebaseIdToken: jest.fn(),
}));

describe('MyCashbackClaimService transition cutoff', () => {
  const otpModel = {
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
    deleteOne: jest.fn(),
  };
  const userModel = {
    exists: jest.fn(),
    findOne: jest.fn(),
    updateOne: jest.fn(),
  };
  const myCashbackModel = {
    find: jest.fn(),
  };
  const emailService = {
    sendOtp: jest.fn(),
  };

  let service: MyCashbackClaimService;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.MYCASHBACK_CLAIM_ENABLED = 'true';
    service = new MyCashbackClaimService(
      otpModel as never,
      userModel as never,
      myCashbackModel as never,
      emailService as never,
    );
  });

  afterEach(() => {
    delete process.env.MYCASHBACK_CLAIM_ENABLED;
  });

  it.each([
    {
      name: 'email claim request',
      invoke: () => service.requestEmailClaim('not-an-object-id', 'bad-email'),
    },
    {
      name: 'email claim verification',
      invoke: () =>
        service.verifyEmailClaim('not-an-object-id', 'bad-email', 'bad-code'),
    },
    {
      name: 'verified-phone claim',
      invoke: () => service.claimByPhoneToken('not-an-object-id', ''),
    },
  ])(
    'refuses a new $name with 403 before any side effect, even when the stale flag is true',
    async ({ invoke }) => {
      await expect(invoke()).rejects.toEqual(
        expect.objectContaining({
          constructor: ForbiddenException,
          response: expect.objectContaining({
            statusCode: 403,
            message:
              'New MyCashBack account linking is closed from 2 August 2026.',
          }),
        }),
      );

      expect(userModel.exists).not.toHaveBeenCalled();
      expect(userModel.findOne).not.toHaveBeenCalled();
      expect(userModel.updateOne).not.toHaveBeenCalled();
      expect(myCashbackModel.find).not.toHaveBeenCalled();
      expect(otpModel.findOne).not.toHaveBeenCalled();
      expect(otpModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(otpModel.deleteOne).not.toHaveBeenCalled();
      expect(emailService.sendOtp).not.toHaveBeenCalled();
      expect(verifyFirebaseIdToken).not.toHaveBeenCalled();
    },
  );
});
