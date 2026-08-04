import { createHash } from 'crypto';
import { OtpService } from './otp.service';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

const brandedRenderer = () =>
  new BrandedEmailRenderer({
    get: () => 'https://logo.test/gogocash-logo.png',
  } as never);

/** OtpService with only the UserOtp model stubbed — the legacy /verify-otp path. */
function serviceWithUserOtp(userOtpModel: unknown) {
  return new OtpService(
    { sendEmail: jest.fn().mockResolvedValue(undefined) } as unknown as never,
    userOtpModel as never,
    {} as unknown as never,
    brandedRenderer(),
  );
}

/**
 * The legacy UserOtp flow (POST /auth/send-otp) must deliver its OTP through
 * Resend (EmailService.sendEmail) — not the retired @nestjs-modules/mailer
 * MailerService with its missing './otp' template.
 */
describe('OtpService.sendOtpToEmail (Resend via EmailService)', () => {
  it('sends the OTP through EmailService.sendEmail with the code in the body', async () => {
    const sendEmail = jest.fn().mockResolvedValue(undefined);
    const emailService = { sendEmail } as unknown as never;
    const userOtpModel = {
      findOneAndUpdate: jest.fn().mockResolvedValue({ email: 'u@e.co' }),
    } as unknown as never;
    const otpModel = {} as unknown as never;

    const branded = new BrandedEmailRenderer({
      get: () => 'https://logo.test/gogocash-logo.png',
    } as never);
    const service = new OtpService(
      emailService,
      userOtpModel,
      otpModel,
      branded,
    );

    const result = await service.sendOtpToEmail('u@e.co');

    expect(sendEmail).toHaveBeenCalledTimes(1);
    const payload = sendEmail.mock.calls[0][0];
    expect(payload.to).toBe('u@e.co');
    expect(payload.subject).toMatch(/OTP|ยืนยัน/);
    // The 6-digit code must appear in the rendered email (html or text).
    expect(`${payload.html ?? ''} ${payload.text ?? ''}`).toMatch(/\d{6}/);
    expect(result).toEqual({ message: 'OTP sent successfully' });
  });
});

/*
 * UserOtp is the only one of this repo's three OTP subsystems with no expiry.
 * EmailOtpVerification (auth/schemas/email-otp.schema.ts) and UserContactOtp
 * (withdraw/schemas/user-contact-otp.schema.ts) both carry `expiresAt` plus a
 * TTL index; UserOtp carries only `locked_until`, and verifyOtpAndCreateToken
 * checks only that. A code issued months ago still logs the member in, and the
 * row is never reaped.
 *
 * The lockout does not cover this: it bounds guesses per window, not the
 * lifetime of a code that was already delivered — to an inbox that may since
 * have been compromised, forwarded, or exported.
 */
describe('OtpService.verifyOtpAndCreateToken (expiry)', () => {
  const email = 'u@e.co';
  const otp = '123456';

  it('rejects a correct OTP once it has expired', async () => {
    const deleteOne = jest.fn().mockResolvedValue(undefined);
    const service = serviceWithUserOtp({
      findOne: jest.fn().mockResolvedValue({
        email,
        otp: sha256(otp),
        failed_attempts: 0,
        locked_until: null,
        expiresAt: new Date(Date.now() - 60_000),
      }),
      deleteOne,
      updateOne: jest.fn().mockResolvedValue(undefined),
    });

    await expect(service.verifyOtpAndCreateToken(email, otp)).rejects.toThrow();
  });

  it('still accepts a correct OTP inside its window', async () => {
    // Guards against over-correction: an implementation that rejects
    // everything would pass the test above and break every real login.
    const deleteOne = jest.fn().mockResolvedValue(undefined);
    const service = serviceWithUserOtp({
      findOne: jest.fn().mockResolvedValue({
        email,
        otp: sha256(otp),
        failed_attempts: 0,
        locked_until: null,
        expiresAt: new Date(Date.now() + 60_000),
      }),
      deleteOne,
      updateOne: jest.fn().mockResolvedValue(undefined),
    });

    await expect(service.verifyOtpAndCreateToken(email, otp)).resolves.toEqual({
      message: 'OTP verified successfully',
      status: 'success',
    });
    expect(deleteOne).toHaveBeenCalledWith({ email });
  });

  it('does not leave an expired code usable in the collection', async () => {
    // An expired row must be consumed, not left for a later attempt.
    const deleteOne = jest.fn().mockResolvedValue(undefined);
    const service = serviceWithUserOtp({
      findOne: jest.fn().mockResolvedValue({
        email,
        otp: sha256(otp),
        failed_attempts: 0,
        locked_until: null,
        expiresAt: new Date(Date.now() - 60_000),
      }),
      deleteOne,
      updateOne: jest.fn().mockResolvedValue(undefined),
    });

    await expect(service.verifyOtpAndCreateToken(email, otp)).rejects.toThrow();
    expect(deleteOne).toHaveBeenCalledWith({ email });
  });

  it('treats a row with no expiresAt as expired', async () => {
    // Rows written before this change have no expiresAt. Failing closed means
    // the pre-existing unbounded codes die on deploy rather than living on.
    const service = serviceWithUserOtp({
      findOne: jest.fn().mockResolvedValue({
        email,
        otp: sha256(otp),
        failed_attempts: 0,
        locked_until: null,
      }),
      deleteOne: jest.fn().mockResolvedValue(undefined),
      updateOne: jest.fn().mockResolvedValue(undefined),
    });

    await expect(service.verifyOtpAndCreateToken(email, otp)).rejects.toThrow();
  });
});

describe('OtpService.sendOtpToEmail (expiry stamping)', () => {
  it('stamps an expiry when issuing a code', async () => {
    const findOneAndUpdate = jest.fn().mockResolvedValue({ email: 'u@e.co' });
    const service = serviceWithUserOtp({ findOneAndUpdate });

    const before = Date.now();
    await service.sendOtpToEmail('u@e.co');

    const update = findOneAndUpdate.mock.calls[0][1];
    expect(update.expiresAt).toBeInstanceOf(Date);
    expect((update.expiresAt as Date).getTime()).toBeGreaterThan(before);
  });
});
