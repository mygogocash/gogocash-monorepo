import {
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { verifyFirebaseIdToken } from 'src/auth/firebase-admin.provider';
import { verifyOtpHash } from 'src/common/otp-hash';
import type { EmailService } from 'src/email/email.service';
import {
  codeInEmail,
  emailServiceWithFakeResend,
  settleOnFakeClock,
} from 'src/email/testing/fake-resend';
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

  /**
   * #5722 slice 1.1 (audit row M2): the claim code lives 10 minutes, and the
   * shared verification email said 5. Linking is closed today, so the gate is
   * lifted for this one test only, to reach the send behind it.
   */
  it('email claim request > given the closed gate were lifted > then the code email states the minutes the stored code lives', async () => {
    jest
      .spyOn(
        service as unknown as { assertNewLinkingClosed: () => void },
        'assertNewLinkingClosed',
      )
      .mockImplementation(() => undefined);
    userModel.exists.mockResolvedValue({ _id: 'u' });
    myCashbackModel.find.mockReturnValue({
      select: () => ({
        limit: () => ({
          lean: () => ({
            exec: async () => [{ _id: 'mcb-1', email: 'owner@example.com' }],
          }),
        }),
      }),
    });
    otpModel.findOneAndUpdate.mockReturnValue({ exec: async () => ({}) });
    emailService.sendOtp.mockResolvedValue(undefined);

    const before = Date.now();
    await service.requestEmailClaim(
      '507f1f77bcf86cd799439011',
      'owner@example.com',
    );

    expect(emailService.sendOtp).toHaveBeenCalledWith(
      'owner@example.com',
      expect.stringMatching(/^\d{6}$/),
      10,
    );
    // The stated minutes and the stored expiry come from one constant.
    const update = otpModel.findOneAndUpdate.mock.calls[0][1] as {
      $set: { expiresAt: Date };
    };
    const livesMs = update.$set.expiresAt.getTime() - before;
    expect(livesMs).toBeGreaterThan(9 * 60_000);
    expect(livesMs).toBeLessThanOrEqual(10 * 60_000 + 1_000);
  });

  /**
   * #5722 slice 1.3b (#5747 review L3): Resend took the code email, but its
   * answer did not come back inside the send's time limit. The member most
   * likely has the email, so the code must keep working. Linking is closed
   * today; the gate is lifted for these tests only, to reach the send.
   */
  describe('email claim request > through the real EmailService and a fake Resend', () => {
    const claimServiceSendingWith = (real: EmailService) => {
      const claims = new MyCashbackClaimService(
        otpModel as never,
        userModel as never,
        myCashbackModel as never,
        real,
      );
      jest
        .spyOn(
          claims as unknown as { assertNewLinkingClosed: () => void },
          'assertNewLinkingClosed',
        )
        .mockImplementation(() => undefined);
      return claims;
    };

    beforeEach(() => {
      userModel.exists.mockResolvedValue({ _id: 'u' });
      myCashbackModel.find.mockReturnValue({
        select: () => ({
          limit: () => ({
            lean: () => ({
              exec: async () => [{ _id: 'mcb-1', email: 'owner@example.com' }],
            }),
          }),
        }),
      });
      otpModel.findOneAndUpdate.mockReturnValue({ exec: async () => ({}) });
      otpModel.deleteOne.mockReturnValue({
        exec: async () => ({ deletedCount: 1 }),
      });
    });

    it('given Resend accepts the email and then times out > then the code is kept, still works, and the answer says to check the inbox', async () => {
      const { emailService: real, requests } = emailServiceWithFakeResend(
        'accepts-then-times-out',
      );
      const claims = claimServiceSendingWith(real);

      const outcome = await settleOnFakeClock(() =>
        claims.requestEmailClaim(
          '507f1f77bcf86cd799439011',
          'owner@example.com',
        ),
      );

      expect(requests.length).toBeGreaterThan(0);
      expect(otpModel.deleteOne).not.toHaveBeenCalled();
      const storedHash = (
        otpModel.findOneAndUpdate.mock.calls[0][1] as {
          $set: { otpHash: string };
        }
      ).$set.otpHash;
      await expect(
        verifyOtpHash(codeInEmail(requests[0]), storedHash),
      ).resolves.toBe(true);
      expect(outcome.error).toBeInstanceOf(ServiceUnavailableException);
      expect((outcome.error as Error).message).toBe(
        'We could not confirm that the code email was sent. Check your inbox and spam folder: if it arrived, the code works for 10 minutes. If it has not arrived, try again shortly.',
      );
    });

    it('given a 400 refusal (the email was certainly not sent) > then the code is deleted and the answer is the usual 503', async () => {
      const { emailService: real } = emailServiceWithFakeResend({
        refuses: { statusCode: 400, name: 'validation_error' },
      });
      const claims = claimServiceSendingWith(real);

      const outcome = await settleOnFakeClock(() =>
        claims.requestEmailClaim(
          '507f1f77bcf86cd799439011',
          'owner@example.com',
        ),
      );

      expect(otpModel.deleteOne).toHaveBeenCalledTimes(1);
      expect((outcome.error as Error).message).toBe(
        'Email delivery is temporarily unavailable. Please try again, or contact an administrator if it continues.',
      );
    });
  });
});
