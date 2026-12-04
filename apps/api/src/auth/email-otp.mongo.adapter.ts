import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import {
  EmailOtpPort,
  type EmailOtpLock,
  type EmailOtpReplacement,
  type EmailOtpRow,
} from './email-otp.port';
import {
  EmailOtpVerification,
  type EmailOtpVerificationDocument,
} from './schemas/email-otp.schema';

/**
 * A document is read as its plain object; a row that is one already stays,
 * as the unit specs' model stand-ins answer (as in #6463 Part 10).
 */
function plain(doc: EmailOtpVerificationDocument | null): EmailOtpRow | null {
  if (!doc) return null;
  return typeof (doc as { toObject?: unknown }).toObject === 'function'
    ? (doc.toObject() as EmailOtpRow)
    : (doc as unknown as EmailOtpRow);
}

/**
 * #6399 Part 5: the OTP service's nine model calls, moved as they were. The
 * reads and the `findOneAndUpdate` writes stay hydrated, so the schema's casts
 * and defaults still apply, and answer `toObject()`. The by-id writes keep
 * `findByIdAndUpdate` with a hex id and a bare field update.
 */
@Injectable()
export class MongoEmailOtpAdapter extends EmailOtpPort {
  constructor(
    @InjectModel(EmailOtpVerification.name)
    private readonly otpModel: Model<EmailOtpVerificationDocument>,
  ) {
    super();
  }

  async findByEmail(email: string): Promise<EmailOtpRow | null> {
    return plain(await this.otpModel.findOne({ email }).exec());
  }

  async findPending(email: string, now: Date): Promise<EmailOtpRow | null> {
    return plain(
      await this.otpModel
        .findOne({ email, verified: false, expiresAt: { $gt: now } })
        .exec(),
    );
  }

  async replaceCode(code: EmailOtpReplacement): Promise<EmailOtpRow> {
    const saved = await this.otpModel
      .findOneAndUpdate(
        { email: code.email },
        {
          $set: {
            otpHash: code.otpHash,
            expiresAt: code.expiresAt,
            attempts: 0,
            verified: false,
            ...(code.clearLock ? { failedTotal: 0, lockedUntil: null } : {}),
          },
          $setOnInsert: code.clearLock
            ? {}
            : { failedTotal: 0, lockedUntil: null },
        },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
      )
      .exec();
    return plain(saved) as EmailOtpRow;
  }

  async reserveGuess(
    email: string,
    now: Date,
    maxAttempts: number,
  ): Promise<EmailOtpRow | null> {
    return plain(
      await this.otpModel
        .findOneAndUpdate(
          {
            email,
            verified: false,
            expiresAt: { $gt: now },
            attempts: { $lt: maxAttempts },
          },
          { $inc: { attempts: 1 } },
          { returnDocument: 'after' },
        )
        .exec(),
    );
  }

  async countFailure(id: Types.ObjectId): Promise<EmailOtpRow | null> {
    return plain(
      await this.otpModel
        .findOneAndUpdate(
          { _id: id },
          { $inc: { failedTotal: 1 } },
          { returnDocument: 'after' },
        )
        .exec(),
    );
  }

  async lockAddress(id: string, lock: EmailOtpLock): Promise<void> {
    await this.otpModel
      .findByIdAndUpdate(id, {
        lockedUntil: lock.lockedUntil,
        expiresAt: lock.expiresAt,
        attempts: lock.attempts,
      })
      .exec();
  }

  async acceptCode(id: string): Promise<void> {
    await this.otpModel
      .findByIdAndUpdate(id, {
        verified: true,
        failedTotal: 0,
        lockedUntil: null,
      })
      .exec();
  }

  async setAttempts(id: string, attempts: number): Promise<void> {
    await this.otpModel.findByIdAndUpdate(id, { attempts }).exec();
  }

  async setVerified(id: string): Promise<void> {
    await this.otpModel.findByIdAndUpdate(id, { verified: true }).exec();
  }
}

export const EMAIL_OTP_PORT_PROVIDER: Provider = {
  provide: EmailOtpPort,
  useClass: MongoEmailOtpAdapter,
};
