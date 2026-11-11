import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { randomInt } from 'crypto';
import mongoose, { ClientSession, Connection, Model, Types } from 'mongoose';
import { EmailService } from 'src/email/email.service';
import {
  emailMayHaveBeenDelivered,
  emailUnconfirmedError,
} from 'src/email/email-delivery-error';
import { hashOtp, verifyOtpHash } from 'src/common/otp-hash';
import { requireObjectId } from 'src/common/mongo-query';
import {
  ClaimCandidate,
  decideClaimableAccounts,
  MAX_ACCOUNTS_PER_CLAIM,
  normalizeClaimEmail,
  normalizeThaiPhone,
  storedPhoneVariants,
  uniqueClaimDeliveryEmail,
} from 'src/user/mycashback-claim';
import {
  MyCashbackClaimOtp,
  MyCashbackClaimOtpDocument,
} from 'src/user/schemas/mycashback-claim-otp.schema';
import { USER_NOT_LINKABLE_MESSAGE } from 'src/user/mycashback-link-subject';
import { User } from 'src/user/schemas/user.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminActor } from '../activity/admin-activity.actor';
import {
  HQ_ACCESS,
  assertInScope,
  isHqCountrySet,
  marketCodesOf,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import type {
  AdminMyCashbackClaimChannel,
  AdminMyCashbackClaimRequestDto,
  AdminMyCashbackClaimVerifyDto,
} from '../dto/admin-mycashback-claim.dto';

/** The link code's lifetime; the code email states the same minutes (#5722). */
const OTP_TTL_MINUTES = 10;
const OTP_TTL_MS = OTP_TTL_MINUTES * 60_000;
const MAX_ATTEMPTS = 5;
const CONSUMED_OTP_HASH = 'consumed';

const PHONE_NO_EMAIL_MESSAGE =
  'Cannot send a phone code: this MyCashback account has no single email. Use the email channel, or the adjudication CLI for contested accounts.';

const HQ_ONLY_MESSAGE = 'MyCashback linking is limited to HQ operators.';

const LIVE_OTP_MESSAGE =
  'A verification is already in progress for this contact.';

const REQUEST_ACCEPTED_MESSAGE =
  'If a MyCashback account matches that contact, a verification code was sent to its email. SMS is not available.';

function isDuplicateKey(error: unknown): boolean {
  return (error as { code?: number })?.code === 11000;
}

export type AdminMyCashbackClaimResult = {
  linked: string[];
  conflicted: string[];
  alreadyLinked: string[];
};

@Injectable()
export class AdminMyCashbackClaimService {
  private readonly logger = new Logger(AdminMyCashbackClaimService.name);

  constructor(
    @InjectModel(MyCashbackClaimOtp.name)
    private readonly otpModel: Model<MyCashbackClaimOtpDocument>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(UserMyCashback.name)
    private readonly myCashbackModel: Model<UserMyCashback>,
    private readonly emailService: EmailService,
    private readonly adminActivity: AdminActivityService,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  async requestClaim(
    actor: AdminActor,
    dto: AdminMyCashbackClaimRequestDto,
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<{ success: true; message: string }> {
    this.assertHq(access);
    const userId = await this.requireInScopeUser(dto.userId, access);
    const channel = dto.channel === 'phone' ? 'phone' : 'email';
    const rawTarget = dto.target.trim();
    const target = this.normalizeTarget(channel, rawTarget);
    const candidates = await this.resolveCandidates(channel, target, rawTarget);
    if (candidates.length === 0) {
      return { success: true, message: REQUEST_ACCEPTED_MESSAGE };
    }
    if (candidates.length > MAX_ACCOUNTS_PER_CLAIM) {
      throw new ConflictException(
        'This contact is linked to too many MyCashback accounts to claim automatically.',
      );
    }

    const deliveryEmail =
      channel === 'email' ? target : uniqueClaimDeliveryEmail(candidates);
    if (!deliveryEmail) {
      throw new BadRequestException(PHONE_NO_EMAIL_MESSAGE);
    }

    await this.otpModel
      .deleteMany({
        channel,
        target,
        verified: mongoose.trusted({ $ne: true }),
        expiresAt: mongoose.trusted({ $lte: new Date() }),
      })
      .exec();

    const live = await this.otpModel
      .findOne({
        channel,
        target,
        userId: mongoose.trusted({ $ne: userId }),
        verified: mongoose.trusted({ $ne: true }),
        otpHash: mongoose.trusted({ $ne: CONSUMED_OTP_HASH }),
        expiresAt: mongoose.trusted({ $gt: new Date() }),
      })
      .select({ _id: 1 })
      .lean()
      .exec();
    if (live) {
      throw new ConflictException(LIVE_OTP_MESSAGE);
    }

    const otp = randomInt(100000, 1_000_000).toString();
    const otpHash = await hashOtp(otp);
    try {
      await this.otpModel
        .findOneAndUpdate(
          { userId, channel, target },
          {
            $set: {
              otpHash,
              deliveryEmail,
              expiresAt: new Date(Date.now() + OTP_TTL_MS),
              attempts: 0,
              verified: false,
            },
          },
          { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
        )
        .exec();
    } catch (error) {
      if (isDuplicateKey(error)) {
        throw new ConflictException(LIVE_OTP_MESSAGE);
      }
      throw error;
    }

    // #5722 slice 1.3b: a send that may have been delivered keeps its code
    // for its whole lifetime, since the member most likely holds it, and is
    // recorded like any other live code. Only a send that was certainly not
    // delivered gives the code up.
    let deliveryUnconfirmed = false;
    try {
      await this.emailService.sendMyCashbackLinkOtp({
        to: deliveryEmail,
        otp,
        userHint: this.maskUserId(userId),
        validForMinutes: OTP_TTL_MINUTES,
      });
    } catch (error) {
      if (!emailMayHaveBeenDelivered(error)) {
        // #5722 (#5765 review L3): only the code this request wrote. A double
        // submit's newer code, in the member's inbox, stays valid.
        await this.otpModel
          .deleteOne({ userId, channel, target, otpHash })
          .exec();
        throw error;
      }
      deliveryUnconfirmed = true;
    }

    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'admin_user.mycashback_claim_requested',
      entity_type: 'user',
      entity_id: String(userId),
      summary: `Requested MyCashback ${channel} claim OTP for user ${String(userId)}`,
      metadata: {
        channel,
        delivery_hint: this.maskEmail(deliveryEmail),
        ...(deliveryUnconfirmed ? { delivery: 'unconfirmed' } : {}),
      },
    });

    if (deliveryUnconfirmed) {
      throw emailUnconfirmedError({
        carried: 'code',
        sentTo: this.maskEmail(deliveryEmail),
        check: 'Ask the member to check that inbox',
        validFor: `${OTP_TTL_MINUTES} minutes`,
        retry: 'send the code again',
      });
    }

    return {
      success: true,
      message:
        channel === 'phone'
          ? `Verification code sent to the email on that MyCashback account (${this.maskEmail(deliveryEmail)}). SMS is not available.`
          : `Verification code sent to ${this.maskEmail(deliveryEmail)}.`,
    };
  }

  async verifyClaim(
    actor: AdminActor,
    dto: AdminMyCashbackClaimVerifyDto,
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<{ success: true } & AdminMyCashbackClaimResult> {
    this.assertHq(access);
    const userId = await this.requireInScopeUser(dto.userId, access);
    const channel = dto.channel === 'phone' ? 'phone' : 'email';
    const target = this.normalizeTarget(channel, dto.target);
    const code = String(dto.code ?? '').trim();

    const doc = await this.otpModel.findOne({ userId, channel, target }).exec();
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
    if (!(await verifyOtpHash(code, doc.otpHash))) {
      doc.attempts += 1;
      await doc.save();
      throw new BadRequestException('Invalid code');
    }

    const candidates = await this.resolveCandidates(
      channel,
      target,
      dto.target.trim(),
    );
    const deliveryEmail =
      channel === 'email' ? target : uniqueClaimDeliveryEmail(candidates);
    if (!deliveryEmail || deliveryEmail !== doc.deliveryEmail) {
      throw new BadRequestException('No active code. Request a new one.');
    }
    const toLink =
      channel === 'email'
        ? candidates
        : candidates.filter(
            (row) => normalizeClaimEmail(row.email) === deliveryEmail,
          );
    if (toLink.length > MAX_ACCOUNTS_PER_CLAIM) {
      throw new ConflictException(
        'This contact is linked to too many MyCashback accounts to claim automatically.',
      );
    }

    const session = await this.connection.startSession();
    let result: AdminMyCashbackClaimResult = {
      linked: [],
      conflicted: [],
      alreadyLinked: [],
    };
    try {
      await session.withTransaction(async () => {
        result = await this.linkAccounts(userId, toLink, actor, session);
        doc.verified = true;
        doc.otpHash = CONSUMED_OTP_HASH;
        doc.verifiedAt = new Date();
        doc.linkedMyCashbackIds = result.linked.map(
          (id) => new Types.ObjectId(id),
        );
        doc.conflictedMyCashbackIds = result.conflicted.map(
          (id) => new Types.ObjectId(id),
        );
        await doc.save({ session });
        await this.adminActivity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'admin_user.mycashback_linked',
            entity_type: 'user',
            entity_id: String(userId),
            summary: `Linked MyCashback account(s) for user ${String(userId)}`,
            metadata: {
              channel,
              linked: result.linked,
              conflicted: result.conflicted,
              already_linked: result.alreadyLinked,
            },
          },
          session,
        );
      });
    } finally {
      await session.endSession();
    }

    return { success: true, ...result };
  }

  private assertHq(access: AdminGeoAccess): void {
    if (!isHqCountrySet(access.countrySet)) {
      throw new ForbiddenException(HQ_ONLY_MESSAGE);
    }
  }

  private async requireInScopeUser(
    rawId: string,
    access: AdminGeoAccess,
  ): Promise<Types.ObjectId> {
    const userId = requireObjectId(rawId, 'user id');
    const user = await this.userModel
      .findById(userId)
      .select({
        market: 1,
        country: 1,
        disabled: 1,
        anonymized_at: 1,
        deletion_requested_at: 1,
      })
      .exec();
    if (!user) {
      throw new NotFoundException('User not found');
    }
    if (user.disabled || user.anonymized_at || user.deletion_requested_at) {
      throw new BadRequestException(USER_NOT_LINKABLE_MESSAGE);
    }
    assertInScope(marketCodesOf(user), access.countrySet);
    return userId;
  }

  private normalizeTarget(
    channel: AdminMyCashbackClaimChannel,
    raw: string,
  ): string {
    if (channel === 'email') {
      const email = normalizeClaimEmail(raw);
      if (!email) {
        throw new BadRequestException('Enter a valid email address');
      }
      return email;
    }
    const phone = normalizeThaiPhone(raw);
    if (!phone) {
      throw new BadRequestException('Enter a valid phone number');
    }
    return phone;
  }

  private async resolveCandidates(
    channel: AdminMyCashbackClaimChannel,
    provenContact: string,
    rawTarget: string,
  ): Promise<ClaimCandidate[]> {
    let docs: Array<ClaimCandidate & { _id: unknown }> = [];
    if (channel === 'phone') {
      const variants = storedPhoneVariants(provenContact);
      if (variants.length === 0) return [];
      docs = (await this.myCashbackModel
        .find({ phoneNumber: mongoose.trusted({ $in: variants }) })
        .select({ phoneNumber: 1, email: 1, banned: 1 })
        .limit(MAX_ACCOUNTS_PER_CLAIM + 1)
        .lean()
        .exec()) as unknown as Array<ClaimCandidate & { _id: unknown }>;
    } else {
      const values = [...new Set([provenContact, rawTarget.trim()])];
      docs = (await this.myCashbackModel
        .find({ email: mongoose.trusted({ $in: values }) })
        .collation({ locale: 'en', strength: 2 })
        .select({ phoneNumber: 1, email: 1, banned: 1 })
        .limit(MAX_ACCOUNTS_PER_CLAIM + 1)
        .lean()
        .exec()) as unknown as Array<ClaimCandidate & { _id: unknown }>;
    }

    const mapped: ClaimCandidate[] = docs.map((doc) => ({
      id: String(doc._id),
      phoneNumber: doc.phoneNumber,
      email: doc.email,
      banned: doc.banned,
    }));
    const { claimable, rejected } = decideClaimableAccounts(
      channel,
      provenContact,
      mapped,
    );
    if (rejected.length > 0) {
      this.logger.error(
        `Admin MyCashback claim query returned ${rejected.length} row(s) that failed the exact ${channel} re-check.`,
      );
    }
    if (claimable.length > MAX_ACCOUNTS_PER_CLAIM) {
      throw new ConflictException(
        'This contact is linked to too many MyCashback accounts to claim automatically.',
      );
    }
    const allowed = mapped.filter((row) => claimable.includes(row.id));
    return allowed.filter((row) => row.banned !== true);
  }

  private async linkAccounts(
    userId: Types.ObjectId,
    candidates: ClaimCandidate[],
    actor: AdminActor,
    session: ClientSession,
  ): Promise<AdminMyCashbackClaimResult> {
    const linked: string[] = [];
    const conflicted: string[] = [];
    const alreadyLinked: string[] = [];
    const now = new Date();

    for (const candidate of candidates) {
      const objectId = new Types.ObjectId(candidate.id);
      const holder = await this.userModel
        .findOne({ mycashback_linked_ids: objectId })
        .select({ _id: 1 })
        .session(session)
        .lean()
        .exec();
      if (holder) {
        if (String((holder as { _id: unknown })._id) === String(userId)) {
          alreadyLinked.push(candidate.id);
        } else {
          conflicted.push(candidate.id);
        }
        continue;
      }
      const updated = await this.userModel
        .updateOne(
          {
            _id: userId,
            disabled: mongoose.trusted({ $ne: true }),
            anonymized_at: null,
            deletion_requested_at: null,
          },
          {
            $addToSet: { mycashback_linked_ids: objectId },
            $set: {
              mycashback_linked_at: now,
              mycashback_linked_by: `admin:${actor.id}`,
            },
            $unset: { mycashback_link_released_at: 1 },
          },
          { session },
        )
        .exec();
      if (updated.matchedCount !== 1) {
        throw new BadRequestException(USER_NOT_LINKABLE_MESSAGE);
      }
      linked.push(candidate.id);
    }

    return { linked, conflicted, alreadyLinked };
  }

  private maskEmail(email: string): string {
    const [local, domain] = email.split('@');
    if (!local || !domain) return '***';
    return `${local.slice(0, 1)}***@${domain}`;
  }

  private maskUserId(userId: Types.ObjectId): string {
    const raw = String(userId);
    if (raw.length < 4) return '****';
    return `…${raw.slice(-4)}`;
  }
}
