import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type EmailOtpVerificationDocument =
  HydratedDocument<EmailOtpVerification>;

@Schema({ timestamps: true })
export class EmailOtpVerification {
  @Prop({ required: true, unique: true, index: true })
  email: string; // Unique constraint: one email = one OTP record (single source of truth)

  @Prop({ required: true })
  otpHash: string; // Bcrypt-hashed 6-digit OTP

  // No `index: true` here — the TTL index below already covers {expiresAt:1}.
  @Prop({ required: true })
  expiresAt: Date; // OTP expiration (5 minutes from creation)

  @Prop({ default: 0 })
  attempts: number; // Failed verification attempts against the CURRENT code

  /**
   * Wrong guesses across every code this address has been sent, cleared only by
   * a successful verification.
   *
   * `attempts` alone stopped bounding anything once a replacement code could be
   * requested every 60 seconds: each new code reset it, handing out five fresh
   * guesses a minute, forever. This one survives the reset.
   */
  @Prop({ default: 0 })
  failedTotal: number;

  /** Set when `failedTotal` crosses the limit; blocks verifying AND sending. */
  @Prop({ default: null, type: Date })
  lockedUntil: Date | null;

  @Prop({ default: false })
  verified: boolean; // Whether OTP was successfully verified
}

export const EmailOtpVerificationSchema =
  SchemaFactory.createForClass(EmailOtpVerification);

// Create TTL index to automatically delete expired OTPs
EmailOtpVerificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
