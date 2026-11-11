import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomInt } from 'crypto';
import mongoose, { Model, Types } from 'mongoose';
import { EmailService } from 'src/email/email.service';
import {
  UNDELIVERABLE_MARK_UNSET,
  emailAddressFingerprint,
} from 'src/email/email-undeliverable';
import {
  emailMayHaveBeenDelivered,
  emailUnconfirmedError,
} from 'src/email/email-delivery-error';
import { NotificationService } from 'src/notification/notification.service';
import { User } from 'src/user/schemas/user.schema';
import { UserIdentity } from 'src/user/schemas/user-identity.schema';
import { UserService } from 'src/user/user.service';
import {
  hasAnySignInMethod,
  isCountedMobile,
  type SignInFields,
} from 'src/user/sign-in-methods';
import { isDuplicateKeyError } from 'src/user/unique-contact-fields';
// #4422: for an erased member no code is sent or checked and no save runs, so
// no name, gender, birth date, email or phone is written back onto the row.
// The purge blanks every personal-data field these routes write, so the grace
// window is not refused. Each route checks after its market scope check.
import { assertMemberNotErased } from 'src/user/erased-member-refusal';
import { requireObjectId } from 'src/common/mongo-query';
import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import { assertNotOwnMemberContact } from 'src/admin/two-person-approval';
import { hashOtp, verifyOtpHash } from 'src/common/otp-hash';
import {
  oldPasswordLoginsOf,
  type OldPasswordLogins,
} from 'src/auth/retired-password-login';
import {
  UserContactOtp,
  UserContactOtpDocument,
} from './schemas/user-contact-otp.schema';
import type {
  SendUserContactOtpDto,
  UpdateWithdrawUserDto,
  VerifyUserContactOtpDto,
} from './dto/user-contact-otp.dto';
import {
  HQ_ACCESS,
  assertInScope,
  marketCodesOf,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

/** The contact code's lifetime; the code email states the same minutes (#5722). */
const OTP_TTL_MINUTES = 10;
const OTP_TTL_MS = OTP_TTL_MINUTES * 60_000;
/** How long a successful verify may be used as proof for a profile save. */
const VERIFIED_PROOF_TTL_MS = 30 * 60_000;
const MAX_ATTEMPTS = 5;
// Exported for the ReDoS regression test. Linear-time: labels exclude '.', so the
// dot separators are unambiguous and no two adjacent quantifiers can match the same
// character (fixes CodeQL js/polynomial-redos on the old `[^\s@]+\.[^\s@]+`).
export const EMAIL_RE = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;
/** Cleared after verify so the OTP code cannot be replayed; proof is `verified`. */
const CONSUMED_OTP_HASH = 'verified';

function normalizeTarget(channel: 'email' | 'mobile', raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new BadRequestException('target is required');
  }
  if (channel === 'email') {
    const email = trimmed.toLowerCase();
    if (!EMAIL_RE.test(email)) {
      throw new BadRequestException('Invalid email address');
    }
    return email;
  }
  if (trimmed.replace(/\D/g, '').length < 8) {
    throw new BadRequestException(
      'Enter a valid phone number (at least 8 digits)',
    );
  }
  return trimmed;
}

/**
 * The member as this save leaves it: the stored sign-in fields, the save's
 * `$set` applied, and the cleared fields removed. Each field is read by name
 * because spreading a Mongoose document copies none of its schema paths.
 */
function signInFieldsAfterSave(
  user: SignInFields,
  patch: Record<string, unknown>,
  unset: Partial<Record<'email' | 'mobile' | 'id_password', ''>>,
): SignInFields {
  const after: Record<string, unknown> = {
    id_firebase: user.id_firebase,
    id_google: user.id_google,
    id_facebook: user.id_facebook,
    id_password: user.id_password,
    verified_phone_e164: user.verified_phone_e164,
    id_line: user.id_line,
    id_telegram: user.id_telegram,
    mobile: user.mobile,
    ...patch,
  };
  for (const field of Object.keys(unset)) {
    delete after[field];
  }
  return after;
}

/**
 * #4406: the sign-in fields once an email change or clear has taken the old
 * address's password logins away. `id_password` is already gone (the save
 * unsets it). A retired login that is also the main login of a password
 * sign-up signs in only with that password, which is now refused, so it no
 * longer counts either. A retired login that is also a linked Google or
 * Facebook login still counts through that field.
 */
