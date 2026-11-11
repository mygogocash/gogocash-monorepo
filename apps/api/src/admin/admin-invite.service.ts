import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import mongoose, { Connection, Model } from 'mongoose';
import { createHash, randomBytes } from 'crypto';
import * as bcrypt from 'bcrypt';
import {
  AdminRole,
  UserAdmin,
  roleHasAccess,
} from './user-admin/schemas/user-admin.schema';
import { AdminToken } from './schemas/admin-token.schema';
import { AdminInviteState } from './schemas/admin-invite-state.schema';
import { EmailService } from 'src/email/email.service';
import {
  emailMayHaveBeenDelivered,
  emailUnconfirmedError,
} from 'src/email/email-delivery-error';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { adminEmailEquals, normalizeAdminEmail } from './normalize-admin-email';
import { AdminActivityService } from './activity/admin-activity.service';
import { AdminActor } from './activity/admin-activity.actor';
import { AdminLoginLockout } from './user-admin/admin-login-lockout';
import { assertCanGrantAdminRole } from './admin-role-grant';
import {
  HQ_ACCESS,
  HQ_SCOPE,
  assertActorCanInvite,
  isHqCountrySet,
  parseAdminGeoScope,
  requireInviteAdminGeoScope,
  type AdminGeoAccess,
  type AdminGeoScope,
} from './scope/admin-geo-scope';
import { AdminScopeService } from './scope/admin-scope.service';

const BCRYPT_ROUNDS = 10;
const INVITE_TTL_DAYS = 7;
const INVITE_TTL_MS = INVITE_TTL_DAYS * 24 * 60 * 60 * 1000;
const INVITE_LEASE_MS = 2 * 60 * 1000; // 2 minutes
const RESET_TTL_MS = 60 * 60 * 1000; // 1 hour
const DEFAULT_ADMIN_APP_URL = 'https://admin.gogocash.co';
const INVITE_IN_PROGRESS_MESSAGE =
  'An invitation is already being sent for this email. Please wait a moment and try again.';

/**
 * Another send to this email is still running. Coded (FEATURE_ERROR_CODES) so
 * the admin error kit reads "still running" with these words, not someone
 * else's change (#5710 round 2).
 */
function inviteInProgress(): ConflictException {
  return new ConflictException({
    code: 'IN_FLIGHT',
    message: INVITE_IN_PROGRESS_MESSAGE,
  });
}

const isDuplicateKeyError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  (error as { code?: unknown }).code === 11000;

/**
 * Admin invite + password-reset flows. Both issue a one-time, hashed, expiring
 * token (AdminToken) and email a link to the admin app; the link's page POSTs
 * the raw token back to accept-invite / reset-password.
 */
@Injectable()
export class AdminInviteService {
  private readonly logger = new Logger(AdminInviteService.name);

