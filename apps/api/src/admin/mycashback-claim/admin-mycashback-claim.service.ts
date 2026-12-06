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
import { randomInt } from 'crypto';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import {
  TransactionPort,
  type TransactionToken,
} from 'src/data-access/transaction.port';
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
import { USER_NOT_LINKABLE_MESSAGE } from 'src/user/mycashback-link-subject';
import { UserReadPort } from 'src/user/user-read.port';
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
import {
  AdminMyCashbackClaimPort,
  SPENT_CLAIM_CODE_HASH,
} from './admin-mycashback-claim.port';

/** The link code's lifetime; the code email states the same minutes (#5722). */
const OTP_TTL_MINUTES = 10;
const OTP_TTL_MS = OTP_TTL_MINUTES * 60_000;
const MAX_ATTEMPTS = 5;

const PHONE_NO_EMAIL_MESSAGE =
  'Cannot send a phone code: this MyCashback account has no single email. Use the email channel, or the adjudication CLI for contested accounts.';

const HQ_ONLY_MESSAGE = 'MyCashback linking is limited to HQ operators.';

const LIVE_OTP_MESSAGE =
  'A verification is already in progress for this contact.';

const REQUEST_ACCEPTED_MESSAGE =
  'If a MyCashback account matches that contact, a verification code was sent to its email. SMS is not available.';

export type AdminMyCashbackClaimResult = {
  linked: string[];
  conflicted: string[];
  alreadyLinked: string[];
};

@Injectable()
export class AdminMyCashbackClaimService {
  private readonly logger = new Logger(AdminMyCashbackClaimService.name);

  /**
   * #6405 Part Q1b, PR B: the link codes, the MyCashback accounts and the
   * member links are behind AdminMyCashbackClaimPort, and a verify runs on
   * TransactionPort. The service keeps every rule.
   */
  constructor(
    private readonly claims: AdminMyCashbackClaimPort,
    private readonly emailService: EmailService,
    private readonly adminActivity: AdminActivityService,
    private readonly transactions: TransactionPort,
    private readonly users: UserReadPort,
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

    await this.claims.deleteExpiredCodes(channel, target, new Date());

    if (
      await this.claims.hasLiveCodeOfAnotherMember(
        userId,
        channel,
        target,
        new Date(),
      )
    ) {
      throw new ConflictException(LIVE_OTP_MESSAGE);
    }

    const otp = randomInt(100000, 1_000_000).toString();
    const otpHash = await hashOtp(otp);
    const stored = await this.claims.storeCode(userId, channel, target, {
      otpHash,
      deliveryEmail,
      expiresAt: new Date(Date.now() + OTP_TTL_MS),
    });
    if (stored === 'duplicate') {
      throw new ConflictException(LIVE_OTP_MESSAGE);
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
        await this.claims.giveUpCode(userId, channel, target, otpHash);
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

    const doc = await this.claims.findCode(userId, channel, target);
    if (
      !doc ||
      doc.verified ||
      doc.otpHash === SPENT_CLAIM_CODE_HASH ||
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
      await this.claims.countWrongAttempt(doc);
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

    const result = await this.transactions.run(async (tx) => {
      const linkedNow = await this.linkAccounts(userId, toLink, actor, tx);
      await this.claims.spendCode(
        doc,
        {
          verifiedAt: new Date(),
          linked: linkedNow.linked,
          conflicted: linkedNow.conflicted,
        },
        tx,
      );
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
            linked: linkedNow.linked,
            conflicted: linkedNow.conflicted,
            already_linked: linkedNow.alreadyLinked,
          },
        },
        mongoSessionOf(tx),
      );
      return linkedNow;
    });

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
  ): Promise<string> {
    const userId = requireObjectId(rawId, 'user id').toHexString();
    const user = await this.users.findMyCashbackClaimSubjectById(userId);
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
    let mapped: ClaimCandidate[] = [];
    if (channel === 'phone') {
      const variants = storedPhoneVariants(provenContact);
      if (variants.length === 0) return [];
      mapped = await this.claims.findAccountsByPhone(
        variants,
        MAX_ACCOUNTS_PER_CLAIM + 1,
      );
    } else {
      const values = [...new Set([provenContact, rawTarget.trim()])];
      mapped = await this.claims.findAccountsByEmail(
        values,
        MAX_ACCOUNTS_PER_CLAIM + 1,
      );
    }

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
    userId: string,
    candidates: ClaimCandidate[],
    actor: AdminActor,
    tx: TransactionToken,
  ): Promise<AdminMyCashbackClaimResult> {
    const linked: string[] = [];
    const conflicted: string[] = [];
    const alreadyLinked: string[] = [];
    const now = new Date();

    for (const candidate of candidates) {
      const holder = await this.claims.findLinkHolder(candidate.id, tx);
      if (holder) {
        if (holder === userId) {
          alreadyLinked.push(candidate.id);
        } else {
          conflicted.push(candidate.id);
        }
        continue;
      }
      const linkable = await this.claims.linkToMember(
        userId,
        candidate.id,
        { linkedAt: now, linkedBy: `admin:${actor.id}` },
        tx,
      );
      if (!linkable) {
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

  private maskUserId(userId: string): string {
    const raw = String(userId);
    if (raw.length < 4) return '****';
    return `…${raw.slice(-4)}`;
  }
}