function withoutRetiredPasswordSignUp(
  after: SignInFields,
  user: { id_firebase?: unknown; provider?: unknown },
  retire: readonly string[],
): SignInFields {
  const signUp =
    typeof user.id_firebase === 'string' ? user.id_firebase.trim() : '';
  // provider is rewritten by every sign-in (auth.service.ts signInFirebase), so a Google sign-up whose last sign-in used a password can get a false 422. That fails closed; #4417 replaces this with a creation-time provider.
  const byPassword =
    typeof user.provider === 'string' &&
    user.provider.trim().toLowerCase() === 'password';
  if (!signUp || !byPassword || !retire.includes(signUp)) return after;
  return { ...after, id_firebase: undefined };
}

/**
 * #4430 slice 2: every field this save reads to decide what it writes. The
 * email decides a change or a clear, `oldPasswordLoginsOf` reads the login
 * fields and `provider`, and the last sign-in guard reads the rest. The write
 * is filtered on the value each had when the save read the member, so a change
 * in between (a Profile link, the member's own email change, a sign-in that
 * rewrites `provider`) makes the write match nothing instead of landing on a
 * member this save never checked.
 */
export const CONTACT_SAVE_READ_FIELDS = [
  'email',
  'mobile',
  'provider',
  'id_firebase',
  'id_google',
  'id_facebook',
  'id_password',
  'verified_phone_e164',
  'id_line',
  'id_telegram',
] as const;

/**
 * The compare-and-set filter: `_id` plus each read field as it was read. A
 * field the member did not have must still be missing; a stored null matches
 * null. Each field is read by name, as `signInFieldsAfterSave` does, because
 * spreading a Mongoose document copies none of its schema paths.
 */
function contactSaveFilter(
  userId: Types.ObjectId,
  user: Partial<Record<(typeof CONTACT_SAVE_READ_FIELDS)[number], unknown>>,
): Record<string, unknown> {
  const filter: Record<string, unknown> = { _id: userId };
  for (const field of CONTACT_SAVE_READ_FIELDS) {
    const value = user[field];
    filter[field] =
      value === undefined ? mongoose.trusted({ $exists: false }) : value;
  }
  return filter;
}

@Injectable()
export class UserContactOtpService {
  constructor(
    @InjectModel(UserContactOtp.name)
    private readonly otpModel: Model<UserContactOtpDocument>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    private readonly emailService: EmailService,
    private readonly notifications: NotificationService,
    @InjectModel(UserIdentity.name)
    private readonly identityModel: Model<UserIdentity>,
    // #4430 item 2: the sign-out-everywhere primitive for an email change.
    private readonly userService: UserService,
  ) {}

  async sendOtp(
    dto: SendUserContactOtpDto,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const userId = requireObjectId(dto.userId);
    const channel = dto.channel === 'mobile' ? 'mobile' : 'email';
    const target = normalizeTarget(channel, dto.target);

    const user = await this.userModel.findById(userId).exec();
    if (!user) {
      throw new NotFoundException('User not found');
    }
    assertInScope(marketCodesOf(user), access.countrySet);
    assertMemberNotErased(user);

    if (channel === 'mobile') {
      throw new BadRequestException(
        'Phone OTP delivery is not available yet. Verify email contacts for now, or contact an engineer to enable SMS.',
      );
    }

    const otp = randomInt(100000, 1_000_000).toString();
    const otpHash = await hashOtp(otp);
    const expiresAt = new Date(Date.now() + OTP_TTL_MS);
    await this.otpModel
      .findOneAndUpdate(
        { userId, channel, target },
        {
          $set: {
            otpHash,
            expiresAt,
            attempts: 0,
            verified: false,
          },
        },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
      )
      .exec();

    try {
      await this.emailService.sendOtp(target, otp, OTP_TTL_MINUTES);
    } catch (err) {
      // #5722 slice 1.3b: a send that may have been delivered keeps its code
      // for its whole lifetime, since the member most likely holds it. Only a
      // send that was certainly not delivered gives the code up.
      if (emailMayHaveBeenDelivered(err)) {
        throw emailUnconfirmedError({
          carried: 'code',
          check: 'Ask the member to check their inbox',
          validFor: `${OTP_TTL_MINUTES} minutes`,
          retry: 'send the code again',
        });
      }
      // #5722 (#5765 review L3): only the code this request wrote. A double
      // submit's newer code, in the member's inbox, stays valid.
      await this.otpModel
        .deleteOne({ userId, channel, target, otpHash })
        .exec();
      throw err;
    }

    return {
      success: true,
      message: 'OTP sent',
    };
  }

