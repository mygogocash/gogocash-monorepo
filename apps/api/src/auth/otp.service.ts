import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';
import { randomInt } from 'crypto';
import * as bcrypt from 'bcrypt';
import {
  EmailOtpVerification,
  EmailOtpVerificationDocument,
} from './schemas/email-otp.schema';

/**
 * Lifetime of an EmailOtpVerification code, in minutes. The code email states
 * this same number (#5722), so the copy cannot drift from the stored expiry.
 */
export const EMAIL_OTP_TTL_MINUTES = 5;
const EMAIL_OTP_TTL_MS = EMAIL_OTP_TTL_MINUTES * 60_000;

/**
 * How long before another code may be sent to the same address.
 *
 * Short on purpose. The thing worth rate-limiting is mail volume, not the
 * member: a code lost to a spam folder is the single most common reason a
 * sign-up stalls, and a five-minute wall in front of the fix loses more people
 * than it protects. The endpoint's own per-IP limiter (5/min) is the outer
 * brake; this is the per-address one.
 */
const EMAIL_OTP_RESEND_COOLDOWN_MS = 60_000;

/** Wrong guesses per code before that code is spent. */
const EMAIL_OTP_MAX_ATTEMPTS = 5;

/**
 * Wrong guesses ACROSS codes before the address is locked — three codes' worth.
 * Someone who has mistyped fifteen times has a different problem than a slow
 * inbox, and an attacker cycling codes hits this long before it is worth their
 * time. Not reset by requesting a new code; only a correct code clears it.
 */
const EMAIL_OTP_MAX_TOTAL_FAILURES = 15;

/** How long the address is locked once that limit is crossed. */
const EMAIL_OTP_LOCKOUT_MS = 30 * 60_000;

@Injectable()
export class OtpService {
  // Live email-OTP: EmailOtpVerification + bcrypt (Profile → Link Email).
  // The legacy UserOtp subsystem (/auth/send-otp, /auth/verify-otp) was
  // deleted in #2216.
  constructor(
    @InjectModel(EmailOtpVerification.name)
    private otpModel: Model<EmailOtpVerificationDocument>,
  ) {}

  /**
   * Find pending (unverified, non-expired) OTP record by email
   */
  private async findPendingOtp(
    email: string,
  ): Promise<EmailOtpVerificationDocument | null> {
    return this.otpModel
      .findOne({
        email,
        verified: false,
        expiresAt: mongoose.trusted({ $gt: new Date() }),
      })
      .exec();
  }

  /** Any row for this address, expired or not — locks outlive their code. */
  private async findOtpRow(
    email: string,
  ): Promise<EmailOtpVerificationDocument | null> {
    return this.otpModel.findOne({ email }).exec();
  }

  /**
   * Throws while the address is locked. Read from whatever row exists rather
   * than the pending one: a lock has to outlive the code that triggered it, or
   * waiting five minutes for expiry would clear it.
   */
  private assertNotLocked(row: { lockedUntil?: Date | null } | null): void {
    const until = row?.lockedUntil;
    if (!until || until.getTime() <= Date.now()) {
      return;
    }
    const minutes = Math.max(
      1,
      Math.ceil((until.getTime() - Date.now()) / 60_000),
    );
    throw new BadRequestException(
      `Too many incorrect codes. Try again in ${minutes} minute(s).`,
    );
  }

  /**
   * Upsert OTP record - one email = one record (single source of truth)
   * Uses findOneAndUpdate with upsert to ensure only ONE record per email
   */
  private async upsertOtp(data: {
    email: string;
    otpHash: string;
    expiresAt: Date;
    /** Set once a lock has expired, so the served sentence is not re-served. */
    clearLock?: boolean;
  }): Promise<EmailOtpVerificationDocument> {
    try {
      const saved = await this.otpModel
        .findOneAndUpdate(
          { email: data.email }, // Find by email
          {
            $set: {
              otpHash: data.otpHash,
              expiresAt: data.expiresAt,
              attempts: 0, // Per-code budget is fresh...
              verified: false,
              ...(data.clearLock ? { failedTotal: 0, lockedUntil: null } : {}),
            },
            // ...the running total is not, unless a lock has just been served.
            $setOnInsert: data.clearLock
              ? {}
              : { failedTotal: 0, lockedUntil: null },
          },
          {
            upsert: true, // Create if doesn't exist
            returnDocument: 'after', // Return updated document
            setDefaultsOnInsert: true,
          },
        )
        .exec();

      return saved;
    } catch (error) {
      // The error's name only (#5722 slice 1.3): the address must not reach a
      // log line, and a duplicate-key error repeats it in its own message,
      // which the rethrown error would carry on to the request's error log.
      const name = error instanceof Error ? error.name : 'Unknown error';
      console.error(`[OtpService] Failed to upsert an OTP: ${name}`);
      throw new Error(`Database upsert failed: ${name}`);
    }
  }

  /**
   * Update failed verification attempts counter
   */
  private async updateOtpAttempts(id: string, attempts: number): Promise<void> {
    try {
      await this.otpModel.findByIdAndUpdate(id, { attempts }).exec();
    } catch (error) {
      console.error(
        `[OtpService] ❌ Failed to update OTP attempts for ID ${id}:`,
        error,
      );
      throw error;
    }
  }

  /**
   * Mark OTP as verified (after successful verification)
   */
  private async markAsVerified(id: string): Promise<void> {
    try {
      await this.otpModel.findByIdAndUpdate(id, { verified: true }).exec();
    } catch (error) {
      console.error(
        `[OtpService] ❌ Failed to mark OTP as verified for ID ${id}:`,
        error,
      );
      throw error;
    }
  }

  // ═══════════════════════════════════════════════════════════════════
  // USE CASE LAYER (Public Methods - Business Logic)
  // ═══════════════════════════════════════════════════════════════════