  constructor(
    @InjectModel(UserAdmin.name)
    private readonly userAdminModel: Model<UserAdmin>,
    @InjectModel(AdminToken.name)
    private readonly tokenModel: Model<AdminToken>,
    @InjectModel(AdminInviteState.name)
    private readonly inviteStateModel: Model<AdminInviteState>,
    private readonly emailService: EmailService,
    private readonly config: ConfigService,
    private readonly adminActivity: AdminActivityService,
    @InjectConnection() private readonly connection: Connection,
    private readonly branded: BrandedEmailRenderer,
    // Provided by AdminModule; optional only so unit tests can build the
    // service positionally.
    private readonly loginLockout?: AdminLoginLockout,
    // #5650: lists the regions a region scope is checked against. Provided by
    // AdminModule. Without it no region id is known, so a region invite is
    // refused (400); head office and country invites name no region.
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private appUrl(): string {
    return (
      this.config.get<string>('env.ADMIN_APP_URL') || DEFAULT_ADMIN_APP_URL
    ).replace(/\/$/, '');
  }

  private hash(raw: string): string {
    return createHash('sha256').update(raw).digest('hex');
  }

  private freshToken(): string {
    return randomBytes(32).toString('hex');
  }

  private async acquireInviteLease(email: string): Promise<{
    leaseOwner: string;
    previousActiveTokenHash: string | null;
  }> {
    const leaseOwner = randomBytes(16).toString('hex');
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + INVITE_LEASE_MS);

    try {
      const state = await this.inviteStateModel
        .findOneAndUpdate(
          {
            email,
            $or: [
              { leaseOwner: null },
              { leaseExpiresAt: null },
              { leaseExpiresAt: mongoose.trusted({ $lte: now }) },
            ],
          },
          {
            $set: { leaseOwner, leaseExpiresAt },
            $setOnInsert: { email, activeTokenHash: null },
          },
          { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
        )
        .exec();

      if (!state) {
        throw inviteInProgress();
      }

      return {
        leaseOwner,
        previousActiveTokenHash: state.activeTokenHash?.trim() || null,
      };
    } catch (error) {
      // With the unique email index, a locked existing row cannot match the
      // update filter, so the attempted upsert loses with E11000.
      if (error instanceof ConflictException || isDuplicateKeyError(error)) {
        throw inviteInProgress();
      }
      throw error;
    }
  }

  private async releaseInviteLease(
    email: string,
    leaseOwner: string,
  ): Promise<void> {
    try {
      await this.inviteStateModel
        .updateOne(
          { email, leaseOwner },
          { $set: { leaseOwner: null, leaseExpiresAt: null } },
        )
        .exec();
    } catch {
      // The bounded expiry prevents a failed compensation write from creating
      // a permanent lock. Never include the mailbox or lease value in logs.
      this.logger.error('Failed to release an admin invite delivery lease.');
    }
  }

  private link(path: string, raw: string, email: string): string {
    return `${this.appUrl()}${path}?token=${raw}&email=${encodeURIComponent(email)}`;
  }

  /** Issue an invite for `email` with `role` and email an accept-invite link. */
  async invite(
    email: string,
    role: string,
    actor: AdminActor,
    scope?: unknown,
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<{
    message: string;
    deliveryStatus: 'accepted';
  }> {
    const normalizedEmail = normalizeAdminEmail(email);
    if (!normalizedEmail) {
      throw new BadRequestException('Email is required');
    }

    // The route admits approvers (geo RBAC lets region leads add staff), so
    // cap the invited role at the inviter's own; otherwise an approver could
    // mint a superadmin. roleHasAccess normalises both role vocabularies and
    // fails closed on a missing claim.
    if (!roleHasAccess(actor.role, role as AdminRole)) {
      throw new ForbiddenException(
        'You cannot invite an admin with a higher role than your own.',
      );
    }
    // #3113: only a Super Admin gives the Super Admin or Accountant role, and a
    // blank, unranked or Accountant inviter gives none. The Accountant ranks as
    // viewer, so the rank check above alone would let any inviter grant it.
    // Both checks run before any lookup or write, so a refused grant cannot
    // probe which emails already hold an admin account.
    assertCanGrantAdminRole(actor.role, role);

    const existing = await this.userAdminModel
      .findOne({ email: normalizedEmail })
      .collation({ locale: 'en', strength: 2 })
      .exec();
    if (existing) {
      throw new BadRequestException('An admin with this email already exists');
    }

    if (scope === undefined && !isHqCountrySet(access.countrySet)) {
      throw new BadRequestException('Invite scope is required');
    }
    // #5650: each region id is lower-cased and must name a region that exists.
    const assignedScope: AdminGeoScope =
      scope === undefined
        ? HQ_SCOPE
        : requireInviteAdminGeoScope(
            scope,
            await this.adminScope?.listRegions(),
          );
    assertActorCanInvite(access, assignedScope);

    const { leaseOwner, previousActiveTokenHash } =
      await this.acquireInviteLease(normalizedEmail);
    const raw = this.freshToken();
    const candidateTokenHash = this.hash(raw);
    let candidateId: unknown = null;
    // #5722 slice 1.3b: set when the send failed in a way that may still have
    // delivered the email. The new admin most likely holds this link, so it
    // is promoted as when the send is confirmed, instead of being deleted.
    let deliveryUnconfirmed = false;

    try {
      // The previous authoritative hash remains unchanged until the provider
      // acknowledges this replacement (or may have delivered it, #5722 slice
      // 1.3b) and the promotion below succeeds.
      const candidate = await this.tokenModel.create({
        email: normalizedEmail,
        purpose: 'invite',
        role,
        scope: assignedScope,
        tokenHash: candidateTokenHash,
        expiresAt: new Date(Date.now() + INVITE_TTL_MS),
        usedAt: null,
      });
      candidateId = candidate._id;

      const url = this.link('/accept-invite', raw, normalizedEmail);
      const inviteHtml = await this.branded.renderAdminInvite(role, url);
      try {
        await this.emailService.sendEmail({
          to: normalizedEmail,
          subject: "You're invited to GoGoCash Admin",
          html: inviteHtml,
          text: `You've been invited to GoGoCash Admin as ${role}. Set your password: ${url} (expires in 7 days)`,
          tags: { event: 'admin.invite', category: 'admin_account' },
        });
      } catch (error) {
        if (!emailMayHaveBeenDelivered(error)) throw error;
        deliveryUnconfirmed = true;
      }

      // Matching the opaque lease owner prevents a timed-out sender from
      // overwriting a newer request that acquired the expired lease.
      const promoted = await this.inviteStateModel
        .findOneAndUpdate(
          { email: normalizedEmail, leaseOwner },
          {
            $set: {
              activeTokenHash: candidateTokenHash,
              leaseOwner: null,
              leaseExpiresAt: null,
            },
          },
          { returnDocument: 'after' },
        )
        .exec();
      if (!promoted) {
        throw new ConflictException(
          'This invitation attempt was superseded. Please try again.',
        );
      }
    } catch (error) {
      if (candidateId) {
        try {
          await this.tokenModel.deleteOne({ _id: candidateId }).exec();
        } catch {
          this.logger.error(
            'Failed to remove an unacknowledged admin invite token.',
          );
        }
      }
      await this.releaseInviteLease(normalizedEmail, leaseOwner);
      throw error;
    }

    // The pointer above is the security boundary. Cleanup targets only the
    // previously authoritative hash, so it can never delete a newer request's
    // candidate after this lease has been released.
    if (previousActiveTokenHash) {
      try {
        await this.tokenModel
          .deleteMany({
            purpose: 'invite',
            email: normalizedEmail,
            tokenHash: previousActiveTokenHash,
          })
          .collation({ locale: 'en', strength: 2 })
          .exec();
      } catch {
        this.logger.error('Failed to retire a previous admin invite token.');
      }
    }

    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'admin_user.invited',
      entity_type: 'admin_user',
      entity_id: normalizedEmail,
      summary: `Invited admin user ${normalizedEmail}`,
      metadata: {
        email: normalizedEmail,
        role,
        scope: assignedScope,
        ...(deliveryUnconfirmed ? { delivery: 'unconfirmed' } : {}),
      },
    });

    if (deliveryUnconfirmed) {
      throw emailUnconfirmedError({
        carried: 'invitation link',
        check: 'Ask them to check their inbox',
        validFor: `${INVITE_TTL_DAYS} days`,
        retry: 'send the invitation again',
      });
    }

    return {
      message: 'Invitation accepted for delivery',
      deliveryStatus: 'accepted',
    };
  }