  async verifyOtp(
    dto: VerifyUserContactOtpDto,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const userId = requireObjectId(dto.userId);
    const channel = dto.channel === 'mobile' ? 'mobile' : 'email';
    const target = normalizeTarget(channel, dto.target);
    const otp = dto.otp.trim();
    const user = await this.userModel.findById(userId).exec();
    if (!user) {
      throw new NotFoundException('User not found');
    }
    assertInScope(marketCodesOf(user), access.countrySet);
    assertMemberNotErased(user);

    const doc = await this.otpModel.findOne({ userId, channel, target }).exec();
    if (
      !doc ||
      doc.verified ||
      doc.otpHash === CONSUMED_OTP_HASH ||
      doc.expiresAt.getTime() < Date.now()
    ) {
      throw new BadRequestException('No active OTP. Click Send OTP first.');
    }
    if (doc.attempts >= MAX_ATTEMPTS) {
      throw new HttpException(
        'Too many incorrect attempts. Request a new OTP.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    if (!(await verifyOtpHash(otp, doc.otpHash))) {
      doc.attempts += 1;
      await doc.save();
      throw new BadRequestException('Invalid OTP');
    }

    // Keep a short-lived proof for update-withdraw-user. Clear the code so it
    // cannot be replayed; consume the proof on successful profile save.
    doc.verified = true;
    doc.otpHash = CONSUMED_OTP_HASH;
    doc.expiresAt = new Date(Date.now() + VERIFIED_PROOF_TTL_MS);
    await doc.save();

    return { success: true, verified: true };
  }

  async updateWithdrawUser(
    dto: UpdateWithdrawUserDto,
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ) {
    const userId = requireObjectId(dto.userId);
    const user = await this.userModel.findById(userId).exec();
    if (!user) {
      throw new NotFoundException('User not found');
    }
    assertInScope(marketCodesOf(user), access.countrySet);
    assertMemberNotErased(user);
    // #3113 two-person rule: an admin may not rewrite the contacts of the
    // member account that has their own sign-in email, or they could clear
    // the email and then approve their own withdrawal.
    assertNotOwnMemberContact({
      adminEmail: actor?.email,
      memberEmail: user.email,
    });

    const patch: Record<string, unknown> = {};
    const unset: Partial<Record<'email' | 'mobile' | 'id_password', ''>> = {};
    // #5724 review round 2, F1: the undeliverable mark's fields, kept out of
    // `patch` and `unset`, which the last sign-in guard reads.
    let markSet: { email_undeliverable_cleared_at: Date } | null = null;
    let markUnset: typeof UNDELIVERABLE_MARK_UNSET | null = null;
    const proofsToConsume: Array<{
      userId: Types.ObjectId;
      channel: 'email' | 'mobile';
      target: string;
    }> = [];

    // #4406: an email this save replaces or clears takes its password logins
    // with it, by the same rule as a member's own change (#3664). The admin
    // sets no password for a new address, so the old id_password goes too:
    // while it names the account, the old address and password still sign in,
    // and the nightly removal treats it as the account's own login.
    let oldPasswordLogins: OldPasswordLogins = { remove: [], retire: [] };
    // #4430 item 2 (founder decision): a save that replaces or clears the
    // member's email signs the member out on every device. Same condition as
    // taking the old address's password logins away.
    let endsSessions = false;
    const releaseOldPasswordLogins = () => {
      oldPasswordLogins = oldPasswordLoginsOf(user, undefined);
      endsSessions = true;
      if (
        typeof user.id_password === 'string' &&
        user.id_password.trim() !== ''
      ) {
        unset.id_password = '';
      }
    };

    if (Array.isArray(dto.emails)) {
      const list = dto.emails
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean);
      const nextEmail = list[0] ?? '';
      const currentEmail = String(user.email ?? '')
        .trim()
        .toLowerCase();
      if (nextEmail && nextEmail !== currentEmail) {
        await this.assertEmailAvailable(nextEmail, userId);
        await this.requireVerifiedProof(userId, 'email', nextEmail);
        proofsToConsume.push({
          userId,
          channel: 'email',
          target: nextEmail,
        });
        patch.email = nextEmail;
        patch.email_verified = true;
        // #5724 review round 2, F1: the address is stored only after a code
        // to it, so, as in the member's own change and link, the same write
        // lifts any undeliverable mark and stamps when. The code (verifyOtp)
        // ran while the account held another address, so the verify-otp
        // clear could not find it: without this, X to Y to X brought X's old
        // mark back and skipped this save's own security alert.
        markSet = { email_undeliverable_cleared_at: new Date() };
        markUnset = UNDELIVERABLE_MARK_UNSET;
        if (String(user.email ?? '').trim() !== '') releaseOldPasswordLogins();
      } else if (!nextEmail && user.email !== undefined) {
        // #2812 — remove, never blank. Production's UNIQUE sparse `email_1`
        // skips only a MISSING field; '' and null are real keys that the first
        // clear claims and every later clear collides on. The same clear also
        // heals an account already holding a legacy '', whitespace or null.
        unset.email = '';
        patch.email_verified = false;
        // #5724 review round 2, F1: the mark names the address by its
        // fingerprint, so it goes with the address, as on erasure. No code
        // proved anything, so no clear time is stamped.
        markUnset = UNDELIVERABLE_MARK_UNSET;
        // A blank or junk stored value names no address, so it has no
        // password login to take with it.
        if (String(user.email ?? '').trim() !== '') releaseOldPasswordLogins();
      }
    }

    if (Array.isArray(dto.mobiles)) {
      const list = dto.mobiles.map((m) => m.trim()).filter(Boolean);
      const nextMobile = list[0] ?? '';
      const currentMobile = String(user.mobile ?? '').trim();
      if (nextMobile && nextMobile !== currentMobile) {
        throw new BadRequestException(
          'Phone OTP delivery is not available yet. Keep the existing mobile, or contact an engineer to enable SMS before changing it.',
        );
      }
      if (!nextMobile && user.mobile !== undefined) {
        // #2812 — same trap on the UNIQUE sparse `mobile_1`.
        unset.mobile = '';
      }
    }

    // #5314: the admin forms send the username as `fullName`. A blank one
    // means the box was left empty, never "erase the username": ignore it.
    const username =
      typeof dto.fullName === 'string' ? dto.fullName.trim() : '';
    if (username) {
      patch.username = username;
    }
    if (typeof dto.gender === 'string') {
      patch.gender = dto.gender.trim();
    }
    if (typeof dto.birthdate === 'string') {
      patch.birthdate = dto.birthdate.trim();
    }

    const hasSet = Object.keys(patch).length > 0;
    const hasUnset = Object.keys(unset).length > 0;
    // The guard runs only when the save removes a value that signs someone in.
    // A blank or junk stored value (healed above) signs nobody in, so clearing
    // it cannot lock a member out and must not block staff. An email change or
    // clear that takes a password login away is such a save too (#4406).
    if (
      (unset.mobile !== undefined && isCountedMobile(user.mobile)) ||
      (unset.email !== undefined && String(user.email ?? '').trim() !== '') ||
      unset.id_password !== undefined ||
      oldPasswordLogins.retire.length > 0
    ) {
      await this.assertSignInMethodRemains(
        userId,
        withoutRetiredPasswordSignUp(
          signInFieldsAfterSave(user, patch, unset),
          user,
          oldPasswordLogins.retire,
        ),
      );
    }
    const addToSet: Record<string, { $each: string[] }> = {};
    if (oldPasswordLogins.remove.length > 0) {
      addToSet.firebase_uids_pending_delete = mongoose.trusted({
        $each: oldPasswordLogins.remove,
      });
    }
    if (oldPasswordLogins.retire.length > 0) {
      addToSet.retired_password_uids = mongoose.trusted({
        $each: oldPasswordLogins.retire,
      });
    }
    const hasAddToSet = Object.keys(addToSet).length > 0;
    // #4430 item 2: end every session BEFORE the write, once every check above
    // has passed, so there is no moment where the email has changed and an old
    // session still works. A failure here writes, spends and sends nothing; a
    // save refused after this (409) has only signed the member out.
    if (endsSessions) {
      const nextVersion = await this.userService.incrementSessionVersion(
        userId,
        new Date(),
      );
      if (nextVersion === null) {
        throw new NotFoundException('User not found');
      }
    }
    if (hasSet || hasUnset) {
      let saved: unknown = null;
      try {
        saved = await this.userModel
          .findOneAndUpdate(
            contactSaveFilter(userId, user),
            {
              ...(hasSet ? { $set: { ...patch, ...markSet } } : {}),
              ...(hasUnset || markUnset
                ? { $unset: { ...unset, ...markUnset } }
                : {}),
              ...(hasAddToSet ? { $addToSet: addToSet } : {}),
            },
            { returnDocument: 'after' },
          )
          .exec();
      } catch (error) {
        // A race past assertEmailAvailable, or a unique index this endpoint
        // does not pre-check, is a conflict the admin can act on, not a 500.
        if (isDuplicateKeyError(error)) {
          throw new ConflictException(
            'That email or mobile is already used by another account.',
          );
        }
        throw error;
      }
      // #4430 slice 2: the member changed between the read and this write, so
      // what this save decided (the retire, the queue, the guard) no longer
      // holds. Nothing was written, no proof is spent and no email is sent;
      // the admin reloads the member and saves again.
      if (!saved) {
        throw new ConflictException({
          code: 'MEMBER_CHANGED_DURING_SAVE',
          message:
            "This member's sign-in details changed while you were saving. Reload the member and try again.",
        });
      }
    }

    for (const proof of proofsToConsume) {
      await this.otpModel
        .deleteOne({
          userId: proof.userId,
          channel: proof.channel,
          target: proof.target,
          verified: true,
        })
        .exec();
    }

    // Security event, last and non-fatal: the verified email is the account
    // recovery address, so a change to it earns an unconditional confirmation
    // (see the `alwaysSend` flag in the event catalog). Sent to the NEW address
    // — notifying the previous one is a separate follow-up because dispatch
    // resolves the recipient from the user document.
    if (typeof patch.email === 'string' && patch.email.length > 0) {
      await this.notifySecurityEmailChange(userId.toHexString(), patch.email);
    }

    return {
      success: true,
      message: 'User profile updated',
      userId: userId.toHexString(),
    };
  }

