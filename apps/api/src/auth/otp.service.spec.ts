import { OtpService } from './otp.service';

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
    return new OtpService(model as never);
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

  const service = (m: unknown) => new OtpService(m as never);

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
