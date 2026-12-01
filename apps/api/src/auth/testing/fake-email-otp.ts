import { Types } from 'mongoose';

import {
  EmailOtpPort,
  type EmailOtpLock,
  type EmailOtpReplacement,
  type EmailOtpRow,
} from '../email-otp.port';

type Row = Record<string, unknown> & { _id: Types.ObjectId };

/**
 * #6399 Part 5: an in-memory `EmailOtpPort` for the shared contract in CI.
 * It compares as MongoDB does, never casting: an address matches only an
 * equal string, a date bound only a stored `Date`, and `attempts` only a
 * stored number. Each method finishes its write before it yields, as one
 * MongoDB write is atomic for its row.
 */
export class FakeEmailOtp extends EmailOtpPort {
  fail: Error | null = null;

  constructor(readonly rows: Row[] = []) {
    super();
  }

  async findByEmail(email: string): Promise<EmailOtpRow | null> {
    return this.answer(this.find((row) => row.email === email));
  }

  async findPending(email: string, now: Date): Promise<EmailOtpRow | null> {
    return this.answer(this.find((row) => this.pending(row, email, now)));
  }

  async replaceCode(code: EmailOtpReplacement): Promise<EmailOtpRow> {
    const fields = {
      otpHash: code.otpHash,
      expiresAt: code.expiresAt,
      attempts: 0,
      verified: false,
    };
    const cleared = { failedTotal: 0, lockedUntil: null };
    let row = this.find((stored) => stored.email === code.email);
    if (row) {
      Object.assign(row, fields, code.clearLock ? cleared : {});
    } else {
      row = { _id: new Types.ObjectId(), email: code.email };
      Object.assign(row, fields, cleared);
      this.rows.push(row);
    }
    return this.answer(row) as EmailOtpRow;
  }

  async reserveGuess(
    email: string,
    now: Date,
    maxAttempts: number,
  ): Promise<EmailOtpRow | null> {
    const row = this.find(
      (stored) =>
        this.pending(stored, email, now) &&
        typeof stored.attempts === 'number' &&
        stored.attempts < maxAttempts,
    );
    if (row) row.attempts = (row.attempts as number) + 1;
    return this.answer(row);
  }

  async countFailure(id: Types.ObjectId): Promise<EmailOtpRow | null> {
    const row = this.find((stored) => stored._id.equals(id));
    if (row) row.failedTotal = ((row.failedTotal as number) ?? 0) + 1;
    return this.answer(row);
  }

  async lockAddress(id: string, lock: EmailOtpLock): Promise<void> {
    this.write(id, { ...lock });
  }

  async acceptCode(id: string): Promise<void> {
    this.write(id, { verified: true, failedTotal: 0, lockedUntil: null });
  }

  async setAttempts(id: string, attempts: number): Promise<void> {
    this.write(id, { attempts });
  }

  async setVerified(id: string): Promise<void> {
    this.write(id, { verified: true });
  }

  private pending(row: Row, email: string, now: Date): boolean {
    return (
      row.email === email &&
      row.verified === false &&
      row.expiresAt instanceof Date &&
      row.expiresAt.getTime() > now.getTime()
    );
  }

  /** A by-id write: the id is the row's hex id, as Mongoose casts it. */
  private write(id: string, fields: Record<string, unknown>): void {
    const row = this.find((stored) => stored._id.toHexString() === id);
    if (row) Object.assign(row, fields);
  }

  private find(matches: (row: Row) => boolean): Row | undefined {
    if (this.fail) throw this.fail;
    return this.rows.find(matches);
  }

  private answer(row: Row | undefined): EmailOtpRow | null {
    return row ? ({ ...row } as unknown as EmailOtpRow) : null;
  }
}