  /**
   * Refuses a save that would leave the member with no way to sign in. The
   * identity rows are read only while the read-primary canary is on, the one
   * setting under which a MiniPay row is a sign-in.
   */
  private async assertSignInMethodRemains(
    userId: Types.ObjectId,
    after: SignInFields,
  ): Promise<void> {
    const identities =
      process.env.USER_IDENTITIES_READ_PRIMARY === 'true'
        ? await this.identityModel
            .find({ user_id: userId, released: false })
            .select('provider')
            .lean()
            .exec()
        : [];
    if (hasAnySignInMethod(after, identities)) {
      return;
    }
    throw new UnprocessableEntityException({
      code: 'LAST_SIGN_IN_METHOD',
      message:
        'This member would have no way to sign in. Keep this email or phone, or ask the member to link another sign-in method first.',
    });
  }

  private async notifySecurityEmailChange(
    userId: string,
    newEmail: string,
  ): Promise<void> {
    try {
      await this.notifications.dispatch({
        userId,
        event: 'security.email_changed',
        // Keyed on the destination address: replaying the same change is
        // idempotent, while a later change to a different address still fires.
        // #5862: on the address's sha256 (trimmed, lower-cased), so the
        // delivery ledger's idempotency key never holds the address itself.
        occurrenceId: `email:${userId}:${emailAddressFingerprint(newEmail) ?? ''}`,
        vars: { occurredAt: new Date().toISOString() },
      });
    } catch {
      // A mail failure must not roll back an already-persisted, OTP-verified
      // contact change.
    }
  }

  private async requireVerifiedProof(
    userId: Types.ObjectId,
    channel: 'email' | 'mobile',
    target: string,
  ): Promise<void> {
    const proof = await this.otpModel
      .findOne({
        userId,
        channel,
        target,
        verified: true,
        expiresAt: mongoose.trusted({ $gt: new Date() }),
      })
      .exec();
    if (!proof) {
      throw new BadRequestException(
        `Verify the new ${channel} with OTP before saving.`,
      );
    }
  }

  private async assertEmailAvailable(
    email: string,
    userId: Types.ObjectId,
  ): Promise<void> {
    const taken = await this.userModel
      .findOne({
        email,
        _id: mongoose.trusted({ $ne: userId }),
      })
      .select({ _id: 1 })
      .lean()
      .exec();
    if (taken) {
      throw new ConflictException(
        'That email is already used by another account.',
      );
    }
  }
}
