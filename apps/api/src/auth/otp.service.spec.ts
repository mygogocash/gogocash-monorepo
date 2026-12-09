import * as bcrypt from 'bcrypt';
import { OtpService } from './otp.service';
import { MongoEmailOtpAdapter } from './email-otp.mongo.adapter';

type Row = Record<string, any>;

/**
 * One-row stand-in for the EmailOtpVerification model. Filters, `$set`,
 * `$setOnInsert` and `$inc` are applied synchronously inside the call — the
 * per-document atomicity Mongo gives `findOneAndUpdate` — so tests that fire
 * requests in parallel exercise the real race instead of hiding it.
 */
function fakeOtpModel(seed?: Row) {
  let row: Row | null = seed ? { ...seed } : null;
  const wrap = (value: unknown) => ({ exec: async () => value });
  const matches = (filter: Row): boolean =>
    row !== null &&
    Object.entries(filter).every(([key, cond]) => {
      const value = row![key];
      if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
        if ('$gt' in cond)
          return (value as Date).getTime() > cond.$gt.getTime();
        if ('$lt' in cond) return (value ?? 0) < cond.$lt;
      }
      return value === cond;
    });
  const apply = (update: Row, inserting: boolean) => {
    const next: Row = {
      ...(row ?? {}),
      ...(update.$set ?? {}),
      ...(inserting ? (update.$setOnInsert ?? {}) : {}),
    };
    for (const [key, by] of Object.entries(update.$inc ?? {})) {
      next[key] = (next[key] ?? 0) + (by as number);
    }
    row = { _id: 'row1', ...next };
  };
  return {
    peek: () => row,
    findOne: (filter: Row) => wrap(matches(filter) ? { ...row } : null),
    findOneAndUpdate: (filter: Row, update: Row, options: Row = {}) => {
      if (matches(filter)) {
        apply(update, false);
      } else if (options.upsert) {
        row = null;
        apply({ ...update, $set: { ...filter, ...update.$set } }, true);
      } else {
        return wrap(null);
      }
      return wrap({ ...row });
    },
    findByIdAndUpdate: (_id: string, patch: Row) => {
      row = { ...(row ?? {}), ...patch };
      return wrap({ ...row });
    },
  };
}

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
  const otpModel = fakeOtpModel;

  function service(model: unknown) {
    return new OtpService(new MongoEmailOtpAdapter(model as never));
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
  const model = fakeOtpModel;

  const service = (m: unknown) =>
    new OtpService(new MongoEmailOtpAdapter(m as never));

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

  it('a parallel burst of wrong guesses gets five comparisons, not one per request', async () => {
    // Read-then-write let every request in a burst see attempts=0, so twenty
    // concurrent guesses spent one guess of budget and the lock never armed.
    const m = model(live());
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => service(m).verifyOtp(email, '000000')),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    expect(m.peek()).toMatchObject({ attempts: 5, failedTotal: 5 });
  });

  it('a lock outlives the code that triggered it, or the TTL index deletes it', async () => {
    // The row's TTL index fires at `expiresAt` (≤5 min); a 30-minute lock
    // stored on it vanished with the code.
    const m = model(live({ attempts: 4, failedTotal: 14 }));
    await service(m).verifyOtp(email, '000000');
    const row = m.peek()!;
    expect(row.lockedUntil).toBeInstanceOf(Date);
    expect((row.expiresAt as Date).getTime()).toBeGreaterThanOrEqual(
      (row.lockedUntil as Date).getTime(),
    );
  });

  it('locking also spends the code, so clearing the lock cannot revive it', async () => {
    // The row is kept alive for the whole lock; if anything later nulls
    // `lockedUntil` early, that stretched code must not accept guesses again.
    const m = model(live({ attempts: 2, failedTotal: 14 }));
    await service(m).verifyOtp(email, '000000');
    expect(m.peek()).toMatchObject({ attempts: 5 });
    expect(m.peek()?.lockedUntil).toBeInstanceOf(Date);
  });

  it('the right code still verifies, and clears the running total', async () => {
    const otpHash = await bcrypt.hash('123456', 4);
    const m = model(live({ otpHash, attempts: 2, failedTotal: 3 }));
    await expect(service(m).verifyOtp(email, '123456')).resolves.toBe(true);
    expect(m.peek()).toMatchObject({ verified: true, failedTotal: 0 });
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

/**
 * #5722 slice 1.3: no log line names an email recipient. A failed code write
 * printed the address, and a Mongo duplicate-key error repeats it in its own
 * message, which the rethrown error carried on to the request's error log.
 */
describe('OtpService email verification — a failed code write', () => {
  const email = 'private-linker@example.com';

  it('logs and rethrows without the address', async () => {
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const model = {
      ...fakeOtpModel(),
      findOneAndUpdate: () => ({
        exec: async () => {
          const error = new Error(
            `E11000 duplicate key error collection: emailotpverifications index: email_1 dup key: { email: "${email}" }`,
          );
          error.name = 'MongoServerError';
          throw error;
        },
      }),
    };

    const thrown = await new OtpService(
      new MongoEmailOtpAdapter(model as never),
    )
      .createOtp(email)
      .catch((caught: unknown) => caught);

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).not.toContain(email);
    expect((thrown as Error).message).toContain('MongoServerError');
    const logged = consoleError.mock.calls
      .flat()
      .map((arg) =>
        arg instanceof Error ? `${arg.message} ${arg.stack}` : String(arg),
      )
      .join('\n');
    expect(logged).not.toContain(email);
    expect(logged).not.toContain('private-linker');
    consoleError.mockRestore();
  });
});