  /** Consume an invite token and create the admin account. */
  async acceptInvite(input: {
    token: string;
    email: string;
    username?: string;
    password: string;
  }): Promise<{ message: string }> {
    const normalizedEmail = normalizeAdminEmail(input.email);
    const token = input.token.trim();
    if (!token || !normalizedEmail) {
      throw new BadRequestException('Invalid or expired invitation');
    }

    const tokenHash = this.hash(token);
    const rec = await this.tokenModel
      .findOne({
        tokenHash,
        purpose: 'invite',
        usedAt: null,
        expiresAt: mongoose.trusted({ $gt: new Date() }),
      })
      .exec();

    if (!rec || !adminEmailEquals(rec.email, normalizedEmail)) {
      throw new BadRequestException('Invalid or expired invitation');
    }

    const inviteState = await this.inviteStateModel
      .findOne({ email: normalizedEmail })
      .exec();
    if (inviteState && inviteState.activeTokenHash !== tokenHash) {
      throw new BadRequestException('Invalid or expired invitation');
    }

    const existing = await this.userAdminModel
      .findOne({ email: normalizedEmail })
      .collation({ locale: 'en', strength: 2 })
      .exec();
    if (existing) {
      throw new BadRequestException('An admin with this email already exists');
    }

    const username = input.username?.trim() || normalizedEmail.split('@')[0];
    const password = await bcrypt.hash(input.password, BCRYPT_ROUNDS);
    const created = await this.userAdminModel.create({
      username,
      email: normalizedEmail,
      password,
      role: rec.role,
      scope: parseAdminGeoScope(rec.scope),
    });
    await this.tokenModel
      .updateOne({ _id: rec._id }, { usedAt: new Date() })
      .exec();

    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: String(created._id),
      actor_label: normalizedEmail,
      action: 'admin_user.accepted_invite',
      entity_type: 'admin_user',
      entity_id: String(created._id),
      summary: `Activated admin user ${normalizedEmail}`,
      metadata: {
        email: normalizedEmail,
        role: rec.role,
        scope: parseAdminGeoScope(rec.scope),
      },
    });

    return { message: 'Account created. You can now sign in.' };
  }

  /** Email a reset link to an existing admin. Always returns generic success. */
  async forgotPassword(email: string): Promise<{ message: string }> {
    const normalizedEmail = normalizeAdminEmail(email);
    const admin = await this.userAdminModel
      .findOne({ email: normalizedEmail })
      .collation({ locale: 'en', strength: 2 })
      .exec();
    if (admin) {
      const raw = this.freshToken();
      await this.tokenModel
        .deleteMany({
          purpose: 'reset',
          $or: [{ adminId: admin._id }, { email: normalizedEmail }],
        })
        .exec();

      await this.tokenModel.create({
        email: normalizedEmail,
        purpose: 'reset',
        adminId: admin._id,
        sessionVersion: admin.session_version ?? 0,
        role: null,
        tokenHash: this.hash(raw),
        expiresAt: new Date(Date.now() + RESET_TTL_MS),
        usedAt: null,
      });

      const url = this.link('/reset-password', raw, normalizedEmail);
      try {
        const resetHtml = await this.branded.renderAdminReset(url);
        await this.emailService.sendEmail({
          to: normalizedEmail,
          subject: 'Reset your GoGoCash Admin password',
          html: resetHtml,
          text: `Reset your GoGoCash Admin password: ${url} (expires in 1 hour). If you didn't request this, ignore this email.`,
          tags: { event: 'admin.password_reset', category: 'admin_account' },
        });
      } catch {
        // This endpoint is public and must return the same response for known
        // and unknown mailboxes. Invite delivery still fails loudly; password
        // reset delivery is logged without recipient/provider details.
        this.logger.error('Admin password reset email delivery failed.');
      }
    }

    // Same response whether or not the email exists (no account enumeration).
    return {
      message: 'If that email is registered, a reset link has been sent.',
    };
  }

  /** Consume a reset token and set a new password. */
  async resetPassword(input: {
    token: string;
    email: string;
    password: string;
  }): Promise<{ message: string }> {
    const normalizedEmail = normalizeAdminEmail(input.email);
    const token = input.token.trim();
    if (!token || !normalizedEmail) {
      throw new BadRequestException('Invalid or expired reset link');
    }

    const password = await bcrypt.hash(input.password, BCRYPT_ROUNDS);
    const session = await this.connection.startSession();
    let adminId: string | null = null;

    try {
      await session.withTransaction(async () => {
        adminId = null;
        const rec = await this.tokenModel
          .findOneAndUpdate(
            {
              tokenHash: this.hash(token),
              purpose: 'reset',
              email: normalizedEmail,
              usedAt: null,
              expiresAt: mongoose.trusted({ $gt: new Date() }),
            },
            { $set: { usedAt: new Date() } },
            { returnDocument: 'after', session },
          )
          .exec();

        const tokenSessionVersion = rec?.sessionVersion;
        if (
          !rec?.adminId ||
          !adminEmailEquals(rec.email, normalizedEmail) ||
          typeof tokenSessionVersion !== 'number' ||
          !Number.isSafeInteger(tokenSessionVersion) ||
          tokenSessionVersion < 0
        ) {
          throw new BadRequestException('Invalid or expired reset link');
        }

        const versionFilter =
          tokenSessionVersion === 0
            ? {
                $or: [
                  { session_version: 0 },
                  { session_version: mongoose.trusted({ $exists: false }) },
                ],
              }
            : { session_version: tokenSessionVersion };
        const result = await this.userAdminModel
          .updateOne(
            { _id: rec.adminId, ...versionFilter },
            {
              $set: { password },
              $inc: { session_version: 1 },
            },
            { session },
          )
          .exec();

        if (result.matchedCount !== 1) {
          // Binding both identity and credential generation rejects a token
          // after account recreation or another successful password reset.
          throw new BadRequestException('Invalid or expired reset link');
        }
        adminId = String(rec.adminId);
        await this.adminActivity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: adminId,
            actor_label: normalizedEmail,
            action: 'admin_user.password_reset',
            entity_type: 'admin_user',
            entity_id: adminId,
            summary: `Reset password for admin user ${normalizedEmail}`,
            metadata: { email: normalizedEmail },
          },
          session,
        );
      });
    } finally {
      await session.endSession();
    }

    if (!adminId) {
      throw new BadRequestException('Invalid or expired reset link');
    }

    // FE-1: the reset proves mailbox ownership, so lift the sign-in backoff.
    // The password has already changed; if this fails the lock still expires
    // on its own (15 minutes at most), so log rather than fail the reset.
    try {
      await this.loginLockout?.clearAccount(normalizedEmail);
    } catch (error) {
      this.logger.warn(
        `Failed to clear the admin sign-in backoff after a password reset: ${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
    }

    return { message: 'Password updated. You can now sign in.' };
  }
}
