import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomInt } from 'crypto';
import { Model, Types } from 'mongoose';
import { verifyFirebaseIdToken } from 'src/auth/firebase-admin.provider';
import { EmailService } from 'src/email/email.service';
import {
  emailMayHaveBeenDelivered,
  emailUnconfirmedError,
} from 'src/email/email-delivery-error';
import {
  ClaimCandidate,
  ClaimChannel,
  decideClaimableAccounts,
  MAX_ACCOUNTS_PER_CLAIM,
  normalizeClaimEmail,
  normalizeThaiPhone,
  storedPhoneVariants,
} from './mycashback-claim';
import {
  MyCashbackClaimOtp,
  MyCashbackClaimOtpDocument,
} from './schemas/mycashback-claim-otp.schema';
import { User } from './schemas/user.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { UserReadPort } from './user-read.port';
import { hashOtp, verifyOtpHash } from 'src/common/otp-hash';
import { MYCASHBACK_LINKING_CLOSED_MESSAGE } from './mycashback-linking-closed.guard';

/** The claim code's lifetime; the code email states the same minutes (#5722). */
const OTP_TTL_MINUTES = 10;
const OTP_TTL_MS = OTP_TTL_MINUTES * 60_000;
const MAX_ATTEMPTS = 5;
const CONSUMED_OTP_HASH = 'consumed';

export type ClaimResult = {
  linked: string[];
  /** Already held by a DIFFERENT user — refused, never transferred. */
  conflicted: string[];
  alreadyLinked: string[];
};

@Injectable()
export class MyCashbackClaimService {
  private readonly logger = new Logger(MyCashbackClaimService.name);

  constructor(
    @InjectModel(MyCashbackClaimOtp.name)
    private readonly otpModel: Model<MyCashbackClaimOtpDocument>,
    private readonly users: UserReadPort,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(UserMyCashback.name)
    private readonly myCashbackModel: Model<UserMyCashback>,
    private readonly emailService: EmailService,
  ) {}

  private assertNewLinkingClosed(): never {
    throw new ForbiddenException(MYCASHBACK_LINKING_CLOSED_MESSAGE);
  }

