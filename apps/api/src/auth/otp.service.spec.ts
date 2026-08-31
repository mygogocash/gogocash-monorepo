import { OtpService } from './otp.service';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { hashOtp } from 'src/common/otp-hash';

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
  let otpHash: string;

  beforeAll(async () => {
    otpHash = await hashOtp(otp);
  });

  it('rejects a correct OTP once it has expired', async () => {
    const deleteOne = jest.fn().mockResolvedValue(undefined);
    const service = serviceWithUserOtp({
      findOne: jest.fn().mockResolvedValue({
        email,
        otp: otpHash,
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
        otp: otpHash,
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
        otp: otpHash,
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
        otp: otpHash,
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

/**
 * The EmailOtpVerification flow (Profile → Link Email). Two faults made it a
 * trap for anyone whose code did not arrive, or who mistyped it:
 *
 *  - `createOtp` refused any second code while the first was still alive, so a
 *    code lost to a spam folder cost the member a five-minute wait with nothing
 *    on screen explaining it;
 *  - after five wrong tries `verifyOtp` told them to "request a new OTP" — and
 *    requesting one was exactly what `createOtp` refused. The instruction and
 *    the system contradicted each other.
 */
describe('OtpService email verification — asking for another code', () => {
  const email = 'linker@example.com';

  function otpModel(seed?: Record<string, unknown>) {
    let row: Record<string, unknown> | null = seed ? { ...seed } : null;
    const wrap = (value: unknown) => ({ exec: async () => value });
    return {
      peek: () => row,
      findOne: (filter: Record<string, any>) => {
        if (!row) return wrap(null);
        const okVerified =
          filter.verified === undefined || row.verified === filter.verified;
        const okExpiry =
          !filter.expiresAt ||
          (row.expiresAt as Date).getTime() >
            (filter.expiresAt.$gt as Date).getTime();
        return wrap(okVerified && okExpiry ? row : null);
      },
      findOneAndUpdate: (_f: unknown, update: Record<string, any>) => {
        row = { ...(row ?? {}), ...(update.$set ?? {}), _id: 'row1' };
        return wrap(row);
      },
      findByIdAndUpdate: (_id: string, patch: Record<string, unknown>) => {
        row = { ...(row ?? {}), ...patch };
        return wrap(row);
      },
    };
  }

  function service(model: unknown) {
    return new OtpService(
      { sendEmail: jest.fn().mockResolvedValue(undefined) } as unknown as never,
      { findOneAndUpdate: jest.fn() } as unknown as never,
      model as never,
      brandedRenderer(),
    );
  }

  /** A code issued `agoMs` ago, still inside its 5-minute life. */
  const issued = (agoMs: number, attempts = 0) => ({
    _id: 'row1',
    email,
    otpHash: '$2b$10$notarealhashnotarealhashnotarealhashnotarealhashno',
    expiresAt: new Date(Date.now() + 5 * 60_000 - agoMs),
    attempts,
    verified: false,
  });

  it('a code that never arrived can be replaced after the send cooldown', async () => {
    const model = otpModel(issued(90_000));
    await expect(service(model).createOtp(email)).resolves.toMatch(/^\d{6}$/);
  });

  it('but not instantly — back-to-back requests are still refused', async () => {
    const model = otpModel(issued(5_000));
    await expect(service(model).createOtp(email)).rejects.toThrow(/second/i);
  });

  it('the refusal counts down in seconds, not "5 minutes"', async () => {
    const model = otpModel(issued(5_000));
    await expect(service(model).createOtp(email)).rejects.toThrow(/\b5[0-9]\b/);
  });

  it('after the last wrong try, asking for a new code WORKS', async () => {
    // The dead end: verifyOtp names this remedy, so createOtp must honour it.
    const model = otpModel(issued(90_000, 5));
    await expect(service(model).verifyOtp(email, '000000')).rejects.toThrow(
      /request a new/i,
    );
    await expect(service(model).createOtp(email)).resolves.toMatch(/^\d{6}$/);
  });

  it('a new code retires the old one', async () => {
    const model = otpModel(issued(90_000, 4));
    const before = model.peek()?.otpHash;

    await service(model).createOtp(email);

    const after = model.peek();
    expect(after?.otpHash).not.toBe(before);
    // Attempts reset too, or the replacement inherits a spent budget.
    expect(after?.attempts).toBe(0);
  });

  it('given no code outstanding > issues one immediately', async () => {
    const model = otpModel();
    await expect(service(model).createOtp(email)).resolves.toMatch(/^\d{6}$/);
  });
});

/**
 * Guess-rate hardening.
 *
 * Allowing a replacement code every 60s (rather than every 5 minutes) is right
 * for the member whose code went to spam — but it also lets an attacker cycle
 * fresh codes, and `upsertOtp` resets `attempts` each time. Five guesses per
 * minute against a six-digit code, forever, is not a rate anyone should have.
 *
 * The answer is a cumulative counter that a new code does NOT reset, and a
 * lockout that names its own duration. Crucially the lockout must NOT re-create
 * the dead end: a member who exhausts ONE code can still get another, because
 * that is the remedy the failure message names.
 */
describe('OtpService email verification — guess rate', () => {
  const email = 'target@example.com';

  function model(seed?: Record<string, unknown>) {
    let row: Record<string, unknown> | null = seed ? { ...seed } : null;
    const wrap = (value: unknown) => ({ exec: async () => value });
    return {
      peek: () => row,
      findOne: (filter: Record<string, any>) => {
        if (!row) return wrap(null);
        const okVerified =
          filter.verified === undefined || row.verified === filter.verified;
        const okExpiry =
          !filter.expiresAt ||
          (row.expiresAt as Date).getTime() >
            (filter.expiresAt.$gt as Date).getTime();
        return wrap(okVerified && okExpiry ? row : null);
      },
      findOneAndUpdate: (_f: unknown, update: Record<string, any>) => {
        row = {
          ...(row ?? {}),
          ...(update.$set ?? {}),
          ...(row ? {} : (update.$setOnInsert ?? {})),
          _id: 'row1',
        };
        return wrap(row);
      },
      findByIdAndUpdate: (_id: string, patch: Record<string, unknown>) => {
        row = { ...(row ?? {}), ...patch };
        return wrap(row);
      },
    };
  }

  const service = (m: unknown) =>
    new OtpService(
      { sendEmail: jest.fn().mockResolvedValue(undefined) } as unknown as never,
      { findOneAndUpdate: jest.fn() } as unknown as never,
      m as never,
      brandedRenderer(),
    );

  const live = (extra: Record<string, unknown> = {}) => ({
    _id: 'row1',
    email,
    otpHash: '$2b$10$notarealhashnotarealhashnotarealhashnotarealhashno',
    expiresAt: new Date(Date.now() + 4 * 60_000),
    attempts: 0,
    failedTotal: 0,
    lockedUntil: null,
    verified: false,
    ...extra,
  });

  it('a new code does not wipe the cumulative failure count', async () => {
    const m = model(
      live({
        attempts: 5,
        failedTotal: 5,
        expiresAt: new Date(Date.now() + 3 * 60_000),
      }),
    );
    await service(m).createOtp(email);
    // Per-code budget is fresh; the running total is not.
    expect(m.peek()?.attempts).toBe(0);
    expect(m.peek()?.failedTotal).toBe(5);
  });

  it('exhausting ONE code still lets you ask for another — the dead end stays closed', async () => {
    const m = model(
      live({
        attempts: 5,
        failedTotal: 5,
        expiresAt: new Date(Date.now() + 3 * 60_000),
      }),
    );
    await expect(service(m).createOtp(email)).resolves.toMatch(/^\d{6}$/);
  });

  it('enough wrong guesses across codes locks the address', async () => {
    const m = model(live({ attempts: 4, failedTotal: 14 }));
    await expect(service(m).verifyOtp(email, '000000')).resolves.toBe(false);
    expect(m.peek()?.lockedUntil).toBeInstanceOf(Date);
  });

  it('a locked address cannot verify, and is told how long', async () => {
    const m = model(live({ lockedUntil: new Date(Date.now() + 20 * 60_000) }));
    await expect(service(m).verifyOtp(email, '000000')).rejects.toThrow(
      /minute/i,
    );
  });

  it('a locked address cannot pull fresh codes either', async () => {
    // Otherwise the lock is decorative: cycle a new code, get five more guesses.
    const m = model(live({ lockedUntil: new Date(Date.now() + 20 * 60_000) }));
    await expect(service(m).createOtp(email)).rejects.toThrow(/minute/i);
  });

  it('an expired lock is no lock at all', async () => {
    const m = model(
      live({
        lockedUntil: new Date(Date.now() - 1_000),
        failedTotal: 15,
        expiresAt: new Date(Date.now() + 3 * 60_000),
      }),
    );
    await expect(service(m).createOtp(email)).resolves.toMatch(/^\d{6}$/);
    // And the slate is clean, or the next wrong guess re-locks instantly.
    expect(m.peek()?.failedTotal).toBe(0);
  });
});
