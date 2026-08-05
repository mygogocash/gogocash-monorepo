import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type UserOtpDocument = HydratedDocument<UserOtp>;

@Schema({ timestamps: true })
export class UserOtp {
  @Prop({ default: '', required: true, unique: true })
  email: string;

  @Prop({ default: '', required: true })
  otp: string;

  // Per-email lockout: 3 wrong attempts → 30 min cooldown. Without this a
  // 6-digit OTP can be brute-forced in minutes regardless of per-IP rate
  // limits (rotating IPs, distributed attackers).
  @Prop({ default: 0 })
  failed_attempts: number;

  @Prop({ type: Date, required: false })
  locked_until: Date;

  // Absolute lifetime of the issued code. The lockout above bounds how many
  // guesses fit in a window; it does not bound how long a delivered code stays
  // valid. Without this a code mailed months ago still logs the member in —
  // long after that inbox could have been forwarded, exported or compromised.
  //
  // Optional at the schema level so rows written before this shipped still
  // load; verifyOtpAndCreateToken treats a missing value as expired.
  // No `index: true` here — the TTL index below already covers {expiresAt:1}.
  // Declaring both makes Mongoose warn "Duplicate schema index" on every boot.
  @Prop({ type: Date, required: false })
  expiresAt: Date;
}

export const UserOtpSchema = SchemaFactory.createForClass(UserOtp);

// Reap expired codes automatically, matching EmailOtpVerification and
// UserContactOtp. Without it this collection grows without bound, because the
// only delete today is the one on a successful verify.
UserOtpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