  private async requireUser(userId: string): Promise<Types.ObjectId> {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid user');
    }
    const id = new Types.ObjectId(userId);
    const exists = await this.users.existsById(userId);
    if (!exists) {
      throw new NotFoundException('User not found');
    }
    return id;
  }

  /**
   * Accounts carrying the proven contact.
   *
   * Two gates, deliberately. The query is exact and index-backed
   * (`phoneNumber_1` / `email_1`, so no scan of 1.4M documents), and then
   * `decideClaimableAccounts` re-compares every row it returned against the
   * proven value. #810's root cause was a loose query nobody re-checked; a
   * widened query here can only produce a logged anomaly, never a wrong link.
   */
  private async resolveCandidates(
    channel: ClaimChannel,
    provenContact: string,
  ): Promise<string[]> {
    let docs: ClaimCandidate[] = [];

    if (channel === 'phone') {
      const variants = storedPhoneVariants(provenContact);
      if (variants.length === 0) return [];
      docs = (await this.myCashbackModel
        .find({ phoneNumber: { $in: variants } })
        .select({ phoneNumber: 1 })
        .limit(MAX_ACCOUNTS_PER_CLAIM + 1)
        .lean()
        .exec()) as unknown as ClaimCandidate[];
    } else {
      const email = normalizeClaimEmail(provenContact);
      if (!email) return [];
      // Stored case is mixed. Query the exact lower-cased value and the
      // caller's original casing — both index hits — rather than a
      // case-insensitive regex, which cannot use the index and is the very
      // query shape the legacy money path used.
      const raw = String(provenContact).trim();
      const values = [...new Set([email, raw])];
      docs = (await this.myCashbackModel
        .find({ email: { $in: values } })
        .select({ email: 1 })
        .limit(MAX_ACCOUNTS_PER_CLAIM + 1)
        .lean()
        .exec()) as unknown as ClaimCandidate[];
    }

    const candidates = docs.map((doc) => ({
      id: String((doc as unknown as { _id: unknown })._id),
      phoneNumber: doc.phoneNumber,
      email: doc.email,
    }));

    const { claimable, rejected } = decideClaimableAccounts(
      channel,
      provenContact,
      candidates,
    );
    if (rejected.length > 0) {
      // Should be unreachable: the query is exact. If it fires, the query has
      // drifted from the rule and that is a defect worth paging on.
      this.logger.error(
        `MyCashback claim query returned ${rejected.length} row(s) that failed the ` +
          `exact ${channel} re-check. Query is looser than the rule.`,
      );
    }
    if (claimable.length > MAX_ACCOUNTS_PER_CLAIM) {
      throw new HttpException(
        'This contact is linked to too many MyCashback accounts to claim automatically. Contact support.',
        HttpStatus.CONFLICT,
      );
    }
    return claimable;
  }

  /**
   * Persist the links, one account at a time.
   *
   * Per-account so a single conflict cannot block the rest: `uniq_user_mycashback_linked_id`
   * raises E11000 when another user already holds that account, which is a
   * refusal, never a transfer. Adding an id this user already holds is an
   * `$addToSet` no-op and is reported separately so a repeated claim is
   * idempotent rather than an error.
   */
  private async linkAccounts(
    userId: Types.ObjectId,
    accountIds: string[],
  ): Promise<ClaimResult> {
    const linked: string[] = [];
    const conflicted: string[] = [];
    const alreadyLinked: string[] = [];

    for (const accountId of accountIds) {
      const objectId = new Types.ObjectId(accountId);
      const holder = await this.userModel
        .findOne({ mycashback_linked_ids: objectId })
        .select({ _id: 1 })
        .lean()
        .exec();
      if (holder) {
        if (String((holder as { _id: unknown })._id) === String(userId)) {
          alreadyLinked.push(accountId);
        } else {
          conflicted.push(accountId);
        }
        continue;
      }
      try {
        await this.userModel
          .updateOne(
            { _id: userId },
            { $addToSet: { mycashback_linked_ids: objectId } },
          )
          .exec();
        linked.push(accountId);
      } catch (error) {
        // The pre-check above is advisory only — two concurrent claims on the
        // same account both pass it, and the index is what actually decides.
        if ((error as { code?: number })?.code === 11000) {
          conflicted.push(accountId);
          continue;
        }
        throw error;
      }
    }

    return { linked, conflicted, alreadyLinked };
  }

  /**
   * Send a claim code to the email stored on the MyCashback account.
   *
   * The response is deliberately identical whether or not an account exists for
   * that address. `usermycashbacks` holds 1.4M records; a truthful "no account
   * found" would turn this endpoint into an oracle for testing whether any
   * given email is a MyCashback member.
   */
  async requestEmailClaim(userId: string, email: string) {
    this.assertNewLinkingClosed();
    const id = await this.requireUser(userId);
    const normalized = normalizeClaimEmail(email);
    if (!normalized) {
      throw new BadRequestException('Enter a valid email address');
    }

    const candidates = await this.resolveCandidates('email', normalized);
    const genericResponse = {
      success: true,
      message:
        'If that email is registered with MyCashBack, a verification code has been sent to it.',
    };
    if (candidates.length === 0) {
      return genericResponse;
    }

    const otp = randomInt(100000, 1_000_000).toString();
    const otpHash = await hashOtp(otp);
    await this.otpModel
      .findOneAndUpdate(
        { userId: id, channel: 'email', target: normalized },
        {
          $set: {
            otpHash,
            expiresAt: new Date(Date.now() + OTP_TTL_MS),
            attempts: 0,
            verified: false,
          },
        },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
      )
      .exec();

    try {
      await this.emailService.sendOtp(normalized, otp, OTP_TTL_MINUTES);
    } catch (error) {
      // #5722 slice 1.3b: a send that may have been delivered keeps its code
      // for its whole lifetime, since the member most likely holds it. Only a
      // send that was certainly not delivered gives the code up.
      if (emailMayHaveBeenDelivered(error)) {
        throw emailUnconfirmedError({
          carried: 'code',
          check: 'Check your inbox',
          validFor: `${OTP_TTL_MINUTES} minutes`,
          retry: 'try again',
        });
      }
      // #5722 (#5765 review L3): only the code this request wrote. A double
      // submit's newer code, in the member's inbox, stays valid.
      await this.otpModel
        .deleteOne({
          userId: id,
          channel: 'email',
          target: normalized,
          otpHash,
        })
        .exec();
      throw error;
    }
    return genericResponse;
  }

  async verifyEmailClaim(userId: string, email: string, code: string) {
    this.assertNewLinkingClosed();
    const id = await this.requireUser(userId);
    const normalized = normalizeClaimEmail(email);
    if (!normalized) {
      throw new BadRequestException('Enter a valid email address');
    }

    const doc = await this.otpModel
      .findOne({ userId: id, channel: 'email', target: normalized })
      .exec();
    if (
      !doc ||
      doc.verified ||
      doc.otpHash === CONSUMED_OTP_HASH ||
      doc.expiresAt.getTime() < Date.now()
    ) {
      throw new BadRequestException('No active code. Request a new one.');
    }
    if (doc.attempts >= MAX_ATTEMPTS) {
      throw new HttpException(
        'Too many incorrect attempts. Request a new code.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (!(await verifyOtpHash(String(code ?? '').trim(), doc.otpHash))) {
      doc.attempts += 1;
      await doc.save();
      throw new BadRequestException('Invalid code');
    }

    // Re-resolve at verify time rather than trusting what the request saw.
    // This path is product-disabled, but keeping its original consistency
    // boundary makes any future reviewed reactivation safe.
    const candidates = await this.resolveCandidates('email', normalized);
    const result = await this.linkAccounts(id, candidates);

    doc.verified = true;
    doc.otpHash = CONSUMED_OTP_HASH;
    doc.verifiedAt = new Date();
    doc.linkedMyCashbackIds = result.linked.map((v) => new Types.ObjectId(v));
    doc.conflictedMyCashbackIds = result.conflicted.map(
      (v) => new Types.ObjectId(v),
    );
    await doc.save();

    return { success: true, ...result };
  }

  /**
   * Claim by proving possession of the phone on the MyCashback account.
   *
   * No SMS vendor is involved: Firebase already sends the login SMS, so the
   * client verifies the number there and hands us the ID token. We accept it
   * only when Firebase itself asserts the phone provider — an email-provider
   * token carrying a `phone_number` claim proves nothing about that number.
   * Mirrors the existing `claimVerifiedPhone` check in auth.service.
   */
  async claimByPhoneToken(userId: string, idToken: string) {
    this.assertNewLinkingClosed();
    const id = await this.requireUser(userId);
    if (typeof idToken !== 'string' || !idToken.trim()) {
      throw new BadRequestException('Phone verification token is required');
    }

    let decoded: {
      firebase?: { sign_in_provider?: string };
      phone_number?: string;
    };
    try {
      decoded = await verifyFirebaseIdToken(idToken.trim());
    } catch (error) {
      this.logger.warn(
        `MyCashback phone claim token rejected: ${(error as { message?: string })?.message ?? 'unknown'}`,
      );
      throw new BadRequestException(
        'Your phone verification expired. Request a new code and try again.',
      );
    }

    if (
      decoded.firebase?.sign_in_provider !== 'phone' ||
      typeof decoded.phone_number !== 'string' ||
      !/^\+[1-9]\d{7,14}$/.test(decoded.phone_number)
    ) {
      throw new BadRequestException(
        'Verify this phone number with a new code before linking it.',
      );
    }

    const proven = normalizeThaiPhone(decoded.phone_number);
    if (!proven) {
      throw new BadRequestException(
        'That phone number cannot be used to claim an account.',
      );
    }

    const candidates = await this.resolveCandidates('phone', proven);
    const result = await this.linkAccounts(id, candidates);
    return { success: true, ...result };
  }
}