  /**
   * Generate random 6-digit OTP code
   */
  private generateOtp(): string {
    // CSPRNG — Math.random is unsafe for auth codes (May hardening parity).
    return randomInt(100000, 1_000_000).toString();
  }

  /**
   * Issue a code for email verification, replacing any outstanding one.
   *
   * Previously this refused outright while a code was still alive, which meant
   * a member whose code went to spam — or who simply mistyped it — waited the
   * full five minutes with nothing on screen explaining the wait. Worse, it made
   * `verifyOtp`'s own advice impossible to follow: after the last wrong try that
   * method says "request a new OTP", and this method was exactly what refused.
   *
   * Now the only bar is a short send cooldown, which is what actually protects
   * the mail reputation. Reaching the attempt limit does NOT block a replacement:
   * being locked out of the remedy you were just told to use is not a security
   * property, it is a dead end.
   */
  async createOtp(email: string): Promise<string> {
    const anyRow = await this.findOtpRow(email);
    // Checked before the cooldown: a locked address must not be able to pull
    // fresh codes, or the lock is decorative — cycle a code, get five more
    // guesses.
    this.assertNotLocked(anyRow);

    const lockExpired =
      anyRow?.lockedUntil != null && anyRow.lockedUntil.getTime() <= Date.now();

    const existing = await this.findPendingOtp(email);
    if (existing) {
      // Derived rather than read from `createdAt`, so rows written before
      // timestamps existed still get a sane cooldown instead of none.
      const issuedAt = existing.expiresAt.getTime() - EMAIL_OTP_TTL_MS;
      const waitedMs = Date.now() - issuedAt;
      if (waitedMs < EMAIL_OTP_RESEND_COOLDOWN_MS) {
        const secondsLeft = Math.max(
          1,
          Math.ceil((EMAIL_OTP_RESEND_COOLDOWN_MS - waitedMs) / 1000),
        );
        throw new BadRequestException(
          `Please wait ${secondsLeft} second(s) before asking for another code`,
        );
      }
    }

    const otp = this.generateOtp();
    const otpHash = await bcrypt.hash(otp, 10);
    const expiresAt = new Date(Date.now() + EMAIL_OTP_TTL_MS);

    // Upserting on email retires the previous code and resets `attempts`, so a
    // replacement never inherits a spent guess budget. `failedTotal` is
    // deliberately NOT reset here — that is the whole point of it — except when
    // a lock has just run its course, which is the sentence being served.
    await this.upsertOtp({
      email,
      otpHash,
      expiresAt,
      ...(lockExpired ? { clearLock: true } : {}),
    });
    return otp;
  }

  /**
   * Verify OTP code against stored hash
   * Business Rules:
   * 1. Check OTP exists and not expired
   * 2. Check attempts < 5 (brute-force protection)
   * 3. Verify bcrypt hash matches
   * 4. Increment attempts on failure
   * 5. Mark as verified on success
   *
   * @param email - User's email address
   * @param otp - 6-digit OTP code from user
   * @returns true if valid, false if invalid
   * @throws BadRequestException if OTP expired/not found or max attempts exceeded
   */
  async verifyOtp(email: string, otp: string): Promise<boolean> {
    this.assertNotLocked(await this.findOtpRow(email));

    // Business Rules 1+2: reserve one guess atomically BEFORE comparing. A
    // read-then-write let every request in a parallel burst see the same
    // `attempts`, so neither the per-code nor the running limit ever held.
    const record = await this.otpModel
      .findOneAndUpdate(
        {
          email,
          verified: false,
          expiresAt: mongoose.trusted({ $gt: new Date() }),
          attempts: mongoose.trusted({ $lt: EMAIL_OTP_MAX_ATTEMPTS }),
        },
        { $inc: { attempts: 1 } },
        { returnDocument: 'after' },
      )
      .exec();

    if (!record) {
      // Messaging only — the reservation above is what enforces the budget.
      if (await this.findPendingOtp(email)) {
        throw new BadRequestException(
          'Maximum verification attempts exceeded. Please request a new OTP.',
        );
      }
      throw new BadRequestException(
        'OTP not found or expired. Please request a new one.',
      );
    }

    // Business Rule 3: Verify OTP hash with bcrypt
    const isValid = await bcrypt.compare(otp, record.otpHash);

    if (!isValid) {
      const counted = await this.otpModel
        .findOneAndUpdate(
          { _id: record._id },
          { $inc: { failedTotal: 1 } },
          { returnDocument: 'after' },
        )
        .exec();
      // Crossing the running total locks the address; exhausting a single
      // code does not, because "request a new one" is the remedy the failure
      // message names and it has to keep working.
      if ((counted?.failedTotal ?? 0) >= EMAIL_OTP_MAX_TOTAL_FAILURES) {
        const lockedUntil = new Date(Date.now() + EMAIL_OTP_LOCKOUT_MS);
        await this.otpModel
          .findByIdAndUpdate(record._id.toString(), {
            lockedUntil,
            // The TTL index deletes this row at `expiresAt`, taking the lock
            // with it. Keep the row for the whole lock — and spend the code,
            // so the stretched row can never accept a guess even if the lock
            // is cleared early.
            expiresAt: lockedUntil,
            attempts: EMAIL_OTP_MAX_ATTEMPTS,
          })
          .exec();
      }
      return false;
    }

    // Business Rule 4: Mark as verified on success. A correct code is the only
    // thing that clears the running total — otherwise the next honest mistype
    // would land on a counter inherited from a previous bad day.
    await this.otpModel
      .findByIdAndUpdate(record._id.toString(), {
        verified: true,
        failedTotal: 0,
        lockedUntil: null,
      })
      .exec();

    return true;
  }
}
