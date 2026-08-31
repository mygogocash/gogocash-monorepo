import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { EmailService } from 'src/email/email.service';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { InjectModel } from '@nestjs/mongoose';
import { UserOtp } from 'src/user/schemas/user-otp.schema';
import { Model } from 'mongoose';
import { randomInt } from 'crypto';
import * as bcrypt from 'bcrypt';
import { hashOtp, verifyOtpHash } from 'src/common/otp-hash';
import {
  EmailOtpVerification,
  EmailOtpVerificationDocument,
} from './schemas/email-otp.schema';

const MAX_FAILED_ATTEMPTS = 3;
const LOCKOUT_MS = 30 * 60_000;

/**
 * Absolute lifetime of a legacy UserOtp code.
 *
 * Matches the 5 minutes this same service already uses for the
 * EmailOtpVerification flow (see requestEmailOtp below), rather than the
 * 10 minutes the admin withdraw-contact flow uses — a login code should not
 * outlive the sign-in attempt that asked for it.
 */
const USER_OTP_TTL_MS = 5 * 60_000;

/** Lifetime of an EmailOtpVerification code. Matches the legacy flow above. */
const EMAIL_OTP_TTL_MS = 5 * 60_000;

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

@Injectable()
export class OtpService {
  // Two OTP subsystems coexist post-merge and DO NOT share state. Both now
  // deliver email via Resend (EmailService); they differ only in storage/flow:
  //  - UserOtp (legacy /send-otp, /verify-otp; hardened)
  //  - EmailOtpVerification + bcrypt (LINE-signup /email/request-otp, /email/verify-otp)
  constructor(
    private readonly emailService: EmailService,
    @InjectModel(UserOtp.name) private userOtpModel: Model<UserOtp>,
    @InjectModel(EmailOtpVerification.name)
    private otpModel: Model<EmailOtpVerificationDocument>,
    private readonly branded: BrandedEmailRenderer,
  ) {}

  async sendOtpToEmail(email: string) {
    // Generate a 6-digit OTP with a CSPRNG (Math.random is not safe for
    // anything authentication-related). Reset the lockout counter on every
    // fresh request — issuing a new code starts a fresh attempt window.
    const otp = randomInt(100000, 1_000_000).toString();
    const otpHash = await hashOtp(otp);
    const userOtp = await this.userOtpModel.findOneAndUpdate(
      { email },
      {
        email,
        otp: otpHash,
        failed_attempts: 0,
        locked_until: null,
        expiresAt: new Date(Date.now() + USER_OTP_TTL_MS),
      },
      { upsert: true, returnDocument: 'after' },
    );
    if (userOtp) {
      const html = await this.branded.renderLoginOtp(otp);
      await this.emailService.sendEmail({
        to: email,
        subject: 'Gogocash รหัสยืนยันการเข้าสู่ระบบ (OTP)',
        html,
        text: `รหัส OTP ของคุณคือ: ${otp}`,
      });
    }

    return { message: 'OTP sent successfully' };
  }

  async verifyOtpAndCreateToken(email: string, userOtp: string) {
    const userOtpDoc = await this.userOtpModel.findOne({ email });

    if (!userOtpDoc) throw new UnauthorizedException('OTP not found');

    if (
      userOtpDoc.locked_until &&
      userOtpDoc.locked_until.getTime() > Date.now()
    ) {
      throw new HttpException(
        'Too many incorrect attempts. Try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // Expiry is checked AFTER the lockout so a locked-out caller still gets
    // 429 and learns nothing new, and so burning an expired code cannot clear
    // a live lockout.
    //
    // A missing expiresAt is treated as expired, not as "no limit": rows
    // written before this shipped are exactly the unbounded codes this closes.
    // Consume the row either way — an expired code must not survive to be
    // retried once the clock is the only thing that changed.
    const expiresAt = userOtpDoc.expiresAt;
    if (!expiresAt || expiresAt.getTime() <= Date.now()) {
      await this.userOtpModel.deleteOne({ email });
      throw new UnauthorizedException('OTP expired');
    }

    if (await verifyOtpHash(userOtp, userOtpDoc.otp)) {
      await this.userOtpModel.deleteOne({ email });
      return { message: 'OTP verified successfully', status: 'success' };
    }

    const nextAttempts = (userOtpDoc.failed_attempts ?? 0) + 1;
    if (nextAttempts >= MAX_FAILED_ATTEMPTS) {
      await this.userOtpModel.updateOne(
        { email },
        {
          failed_attempts: nextAttempts,
          locked_until: new Date(Date.now() + LOCKOUT_MS),
        },
      );
      throw new HttpException(
        'Too many incorrect attempts. Try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    await this.userOtpModel.updateOne(
      { email },
      { failed_attempts: nextAttempts },
    );
    throw new UnauthorizedException('Invalid OTP');
  }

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
        expiresAt: { $gt: new Date() },
      })
      .exec();
  }

  /**
   * Upsert OTP record - one email = one record (single source of truth)
   * Uses findOneAndUpdate with upsert to ensure only ONE record per email
   */
  private async upsertOtp(data: {
    email: string;
    otpHash: string;
    expiresAt: Date;
  }): Promise<EmailOtpVerificationDocument> {
    try {
      const saved = await this.otpModel
        .findOneAndUpdate(
          { email: data.email }, // Find by email
          {
            $set: {
              otpHash: data.otpHash,
              expiresAt: data.expiresAt,
              attempts: 0, // Reset attempts on new OTP
              verified: false, // Reset verified status
            },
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
      console.error(
        `[OtpService] ❌ Failed to upsert OTP for ${data.email}:`,
        error,
      );
      throw new Error(
        `Database upsert failed: ${(error as Error)?.message || 'Unknown error'}`,
      );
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
    // replacement never inherits a spent guess budget.
    await this.upsertOtp({ email, otpHash, expiresAt });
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
    // Repository call: Find pending OTP record
    const record = await this.findPendingOtp(email);

    // Business Rule 1: Check existence and expiration
    if (!record) {
      throw new BadRequestException(
        'OTP not found or expired. Please request a new one.',
      );
    }

    // Business Rule 2: Check max attempts (brute-force protection)
    if (record.attempts >= 5) {
      throw new BadRequestException(
        'Maximum verification attempts exceeded. Please request a new OTP.',
      );
    }

    // Business Rule 3: Verify OTP hash with bcrypt
    const isValid = await bcrypt.compare(otp, record.otpHash);

    if (!isValid) {
      // Increment failed attempts counter
      await this.updateOtpAttempts(record._id.toString(), record.attempts + 1);
      return false;
    }

    // Business Rule 4: Mark as verified on success
    await this.markAsVerified(record._id.toString());

    return true;
  }
}
