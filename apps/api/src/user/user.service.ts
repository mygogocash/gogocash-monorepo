/* eslint-disable prettier/prettier */
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  normalizeReferralLinkValue,
  recordReferralLinkOpen,
  type ReferralLinkShape,
} from './referral-link-open';
import { ReferralLinkOpen } from './schemas/referral-link-open.schema';
import { ReferralVisit } from './schemas/referral-visit.schema';
import { ReferralClaim } from './schemas/referral-claim.schema';
import {
  decideReferralClaimEligibility,
  REFERRAL_CLAIM_METHODS,
  referralReportStatus,
  type ReferralClaimMethod,
  type ReferralClaimRefusal,
  type ReferralReportStatus,
} from './referral-claim';
import {
  maskReferralClaimValue,
  referralFriendQuery,
  type ReferralFriendQuery,
} from './referral-friend-lookup';
import { attributionRestsOnInviterWord } from './referral-claim-settle';
import {
  forgetReferralView,
  summariseReferralView,
} from './referral-view-forget';
import { ReferralShare } from './schemas/referral-share.schema';
import { type ReferralShareChannel } from './referral-share';
import { ReferralFunnelDay } from './schemas/referral-funnel-day.schema';
import { referralVisitDevice } from './referral-device';
import { convertReferralVisitToMember } from './referral-visit-conversion';
import {
  openedBeforeJoining,
  routeConfirmsInviter,
} from './referral-attribution';
import {
  NAME_MY_INVITER_SOURCES,
  type NameMyInviterSource,
  recordReferralCodeEntry,
} from './referral-code-entry';
import {
  type ReferralNameInviterRefusal,
  decideNameInviter,
} from './referral-name-inviter';
import { inviterChainReaches } from './referral-chain';
import { type ReferralCodeEntryDocument } from './schemas/referral-code-entry.schema';
import {
  type ReferralMemberStep,
  recordReferralMemberStep,
} from './referral-member-step';
import {
  type ClientReportableReferralStep,
  isClientReportableReferralStep,
  recordReferralVisitStep,
} from './referral-visit';
import { normalizeUserLocale, type UserLocale } from '@gogocash/contracts';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { MongoUserAccountAdapter } from './user-account.mongo.adapter';
import { MongoUserErasureAdapter } from './user-erasure.mongo.adapter';
import { UserErasurePort } from './user-erasure.port';
import { MongoReferralAdapter } from './referral.mongo.adapter';
import { ReferralPort } from './referral.port';
import {
  UserAccountPort,
  type UserAccountWriteOptions,
} from './user-account.port';

/**
 * A member row as the account port answers it (#6399 Part 7a): the User
 * fields as plain data, `_id` an ObjectId, never a Mongoose document.
 */
type UserRow = User & { _id: Types.ObjectId };
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  getAdminAuth,
  hasFirebasePrivilegedCredential,
  resolvePrivilegedSecondaryAdminAuth,
} from 'src/auth/firebase-admin.provider';
import {
  FIREBASE_LOGIN_FIELDS,
  type FirebaseLoginField,
  isSyntheticFirebaseId,
} from 'src/auth/social-link-policy';
import { type OldPasswordLogins } from 'src/auth/retired-password-login';
import {
  RETIRED_PASSWORD_UIDS_INDEX,
  isRetiredPasswordUidsIndexReady,
  retiredPasswordUidFilter,
} from './retired-password-uids-index.migration';
import { isQuestTaskV2Enabled } from 'src/quest-task-engine/quest-task-v2-enabled';
import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import {
  captureSchedulerFence,
  runWithWriteFence,
} from 'src/common/scheduler-lock/scheduler-fence';
import { actorKeyForUserId } from 'src/analytics/actor-key';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { PosthogPersonDeletionService } from 'src/analytics/posthog-person-deletion.service';
import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { ProductAccessService } from 'src/product-access/product-access.service';
import { SpendDataErasureService } from './spend-data-erasure.service';
import { PdpaExportRetentionService } from 'src/pdpa/pdpa-export-retention.service';
import { PdpaConsentService } from 'src/pdpa/pdpa-consent.service';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { PlayIntegrityMemberDataService } from 'src/play-integrity/play-integrity-member-data.service';
import { SavedItemsMemberDataService } from 'src/saved/saved-items-member-data.service';
import { DailyCheckinMemberDataService } from 'src/daily-checkin/daily-checkin-member-data.service';
import { TrackingTapMemberDataService } from 'src/tracking-tap/tracking-tap-member-data.service';
import { MemberSignInService } from 'src/member-sign-in/member-sign-in.service';
import {
  UNDELIVERABLE_MARK_UNSET,
  clearEmailUndeliverable as clearUndeliverableMark,
} from 'src/email/email-undeliverable';
import { CampaignInboxMemberDataService } from 'src/notification-campaign/campaign-inbox-member-data.service';
import { NotificationDelivery } from 'src/notification/schemas/notification-delivery.schema';
import { NotificationPreference } from 'src/notification/schemas/notification-preference.schema';
import { PushDevice } from 'src/notification/schemas/push-device.schema';
import { PushOutbox } from 'src/notification/schemas/push-outbox.schema';
import { DataExportClaim } from 'src/pdpa/schemas/data-export-claim.schema';
import { memberLogRef } from 'src/common/member-log-ref';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';
import { SupportInboxService } from 'src/support-inbox/support-inbox.service';
import { CreateUserDto, UpdateCountryDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { routeBlankContactsToUnset } from './unique-contact-fields';
import { MongoUserServiceAuxAdapter } from './user-service-aux.mongo.adapter';
import { UserServiceAuxPort } from './user-service-aux.port';
import {
  ACCOUNT_DELETION_GRACE_DAYS,
  accountDeletionRequestFilter,
  accountDeletionRequestUpdate,
} from './account-deletion-schedule';
import { User } from './schemas/user.schema';
import {
  MERGED_LIST_PROJECTION,
  MergedAccountUnresolvedError,
  closedAccountsOf,
  readMergedPointer,
  storedObjectId,
  type MergeLinkRow,
  type MergedListRow,
} from './merged-account';
import { Model, Types, isValidObjectId } from 'mongoose';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { UserIdentityService } from './user-identity.service';
import { resolveLinkedMyCashbackIds } from './mycashback-link';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import { adminListPaging } from 'src/common/admin-list-paging';
import { toIso2Server } from 'src/utils/country';
import { marketListFilterMatch, parseMarketListFilter } from 'src/utils/market';
import {
  HQ_ACCESS,
  assertInScope,
  clampRequestedMarket,
  isHqCountrySet,
  marketCodesOf,
  mergeMemberMarketScope,
  requireAdminGeoAccess,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { StoredMediaService } from 'src/media/stored-media.service';
import { MEDIA_FOLDER } from 'src/media/media-folders.config';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { ReferralProgramme } from 'src/point/schemas/referral-programme.schema';
import { resolveInviterRewardSettings } from 'src/point/referral-reward-settings';
import { type QuestOutboxDocument } from 'src/quest-task-engine/schemas/quest-outbox.schema';
import { QuestOutboxPort } from 'src/quest-task-engine/quest-outbox.port';
import {
  buildReferralPhoneVerifiedOutboxDoc,
  parseReferredBy,
} from 'src/quest-task-engine/referral-phone-verified-recovery';
import { toPublicMyCashbackRow } from './mycashback-public-row';

/**
 * Coerce any `country` field on an arbitrary DTO to canonical ISO-2 in place
 * (returns a new object — never mutates the input). Defence-in-depth: even if
 * a caller forgets to canonicalise upstream, persisted documents stay clean.
 */
function withCanonicalCountry<T extends { country?: string | null }>(
  dto: T,
): T {
  if (dto?.country === undefined) return dto;
  return { ...dto, country: toIso2Server(dto.country) };
}

/**
 * Fields a user is allowed to change on their OWN profile via PUT /user/profile.
 * Fail-closed allowlist: everything else — identity links (id_firebase,
 * id_crossmint, id_*), trust/financial state (email_verified, wallet_frozen,
 * privilege, credit_score, credit_tier), referral fields, mobile, disabled,
 * provider, email — is server-controlled and must never be mass-assignable
 * from a user-facing request.
 */
const SELF_EDITABLE_PROFILE_FIELDS = [
  'username',
  'country',
  'birthdate',
  'gender',
  'legal_address',
  'state',
  'city',
  'zip',
  // avatar_url is server-set only via POST /user/profile/avatar (upload).
  'consent',
] as const;

// `email_mcb` was removed from the list above (#832). It is a MyCashback
// *account identifier*, not a contact detail, and the PDPA data export used it
// as a join key against `usermycashbacks` — so a customer could write a
// stranger's address here and have the export hand them that stranger's rows.
// That join resolves through `mycashback_linked_ids` now, but the field stays
// server-controlled on purpose: its name invites the next reader to treat it as
// an ownership signal, and a customer-writable field must never be one.
//
// This leaves `email_mcb` with no request-driven write path — the only other
// caller of the unfiltered `update()` is auth account-linking, which sets a
// fixed field list that never included it. That is intended: no client in this
// monorepo has ever sent `email_mcb` (grep apps/app, apps/admin), the values are
// legacy migration data, stored values are untouched, and it is still returned
// in the PDPA profile export. Reinstate a write path deliberately — with a link
// flow, not an allowlist entry — if the product ever needs one.

// `address` was removed from the list above (#4655). It is the crypto payout
// wallet, and POST /withdraw/signature authorized payouts to it, so a session
// alone could point a member's payout at any wallet. Only a MiniPay SIWE proof
// sets it to a wallet now (AuthService.signInMiniPaySiwe and
// linkMiniPayIdentity); other writes only clear or keep it, and
// the signature is issued only for the account's MiniPay sign-in wallet
// (withdraw/payout-wallet.ts). Like `email_mcb`, it is dropped rather than
// rejected: UpdateUserDto still declares it, so an old client that sends it
// does not 400 the whole save under `forbidNonWhitelisted`. No first-party
// client sends it: Personal Information writes its street address as
// `legal_address` (apps/app/src/account/profileUpdatePayload.ts).

const EXACT_OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/**
 * Copy only allowlisted keys from an arbitrary (untrusted) body.
 *
 * A value test, never presence (#5247): `dto` is the transformed UpdateUserDto,
 * and swc gives it an own `undefined` for every field its class body declares
 * (`consent` is one of them), which a presence test reads as "sent". A key sent
 * as `null` or `''` is a value and is kept: that is how a member clears a field.
 */
function pickSelfEditableFields(
  dto: Record<string, unknown>,
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const key of SELF_EDITABLE_PROFILE_FIELDS) {
    if (dto[key] !== undefined) {
      safe[key] = dto[key];
    }
  }
  return safe;
}

const CANONICAL_PROFILE_PATTERNS = {
  zip: /^\d{5}$/,
} as const;

/**
 * Validate canonical storage formats after the self-edit allowlist is applied.
 * This service-level fence also covers the legacy data envelope, which does
 * not receive nested DTO validation.
 */
/**
 * Thai age of majority (Civil and Commercial Code). The Terms §3.1 attestation,
 * the Privacy Notice's PDPA section 20 minors clause, and the client birthdate
 * gate all share this floor, so it is named once rather than repeated as `20`.
 *
 * Note this is deliberately NOT the 18 used by `playAgeAdmission.ts`, which
 * exists for Play's Brazil/Texas age-signal requirements and is a different
 * question from Thai contractual capacity.
 */
const THAI_AGE_OF_MAJORITY = 20;

/**
 * Completed years between `dob` and `now`, computed entirely in UTC to match the
 * UTC-parsed birthdate and stay timezone-deterministic. Mirrors `isOver20` in
 * `apps/app/src/account/ageVerification.ts` so client and server agree on the
 * boundary — the day of the 20th birthday counts as 20.
 */
function ageInYearsUtc(dob: Date, now: Date): number {
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const hasHadBirthdayThisYear =
    now.getUTCMonth() > dob.getUTCMonth() ||
    (now.getUTCMonth() === dob.getUTCMonth() &&
      now.getUTCDate() >= dob.getUTCDate());
  if (!hasHadBirthdayThisYear) {
    age -= 1;
  }
  return age;
}

function validateCanonicalSelfEditableFields(
  dto: Record<string, unknown>,
): Record<string, unknown> {
  const safe = { ...dto };

  for (const field of Object.keys(
    CANONICAL_PROFILE_PATTERNS,
  ) as (keyof typeof CANONICAL_PROFILE_PATTERNS)[]) {
    if (safe[field] === undefined) {
      continue;
    }
    if (typeof safe[field] !== 'string') {
      throw new BadRequestException(field + ' must be a string');
    }
    const value = safe[field].trim();
    if (value && !CANONICAL_PROFILE_PATTERNS[field].test(value)) {
      throw new BadRequestException(field + ' has an invalid format');
    }
    safe[field] = value;
  }

  if (safe.birthdate !== undefined) {
    if (typeof safe.birthdate !== 'string') {
      throw new BadRequestException('birthdate must be a string');
    }
    const value = safe.birthdate.trim();
    if (value) {
      const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
      const parsed = match
        ? new Date(
            Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
          )
        : null;
      if (
        !parsed ||
        Number.isNaN(parsed.getTime()) ||
        parsed.toISOString().slice(0, 10) !== value ||
        parsed.getTime() > Date.now()
      ) {
        throw new BadRequestException('birthdate has an invalid format');
      }
      // Age floor, enforced here because a client-side gate is not a gate.
      // `apps/app/src/account/ageVerification.ts` (`isOver20`) held the only
      // check, so this endpoint accepted any past date from a caller that
      // skipped the screen. Separate message from the format branch: "invalid
      // format" for a well-formed date the person is too young for would send
      // the user to fix their typing instead of telling them the real reason.
      if (ageInYearsUtc(parsed, new Date()) < THAI_AGE_OF_MAJORITY) {
        throw new BadRequestException(
          `You must be at least ${THAI_AGE_OF_MAJORITY} years old to use GoGoCash`,
        );
      }
    }
    safe.birthdate = value;
  }

  return safe;
}

/**
 * #2221 — the admin customer list (GET /user) is projected to exactly what the
 * admin surfaces render, because it used to return unprojected User documents
 * — birthdate, legal_address, mobile, verified_phone_e164, every federated
 * provider id, credit fields — to the lowest admin tier, with free-text search
 * across the whole customer base. The member's own PDPA export is allowlisted
 * (`PROFILE_EXPORT_FIELDS`); the admin view of the same person must not be
 * broader.
 *
 * The list is what the consumers actually read, verified per surface:
 * - apps/admin UsersTable: _id, username, email, address (wallet line), market
 * - apps/admin global search: _id, username, email
 * - the PDPA read-audit (`recordAdminRead` -> subject ids): _id
 *
 * Inclusion-style on purpose: a field added to the schema later stays OFF this
 * wire until someone puts it here deliberately. Search predicates are
 * unaffected — Mongo applies a projection to returned columns, not matching —
 * so the mobile/address search behaviour is unchanged while neither field
 * ships back beyond the wallet address the table shows.
 */
export const USER_LIST_PROJECTION = {
  _id: 1,
  username: 1,
  email: 1,
  address: 1,
  market: 1,
} as const;

/**
 * What the admin's deletion requests list shows of each member (founder,
 * 10 Dec 2026): who, which market, and when the deletion was asked for and
 * falls due. Inclusion-style, like `USER_LIST_PROJECTION`.
 */
export const PENDING_DELETION_PROJECTION = {
  _id: 1,
  username: 1,
  email: 1,
  market: 1,
  deletion_requested_at: 1,
  deletion_scheduled_for: 1,
} as const;

/**
 * The most deletion requests one read sorts. The account port pages in store
 * order only, so the list is read whole up to this cap and sorted here; one
 * row past it is read to tell the page the list was cut. Above the cap, the
 * rows read are the first in store order, not always the soonest, and the
 * page says so (review r1 on #8891, L1).
 */
export const PENDING_DELETION_READ_CAP = 500;

/**
 * Who is waiting for an account deletion: a scheduled deletion that is not
 * done, and not a merged account that follows another member's deletion. The
 * admin delete stamps each merged account with its member's dates and
 * `deletion_follows_user_id`; the member's own row stands for it. If that
 * member cancels, the follower keeps its stamp until the nightly purge takes
 * it back, so it would sit on the list with a countdown and never be deleted
 * (review r1 on #8891, M1). The member's row leaves the list once the member
 * is erased, and the nightly purge erases a merged account after its member.
 * If that erasure fails a step, the purge retries it on a later night and the
 * night's incomplete-erasure alert counts it, but meanwhile the merged account
 * shows on no row (review r2 on #8891, L3). A fresh object per read, so no
 * store can share it.
 */
function pendingDeletionFilter(): Record<string, unknown> {
  return {
    deletion_scheduled_for: { $ne: null },
    anonymized_at: null,
    deletion_follows_user_id: null,
  };
}

/** A row's deletion date in milliseconds, or NaN when it has none. */
function deletionDueTime(row: Record<string, unknown>): number {
  const due = row.deletion_scheduled_for;
  if (due instanceof Date) return due.getTime();
  return typeof due === 'string' ? Date.parse(due) : Number.NaN;
}

/** Soonest deletion first; a row with no date last; then by id. */
function bySoonestDeletion(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): number {
  const left = deletionDueTime(a);
  const right = deletionDueTime(b);
  const leftKnown = Number.isFinite(left);
  const rightKnown = Number.isFinite(right);
  if (leftKnown !== rightKnown) return leftKnown ? -1 : 1;
  if (leftKnown && left !== right) return left - right;
  const leftId = String(a._id);
  const rightId = String(b._id);
  if (leftId === rightId) return 0;
  return leftId < rightId ? -1 : 1;
}

/** #2781 — what one night's account erasure got through, for the ops alert. */
type ErasureTally = {
  due: number;
  purged: number;
  loginsQueued: number;
  loginsStillPending: number;
  /** Non-PII cause when login removal could not run (alert Cause row). */
  loginRemovalReason?: string;
};

/**
 * A duplicate key from the account port. Every identity write goes through
 * the port, which turns MongoDB's duplicate-key errors into `DuplicateKeyError`.
 */
function isDuplicateKey(error: unknown): boolean {
  return error instanceof DuplicateKeyError;
}

@Injectable()
export class UserService {
  /** Analytics emits are fire-and-forget; a rejection must be logged, not thrown. */
  private readonly logger = new Logger(UserService.name);
  constructor(
    @Optional() private userModel?: Model<User>,
    @Optional()
    private userMyCashbacksModel?: Model<UserMyCashback>,
    @Optional()
    private readonly questTaskActivityModel?: Model<QuestTaskActivity>,
    @Optional()
    private readonly withdrawMethodModel?: Model<WithdrawMethod>,
    @Optional() private readonly storedMediaService?: StoredMediaService,
    @Optional()
    private readonly goGoPassAccountLifecycle?: GoGoPassAccountLifecycleService,
    @Optional()
    private readonly questOutboxModel: Model<QuestOutboxDocument> | null = null,
    /**
     * Phone-verified recovery writes through the port. The model above stays
     * for the founder-locked referral credit path, which still calls
     * updateOne itself, and for specs of that path that inject the model.
     * When the port is bound, the phone recovery does not touch the model.
     */
    @Optional()
    @Inject(QuestOutboxPort)
    private readonly questOutboxPort: QuestOutboxPort | null = null,
    /**
     * #6834 step 2: the member's GoGoSpend rows and Salt Edge customer,
     * erased with the account. The Spend routes are gone but the data stays,
     * so this still runs. Optional only so the specs that build this service
     * by hand keep compiling; the module graph always supplies it (pinned by
     * spend-data-erasure.wiring.spec.ts), and the erasure sweep refuses to
     * erase an account without it rather than skip the Spend rows.
     */
    @Optional() private readonly spendDataErasure?: SpendDataErasureService,
    @Optional()
    private readonly pdpaExportRetention?: PdpaExportRetentionService,
    @Optional() private readonly productAccess?: ProductAccessService,
    @Optional() private readonly supportInbox?: SupportInboxService,
    @Optional() private readonly analytics?: AnalyticsService,
    @Optional()
    private readonly posthogPersonDeletion?: PosthogPersonDeletionService,
    @Optional() private readonly pdpaConsent?: PdpaConsentService,
    /*
     * Optional so every existing construction of this service — the module
     * graph aside, there are many in tests — keeps working untouched. A missing
     * model means the funnel loses rows, never that the landing page breaks.
     */
    @Optional()
    private readonly referralLinkOpenModel?: Model<ReferralLinkOpen>,
    @Optional()
    private readonly referralVisitModel?: Model<ReferralVisit>,
    @Optional()
    private readonly referralFunnelDayModel?: Model<ReferralFunnelDay>,
    @Optional()
    private readonly referralCodeEntryModel?: Model<ReferralCodeEntryDocument>,
    @Optional()
    private readonly referralShareModel?: Model<ReferralShare>,
    /*
     * Missing-inviter claims (C3). Optional like the funnel models beside it:
     * without it the claim screen reports that claims are unavailable, never
     * that the app breaks.
     */
    @Optional()
    private readonly referralClaimModel?: Model<ReferralClaim>,
    /**
     * #2781 — tells the ops mailbox when a night's account erasure could not
     * finish. Optional like the rest: a missing mailer must never stop the
     * erasure itself.
     */
    @Optional() private readonly opsAlerts?: OpsAlertService,
    /**
     * Play Integrity verdicts and nonce challenges, erased with the account.
     * Optional like the rest so existing constructions keep working; the module
     * graph always supplies it (pinned by play-integrity.module.spec.ts).
     */
    @Optional()
    private readonly playIntegrityData?: PlayIntegrityMemberDataService,
    /**
     * Saved shops and saved products, erased with the account. Optional like
     * the rest; the module graph always supplies it (UserModule imports
     * SavedItemsDataModule).
     */
    @Optional()
    private readonly savedItemsData?: SavedItemsMemberDataService,
    /**
     * "GoGoCash updates" feed items and read cursor, erased with the account.
     * Optional like the rest; the module graph always supplies it (pinned by
     * campaign-inbox-member-data.service.spec.ts).
     */
    @Optional()
    private readonly campaignInboxData?: CampaignInboxMemberDataService,
    /**
     * Daily Rewards check-ins, erased with the account. Optional like the
     * rest; the module graph always supplies it (UserModule imports
     * DailyCheckinDataModule).
     */
    @Optional()
    private readonly dailyCheckinData?: DailyCheckinMemberDataService,
    /**
     * Tracking-tap rows (#2873), erased with the account. Optional like the
     * rest; the module graph always supplies it (UserModule imports
     * TrackingTapModule).
     */
    @Optional()
    private readonly trackingTapData?: TrackingTapMemberDataService,
    /**
     * The Referral programme singleton, read for its payout hold only
     * (#3101): the invite-code answer may promise the inviter a bonus only
     * while payouts are not on hold. Optional like the rest; without it the
     * hold cannot be read and the answer promises nothing.
     */
    @Optional()
    private readonly referralProgrammeModel?: Model<ReferralProgramme>,
    /**
     * #4644: the member's sign-in identities (`user_identities`), erased with
     * the account. Optional like the rest; the module graph always supplies
     * it (UserModule provides UserIdentityService).
     */
    @Optional()
    private readonly userIdentities?: UserIdentityService,
    /**
     * #3478: the member's sign-in log rows, erased with the account.
     * Optional like the rest; the module graph always supplies it (pinned by
     * member-sign-in.module.spec.ts).
     */
    @Optional()
    private readonly memberSignIns?: MemberSignInService,
    /**
     * P-L2 (#5862): the member's notification ledger rows
     * (`notificationdeliveries`), erased with the account. Optional like the
     * rest; UserModule registers the schema.
     */
    @Optional()
    private readonly notificationDeliveryModel?: Model<NotificationDelivery>,
    /**
     * #5862 review round 1, follow-up B: the member's push devices (the push
     * tokens), notification preferences and pending push retries (rendered
     * notice text), erased with the account. Optional like the rest;
     * UserModule registers the schemas.
     */
    @Optional()
    private readonly pushDeviceModel?: Model<PushDevice>,
    @Optional()
    private readonly notificationPreferenceModel?: Model<NotificationPreference>,
    @Optional()
    private readonly pushOutboxModel?: Model<PushOutbox>,
    /**
     * #5862 review round 1, R1-L3: a data export claim a crash left (the
     * member id and the attempt's time), erased with the account. Optional
     * like the rest; UserModule registers the schema.
     */
    @Optional()
    private readonly dataExportClaimModel?: Model<DataExportClaim>,
    /**
     * #6399 Part 7a: the 17 member identity methods read and write through
     * this port and never call the User model. UserModule provides it.
     *
     * It stays `@Optional()` only because five founder-locked specs build
     * this service through Nest without it (`user-referral-claim-cycle`,
     * `-claim-review`, `-inviter-bonus`, `-join-points`, which claims a
     * phone, and `account-closure-payout-count`). A build without it, Nest's
     * or a positional `new UserService(...)`, gets the MongoDB adapter over
     * the User model above, which sends the same commands (#6926 fix
     * round 1, M3). `user-account.wiring.spec.ts` pins that every method
     * calls the port it is given, with a User model that throws.
     */
    @Optional()
    @Inject(UserAccountPort)
    userAccountPort?: UserAccountPort | null,
    @Optional()
    @Inject(UserErasurePort)
    userErasurePort?: UserErasurePort | null,
    /**
     * #6467 Parts 4, 6 and 7: the funnel reads, the programme hold read,
     * the funnel writes (Part 6) and the conversion and privacy writes
     * (Part 7). UserModule provides it; a build without it (the many specs
     * that construct this service by hand) gets the MongoDB adapter over the
     * referral models above, which sends the same commands. The model guards
     * stay in each method.
     */
    @Optional()
    @Inject(ReferralPort)
    referralPort?: ReferralPort | null,
    @Optional()
    @Inject(UserServiceAuxPort)
    userServiceAuxPort?: UserServiceAuxPort | null,
  ) {
    this.userAccountPort =
      userAccountPort ?? new MongoUserAccountAdapter(userModel as Model<User>);
    this.userErasurePort =
      userErasurePort ??
      new MongoUserErasureAdapter(
        questTaskActivityModel,
        withdrawMethodModel,
        dataExportClaimModel,
        notificationDeliveryModel,
        pushDeviceModel,
        notificationPreferenceModel,
        pushOutboxModel,
      );
    this.hasInjectedReferralPort = Boolean(referralPort);
    this.referralPort =
      referralPort ??
      new MongoReferralAdapter(
        referralVisitModel as Model<ReferralVisit>,
        referralProgrammeModel,
        undefined,
        referralFunnelDayModel,
        referralLinkOpenModel,
        referralCodeEntryModel as never,
      );
    this.userServiceAuxPort = userServiceAuxPort ?? undefined;
  }

  /** The member identity paths' store (#6399 Part 7a). */
  private readonly userAccountPort: UserAccountPort;
  private readonly userErasurePort: UserErasurePort;
  /** The referral funnel's store (#6467 Parts 4 and 7). */
  private readonly referralPort: ReferralPort;
  private readonly hasInjectedReferralPort: boolean;
  private userServiceAuxPort?: UserServiceAuxPort;

  private auxPort(): UserServiceAuxPort {
    if (this.userServiceAuxPort) return this.userServiceAuxPort;
    this.userServiceAuxPort = new MongoUserServiceAuxAdapter(
      this.userModel,
      this.userMyCashbacksModel,
      this.questTaskActivityModel,
      this.withdrawMethodModel,
      this.questOutboxModel,
      this.referralLinkOpenModel,
      this.referralVisitModel,
      this.referralFunnelDayModel,
      this.referralCodeEntryModel,
      this.referralShareModel,
      this.referralClaimModel,
      this.referralProgrammeModel,
      this.notificationDeliveryModel,
      this.pushDeviceModel,
      this.notificationPreferenceModel,
      this.pushOutboxModel,
      this.dataExportClaimModel,
    );
    return this.userServiceAuxPort;
  }

  /*
   * #6926 fix round 1, L1: the port answers plain rows, never a Mongoose
   * document or query, and these helpers say so. A caller that chains a
   * query method, calls a document method or reads the `id` virtual on a
   * moved method's answer no longer type-checks.
   */
  private readUser(filter: Record<string, unknown>): Promise<UserRow | null> {
    return this.userAccountPort.findOne(
      filter,
    ) as unknown as Promise<UserRow | null>;
  }

  private readUserById(id: unknown): Promise<UserRow | null> {
    return this.userAccountPort.findById(
      id,
    ) as unknown as Promise<UserRow | null>;
  }

  private writeUserById(
    id: unknown,
    update: object,
    options: UserAccountWriteOptions,
  ): Promise<UserRow | null> {
    return this.userAccountPort.modifyById(
      id,
      update as Record<string, unknown>,
      options,
    ) as unknown as Promise<UserRow | null>;
  }

  private writeUserOne(
    filter: Record<string, unknown>,
    update: object,
    options: UserAccountWriteOptions,
  ): Promise<UserRow | null> {
    return this.userAccountPort.modifyOne(
      filter,
      update as Record<string, unknown>,
      options,
    ) as unknown as Promise<UserRow | null>;
  }

  private duplicateKey(error: unknown): boolean {
    return isDuplicateKey(error);
  }

  /**
   * Write down that a member sent their invite link.
   *
   * Only the CHANNEL comes from the caller. The member is resolved from the
   * bearer and the code is read from their own account, because a body that
   * could name either would let any signed-in member write sends into somebody
   * else's funnel, or into a code that is not theirs.
   *
   * A member with no referral code yet simply records nothing: there was no
   * link to send, so there is no send to record.
   */
  async recordReferralShare(input: {
    userId: string;
    channel: ReferralShareChannel;
  }): Promise<void> {
    if (!this.auxPort().hasReferralShare()) return;
    if (!input.userId || !Types.ObjectId.isValid(input.userId)) return;

    const owner = await this.userAccountPort.findByIdProject(input.userId, {
      referral_code: 1,
    });
    const referralCode =
      (owner?.referral_code as string | undefined)?.trim() ?? '';
    if (!referralCode) return;

    await this.auxPort().recordReferralShare({
      channel: input.channel,
      referralCode,
      referrerUserId: input.userId,
    });
  }

  /**
   * Public, pre-authentication: the card an invited friend sees on the landing
   * page — profile picture and username only. Delegates the projection and the
   * junk rejection to `resolveReferrerCard`, which owns that security boundary.
   *
   * This deliberately records NOTHING (#2739). It used to write a link-open row,
   * on the belief that a card read meant a link had just been opened. It does
   * not: the only caller is an effect fed by persisted referral state, so it
   * re-fires on every auth-screen mount for the life of the attribution window.
   * Counting card reads counted mounts. Opens are now reported by the client at
   * the moment of capture, which is also the only place the link shape exists.
   */
  async getReferrerCard(value?: string | null) {
    return this.auxPort().resolveReferrerCard(value);
  }

  /**
   * Write down that an invite link was opened (#2608, corrected by #2739).
   *
   * Reported by the client because the server structurally cannot observe it —
   * neither the true landing moment nor the `liff_state` shape survives to
   * `GET /user/referrer/:code`. Never throws: see `recordReferralLinkOpen`.
   */
  async recordReferralLinkOpen(input: {
    value?: string | null;
    linkShape?: ReferralLinkShape | null;
    /**
     * Request context for the threaded funnel. Read, never stored: the consent
     * id is used only to ask what this install agreed to, and the agent only to
     * pick one word from a fixed device list.
     */
    consentId?: string | null;
    viewId?: string | null;
    userAgent?: string | null;
  }): Promise<void> {
    if (!this.auxPort().hasReferralLinkOpen()) return;
    // `resolved` is decided HERE, never accepted from the caller. It is the
    // bad-link signal — a run of `false` on one code means that code is dead in
    // the wild — so letting an unauthenticated body assert it would let anyone
    // write whichever answer they liked into the funnel.
    const card = await this.auxPort().resolveReferrerCard(input.value);
    if (this.hasInjectedReferralPort) {
      await recordReferralLinkOpen(
        this.referralLinkOpenModel as never,
        {
          linkShape: input.linkShape,
          resolved: card !== null,
          value: input.value,
        },
        this.referralPort,
      );
    } else {
      await this.auxPort().recordReferralLinkOpen({
        linkShape: input.linkShape,
        resolved: card !== null,
        value: input.value,
      });
    }
    await this.recordReferralVisitArrival({
      ...input,
      resolved: card !== null,
    });
  }

  /**
   * The same landing, threaded (2026-09-15).
   *
   * Two steps come out of one beacon, and the difference between them is the
   * whole bad-link signal: everyone reaches `link_opened`, but only a friend
   * whose invite actually resolved reaches `inviter_shown`. A code that is dead
   * in the wild therefore shows up as a cliff between the two, on the funnel,
   * without anyone having to go looking for it.
   *
   * Always on (#3101, owner rule 2 Oct 2026): invitation tracking has no
   * switch. What a row may carry about a visitor is still decided by their
   * consent, below.
   */
  private async recordReferralVisitArrival(input: {
    value?: string | null;
    linkShape?: ReferralLinkShape | null;
    consentId?: string | null;
    viewId?: string | null;
    userAgent?: string | null;
    resolved: boolean;
  }): Promise<void> {
    if (!this.auxPort().hasReferralVisitFunnel()) return;

    const referralCode = normalizeReferralLinkValue(input.value);
    if (!referralCode) return;

    const base = {
      consentGranted: await this.hasReferralTrackingConsent(input.consentId),
      device: referralVisitDevice(input.userAgent),
      linkShape: input.linkShape ?? null,
      referralCode,
      viewId: input.viewId ?? null,
    };

    if (this.hasInjectedReferralPort) {
      const deps = { referrals: this.referralPort };
      await recordReferralVisitStep(deps, { ...base, step: 'link_opened' });
      if (input.resolved) {
        await recordReferralVisitStep(deps, { ...base, step: 'inviter_shown' });
      }
      return;
    }

    await this.auxPort().recordReferralVisitStep({
      ...base,
      step: 'link_opened',
    });
    if (input.resolved) {
      await this.auxPort().recordReferralVisitStep({
        ...base,
        step: 'inviter_shown',
      });
    }
  }

  /**
   * A friend got one step further through an invitation.
   *
   * Everything after the landing, reported by the browser because the server
   * cannot see it: one request looks the same whether a banner appeared or a
   * button was tapped. The step is re-checked against the client-reportable
   * allow-list here as well as in the DTO — this method is reachable from any
   * caller, and the list is the boundary that stops a public endpoint claiming
   * somebody became a member.
   *
   * Never throws, by the same contract as the landing beacon: the friend is
   * mid-signup and nothing they see depends on this.
   */
  async recordReferralStep(input: {
    value?: string | null;
    step?: string | null;
    consentId?: string | null;
    viewId?: string | null;
    userAgent?: string | null;
  }): Promise<void> {
    if (!this.auxPort().hasReferralVisitFunnel()) return;
    if (!isClientReportableReferralStep(input.step)) return;

    const referralCode = normalizeReferralLinkValue(input.value);
    if (!referralCode) return;

    const payload = {
      consentGranted: await this.hasReferralTrackingConsent(input.consentId),
      device: referralVisitDevice(input.userAgent),
      referralCode,
      step: input.step as ClientReportableReferralStep,
      viewId: input.viewId ?? null,
    };
    if (this.hasInjectedReferralPort) {
      await recordReferralVisitStep({ referrals: this.referralPort }, payload);
      return;
    }
    await this.auxPort().recordReferralVisitStep(payload);
  }

  /**
   * A visitor became a member (B2).
   *
   * Called from the one moment the server certainly holds an install id and a
   * user id together — the sign-in that mints a session. Best-effort by the same
   * contract as the consent account-link beside it: identity plumbing must never
   * block or roll back a sign-in.
   */
  async convertReferralVisitOnSignIn(input: {
    consentId?: string | null;
    userId?: string | null;
    userAgent?: string | null;
  }): Promise<void> {
    if (!this.auxPort().hasReferralVisitFunnel()) return;

    const payload = {
      consentGranted: await this.hasReferralTrackingConsent(input.consentId),
      consentId: input.consentId,
      device: referralVisitDevice(input.userAgent),
      userId: input.userId,
    };
    if (this.hasInjectedReferralPort) {
      const userModelForJoin =
        this.userModel ??
        ({
          findById: (id: unknown) => ({
            select: () => ({
              lean: () => ({
                exec: () =>
                  this.auxPort().findUserById(id, {
                    select: 'createdAt',
                    lean: true,
                  }),
              }),
            }),
          }),
        } as unknown as Model<User>);
      await convertReferralVisitToMember(
        {
          funnelModel: this.referralFunnelDayModel,
          referrals: this.referralPort,
          userModel: userModelForJoin,
          visitModel: this.referralVisitModel,
        },
        payload,
      );
      return;
    }
    await this.auxPort().convertReferralVisitToMember(payload);
  }

  /**
   * How far an invited friend got AFTER signing up.
   *
   * The visitor funnel ends at `signup_completed`, which is one step short of
   * the only outcome that pays anybody: nobody earns at signup, the inviter
   * earns a share of the friend's approved cashback. These steps carry the same
   * thread forward to that moment, so an invitation can be told apart from an
   * invitation that was worth something.
   *
   * Keyed by the member rather than the install, because by now the install may
   * be long gone — a friend verifying a phone a week later is usually on a
   * fresh session. Best-effort by the same contract as every other write here:
   * a member is moving money, and no part of that may fail for a funnel row.
   */
  async recordReferralMemberStepFor(
    userId: Types.ObjectId | string | undefined | null,
    step: ReferralMemberStep,
  ): Promise<void> {
    if (!this.auxPort().hasReferralVisitFunnel()) return;

    const id =
      userId instanceof Types.ObjectId
        ? userId
        : typeof userId === 'string' && Types.ObjectId.isValid(userId)
          ? new Types.ObjectId(userId)
          : null;
    if (!id) return;

    if (this.hasInjectedReferralPort) {
      await recordReferralMemberStep(
        {
          funnelModel: this.referralFunnelDayModel,
          referrals: this.referralPort,
          visitModel: this.referralVisitModel,
        },
        { step, userId: id },
      );
      return;
    }
    await this.auxPort().recordReferralMemberStep({
      step,
      userId: id,
    });
  }

  /**
   * "Somebody invited me, and it was not counted" (C3).
   *
   * Files a request; it pays nothing and changes nothing about who earns from
   * whom. A person settles it in the admin queue, and only an approval writes
   * the inviter — see referral-claim-settle for why nothing here can.
   *
   * The claimant comes from the bearer and never from the body. A body that
   * could name the claimant would let any member file claims for other people.
   */
  async fileReferralClaim(input: {
    method?: string | null;
    userId?: string | null;
    value?: string | null;
  }): Promise<{ filed: boolean; reason?: ReferralClaimRefusal }> {
    /*
     * Every early exit answers `not_found`, the same thing a real miss gets.
     * A form that distinguished "we are not configured" or "that is not a valid
     * email" from "no such member" would be a slightly better oracle for
     * somebody probing, and no better for an inviter who mistyped.
     */
    if (!this.auxPort().hasReferralClaim()) {
      return { filed: false, reason: 'not_found' };
    }

    const inviterId =
      typeof input.userId === 'string' ? input.userId.trim() : '';
    if (!inviterId || !isValidObjectId(inviterId)) {
      return { filed: false, reason: 'not_found' };
    }

    const method = (REFERRAL_CLAIM_METHODS as readonly string[]).includes(
      typeof input.method === 'string' ? input.method : '',
    )
      ? (input.method as ReferralClaimMethod)
      : null;
    if (!method) return { filed: false, reason: 'not_found' };

    const query = referralFriendQuery(method, input.value);
    const friend = query ? await this.findMemberByDetail(query) : null;

    /*
     * Keyed on the FRIEND, not the inviter: an inviter may be missing several
     * friends and must be able to report each one, but two inviters must never
     * both have an open claim on the same account.
     */
    const hasPendingClaim = friend
      ? (
          await this.auxPort().findPendingReferralClaimsForClaimant(
            new Types.ObjectId(friend.id),
          )
        ).length > 0
      : false;

    const facts = {
      friendId: friend?.id ?? null,
      friendReferredBy: friend?.referredBy ?? null,
      hasPendingClaim,
      inviterId,
    };
    let decision = decideReferralClaimEligibility(facts);
    /*
     * The loop guard (#2608), the same walk the friend's own answer and the
     * admin repair use. A invited by B naming B would otherwise pass every
     * rule above when B has no inviter, and the two would each become the
     * other's inviter. It reads the inviter's chain, so it runs only once the
     * cheap checks have passed (and is last in the priority for that reason).
     * A merge link it cannot follow is refused as a loop; any other reader
     * failure throws. Either way the report is refused, never credited on a
     * guess.
     */
    if (
      decision.ok === true &&
      (await this.referralChainBlocks(inviterId, (friend as { id: string }).id))
    ) {
      decision = decideReferralClaimEligibility({
        ...facts,
        inviterChainReachesFriend: true,
      });
    }

    const masked = maskReferralClaimValue(method, input.value);

    if (decision.ok !== true) {
      /*
       * A MISS WAITS TOO (#3672). The owner's drawing shows every send as
       * Under review, so a detail that matched nobody is held as `unmatched`
       * for staff to look for by hand, instead of being answered Not found at
       * once. Only the masked form is kept, as before.
       *
       * The other refusals are answers, not reports: "that is you", "they
       * already have an inviter", "they invited you" and "somebody already
       * asked" are settled the moment they are read, and a row for any of them
       * would be a list of things the member cannot act on.
       *
       * The write is not swallowed: answering "sent" for a report we did not
       * keep would be a promise nobody can see broken.
       */
      if (decision.reason === 'not_found' && masked) {
        await this.auxPort().createReferralClaim({
          inviter_id: new Types.ObjectId(inviterId),
          masked,
          named_by: method,
          status: 'unmatched',
        });
        return { filed: true };
      }
      return { filed: false, reason: decision.reason };
    }

    const friendId = new Types.ObjectId((friend as { id: string }).id);

    /*
     * Ask our own funnel before writing this down as somebody's word.
     *
     * An inviter naming a friend is the only attribution nobody vouches for —
     * the friend is never asked. Whether our funnel watched this friend arrive
     * on this inviter's invite is the most useful thing an operator can know
     * about the report, and this is the only moment it can be established:
     * afterwards the row looks identical either way.
     *
     * A failed lookup answers `inviter_reported`, never an error. The label is
     * a note for the operator; it must not be able to stop a report.
     */
    const evidence = await this.routeEvidenceFor(friendId, inviterId);

    /*
     * HELD, NOT CREDITED (owner decision 2026-10-18, #3672). Until then a
     * found friend was credited here on the inviter's word alone. Now the
     * report waits as `pending` and only an operator's approval writes the
     * inviter, through `settleReferralClaim`, which refuses an inviter already
     * recorded and a loop as they stand at approval time.
     *
     * The one-open-claim index is the real guard against two inviters naming
     * one friend at the same moment: the second insert is refused by the
     * database, and answered the way the check above would have answered it.
     */
    try {
      await this.auxPort().createReferralClaim({
        claimant_id: friendId,
        evidence,
        inviter_id: new Types.ObjectId(inviterId),
        masked,
        named_by: method,
        status: 'pending',
      });
    } catch (error) {
      if (error instanceof DuplicateKeyError) {
        return { filed: false, reason: 'already_pending' };
      }
      throw error;
    }

    return { filed: true };
  }

  /**
   * "Who invited you?" — the friend's own answer (owner call 2026-09-17).
   *
   * The strongest attribution we can collect. A route row is an observation and
   * cannot be faked from outside, but it is still a coincidence of clicks; the
   * inviter's report has nobody vouching for it at all. This is the one person
   * with no incentive to lie, deliberately saying so.
   *
   * EVERY ATTEMPT IS RECORDED, right or wrong. A code one character off a real
   * one is an invitation that happened and was missed, and it is only findable
   * afterwards if it was written down at the time — the owner's call, and the
   * reason a refusal still leaves a row behind.
   *
   * The credit goes through `creditReferralClaimNow` like every other path, so
   * an existing inviter is never overwritten and the condition rides in the
   * update filter rather than only in a read before it.
   */
  async nameMyInviter(input: {
    userId: string;
    code: string;
    source?: NameMyInviterSource;
  }): Promise<{
    named: boolean;
    reason?: ReferralNameInviterRefusal | 'already_pending';
  }> {
    const friendIdRaw = typeof input.userId === 'string' ? input.userId : '';
    if (!Types.ObjectId.isValid(friendIdRaw)) {
      return { named: false, reason: 'not_found' };
    }
    const friendId = new Types.ObjectId(friendIdRaw);

    const friend = await this.userAccountPort.findByIdSelect(
      friendId,
      'referred_by createdAt',
    );

    const resolvedInviterId = await this.auxPort().resolveReferralCodeToUserId(
      input.code,
    );

    /*
     * Written before the decision, not after. The evidence the owner asked for
     * is precisely the attempt that FAILS, so recording it only on success
     * would keep the rows nobody needs and throw away the ones that matter.
     */
    if (this.auxPort().hasReferralCodeEntry()) {
      const entryPayload = {
        resolvedInviterId: resolvedInviterId?.toHexString() ?? null,
        // The DTO already refuses anything else; checked again here so a
        // caller that skips it cannot write a label outside the enum.
        source: (NAME_MY_INVITER_SOURCES as readonly unknown[]).includes(
          input.source,
        )
          ? input.source!
          : ('named_after' as const),
        typed: input.code,
        userId: friendId,
      };
      if (this.hasInjectedReferralPort) {
        await recordReferralCodeEntry(
          { referrals: this.referralPort },
          entryPayload,
        );
      } else {
        await this.auxPort().recordReferralCodeEntry(entryPayload);
      }
    }

    const facts = {
      accountCreatedAt: (friend as { createdAt?: unknown } | null)?.createdAt,
      friendId: friendId.toHexString(),
      now: new Date(),
      referredBy: (friend as { referred_by?: unknown } | null)?.referred_by,
      resolvedInviterId: resolvedInviterId?.toHexString() ?? null,
    };
    let decision = decideNameInviter(facts);
    /*
     * The loop guard reads the named inviter's chain, so it runs only once the
     * cheap checks have passed (and it is last in the priority for the same
     * reason). Lean, `_id`/`referred_by` only, at most 25 reads.
     */
    if (
      decision.ok === true &&
      (await this.referralChainBlocks(
        resolvedInviterId!.toHexString(),
        friendId.toHexString(),
      ))
    ) {
      decision = decideNameInviter({
        ...facts,
        inviterChainReachesFriend: true,
      });
    }
    if (decision.ok !== true) {
      return { named: false, reason: decision.reason };
    }

    if (!this.auxPort().hasReferralClaim()) {
      return { named: false, reason: 'not_found' };
    }

    // The friend's own answer, inside its window, earns the join points (D1).
    const credit = await this.auxPort()
      .creditReferralClaimNow(
        {
          evidence: 'friend_named',
          friendId,
          inviterId: resolvedInviterId!.toHexString(),
          // No detail of anybody is masked here: the friend named a CODE,
          // which is the inviter's own public identifier, so there is nothing
          // to hide.
          masked: '',
          namedBy: '',
          now: new Date(),
        },
        (message: string) => this.logger.warn(message),
      )
      .catch((error: unknown) => {
        // A merge link that broke after the walk above. The credit has
        // already taken its write back (#9000), so this is the refusal
        // `referralChainBlocks` gives.
        if (!(error instanceof MergedAccountUnresolvedError)) throw error;
        this.warnUnfollowableMergeLink(error, {
          friendId: friendId.toHexString(),
          inviterId: resolvedInviterId!.toHexString(),
        });
        return { credited: false as const, reason: 'referral_cycle' as const };
      });
    // As on the report path: a loop that appeared beside the write is refused.
    if (credit.credited !== true) {
      return { named: false, reason: credit.reason };
    }

    return { named: true };
  }

  /**
   * The loop guard's walk (#2608) for a member's own request: does the
   * inviter's chain reach the friend?
   *
   * A merge link the walk cannot follow (#9000) answers yes. That chain has
   * not been shown loop-free, like a chain too long to walk, so the request
   * gets the same fail-closed refusal instead of a server error. Any other
   * reader failure still throws.
   */
  private async referralChainBlocks(
    inviterId: string,
    friendId: string,
  ): Promise<boolean> {
    try {
      return await inviterChainReaches(
        this.auxPort().referredByReader(),
        inviterId,
        friendId,
      );
    } catch (error) {
      if (!(error instanceof MergedAccountUnresolvedError)) throw error;
      this.warnUnfollowableMergeLink(error, { friendId, inviterId });
      return true;
    }
  }

  /**
   * One line per refusal for a link somebody has to repair. Members are named
   * by `memberLogRef` only: the error's own message carries a whole member id,
   * which never reaches the logs (P-L3, #5862).
   */
  private warnUnfollowableMergeLink(
    error: MergedAccountUnresolvedError,
    ids: { friendId: string; inviterId: string },
  ): void {
    this.logger.warn(
      `Referral refused as a loop: the inviter chain runs through a merge link that cannot be followed (${error.reason} at userRef=${memberLogRef(error.at)}; friendRef=${memberLogRef(ids.friendId)}, inviterRef=${memberLogRef(ids.inviterId)})`,
    );
  }

  /**
   * Whether this member's own purchases earn their inviter the cash bonus,
   * for the invite-code answer (#3101).
   *
   * Who earns is decided at sign-up: the admin Referral bonus switch is
   * copied onto each new account as `referral_bonus_eligible`, and payouts
   * read that copy, never the live switch. A member who signed up while the
   * bonus was off never earns their inviter anything, even after it is turned
   * on, so an answer drawn from the live switch could promise money that will
   * never be paid (or hide money that will be).
   *
   * True only for a stamp of exactly `true` while payouts are not on hold
   * (`referral_bonus_paused`, read through the same resolver the payout engine
   * uses). A `false` stamp, a missing stamp (unknown, never "yes"), a hold and
   * any failed read are all false: money that may not be paid is never
   * promised. Read from the caller's own record only, named by the bearer.
   * Never throws, and changes nothing about any payout.
   */
  async ownReferralBonusEligible(userId: string): Promise<boolean> {
    const raw = typeof userId === 'string' ? userId : '';
    if (
      !Types.ObjectId.isValid(raw) ||
      !this.auxPort().hasReferralProgramme()
    ) {
      return false;
    }
    try {
      const [member, paused] = await Promise.all([
        this.userAccountPort.findByIdSelect(
          new Types.ObjectId(raw),
          'referral_bonus_eligible',
        ),
        this.hasInjectedReferralPort
          ? this.referralPort
              .readProgrammePayoutHold()
              .then(
                (programme) =>
                  resolveInviterRewardSettings(
                    programme as { referral_bonus_paused?: boolean } | null,
                  ).referral_bonus_paused,
              )
          : this.auxPort().readReferralBonusPaused(),
      ]);
      const stamp = (member as { referral_bonus_eligible?: unknown } | null)
        ?.referral_bonus_eligible;
      if (stamp !== true) return false;
      return !paused;
    } catch {
      return false;
    }
  }

  /**
   * What `creditReferralClaimNow` writes through: the claim trail, the member,
   * and the quest outbox where a credit backed by evidence queues the
   * inviter's join points (#2819). A queue miss is logged with ids only.
   */
  private async routeEvidenceFor(
    friendId: Types.ObjectId,
    inviterId: string,
  ): Promise<'route' | 'inviter_reported'> {
    if (!this.auxPort().hasReferralVisits()) return 'inviter_reported';
    try {
      const [inviter, friend, visits] = await Promise.all([
        this.userAccountPort.findByIdSelect(inviterId, 'referral_code'),
        this.userAccountPort.findByIdSelect(friendId, 'createdAt'),
        this.auxPort().findVisitsByConvertedUserId(friendId),
      ]);

      // The shared rule (`openedBeforeJoining`): with no readable join time
      // no row counts, so the answer is `inviter_reported`.
      const joinedAt = (friend as { createdAt?: unknown } | null)?.createdAt;
      const beforeJoining = (
        (visits ?? []) as {
          converted_at?: unknown;
          first_seen_at?: unknown;
          referral_code?: unknown;
        }[]
      ).filter((visit) => openedBeforeJoining(visit, joinedAt));

      return routeConfirmsInviter({
        inviterCode: (inviter as { referral_code?: string } | null)
          ?.referral_code,
        inviterId,
        visits: beforeJoining,
      })
        ? 'route'
        : 'inviter_reported';
    } catch {
      return 'inviter_reported';
    }
  }

  /**
   * The friend one typed detail names, or null.
   *
   * Exact stored values only — no regex, no prefix match, nothing that could
   * widen a lookup past the single account the inviter was actually given. Each
   * of the three columns is indexed, so this is a point read rather than a scan.
   *
   * Reads `_id` and `referred_by` and nothing else. Whether that friend already
   * has an inviter decides the claim; the rest of their record is none of the
   * caller's business, and a wider projection would be one line away from
   * putting it in a response.
   */
  private async findMemberByDetail(
    query: ReferralFriendQuery,
  ): Promise<{ id: string; referredBy: string | null } | null> {
    const filter =
      query.by === 'email'
        ? { email: { $in: query.candidates } }
        : query.by === 'phone'
          ? { verified_phone_e164: query.e164 }
          : { _id: new Types.ObjectId(query.userId) };

    try {
      const found = await this.userAccountPort.findOneSelect(
        filter,
        '_id referred_by',
      );
      if (!found) return null;
      const referredBy = (found as { referred_by?: unknown }).referred_by;
      return {
        id: String((found as { _id?: unknown })._id ?? ''),
        referredBy: typeof referredBy === 'string' ? referredBy : null,
      };
    } catch {
      return null;
    }
  }

  /**
   * Every missing-friend report THIS member sent, newest first, each with its
   * outcome (owner decision 2026-10-18, #3672): `pending` (Under review),
   * `approved` (Account found) or `not_found` (Not found). See
   * `referralReportStatus` for how stored states map onto those three.
   *
   * Only the member's own REPORTS: a row naming them as the inviter is theirs
   * only when they typed a detail (`named_by`). The friend's own "Who invited
   * you?" answer and the nightly matcher also leave rows naming an inviter,
   * and those are not reports anybody sent from this page.
   *
   * Returns the MASKED detail, which is the only form we stored.
   */
  async listReferralReports(input: { userId?: string | null }): Promise<{
    reports: {
      at: string | null;
      masked: string;
      status: ReferralReportStatus;
    }[];
  }> {
    const userId = typeof input.userId === 'string' ? input.userId.trim() : '';
    if (
      !this.auxPort().hasReferralClaim() ||
      !userId ||
      !isValidObjectId(userId)
    ) {
      return { reports: [] };
    }

    const rows = await this.auxPort().findReferralClaimsByInviter(
      new Types.ObjectId(userId),
    );

    return {
      reports: rows.map((row) => ({
        at: row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
        masked: typeof row.masked === 'string' ? row.masked : '',
        status: referralReportStatus(row.status),
      })),
    };
  }

  /**
   * The member an invite value names, whether it arrived as a code or an id.
   *
   * Both shapes reach us in the wild — the funnel's own normaliser accepts each
   * — so the claim screen accepts whatever a friend pasted rather than telling
   * somebody holding a real invitation that it is not one.
   */
  private async findMemberByInvite(value: string): Promise<string | null> {
    try {
      const found = isValidObjectId(value)
        ? await this.userAccountPort.findByIdSelect(value, '_id')
        : await this.userAccountPort.findOneSelect(
            { referral_code: value },
            '_id',
          );
      return found?._id ? String(found._id) : null;
    } catch {
      return null;
    }
  }

  /**
   * What we still hold about this visitor's invite landings, for the privacy
   * screen (C2).
   *
   * Answers from the rows actually held. Recording has had no switch since
   * #3101, and this must never grow a gate of its own: a screen that went
   * quiet while rows still existed would tell a visitor we hold nothing while
   * we still held their record.
   */
  async summariseReferralView(input: {
    consentId?: string | null;
  }): Promise<{ deletesOn: Date | null; held: number }> {
    if (!this.auxPort().hasReferralVisits()) {
      return { deletesOn: null, held: 0 };
    }

    if (this.hasInjectedReferralPort) {
      return summariseReferralView(
        { referrals: this.referralPort, visitModel: this.referralVisitModel },
        { consentId: input.consentId },
      );
    }
    return this.auxPort().previewReferralVisitRetention({
      consentId: input.consentId,
    });
  }

  /**
   * The visitor asked us to forget them before the 90 days are up (C2).
   *
   * Ungated, like the summary above, and limited to rows that are still
   * anonymous — see referral-view-forget for why a converted row is out of
   * reach from here.
   */
  async forgetReferralView(input: {
    consentId?: string | null;
  }): Promise<{ deleted: number }> {
    if (!this.auxPort().hasReferralVisits()) {
      return { deleted: 0 };
    }

    if (this.hasInjectedReferralPort) {
      return forgetReferralView(
        { referrals: this.referralPort, visitModel: this.referralVisitModel },
        { consentId: input.consentId },
      );
    }
    return this.auxPort().purgeExpiredReferralVisits({
      consentId: input.consentId,
    });
  }

  /**
   * Whether this install agreed to be followed through the flow.
   *
   * Resolved server-side from our own consent records, never taken from the
   * request body. The endpoint is unauthenticated, so a client that could
   * assert its own consent could grant itself the full trail — the one claim on
   * an open endpoint that must not be believed.
   *
   * Fails closed everywhere: no id, no service, no decision row, or a lookup
   * that throws all mean the friend gets the minimal set. A friend who ticks
   * the box in the same instant the beacon fires may land on the minimal set
   * for that one step; the next step they take carries the full one.
   */
  private async hasReferralTrackingConsent(
    consentId?: string | null,
  ): Promise<boolean> {
    const id = typeof consentId === 'string' ? consentId.trim() : '';
    if (!id || !this.pdpaConsent) return false;
    try {
      const granted = await this.pdpaConsent.getGrantedPurposes({
        consentId: id,
      });
      return granted.ok && granted.purposes.has('product_analytics');
    } catch {
      return false;
    }
  }

  async createFromFirebase(createUserDto: CreateUserDto) {
    if (isQuestTaskV2Enabled()) {
      throw new ServiceUnavailableException({
        code: 'CENTRAL_REGISTRATION_REQUIRED',
        message:
          'New accounts must use the verified transactional registration service.',
      });
    }
    // Find or create the user in the database
    const user = await this.writeUserOne(
      { id_firebase: createUserDto.id_firebase },
      withCanonicalCountry(createUserDto),
      { upsert: true, returnDocument: 'after' },
    );

    return user;
  }

  async findAll(
    requestedPage?: number,
    requestedLimit?: number,
    search?: string,
    /**
     * #1890 — optional launch-market scope. An unsupported or absent value
     * drops the clause entirely, so the unfiltered query is unchanged.
     */
    market?: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    // #4703: every caller gets at most 100 rows from a real page.
    const { page, limit } = adminListPaging(requestedPage, requestedLimit);
    const skip = (page - 1) * limit;
    const scopedQuery = this.adminMemberListQuery(search, market, access);
    if (!scopedQuery) {
      return {
        data: [],
        pagination: {
          page,
          limit,
          total: 0,
          totalPages: 0,
        },
      };
    }

    const [data, total] = await Promise.all([
      this.userAccountPort.findPage(
        scopedQuery,
        USER_LIST_PROJECTION,
        skip,
        limit,
      ),
      this.userAccountPort.countAll(scopedQuery),
    ]);

    const totalPages = Math.ceil(total / limit);

    return {
      data,
      pagination: {
        page,
        limit,
        total,
        totalPages,
      },
    };
  }

  /**
   * The members whose account deletion is scheduled and not done yet, soonest
   * first (founder, 10 Dec 2026). "Pending" is the nightly purge's own test
   * without its due date, so a request the purge has not reached yet still
   * shows; merged accounts that follow a member are left out
   * (`pendingDeletionFilter`). Member data, so `access` has no default, and a
   * scope whose halves disagree is refused before anything is read (#5291).
   */
  async findPendingDeletions(
    requestedPage: number | undefined,
    requestedLimit: number | undefined,
    search: string | undefined,
    market: string | undefined,
    access: AdminGeoAccess,
  ) {
    requireAdminGeoAccess(access);
    const { page, limit } = adminListPaging(requestedPage, requestedLimit);
    const scopedQuery = this.adminMemberListQuery(search, market, access);
    if (!scopedQuery) {
      return {
        data: [],
        pagination: { page, limit, total: 0, totalPages: 0 },
        truncated: false,
      };
    }

    const read = await this.userAccountPort.findPage(
      { ...scopedQuery, ...pendingDeletionFilter() },
      PENDING_DELETION_PROJECTION,
      0,
      PENDING_DELETION_READ_CAP + 1,
    );
    const rows = [...read]
      .sort(bySoonestDeletion)
      .slice(0, PENDING_DELETION_READ_CAP);
    const skip = (page - 1) * limit;

    return {
      data: rows.slice(skip, skip + limit),
      pagination: {
        page,
        limit,
        total: rows.length,
        totalPages: Math.ceil(rows.length / limit),
      },
      truncated: read.length > PENDING_DELETION_READ_CAP,
    };
  }

  /**
   * The filter the admin member lists share: the market asked for, clamped to
   * the admin's countries, a free-text search, then the hold to those
   * countries whatever was asked. Null when the clamp leaves nothing to read.
   */
  private adminMemberListQuery(
    search: string | undefined,
    market: string | undefined,
    access: AdminGeoAccess,
  ): Record<string, unknown> | null {
    const clamped = clampRequestedMarket(market, access.countrySet);
    if (clamped.kind === 'empty') return null;
    const requestedMarket = clamped.kind === 'value' ? clamped.value : market;
    const trimmedSearch = search?.trim() ?? '';
    const escapedSearch = escapeRegexLiteral(trimmedSearch);

    const query: Record<string, unknown> = trimmedSearch
      ? {
          $or: [
            { username: { $regex: escapedSearch, $options: 'i' } },
            { email: { $regex: escapedSearch, $options: 'i' } },
            { address: { $regex: escapedSearch, $options: 'i' } },
            { mobile: { $regex: escapedSearch, $options: 'i' } },
            ...(EXACT_OBJECT_ID_HEX.test(trimmedSearch)
              ? [{ _id: new Types.ObjectId(trimmedSearch) }]
              : []),
          ],
        }
      : {};

    // Composes as an implicit AND with the free-text search above: market pins
    // the bucket, search narrows within it.
    const marketFilter = parseMarketListFilter(requestedMarket);
    if (marketFilter) {
      query.market = marketListFilterMatch(marketFilter);
    }
    // Members follow the hub. A missing market stays out of a country list.
    return mergeMemberMarketScope(query, access.countrySet);
  }

  findOne(data: { [key: string]: string | Types.ObjectId }) {
    return this.readUser(data);
  }

  /**
   * #4336 slice C (#5165 L4): one account's merge link (`_id` and
   * `merged_into_user_id`), read raw. `findOne` returns a full document,
   * which drops a pointer it cannot cast and so reads a broken one as "not
   * merged"; sign-in, refresh and hand-off decide forwarding from this read
   * instead. Null when there is no such account.
   */
  findMergeLink(id: unknown): Promise<MergeLinkRow | null> {
    const objectId = storedObjectId(id);
    if (!objectId) return Promise.resolve(null);
    return this.auxPort().rawMergeLinkLoader(objectId);
  }

  /**
   * How many users match `data`, capped at `limit`.
   *
   * `findOne` silently returns an ARBITRARY document when an identity field is
   * held by more than one user, which turns "which account did I just sign into"
   * into a coin flip. Callers on an auth path use this to detect that state and
   * refuse, instead of authenticating into whichever document Mongo happened to
   * return. The cap keeps it a bounded count — one is enough to know, two is
   * enough to know it is ambiguous.
   */
  countBy(
    data: { [key: string]: string | Types.ObjectId },
    limit = 2,
  ): Promise<number> {
    return this.userAccountPort.count(data, limit);
  }

  /**
   * #5724 slice 3.2: a correct code to `address` proves it receives mail, so
   * the undeliverable mark on that address (a hard bounce or a complaint from
   * the Resend webhook) is cleared and member notices to it send again. Only a
   * mark naming that address is touched; see `src/email/email-undeliverable.ts`.
   * Returns how many accounts were cleared. Logs nothing.
   */
  clearEmailUndeliverable(address: string, now = new Date()): Promise<number> {
    return clearUndeliverableMark(this.userAccountPort, address, now);
  }

  /**
   * Atomically claims a verified email (and optional Firebase password uid)
   * for one user. Production `email_1` is UNIQUE sparse, so the database
   * arbitrates races. Never write `''` — sparse still indexes empty string
   * and the first writer claims it for everyone.
   *
   * `id_password` is the password credential's Firebase uid. LINE accounts
   * keep `id_firebase = line_<id>`; email login resolves this field instead.
   *
   * `now` stamps `email_linked_at` (#3670): this path needs only the session,
   * so the email and password login it attaches wait 7 days before they can
   * prove a first phone.
   *
   * #5724 review round 1, M1: the address was just proven by a code, so the
   * same write lifts any undeliverable mark and stamps
   * `email_undeliverable_cleared_at` with `now`. The code (POST
   * /auth/email/verify-otp) ran before the address was on this account, so
   * the clear there could not find a mark naming it.
   */
  async claimVerifiedEmail(
    id: Types.ObjectId | string,
    email: string,
    passwordUid?: string,
    now: Date = new Date(),
  ) {
    const normalized = email.trim().toLowerCase();
    if (!normalized) {
      throw new BadRequestException(
        'Enter an email address before linking it to this account.',
      );
    }
    const passwordId = passwordUid?.trim() ?? '';
    const update = {
      $set: {
        email: normalized,
        email_verified: true,
        email_linked_at: now,
        ...(passwordId ? { id_password: passwordId } : {}),
        email_undeliverable_cleared_at: now,
      },
      $unset: { ...UNDELIVERABLE_MARK_UNSET },
    };
    const options = { returnDocument: 'after' as const, runValidators: true };
    try {
      // A stand-in caller passes only `userAccountPort`, so this method
      // calls no other method of `this`.
      return await this.userAccountPort.modifyById(id, update, options);
    } catch (error) {
      if (isDuplicateKey(error)) {
        throw new ConflictException(
          'This email is already linked to another account. Sign in with that account or use a different email.',
        );
      }
      throw error;
    }
  }

  /**
   * #3664 — replaces the verified email on the SAME account (the owner's rule:
   * a changed email stays on the same user id, never a second account).
   *
   * A compare-and-set: the write lands only while the account still holds
   * `expectedEmail` as its verified email, so two changes racing with two
   * proofs cannot both win, and a change cannot land on an address the account
   * no longer has. Returns null when that check fails. `email_1` is UNIQUE
   * sparse, so the database still arbitrates a race for the NEW address; that
   * surfaces as the same conflict as {@link claimVerifiedEmail}.
   *
   * `passwordUid` is the Firebase password login for the new address. When
   * given it replaces `id_password`, so email sign-in moves to the new address.
   *
   * `oldPasswordLogins` (#3664) are the old address's password logins, from
   * `oldPasswordLoginsOf`: `remove` joins `firebase_uids_pending_delete` for
   * the nightly run, `retire` joins `retired_password_uids`. Both land in this
   * same compare-and-set, so a refused change queues and retires nothing.
   *
   * `endSessionsAt` (#4430 item 2) ends every session of the account in the
   * same write, as {@link incrementSessionVersion} does: session_version goes
   * up by one and sessions_revoked_at is stamped. A refused change ends nothing.
   *
   * #5724 review round 1, M1: the new address was just proven by a code, so
   * the same compare-and-set lifts any undeliverable mark and stamps
   * `email_undeliverable_cleared_at` (with `endSessionsAt`, else the time of
   * the write). The code ran while the account still held the old address,
   * so the clear in POST /auth/email/verify-otp could not find a mark naming
   * the new one: changing back to an address that bounced before kept its
   * mark, and the security alert about the change itself was skipped. A mark
   * naming another address goes too: it no longer applies once a proven
   * address is current, and a later bounce marks again.
   */
  async replaceVerifiedEmail(
    id: Types.ObjectId | string,
    expectedEmail: string,
    newEmail: string,
    passwordUid?: string,
    oldPasswordLogins: OldPasswordLogins = { remove: [], retire: [] },
    endSessionsAt?: Date,
  ) {
    const normalized = newEmail.trim().toLowerCase();
    if (!normalized || !expectedEmail) {
      throw new BadRequestException(
        'Enter an email address before linking it to this account.',
      );
    }
    const passwordId = passwordUid?.trim() ?? '';
    const listed = (uids: readonly string[]) => [
      ...new Set(uids.map((uid) => uid.trim()).filter(Boolean)),
    ];
    const remove = listed(oldPasswordLogins.remove);
    const retire = listed(oldPasswordLogins.retire);
    const addToSet: Record<string, { $each: string[] }> = {};
    if (remove.length > 0) {
      addToSet.firebase_uids_pending_delete = { $each: remove };
    }
    if (retire.length > 0) {
      addToSet.retired_password_uids = { $each: retire };
    }
    const provenAt = endSessionsAt ?? new Date();
    const filter = { _id: id, email: expectedEmail, email_verified: true };
    const update = {
      $set: {
        // email_linked_at is carried over unchanged (#3670).
        email: normalized,
        email_verified: true,
        ...(passwordId ? { id_password: passwordId } : {}),
        // #4430 item 2: the sign-out-everywhere stamp, in this same write.
        ...(endSessionsAt ? { sessions_revoked_at: endSessionsAt } : {}),
        // #5724 review round 1, M1: the proven address lifts any mark.
        email_undeliverable_cleared_at: provenAt,
      },
      $unset: { ...UNDELIVERABLE_MARK_UNSET },
      ...(endSessionsAt ? { $inc: { session_version: 1 } } : {}),
      ...(Object.keys(addToSet).length > 0 ? { $addToSet: addToSet } : {}),
    };
    const options = { returnDocument: 'after' as const, runValidators: true };
    try {
      // A stand-in caller passes only `userAccountPort`, so this method
      // calls no other method of `this`.
      return await this.userAccountPort.modifyOne(filter, update, options);
    } catch (error) {
      if (isDuplicateKey(error)) {
        throw new ConflictException({
          code: 'EMAIL_ALREADY_LINKED',
          message:
            'This email is already linked to another account. Sign in with that account or use a different email.',
        });
      }
      throw error;
    }
  }

  /**
   * Atomically claims a Firebase-verified canonical phone for one user.
   *
   * `verified_phone_e164` is protected by a sparse unique Mongo index. The
   * database therefore arbitrates concurrent claims across app instances;
   * the legacy `mobile` field is written in the same document operation for
   * existing readers and display surfaces.
   *
   * #2345 — after the claim lands, enqueue a deferred referral recovery
   * outbox when this member was referred. Best-effort: a queue hiccup must
   * never fail the phone link (the identity write is the stronger invariant).
   *
   * #2803 — `phoneLoginUid` is the Firebase login the phone check signed in
   * as. It holds the number at Google, so it is kept in the same write for
   * account erasure to remove. Callers leave it out when it already is the
   * account's `id_firebase`.
   */
  async claimVerifiedPhone(
    id: Types.ObjectId | string,
    phoneE164: string,
    phoneLoginUid?: string,
  ) {
    const phoneLogin = phoneLoginUid?.trim();
    try {
      const updated = await this.writeUserById(
        id,
        {
          $set: {
            mobile: phoneE164,
            verified_phone_e164: phoneE164,
          },
          ...(phoneLogin
            ? { $addToSet: { firebase_phone_uids: phoneLogin } }
            : {}),
        },
        { returnDocument: 'after', runValidators: true },
      );
      if (updated) {
        await this.enqueueReferralPhoneVerifiedRecovery(updated);
        /*
         * Recorded for EVERY verified friend, not only one who already has an
         * inviter. A friend who verified a phone and still has nobody credited
         * is precisely the row the backward check exists to find, so gating
         * this on `referred_by` would hide the cases worth looking at.
         */
        await this.recordReferralMemberStepFor(
          (updated as { _id?: Types.ObjectId })._id,
          'phone_verified',
        );
      }
      return updated;
    } catch (error) {
      if (this.duplicateKey(error)) {
        throw new ConflictException(
          'This phone number is already linked to another account. Sign in with that account or use a different phone number.',
        );
      }
      throw error;
    }
  }

  /**
   * #2345 — when a referred member later verifies a phone, mint a fresh
   * `account_registration` outbox so base referral + friend_referral quest
   * can settle. Idempotent on `source_event_id`.
   *
   * #2819 — not for a friend whose only attribution is the inviter's own
   * unvouched report (owner decision D1). That credit earns cash and no join
   * points, and this door must not hand them out a phone sign-in later.
   */
  private async enqueueReferralPhoneVerifiedRecovery(user: {
    _id?: Types.ObjectId | string;
    referred_by?: unknown;
  }): Promise<void> {
    if (!this.questOutboxPort && !this.auxPort().hasQuestOutbox()) {
      return;
    }
    const userId =
      user._id instanceof Types.ObjectId
        ? user._id
        : typeof user._id === 'string' && Types.ObjectId.isValid(user._id)
          ? new Types.ObjectId(user._id)
          : null;
    const referrerId = parseReferredBy(user.referred_by);
    if (!userId || !referrerId || referrerId.equals(userId)) return;
    if (await this.referralRestsOnInviterWord(userId, referrerId)) return;

    const doc = buildReferralPhoneVerifiedOutboxDoc({ userId, referrerId });
    try {
      if (this.questOutboxPort) {
        await this.questOutboxPort.upsertIfAbsent(doc);
        return;
      }
      await this.auxPort().upsertQuestOutbox(
        {
          source_type: doc.source_type,
          source_event_id: doc.source_event_id,
        },
        doc,
      );
    } catch (error) {
      this.logger.warn(
        `Referral phone-verified recovery outbox failed for userRef=${userId.toHexString().slice(-6)}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * #2819 — true when this friend's inviter was established only by that
   * inviter's automatic, unvouched report (see attributionRestsOnInviterWord).
   *
   * An unreadable claim history answers true: the rescue is held, not paid.
   * It runs again on the friend's next phone sign-in, so holding only delays
   * it, while paying could pay the one case D1 excludes. Without the claim
   * model there is no history to read, so the rescue runs as before.
   */
  private async referralRestsOnInviterWord(
    userId: Types.ObjectId,
    referrerId: Types.ObjectId,
  ): Promise<boolean> {
    if (!this.auxPort().hasReferralClaim()) return false;
    try {
      const claims =
        await this.auxPort().findApprovedReferralClaimsForUser(userId);
      return attributionRestsOnInviterWord(
        claims as Array<{ evidence?: unknown; inviter_user_id?: unknown }>,
        referrerId.toHexString(),
      );
    } catch (error) {
      this.logger.warn(
        `Referral phone-verified recovery held for userRef=${userId.toHexString().slice(-6)}: claim history unreadable: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return true;
    }
  }

  /**
   * One clause per field that can hold a Firebase login, for an `$or`. Each is
   * `$eq` with `$type: 'string'`: on `id_google`, `id_facebook` and
   * `id_password` the `$type` makes it imply the partial unique index filter,
   * which a bare equality does not, so the `$or` can use those indexes.
   * `id_firebase` has a full unique index, where the same shape is harmless.
   * See `pointLedgerKeyFilter`. Every check builds its clauses here, so none
   * can drift from the others.
   *
   * #4430: a uid that is not a non-empty string throws. It would match no row
   * and read as "free"; no caller passes one (each uid comes from a verified
   * token or a stored login), so the check fails closed instead.
   */
  private static firebaseLoginClauses(
    firebaseUid: string,
    fields: readonly FirebaseLoginField[] = FIREBASE_LOGIN_FIELDS,
  ) {
    if (typeof firebaseUid !== 'string' || firebaseUid.trim() === '') {
      throw new Error('A Firebase login lookup needs a non-empty uid.');
    }
    return fields.map((field) => ({
      [field]: { $eq: firebaseUid, $type: 'string' as const },
    }));
  }

  /**
   * #2804 — another account already signs in with this Firebase login, in any
   * field that holds one (or only in `fields`, when given). The linking account
   * itself is left out: the same login can already be its main one under
   * another provider.
   *
   * Erased accounts count, unlike in {@link loginOwnedByLiveAccount}: one login
   * belongs to one account, and sign-in looks these fields up without an
   * `anonymized_at` filter, so an erased row still holding the uid is what the
   * matching provider's sign-in would find. Current erasure removes the uid in
   * the same write that marks the row, so only rows erased before #2226 can
   * match.
   *
   * No index spans the four fields, so this is check-then-write: two requests
   * for the same login landing at the same moment can both pass. Both need the
   * credential owner.
   *
   * #4430: `retired_password_uids` is asked too, once its index is attested
   * (RETIRED_PASSWORD_UIDS_INDEX_READY exactly `true`), and only after those
   * fields miss. Unlinking Google or Facebook removes only that field, so a
   * password login an email change retired can be left only in this list, and
   * linking it here would capture that sign-in the same way registration
   * would. The list is its own query, hinted to `user_retired_password_uids_v1`,
   * so a missing index fails the lookup instead of scanning users. The linking
   * account is left out, so a member can re-link a uid they themselves retired.
   * A failed lookup refuses the link. Until the flag is exactly `true` the list
   * is not asked. Phone history and LINE or Telegram ids are not this list.
   */
  async firebaseLoginHeldByAnotherAccount(
    userId: Types.ObjectId | string,
    firebaseUid: string,
    fields: readonly FirebaseLoginField[] = FIREBASE_LOGIN_FIELDS,
  ): Promise<boolean> {
    const holder = await this.userAccountPort.exists({
      _id: { $ne: userId },
      $or: UserService.firebaseLoginClauses(firebaseUid, fields),
    });
    if (holder) return true;
    if (!isRetiredPasswordUidsIndexReady()) return false;
    let retiredHolder: unknown;
    try {
      retiredHolder = await this.userAccountPort.exists(
        {
          _id: { $ne: userId },
          ...retiredPasswordUidFilter(firebaseUid),
        },
        RETIRED_PASSWORD_UIDS_INDEX.name,
      );
    } catch (error) {
      // The driver's message can quote the query, uid included, so only the
      // error's name is logged, as the registration lookup does.
      this.logger.error(
        `Retired password login lookup failed (${
          error instanceof Error ? error.name : 'unknown'
        }) (#4430)`,
      );
      throw new Error('The retired password login lookup failed (#4430).');
    }
    return Boolean(retiredHolder);
  }

  /**
   * #4430: whether any account, erased ones included, already holds this
   * Firebase login in a field that signs in with it (`FIREBASE_LOGIN_FIELDS`).
   * Registration asks before it makes an account whose `id_firebase` would be
   * this login: sign-in looks `id_firebase` up first, so that new account
   * would capture the holder's linked Google, Facebook or password sign-in.
   *
   * `firebase_phone_uids` is not asked: it is history, not a sign-in (see
   * `loginInUseByLiveAccount`), and a phone login moves with its number to
   * whoever holds the number now (#2803).
   *
   * `retired_password_uids` is asked too, once its index is attested
   * (RETIRED_PASSWORD_UIDS_INDEX_READY exactly `true`): unlinking Google or
   * Facebook removes only that field, so a password login an email change
   * retired can be left only in this list. It is its own query, hinted to
   * `user_retired_password_uids_v1`, so a missing index makes the lookup fail
   * instead of scanning users, and a failed lookup refuses the registration.
   * The sign-in link check asks this same list and leaves the linking account
   * out. Until the flag is exactly `true` neither check asks the list.
   */
  async firebaseLoginHeldByAnyAccount(firebaseUid: string): Promise<boolean> {
    const clauses = {
      $or: UserService.firebaseLoginClauses(firebaseUid),
    };
    // A stand-in caller passes only `userAccountPort` (and `logger`), so
    // this method calls no other method of `this`.
    const holder = await this.userAccountPort.exists(clauses);
    if (holder) return true;
    if (!isRetiredPasswordUidsIndexReady()) return false;
    let retiredHolder: unknown;
    try {
      const retired = retiredPasswordUidFilter(firebaseUid);
      retiredHolder = await this.userAccountPort.exists(
        retired,
        RETIRED_PASSWORD_UIDS_INDEX.name,
      );
    } catch (error) {
      // The driver's message can quote the query, uid included, so only the
      // error's name is logged, as the order-key search does.
      this.logger.error(
        `Retired password login lookup failed (${
          error instanceof Error ? error.name : 'unknown'
        }) (#4430)`,
      );
      throw new Error('The retired password login lookup failed (#4430).');
    }
    return Boolean(retiredHolder);
  }

  /**
   * Atomically claims one social identity (`id_google` / `id_facebook` /
   * `id_line` / `id_telegram`) for one user.
   *
   * Same contract as `claimVerifiedPhone`: each field carries a partial unique
   * index, so the DATABASE arbitrates two members racing to link the same
   * identity across API replicas. A check-then-write in the service cannot —
   * both replicas would read "free" and both would write. Those indexes are
   * per field, though: the same Firebase uid in a different field on another
   * account is checked before this, by {@link firebaseLoginHeldByAnotherAccount}.
   */
  async claimSocialIdentity(
    id: Types.ObjectId | string,
    field: 'id_google' | 'id_facebook' | 'id_line' | 'id_telegram',
    value: string,
  ) {
    try {
      return await this.writeUserById(
        id,
        { $set: { [field]: value } },
        { returnDocument: 'after', runValidators: true },
      );
    } catch (error) {
      if (this.duplicateKey(error)) {
        // Same coded conflict as the pre-check. A message-only ConflictException
        // reaches the client without a code the app can branch on (#4542).
        throw new ConflictException({
          code: 'SOCIAL_LINK_IDENTITY_TAKEN',
          message:
            'This account is already linked to another GoGoCash member. Sign in with that account, or unlink it there first.',
        });
      }
      throw error;
    }
  }

  /**
   * Drops a linked social identity. `$unset` rather than `$set: ''` so the
   * partial unique index (which only covers non-empty strings) stops tracking
   * the document entirely, and a later re-link cannot collide with its own
   * leftover empty value.
   */
  async releaseSocialIdentity(
    id: Types.ObjectId | string,
    field: 'id_google' | 'id_facebook' | 'id_line' | 'id_telegram',
  ) {
    return this.writeUserById(
      id,
      { $unset: { [field]: '' } },
      { returnDocument: 'after' },
    );
  }

  /**
   * Atomically bump `session_version`, revoking every token for this account
   * (#1880). Returns the new version, or null when the account does not exist.
   *
   * `$inc` rather than read-then-write on purpose: two concurrent "sign out
   * everywhere" calls that both read 2 and both write 3 would leave one caller
   * believing they had revoked when the version never moved past the tokens
   * they were trying to kill. It is also deliberately NOT routed through
   * `update()` — `session_version` is server-controlled and must never become
   * mass-assignable through an UpdateUserDto.
   */
  async incrementSessionVersion(
    id: Types.ObjectId,
    revokedAt: Date = new Date(),
  ): Promise<number | null> {
    // SEC-7: the revocation time rides on the same write as the version bump,
    // so the Firebase-token half of the revocation can never lag the JWT half.
    const updated = await this.writeUserById(
      id,
      {
        $inc: { session_version: 1 },
        $set: { sessions_revoked_at: revokedAt },
      },
      { returnDocument: 'after', lean: true },
    );
    const next = (updated as { session_version?: unknown } | null)
      ?.session_version;
    return typeof next === 'number' && Number.isSafeInteger(next) ? next : null;
  }

  async update(id: Types.ObjectId, updateUserDto: UpdateUserDto) {
    // delete updateUserDto.mobile; // prevent updating mobile directly;
    // Order matters: unwrap the legacy { data: {...} } envelope FIRST, THEN
    // canonicalise country — otherwise a wrapped payload writes raw 'Thailand'
    // into the ISO-2 migrated collection.
    // Value test, never presence (#5247 / #6106): `data` is declared on
    // UpdateUserDto, so swc makes it an own property even when the body left
    // it out. Only a truthy envelope unwraps.
    if (updateUserDto?.data) {
      updateUserDto = updateUserDto.data;
    }
    // #2812 — a blank email / mobile / verified_phone_e164 (for example
    // `doc.email || data.email` with both sides empty) is removed, never
    // written as '': production's UNIQUE sparse indexes treat '' as a key.
    return this.writeUserById(
      id,
      routeBlankContactsToUnset(
        withCanonicalCountry(updateUserDto) as Record<string, unknown>,
      ),
      { returnDocument: 'after' },
    );
  }

  /**
   * Self-service profile update for the authenticated user (PUT /user/profile).
   * Unlike admin `update()`, this is a user-facing write, so it must NOT trust
   * the request body wholesale — server-controlled fields (email_verified,
   * wallet_frozen, privilege, credit_*, referral_*, mobile, identity links)
   * would otherwise be mass-assignable. See SELF_EDITABLE_PROFILE_FIELDS.
   */
  async updateProfile(id: Types.ObjectId, updateUserDto: UpdateUserDto) {
    // Unwrap the legacy { data: {...} } envelope first (matches update()).
    let body: Record<string, unknown> = (updateUserDto ?? {}) as Record<
      string,
      unknown
    >;
    // Same value test as update() — body is the transformed UpdateUserDto.
    if (body?.data) {
      body = body.data as Record<string, unknown>;
    }
    // Fail-closed allowlist: drop every server-controlled / unknown field
    // before it can reach the document.
    const safe = validateCanonicalSelfEditableFields(
      pickSelfEditableFields(body),
    );
    return this.writeUserById(id, withCanonicalCountry(safe), {
      returnDocument: 'after',
    });
  }

  async uploadProfileAvatar(id: Types.ObjectId, file: Express.Multer.File) {
    const user = await this.readUserById(id);
    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    // Only delete the previous object when it is one of our own avatar
    // uploads. avatar_url once held client-supplied values (LINE sign-in), so
    // a foreign ref here must never turn an avatar upload into a delete of
    // someone else's slip, evidence or export.
    const avatar_url = await this.storedMediaService.replace(
      file,
      MEDIA_FOLDER.PROFILE_AVATARS,
      this.storedMediaService.isStoredInFolder(
        user.avatar_url,
        MEDIA_FOLDER.PROFILE_AVATARS,
      )
        ? user.avatar_url
        : undefined,
    );

    return this.writeUserById(id, { avatar_url }, { returnDocument: 'after' });
  }

  async streamProfileAvatar(id: Types.ObjectId, ref: string) {
    const user = await this.readUserById(id);
    if (!user?.avatar_url || user.avatar_url !== ref.trim()) {
      throw new UnauthorizedException('Avatar not found');
    }

    // The ref must also be an avatar object: matching avatar_url alone is not
    // enough, because avatar_url is not proof the object is an avatar.
    return this.storedMediaService.getReadableStream(ref, {
      folders: [MEDIA_FOLDER.PROFILE_AVATARS],
      legacyDriveIds: false,
    });
  }

  private readonly deletionLogger = new Logger('AccountDeletion');

  /** 30-day grace window before the anonymizing purge (Play soft-delete). */
  static readonly DELETION_GRACE_DAYS = ACCOUNT_DELETION_GRACE_DAYS;

  /**
   * #3113 decision 17 (founder, 30 Oct 2026): files the account-closure payout.
   * Set at boot by AccountClosurePayoutService (WithdrawModule): this module
   * cannot import WithdrawModule without a cycle (WithdrawModule > PointModule
   * > PartnerModule > UserModule). Unset in tests that do not set it.
   */
  private accountClosurePayout?: (userId: string) => Promise<unknown>;

  setAccountClosurePayout(handler: (userId: string) => Promise<unknown>): void {
    this.accountClosurePayout = handler;
  }

  /**
   * #5862 R-L6: rejects the member's still-unsent closure payout when they
   * cancel the deletion, so asking and then cancelling gives no fee-free
   * withdrawal. Set at boot by AccountClosurePayoutService, for the same
   * module-cycle reason as `accountClosurePayout`. Unset in tests that do not
   * set it.
   */
  private accountClosurePayoutCancel?: (userId: string) => Promise<unknown>;

  setAccountClosurePayoutCancel(
    handler: (userId: string) => Promise<unknown>,
  ): void {
    this.accountClosurePayoutCancel = handler;
  }

  /**
   * #5862 review round 1, L-6: takes back every still-unsent closure payout
   * whose deletion was cancelled, for a cancel whose own reject failed. Set at
   * boot by AccountClosurePayoutService, for the same module-cycle reason;
   * run by the daily deletion run (`purgeDueAccountDeletions`). Unset in tests
   * that do not set it.
   */
  private accountClosurePayoutSweep?: () => Promise<unknown>;

  setAccountClosurePayoutSweep(handler: () => Promise<unknown>): void {
    this.accountClosurePayoutSweep = handler;
  }

  /**
   * The deletion request waits for the filing: usually a few seconds, and at
   * worst about two minutes of transaction retries while another withdrawal
   * by the same member holds its lock. The payout never fails the deletion:
   * the schedule is already written, and every error is caught here (#3113
   * slice 2, review LOW 1). The error log carries the error class and
   * `userRef`, the last 6 characters of the member id, as the withdrawal ops
   * alerts do (review LOW 4); never an email, a phone number or a name.
   */
  private async runAccountClosurePayout(userId: string): Promise<void> {
    const handler = this.accountClosurePayout;
    if (!handler) return;
    const userRef = String(userId).slice(-6);
    try {
      await handler(userId);
    } catch (error) {
      this.deletionLogger.error(
        `Account closure payout failed: ${
          error instanceof Error ? error.name : 'unknown error'
        } userRef=${userRef}`,
      );
    }
  }

  async requestAccountDeletion(id: string, now: Date = new Date()) {
    const update = accountDeletionRequestUpdate(now);
    const scheduledFor = update.deletion_scheduled_for;
    const updated = await this.userAccountPort.modifyOne(
      // Only untouched accounts transition; a repeat request must not push
      // the purge date out indefinitely. The admin "Delete personal data"
      // action uses the same rule (#4066, account-deletion-schedule.ts).
      accountDeletionRequestFilter(new Types.ObjectId(id)),
      update,
      { returnDocument: 'after' },
    );
    if (updated) {
      if (this.analytics) {
        this.analytics
          .capture(
            'data_deletion_requested',
            { userId: id, distinctId: id, platform: 'api' },
            {
              request_id: String(updated._id ?? id),
              scope: 'account',
            },
          )
          .catch((error: unknown) =>
            this.logger.error(
              `Analytics emit failed for data_deletion_requested: ${
                error instanceof Error ? error.name : 'unknown error'
              }`,
            ),
          );
      }
      // #3113 decision 17: on closure, file the Confirmed balance as one
      // fee-free bank withdrawal. After the schedule is written; never fails it.
      await this.runAccountClosurePayout(id);
      return {
        deletionScheduledFor:
          (updated.deletion_scheduled_for as Date | null | undefined) ??
          scheduledFor,
      };
    }

    // Already pending (or unknown id) — surface the existing schedule.
    const [pending] = await this.userAccountPort.findFirst({
      _id: new Types.ObjectId(id),
    });
    const pendingSchedule = pending?.deletion_scheduled_for as
      Date | null | undefined;
    if (!pendingSchedule) {
      throw new UnauthorizedException('User not found');
    }
    // A repeat request retries a payout that failed or was not filed yet; the
    // payout itself files at most one per account.
    await this.runAccountClosurePayout(id);
    return { deletionScheduledFor: pendingSchedule };
  }

  async cancelAccountDeletion(id: string) {
    // #4336 review round 2 (MR2-1, L-b): one write to the member rows. A
    // closed account whose deletion follows this one
    // (`deletion_follows_user_id`) is not touched here: the nightly purge
    // takes its stamp back once it sees this account is no longer being
    // deleted, and a closed account's own deletion stays its own (founder
    // answer 3 B).
    const restored = await this.userAccountPort.modifyOne(
      // Once purged there is nothing to restore.
      { _id: new Types.ObjectId(id), anonymized_at: null },
      { deletion_requested_at: null, deletion_scheduled_for: null },
      { returnDocument: 'after' },
    );
    // #5862 R-L6: after the deletion is cleared, reject the closure payout
    // the request filed while it is still unsent. A closure payout files only
    // while the deletion is pending on the locked member row, so a filing
    // that races this cancel either sees it and files nothing, or commits
    // first and is rejected here.
    if (restored) await this.runAccountClosurePayoutCancel(id);
    return { cancelled: true };
  }

  /**
   * #5862 R-L6: never fails the cancel, which is already written. The error
   * log carries the error class and `userRef`, as the filing's does. Review
   * round 1, L-6: a payout left filed here is taken back by the next daily
   * deletion run (`runAccountClosurePayoutSweep`).
   */
  private async runAccountClosurePayoutCancel(userId: string): Promise<void> {
    const handler = this.accountClosurePayoutCancel;
    if (!handler) return;
    try {
      await handler(userId);
    } catch (error) {
      this.deletionLogger.error(
        `Account closure payout cancel failed: ${
          error instanceof Error ? error.name : 'unknown error'
        } userRef=${String(userId).slice(-6)}`,
      );
    }
  }

  /**
   * Daily anonymizing purge. Deletes the Firebase credential first — if that
   * fails (transient), the user is skipped and retried on the next run so we
   * never orphan a live credential against an anonymized record. PII fields
   * are blanked; the doc (and financial history keyed on _id) survives.
   *
   * The purge also RELEASES the MyCashback authorisation grant (#810). That is
   * not a financial record — `withdraws` already holds the immutable history of
   * what moved, stamped with the `mycashback_id` set each row settled against,
   * and none of it is touched here. `mycashback_linked_ids` is a standing
   * permission to move money in the future, and it is enforced by the GLOBAL
   * unique index `uniq_user_mycashback_linked_id`: at most one user may hold a
   * given MyCashback account. Since there is no unlink flow anywhere in the
   * monorepo (the audited backfill is the only writer), leaving the grant on a
   * purged document makes a dead account squat a live MyCashback account
   * permanently — the real owner can never be linked without DB surgery, and
   * `PdpaGatherService.findMyCashbacks` would keep resolving that account's rows
   * from an anonymized user. Releasing it is also what anonymization means.
   *
   * Deduction stays correct after the release because the balance side is scoped
   * BY ACCOUNT, not by user: `checkWithdrawMyCashback` sums the withdraws
   * carrying each `mycashback_id`, whoever they were booked under. So money this
   * user already drew is still deducted from whoever is linked next.
   *
   * #6358 Part 2 D: the run carries the scheduler write fence, captured once
   * here, when it starts. Only the closure payout sweep's rejects check it
   * (the first write of each transaction, account-closure-payout-cancel.ts),
   * so after a takeover the sweep writes nothing more and ends. The erasure
   * steps write outside any transaction and check nothing. With
   * SCHEDULER_LOCK_ENABLED not exactly `1` the fence is null, and the run
   * writes as before.
   */
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async purgeDueAccountDeletionsCron() {
    if (!isLegacyCronEnabled()) return;
    const purged = await runWithWriteFence(captureSchedulerFence(), () =>
      this.purgeDueAccountDeletions(new Date()),
    );
    if (purged > 0) {
      this.deletionLogger.log(
        `Anonymized ${purged} account(s) past the grace window`,
      );
    }
  }

  /**
   * #2781 — whether `id_firebase` names a real Firebase login at all. LINE,
   * Telegram, MiniPay and email-code sign-ins store a stand-in minted by our
   * own auth code (`line_…`, `telegram_…`, `minipay:…`, `email_<address>`).
   * There is nothing at Google to remove for those, and queuing one for retry
   * would keep a LINE id, a wallet or an email address on an erased row.
   * `email_` is checked here because `isSyntheticFirebaseId` predates it and
   * also drives the unlink guard, which this fix does not touch.
   */
  private static hasFirebaseLogin(idFirebase: string | undefined): boolean {
    const value = idFirebase?.trim() ?? '';
    return (
      !isSyntheticFirebaseId(value) &&
      !value.startsWith('email_') &&
      !value.startsWith('deleted:')
    );
  }

  /**
   * #2800 — every Firebase login on the account: the main one, plus any
   * Google, Facebook or email-password login linked from Profile. Each linked
   * one is a separate login at Google holding that provider's email, name and
   * photo. Stand-ins are left out; the same uid is never listed twice.
   *
   * #2803 — plus the phone logins kept since #2803. Each phone check signs in
   * to Firebase as a login of its own, holding the number.
   */
  private static firebaseLoginsOf(user: {
    id_firebase?: string;
    id_google?: string;
    id_facebook?: string;
    id_password?: string;
    firebase_phone_uids?: string[];
  }): string[] {
    const logins = [
      ...FIREBASE_LOGIN_FIELDS.map((field) => user[field]),
      // #2803 — phone logins, kept apart: they are not a sign-in method.
      ...(Array.isArray(user.firebase_phone_uids)
        ? user.firebase_phone_uids
        : []),
    ]
      .filter((uid): uid is string => typeof uid === 'string')
      .map((uid) => uid.trim())
      .filter((uid) => UserService.hasFirebaseLogin(uid));
    return [...new Set(logins)];
  }

  /**
   * Logins that must survive into `firebase_uids_pending_delete` on anonymize
   * (or be tried tonight): live fields, phone-found uids, #3664 email-change
   * queue, and the legacy single marker. Soft-skip and the keyed removal path
   * share this so a soft-skip cannot overwrite a queued uid.
   */
  private static queuedFirebaseLoginsOf(
    user: {
      id_firebase?: string;
      id_google?: string;
      id_facebook?: string;
      id_password?: string;
      firebase_phone_uids?: string[];
      firebase_uids_pending_delete?: string[];
      firebase_uid_pending_delete?: string;
    },
    foundByPhone: readonly string[] = [],
  ): string[] {
    const legacy =
      typeof user.firebase_uid_pending_delete === 'string'
        ? user.firebase_uid_pending_delete.trim()
        : '';
    return [
      ...new Set(
        [
          ...UserService.firebaseLoginsOf(user),
          ...foundByPhone,
          ...(Array.isArray(user.firebase_uids_pending_delete)
            ? user.firebase_uids_pending_delete
            : []),
          legacy,
        ]
          .filter((uid): uid is string => typeof uid === 'string')
          .map((uid) => uid.trim())
          .filter((uid) => UserService.hasFirebaseLogin(uid)),
      ),
    ];
  }

  /**
   * Numbers to hold in `firebase_phones_pending_lookup`: extras from tonight
   * (verified number on soft-skip, or a lookup that could not finish) unioned
   * with any number already queued, so a rewrite cannot drop one.
   */
  private static queuedPhonesPendingLookupOf(
    user: { firebase_phones_pending_lookup?: string[] },
    extra: readonly string[] = [],
  ): string[] {
    return [
      ...new Set(
        [
          ...extra,
          ...(Array.isArray(user.firebase_phones_pending_lookup)
            ? user.firebase_phones_pending_lookup
            : []),
        ]
          .filter((phone): phone is string => typeof phone === 'string')
          .map((phone) => phone.trim())
          .filter((phone) => phone.length > 0),
      ),
    ];
  }

  /**
   * Firebase / Admin SDK error code for logs. Non-PII: code only, never the
   * message (messages can carry a phone number or email).
   */
  private static firebaseErrorCode(error: unknown): string {
    const code = (error as { code?: string | number })?.code;
    if (typeof code === 'string' && code.length > 0) return code;
    if (typeof code === 'number') return String(code);
    return error instanceof Error ? error.name : 'unknown_error';
  }

  /**
   * Removes a Firebase login. True when the login is gone — including when it
   * was already gone — so the caller can tell "done" from "try again".
   *
   * #2798 / GGC-774 — "not found" in the current project is not proof it is
   * gone when a cutover secondary project is configured. That project may
   * still hold the login; without FIREBASE_SECONDARY_SERVICE_ACCOUNT_JSON the
   * item stays pending (reason=secondary_credential_missing). Only when no
   * secondary project is configured does primary not-found mean done.
   */
  private async removeFirebaseLogin(
    firebaseUid: string,
    userIdHex: string,
  ): Promise<boolean> {
    const isGone = (error: unknown) =>
      (error as { code?: string })?.code === 'auth/user-not-found';
    try {
      await getAdminAuth().deleteUser(firebaseUid);
      return true;
    } catch (error) {
      if (!isGone(error)) {
        this.deletionLogger.error(
          `Firebase login removal failed for user ${userIdHex} reason=${UserService.firebaseErrorCode(error)} — retrying next run`,
        );
        return false;
      }
    }
    try {
      const secondary = resolvePrivilegedSecondaryAdminAuth();
      if (secondary.status === 'missing_credential') {
        this.deletionLogger.error(
          `Firebase login removal deferred for user ${userIdHex} reason=secondary_credential_missing — retrying next run`,
        );
        return false;
      }
      if (secondary.status === 'none') return true;
      await secondary.auth.deleteUser(firebaseUid);
      return true;
    } catch (error) {
      if (isGone(error)) return true;
      this.deletionLogger.error(
        `Firebase login removal failed in the old (cutover) project for user ${userIdHex} reason=${UserService.firebaseErrorCode(error)} — retrying next run`,
      );
      return false;
    }
  }

  /**
   * A live account may sign in with this login: the person signed up again
   * with it while it waited for removal, or linked it onto the erased account
   * from their other one. Removing it would lock that account out and orphan
   * its balance.
   */
  private async loginOwnedByLiveAccount(
    erasedUserId: unknown,
    firebaseUid: string,
  ): Promise<boolean> {
    const owner = await this.userAccountPort.exists({
      _id: { $ne: erasedUserId },
      anonymized_at: null,
      $or: UserService.firebaseLoginClauses(firebaseUid),
    });
    return Boolean(owner);
  }

  /** What Firebase stores a phone number as. */
  private static readonly E164_PHONE = /^\+[1-9]\d{7,14}$/;

  /**
   * The forms `mobile` may hold this number in: E.164, and the Thai national
   * form older accounts were stored with. Phone sign-in finds an account by
   * the same forms (`phoneLoginLookupCandidates` in auth.service.ts).
   */
  private static mobileFormsOf(phoneE164: string): string[] {
    return /^\+66\d{8,9}$/.test(phoneE164)
      ? [phoneE164, `0${phoneE164.slice(3)}`]
      : [phoneE164];
  }

  /**
   * #2803 — the number this account's Firebase phone logins hold.
   *
   * Before `verified_phone_e164` existed (640c3bc16, 2026-07-15) it was only in
   * `mobile`, and nothing copied it across: the Profile check saved it there in
   * E.164, and phone sign-in found older Thai accounts by their national form
   * without rewriting it. So `mobile` stands in, in either form. An admin can
   * also change `mobile` without a check, which is why it is not used once
   * `verified_phone_e164` is set; any login it finds still goes through the
   * live-account checks.
   */
  private static verifiedNumberOf(user: {
    verified_phone_e164?: string;
    mobile?: string;
  }): string | undefined {
    const verified =
      typeof user.verified_phone_e164 === 'string'
        ? user.verified_phone_e164.trim()
        : '';
    if (verified) return verified;
    const mobile = typeof user.mobile === 'string' ? user.mobile.trim() : '';
    if (UserService.E164_PHONE.test(mobile)) return mobile;
    return /^0\d{8,9}$/.test(mobile) ? `+66${mobile.slice(1)}` : undefined;
  }

  /**
   * #2803 — whether a live account verifies with this number now, or holds it
   * in `mobile` in a form phone sign-in would find it by. Both fields are
   * unique.
   */
  private async numberHeldByLiveAccount(
    erasedUserId: unknown,
    phone: string,
  ): Promise<boolean> {
    const holder = await this.userAccountPort.exists({
      _id: { $ne: erasedUserId },
      anonymized_at: null,
      $or: [
        { verified_phone_e164: phone },
        { mobile: { $in: UserService.mobileFormsOf(phone) } },
      ],
    });
    return Boolean(holder);
  }

  /**
   * #2803 — the number a login holds at Google, from whichever project has
   * the login. '' when it holds none or is gone from both. When a cutover
   * project is configured without a privileged key, throws with
   * reason=secondary_credential_missing so the caller keeps the item pending
   * (GGC-774).
   */
  private async numberOnLogin(firebaseUid: string): Promise<string> {
    const isGone = (error: unknown) =>
      (error as { code?: string })?.code === 'auth/user-not-found';
    try {
      return (await getAdminAuth().getUser(firebaseUid)).phoneNumber ?? '';
    } catch (error) {
      if (!isGone(error)) throw error;
    }
    const secondary = resolvePrivilegedSecondaryAdminAuth();
    if (secondary.status === 'missing_credential') {
      throw Object.assign(new Error('secondary credential missing'), {
        code: 'secondary_credential_missing',
      });
    }
    if (secondary.status === 'none') return '';
    try {
      return (await secondary.auth.getUser(firebaseUid)).phoneNumber ?? '';
    } catch (error) {
      if (isGone(error)) return '';
      throw error;
    }
  }

  /**
   * Whether a live account still depends on this login: it signs in with it,
   * or (#2803) the login holds the number that account verifies with now.
   * Firebase keeps one login per number, so when a number moves to another
   * account its login goes with it.
   *
   * `firebase_phone_uids` is deliberately not asked. It is history, not a
   * sign-in: it only grows, and another account listing a login says nothing
   * about who uses it now.
   */
  private async loginInUseByLiveAccount(
    erasedUserId: unknown,
    firebaseUid: string,
  ): Promise<boolean> {
    if (await this.loginOwnedByLiveAccount(erasedUserId, firebaseUid)) {
      return true;
    }
    const phone = await this.numberOnLogin(firebaseUid);
    if (!UserService.E164_PHONE.test(phone)) return false;
    return this.numberHeldByLiveAccount(erasedUserId, phone);
  }

  /**
   * #2803 — the Firebase logins holding this number, in the current project
   * and in the old one when it is set up. Before #2803 the ids of phone logins
   * were never kept, so the verified number is the only way to find them.
   * Firebase keeps one login per number in each project.
   *
   * `phoneLeft` is set when Google could not be asked, so the caller holds the
   * number and asks again next run. Logins found before that are still
   * returned and go tonight.
   */
  private async phoneLoginsOf(
    erasedUserId: unknown,
    verifiedPhone: string | undefined,
    userIdHex: string,
  ): Promise<{ found: string[]; phoneLeft?: string }> {
    const phone = typeof verifiedPhone === 'string' ? verifiedPhone.trim() : '';
    // No login can hold a number Firebase would not store.
    if (!UserService.E164_PHONE.test(phone)) return { found: [] };

    // An erased account releases its number. A live account that verified it
    // since signs in with the login that holds it, so that login is theirs.
    try {
      if (await this.numberHeldByLiveAccount(erasedUserId, phone)) {
        this.deletionLogger.warn(
          `The number of user ${userIdHex} now belongs to a live account — its phone login is left in place`,
        );
        return { found: [] };
      }
    } catch (error) {
      this.deletionLogger.error(
        `Could not check who holds the number of user ${userIdHex} reason=${UserService.firebaseErrorCode(error)} — held for the next run`,
      );
      return { found: [], phoneLeft: phone };
    }

    const loginHolding = async (auth: {
      getUserByPhoneNumber(phoneNumber: string): Promise<{ uid: string }>;
    }) => {
      try {
        return (await auth.getUserByPhoneNumber(phone)).uid;
      } catch (error) {
        if ((error as { code?: string })?.code === 'auth/user-not-found') {
          return undefined;
        }
        throw error;
      }
    };

    const found: string[] = [];
    try {
      // The current project first. Starting the old project's Firebase app
      // before the default one would stop the default from ever starting.
      const current = await loginHolding(getAdminAuth());
      if (current) found.push(current);
    } catch (error) {
      this.deletionLogger.error(
        `Firebase phone login lookup failed for user ${userIdHex} reason=${UserService.firebaseErrorCode(error)} — held for the next run`,
      );
      return { found, phoneLeft: phone };
    }
    try {
      // GGC-774: secondary project named without a key → hold the number; the
      // login may still live only on cutover. No secondary project → done.
      const secondary = resolvePrivilegedSecondaryAdminAuth();
      if (secondary.status === 'missing_credential') {
        this.deletionLogger.error(
          `Firebase phone login lookup deferred for user ${userIdHex} reason=secondary_credential_missing — held for the next run`,
        );
        return { found, phoneLeft: phone };
      }
      if (secondary.status === 'ready') {
        const old = await loginHolding(secondary.auth);
        if (old) found.push(old);
      }
    } catch (error) {
      this.deletionLogger.error(
        `Firebase phone login lookup failed in the old (cutover) project for user ${userIdHex} reason=${UserService.firebaseErrorCode(error)} — held for the next run`,
      );
      return { found, phoneLeft: phone };
    }
    return { found };
  }

  /**
   * Removes every login on an account being erased. Returns the ones to try
   * again next run.
   *
   * A login on this account can be the one another live account signs in
   * with: Google/Facebook linking checked only the same field until #2804, and
   * registration (`signInFirebase`) still checks only `id_firebase` and the
   * token provider's own field. That one is left alone. When the check itself
   * fails the login is queued, never removed on a guess: the retry asks again
   * before it removes anything.
   *
   * `foundByPhone` (#2803) are the logins that hold the account's number,
   * which go through the same check.
   */
  private async removeFirebaseLoginsOf(
    user: {
      _id: unknown;
      id_firebase?: string;
      id_google?: string;
      id_facebook?: string;
      id_password?: string;
      firebase_phone_uids?: string[];
      firebase_uids_pending_delete?: string[];
      firebase_uid_pending_delete?: string;
    },
    userIdHex: string,
    foundByPhone: string[],
  ): Promise<string[]> {
    const loginsLeft: string[] = [];
    // #3664 + legacy marker: anonymize replaces the queue with what is left
    // here, so every already-queued uid must be tried (or kept) tonight.
    const logins = UserService.queuedFirebaseLoginsOf(user, foundByPhone);
    for (const firebaseUid of logins) {
      let usedElsewhere: boolean;
      try {
        usedElsewhere = await this.loginInUseByLiveAccount(
          user._id,
          firebaseUid,
        );
      } catch (error) {
        this.deletionLogger.error(
          `Could not check who else uses a login of user ${userIdHex} reason=${UserService.firebaseErrorCode(error)} — queued for the next run`,
        );
        loginsLeft.push(firebaseUid);
        continue;
      }
      if (usedElsewhere) {
        this.deletionLogger.warn(
          `A login of user ${userIdHex} is also used by a live account — left in place`,
        );
        continue;
      }
      if (!(await this.removeFirebaseLogin(firebaseUid, userIdHex))) {
        loginsLeft.push(firebaseUid);
      }
    }
    return loginsLeft;
  }

  /**
   * #2781 / #2800 — retries the logins of accounts already erased while Google
   * was unreachable. Returns how many logins are still waiting.
   *
   * #2803 — and the numbers Google could not be asked about. The logins found
   * for a number join the queued ones, and the number is then dropped.
   */
  private async retryPendingFirebaseLoginRemovals(
    tally?: ErasureTally,
  ): Promise<number> {
    const pending = await this.userAccountPort.findMany(
      {
        $or: [
          { 'firebase_uids_pending_delete.0': { $exists: true } },
          // Queued by #2799 before the list existed.
          { firebase_uid_pending_delete: { $type: 'string' } },
          { 'firebase_phones_pending_lookup.0': { $exists: true } },
        ],
      },
      {
        firebase_uids_pending_delete: 1,
        firebase_uid_pending_delete: 1,
        firebase_phones_pending_lookup: 1,
        id_firebase: 1,
        id_google: 1,
        id_facebook: 1,
        id_password: 1,
      },
    );

    if (pending.length > 0 && !hasFirebasePrivilegedCredential()) {
      // Soft-skip: money crons keep running; only login removal is disabled.
      // Leave every pending marker untouched for the next run with a key.
      this.deletionLogger.error(
        `Firebase login removal skipped: FIREBASE_SERVICE_ACCOUNT_JSON unset reason=missing_credential pending_accounts=${pending.length}`,
      );
      if (tally) tally.loginRemovalReason = 'missing_credential';
      let held = 0;
      for (const user of pending) {
        const legacy =
          typeof user.firebase_uid_pending_delete === 'string'
            ? user.firebase_uid_pending_delete.trim()
            : '';
        const queued = [
          ...new Set(
            [...(user.firebase_uids_pending_delete ?? []), legacy].filter(
              (uid) => typeof uid === 'string' && uid.length > 0,
            ),
          ),
        ];
        const phones = [
          ...new Set(
            (user.firebase_phones_pending_lookup ?? []).filter(
              (phone) => typeof phone === 'string' && phone.length > 0,
            ),
          ),
        ];
        held += queued.length + phones.length;
      }
      return held;
    }

    let stillPending = 0;
    for (const user of pending) {
      const legacy =
        typeof user.firebase_uid_pending_delete === 'string'
          ? user.firebase_uid_pending_delete.trim()
          : '';
      const queuedLogins = [
        ...new Set(
          [...(user.firebase_uids_pending_delete ?? []), legacy].filter(
            (uid) => typeof uid === 'string' && uid.length > 0,
          ),
        ),
      ];
      const heldPhones = [
        ...new Set(
          (user.firebase_phones_pending_lookup ?? []).filter(
            (phone) => typeof phone === 'string' && phone.length > 0,
          ),
        ),
      ];
      if (queuedLogins.length === 0 && heldPhones.length === 0) continue;

      const userIdHex = String(user._id);
      try {
        const phonesLeft: string[] = [];
        const foundByPhone: string[] = [];
        for (const phone of heldPhones) {
          const lookup = await this.phoneLoginsOf(user._id, phone, userIdHex);
          foundByPhone.push(...lookup.found);
          if (lookup.phoneLeft) phonesLeft.push(lookup.phoneLeft);
        }
        const queued = [...new Set([...queuedLogins, ...foundByPhone])];

        // #3664: an email change queues the old address's password login on a
        // LIVE account. If that account signs in with the login again, it is in
        // use: leave it at Google and stop queueing it. An erased row names no
        // login any more, so this never matches one.
        const ownLogins = new Set(UserService.firebaseLoginsOf(user));
        const remaining: string[] = [];
        for (const uid of queued) {
          if (ownLogins.has(uid)) {
            this.deletionLogger.warn(
              `A pending login of user ${userIdHex} is that account's own login again, left in place and no longer queued`,
            );
            continue;
          }
          // Each login on its own: the check now reads from Google, and one
          // login it cannot read must not hold back the others.
          let inUse: boolean;
          try {
            inUse = await this.loginInUseByLiveAccount(user._id, uid);
          } catch (error) {
            this.deletionLogger.error(
              `Could not check who else uses a pending login of erased user ${userIdHex} reason=${UserService.firebaseErrorCode(error)} — kept for the next run`,
            );
            remaining.push(uid);
            continue;
          }
          if (inUse) {
            this.deletionLogger.warn(
              `A pending login for erased user ${userIdHex} now belongs to a live account — left in place, no longer queued`,
            );
            continue;
          }
          if (!(await this.removeFirebaseLogin(uid, userIdHex))) {
            remaining.push(uid);
          }
        }

        // Nothing went, no number was answered, and there is no old marker to
        // fold in: leave the row.
        if (
          remaining.length === queued.length &&
          foundByPhone.length === 0 &&
          phonesLeft.length === heldPhones.length &&
          !legacy
        ) {
          stillPending += remaining.length + phonesLeft.length;
          continue;
        }
        const $set: Record<string, string[]> = {};
        const $unset: Record<string, ''> = { firebase_uid_pending_delete: '' };
        if (remaining.length > 0) $set.firebase_uids_pending_delete = remaining;
        else $unset.firebase_uids_pending_delete = '';
        if (heldPhones.length > 0) {
          if (phonesLeft.length > 0) {
            $set.firebase_phones_pending_lookup = phonesLeft;
          } else {
            $unset.firebase_phones_pending_lookup = '';
          }
        }
        await this.userAccountPort.updateOne(
          { _id: user._id },
          Object.keys($set).length > 0 ? { $set, $unset } : { $unset },
        );
        stillPending += remaining.length + phonesLeft.length;
      } catch (error) {
        // Nothing irreversible is left half-done: the next run asks again and
        // finds each login gone, owned, or still waiting.
        this.deletionLogger.error(
          `Pending login retry failed for user ${userIdHex} reason=${UserService.firebaseErrorCode(error)} — retrying next run`,
        );
        stillPending += queuedLogins.length + heldPhones.length;
      }
    }
    return stillPending;
  }

  /**
   * #4336 slice C: which merged (closed) accounts the nightly purge erases,
   * and after which account. Review rounds 1 and 2 (money M2, L4, MR2-1,
   * L-a, L-b) and the founder's answer 3 B of 1 Nov 2026:
   *
   * - Erasing a KEPT account erases the closed accounts merged into it
   *   (straight or along a chain), each only AFTER the kept account's
   *   anonymizing write succeeded in this run. They are found by `_id` from
   *   the kept account's `merged_account_ids` (the merge writes it), never by
   *   a scan. One with no deletion of its own is stamped due first, marked
   *   `deletion_follows_user_id: <kept>`, so a run that stops in between finds
   *   it again; one with its own deletion keeps its stamp untouched.
   * - A closed account due with that mark waits for its kept account: it is
   *   erased once that account is anonymized, waits while that account's
   *   deletion is pending, and has its stamp taken back once that deletion
   *   was cancelled. So a cancel on the kept account needs no cascade.
   * - A closed account due on its own (no mark: an admin deleted it) is
   *   erased alone and never schedules the kept account (answer 3 B).
   * - Pointers are read raw. A due account whose pointer is malformed is not
   *   erased tonight: logged by id only and counted in the nightly alert.
   *
   * Money records stay, as for every erasure.
   */
  private async mergedErasurePlan(
    due: UserRow[],
    now: Date,
  ): Promise<{
    queue: UserRow[];
    /** Merged account id → the kept account id it must wait for tonight. */
    waitsFor: Map<string, string>;
    /** Account ids not erased tonight: a malformed pointer, or a read that failed. */
    refused: Set<string>;
    /**
     * Review round 3 MR3-1: kept accounts kept out of tonight's run because
     * their closed accounts could not be read or stamped. Counted in the
     * nightly alert; the next run retries each with its list.
     */
    deferred: Set<string>;
  }> {
    const waitsFor = new Map<string, string>();
    const refused = new Set<string>();
    const deferred = new Set<string>();
    if (due.length === 0) return { queue: [], waitsFor, refused, deferred };

    const links = await this.userAccountPort.findManyLean(
      { _id: { $in: due.map((user) => user._id) } },
      {
        _id: 1,
        merged_into_user_id: 1,
        merged_account_ids: 1,
        deletion_follows_user_id: 1,
      },
    );
    const linkOf = new Map(links.map((link) => [String(link._id), link]));
    const roots: UserRow[] = [];
    const mergedDue: UserRow[] = [];
    for (const user of due) {
      const pointer = readMergedPointer(
        linkOf.get(String(user._id))?.merged_into_user_id,
      );
      (pointer.state === 'none' ? roots : mergedDue).push(user);
    }
    const rootIds = new Set(roots.map((user) => String(user._id)));
    const dueIds = new Set(due.map((user) => String(user._id)));
    const readByIds = async (ids: Types.ObjectId[]) =>
      (await this.userAccountPort.findManyLean(
        { _id: { $in: ids } },
        MERGED_LIST_PROJECTION,
      )) as MergedListRow[];

    // Down the link: the closed accounts each due kept account lists.
    const withRoot = new Map<string, UserRow[]>();
    const stamped = new Map<string, Types.ObjectId[]>();
    for (const root of roots) {
      const rootHex = String(root._id);
      const listed = linkOf.get(rootHex)?.merged_account_ids;
      if (!Array.isArray(listed) || listed.length === 0) continue;
      try {
        const closed = (
          await closedAccountsOf(
            { _id: root._id, merged_account_ids: listed },
            readByIds,
            (listedId, listedBy) =>
              this.deletionLogger.error(
                `Account ${listedId} is listed as merged into ${listedBy} but does not point there; not erased with it (#4336)`,
              ),
          )
        ).filter((row) => !dueIds.has(String(row._id)));
        if (closed.length === 0) continue;
        for (const row of closed) {
          if (row.deletion_requested_at != null) continue;
          await this.userAccountPort.updateOne(
            { _id: row._id, anonymized_at: null, deletion_requested_at: null },
            {
              $set: {
                deletion_requested_at: now,
                deletion_scheduled_for: now,
                deletion_follows_user_id: root._id,
              },
            },
          );
          stamped.set(rootHex, [
            ...(stamped.get(rootHex) ?? []),
            new Types.ObjectId(String(row._id)),
          ]);
        }
        const accounts = (await this.userAccountPort.findMany({
          _id: { $in: closed.map((row) => row._id) },
          anonymized_at: null,
        })) as UserRow[];
        withRoot.set(rootHex, accounts);
      } catch (error) {
        // Review round 3 MR3-1: erasing the kept account now would leave a
        // closed account nothing ever looks at again (the kept account is no
        // longer due once erased). So the kept account waits too.
        deferred.add(rootHex);
        withRoot.delete(rootHex);
        this.deletionLogger.error(
          `Merged-account lookup failed for account ${rootHex}; it is not erased tonight, and is retried with its merged accounts next run (#4336)`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }

    // A kept account whose deletion was cancelled since the due read above:
    // the stamps written for it are taken back, and neither is erased.
    const cancelled = new Set<string>();
    for (const rootHex of withRoot.keys()) {
      try {
        if (!(await this.deletionStillPending(rootHex))) {
          cancelled.add(rootHex);
          await this.takeBackFollowerStamps(
            stamped.get(rootHex) ?? [],
            rootHex,
          );
          this.deletionLogger.warn(
            `Deletion of account ${rootHex} was cancelled during the run; it and its merged accounts are not erased (#4336)`,
          );
        }
      } catch (error) {
        // Review round 3 MR3-2: fail closed for this kept account only.
        deferred.add(rootHex);
        this.deletionLogger.error(
          `Re-checking the deletion of account ${rootHex} failed; it and its merged accounts are retried next run (#4336)`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }

    const downTheLink: UserRow[] = [];
    for (const [rootHex, accounts] of withRoot) {
      if (cancelled.has(rootHex) || deferred.has(rootHex)) continue;
      for (const account of accounts) {
        waitsFor.set(String(account._id), rootHex);
        this.deletionLogger.log(
          `Erasing merged account ${String(account._id)} after the account it was merged into, ${rootHex} (#4336)`,
        );
        downTheLink.push(account);
      }
    }

    // Closed accounts due themselves: as their kept account's followers, or
    // on their own (founder answer 3 B).
    const mergedQueue: UserRow[] = [];
    for (const user of mergedDue) {
      const userIdHex = String(user._id);
      const link = linkOf.get(userIdHex);
      if (readMergedPointer(link?.merged_into_user_id).state === 'malformed') {
        refused.add(userIdHex);
        mergedQueue.push(user);
        this.deletionLogger.error(
          `Merged account ${userIdHex} is not erased: its merge link cannot be followed (malformed) — needs engineering (#4336)`,
        );
        continue;
      }
      const follows = storedObjectId(link?.deletion_follows_user_id);
      if (!follows) {
        mergedQueue.push(user);
        continue;
      }
      const followsHex = follows.toHexString();
      if (deferred.has(followsHex)) {
        // Its kept account waits for next run; so does it.
        waitsFor.set(userIdHex, followsHex);
        mergedQueue.push(user);
        continue;
      }
      if (rootIds.has(followsHex) && !cancelled.has(followsHex)) {
        waitsFor.set(userIdHex, followsHex);
        mergedQueue.push(user);
        continue;
      }
      // Review round 3 MR3-2: each follower's own reads and writes fail
      // only that follower, which is refused tonight and counted.
      try {
        const kept = await this.userAccountPort.findByIdLean(follows, {
          deletion_scheduled_for: 1,
          anonymized_at: 1,
        });
        if (kept?.anonymized_at) {
          mergedQueue.push(user);
          continue;
        }
        if (kept?.deletion_scheduled_for && !cancelled.has(followsHex)) {
          this.deletionLogger.log(
            `Merged account ${userIdHex} waits for account ${followsHex}, whose deletion is not due yet (#4336)`,
          );
          continue;
        }
        await this.takeBackFollowerStamps([user._id], followsHex);
        this.deletionLogger.warn(
          `Merged account ${userIdHex} is not erased: the deletion of account ${followsHex}, which it follows, was cancelled (#4336)`,
        );
      } catch (error) {
        refused.add(userIdHex);
        mergedQueue.push(user);
        this.deletionLogger.error(
          `Merged account ${userIdHex} is not erased tonight: reading the account it follows failed — retrying next run (#4336)`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }

    return {
      queue: [
        ...roots.filter(
          (user) =>
            !cancelled.has(String(user._id)) && !deferred.has(String(user._id)),
        ),
        ...downTheLink,
        ...mergedQueue,
      ],
      waitsFor,
      refused,
      deferred,
    };
  }

  /** Whether an account's deletion is still pending (not cancelled). */
  private async deletionStillPending(idHex: string): Promise<boolean> {
    const state = await this.userAccountPort.findByIdLean(
      new Types.ObjectId(idHex),
      { deletion_scheduled_for: 1, anonymized_at: 1 },
    );
    return Boolean(state?.deletion_scheduled_for || state?.anonymized_at);
  }

  /**
   * #4336 review round 2 (L-a, L-b): takes back the deletion stamps written
   * because `keptHex` was being deleted. Only a stamp that names it is
   * cleared: a closed account's own deletion is never touched.
   */
  private async takeBackFollowerStamps(
    ids: readonly unknown[],
    keptHex: string,
  ): Promise<void> {
    if (ids.length === 0) return;
    await this.userAccountPort.updateMany(
      {
        _id: { $in: [...ids] },
        anonymized_at: null,
        deletion_follows_user_id: new Types.ObjectId(keptHex),
      },
      {
        $set: { deletion_requested_at: null, deletion_scheduled_for: null },
        $unset: { deletion_follows_user_id: '' },
      },
    );
  }

  async purgeDueAccountDeletions(now: Date): Promise<number> {
    const tally: ErasureTally = {
      due: 0,
      purged: 0,
      loginsQueued: 0,
      loginsStillPending: 0,
    };
    // #5862 review round 1, L-6: first, and never fails the erasures.
    await this.runAccountClosurePayoutSweep();
    try {
      await this.runAccountErasures(now, tally);
    } finally {
      // In `finally` so the night is reported even when something unexpected
      // ends the run early.
      await this.alertIncompleteErasures(
        now,
        tally.due - tally.purged,
        tally.loginsStillPending + tally.loginsQueued,
        tally.loginRemovalReason,
      );
    }
    return tally.purged;
  }

  /**
   * #5862 review round 1, L-6: the closure payout sweep, for the daily
   * deletion run. Never throws: the error log carries the error class only
   * (the sweep logs each member by `userRef` itself).
   */
  private async runAccountClosurePayoutSweep(): Promise<void> {
    const handler = this.accountClosurePayoutSweep;
    if (!handler) return;
    try {
      await handler();
    } catch (error) {
      this.deletionLogger.error(
        `Account closure payout sweep failed: ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
    }
  }

  /** The erasure itself. Counts into `tally` as it goes, for the alert. */
  private async runAccountErasures(
    now: Date,
    tally: ErasureTally,
  ): Promise<void> {
    // Yesterday's leftovers first, so a login that failed tonight waits for the
    // next run instead of being retried seconds later against the same outage.
    tally.loginsStillPending =
      await this.retryPendingFirebaseLoginRemovals(tally);

    const due = (await this.userAccountPort.findMany({
      deletion_scheduled_for: { $lte: now, $ne: null },
      anonymized_at: null,
    })) as UserRow[];
    // #4336 slice C: the accounts merged into a due account are erased in
    // this run AFTER it, and a merged account due on its own alone (founder
    // answer 3 B). See mergedErasurePlan.
    // Review round 3 MR3-2: counted before the plan, so a plan that fails
    // still reaches the nightly alert.
    tally.due = due.length;
    const plan = await this.mergedErasurePlan(due, now);
    tally.due = plan.queue.length + plan.deferred.size;
    const erasedThisRun = new Set<string>();
    const loginRemovalReady = hasFirebasePrivilegedCredential();
    if (!loginRemovalReady && plan.queue.length > 0) {
      this.deletionLogger.error(
        `Firebase login removal skipped for due erasures: FIREBASE_SERVICE_ACCOUNT_JSON unset reason=missing_credential`,
      );
      tally.loginRemovalReason = 'missing_credential';
    }

    for (const user of plan.queue) {
      const userIdHex = String(user._id);
      // Logged by the plan; counted in tonight's alert.
      if (plan.refused.has(userIdHex)) continue;
      // Review round 1 money M2: never erased while the account it was
      // merged into is live. It stays due and is retried next run.
      const keptHex = plan.waitsFor.get(userIdHex);
      if (keptHex && !erasedThisRun.has(keptHex)) {
        this.deletionLogger.warn(
          `Merged account ${userIdHex} waits for account ${keptHex}, whose erasure did not finish — retrying next run (#4336)`,
        );
        continue;
      }

      // #2781 — the logins live at Google, and a Google failure used to skip
      // this person's erasure entirely, every night. Our own erasure no longer
      // waits on them: a login that cannot be removed now is queued below and
      // retried on its own. #2800 — every login, not just the main one.
      //
      // #2803 — phone logins made before their ids were kept are found by the
      // verified number, here, before the anonymize write clears it. When
      // Google cannot be asked, only the number is held, for the retry.
      // Soft-skip when the Railway key is missing: queue every known login
      // (including #3664 / legacy pending) and the verified number; do not
      // call Firebase (ADC would fail).
      let loginsLeft: string[];
      let phonesLeft: string[];
      if (!loginRemovalReady) {
        loginsLeft = UserService.queuedFirebaseLoginsOf(user);
        const verified = UserService.verifiedNumberOf(user);
        phonesLeft = UserService.queuedPhonesPendingLookupOf(
          user,
          verified ? [verified] : [],
        );
      } else {
        const phoneLookup = await this.phoneLoginsOf(
          user._id,
          UserService.verifiedNumberOf(user),
          userIdHex,
        );
        loginsLeft = await this.removeFirebaseLoginsOf(
          user,
          userIdHex,
          phoneLookup.found,
        );
        phonesLeft = UserService.queuedPhonesPendingLookupOf(
          user,
          phoneLookup.phoneLeft ? [phoneLookup.phoneLeft] : [],
        );
      }

      // Read before the write so the released grant can be logged. `find()`
      // above is unprojected, so the field is present.
      const releasedMyCashbackIds = resolveLinkedMyCashbackIds(user);

      // First-party quest telemetry stores HMAC(actor) only — recompute and wipe.
      try {
        const actorKey = actorKeyForUserId(userIdHex);
        const wiped = await this.userErasurePort.deleteQuestActivity(actorKey);
        if ((wiped.deletedCount ?? 0) > 0) {
          this.deletionLogger.log(
            `Purged ${wiped.deletedCount} quest_task_activities for anonymized user ${userIdHex}`,
          );
        }
      } catch (error) {
        this.deletionLogger.error(
          `quest_task_activities purge failed for user ${userIdHex} — retrying next run`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }

      try {
        // The RevenueCat id is still on `user` here: the write below clears it.
        await this.goGoPassAccountLifecycle.prepareAnonymization(
          user._id,
          now,
          user.revenuecat_app_user_id,
        );
      } catch (error) {
        this.deletionLogger.error(
          `GoGoPass account cleanup failed for user ${userIdHex} — retrying next run`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }

      try {
        // #6834 step 2: never skipped. Without the Spend erasure the account
        // is retried next run, not erased with its Spend rows and Salt Edge
        // customer left behind.
        if (!this.spendDataErasure) {
          throw new Error('SpendDataErasureService is not provided');
        }
        await this.spendDataErasure.purgeForUser(user._id);
      } catch (error) {
        this.deletionLogger.error(
          `Spend diary purge failed for user ${userIdHex} — retrying next run`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }

      try {
        await this.productAccess?.purgeForUser(user._id);
      } catch (error) {
        this.deletionLogger.error(
          `Product-access grant purge failed for user ${userIdHex} — retrying next run`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }

      try {
        await this.supportInbox?.deleteForUser(userIdHex);
      } catch (error) {
        this.deletionLogger.error(
          `Support inbox purge failed for user ${userIdHex} — retrying next run`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }

      // Play Integrity v1 — the device-check records keyed to this member.
      // They hold no device identifier (Play Integrity terms forbid tracking
      // devices), but they are still this person's records and expire only
      // after 90 days. Same retry rule as every step above.
      try {
        const wiped = await this.playIntegrityData?.purgeForUser(user._id);
        const count = (wiped?.challenges ?? 0) + (wiped?.verdicts ?? 0);
        if (count > 0) {
          this.deletionLogger.log(
            `Purged ${count} Play Integrity record(s) for anonymized user ${userIdHex}`,
          );
        }
      } catch (error) {
        this.deletionLogger.error(
          `Play Integrity purge failed for user ${userIdHex} — retrying next run`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }

      // Saved shops and saved products: every saved row of this member. A
      // list of hearts has no retention duty. Same retry rule as every step
      // above.
      try {
        const wiped = await this.savedItemsData?.purgeForUser(user._id);
        if ((wiped?.items ?? 0) > 0) {
          this.deletionLogger.log(
            `Purged ${wiped?.items} saved item(s) for anonymized user ${userIdHex}`,
          );
        }
      } catch (error) {
        this.deletionLogger.error(
          `Saved items purge failed for user ${userIdHex} — retrying next run`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }

      // In-app "GoGoCash updates": which updates reached this member and how
      // far they read the feed. `campaign_recipients` stays as campaign
      // send evidence (plan §14). Same retry rule as every step above.
      try {
        const wiped = await this.campaignInboxData?.purgeForUser(user._id);
        const count = (wiped?.items ?? 0) + (wiped?.cursors ?? 0);
        if (count > 0) {
          this.deletionLogger.log(
            `Purged ${count} GoGoCash updates record(s) for anonymized user ${userIdHex}`,
          );
        }
      } catch (error) {
        this.deletionLogger.error(
          `GoGoCash updates purge failed for user ${userIdHex} — retrying next run`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }

      // Daily Rewards: every check-in row of this member. The points those
      // check-ins granted are `points` ledger rows and follow the account's
      // existing rule. Same retry rule as every step above.
      try {
        const wiped = await this.dailyCheckinData?.purgeForUser(user._id);
        if ((wiped?.checkins ?? 0) > 0) {
          this.deletionLogger.log(
            `Purged ${wiped?.checkins} Daily Rewards record(s) for anonymized user ${userIdHex}`,
          );
        }
      } catch (error) {
        this.deletionLogger.error(
          `Daily Rewards purge failed for user ${userIdHex} — retrying next run`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }

      // #2873 — Shop Now tap rows: when and where the member tapped, and why a
      // link failed. They expire after 90 days, but expiry is retention, not
      // erasure, so they go with the account. Same retry rule as every step
      // above.
      try {
        const wiped = await this.trackingTapData?.purgeForUser(user._id);
        if ((wiped?.taps ?? 0) > 0) {
          this.deletionLogger.log(
            `Purged ${wiped?.taps} tracking tap(s) for anonymized user ${userIdHex}`,
          );
        }
      } catch (error) {
        this.deletionLogger.error(
          `Tracking tap purge failed for user ${userIdHex} — retrying next run`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }

      // #2228 — saved payout destinations (bank account number, holder name,
      // bank) are convenience credentials for FUTURE payouts, and a deleted
      // account has none. They are not financial records: the retained history
      // an accounting or AML obligation attaches to lives in `withdraws`,
      // whose survival purgeDueAccountDeletions already documents. Without
      // this step the numbers sat keyed to a user_id that no longer resolved
      // to a person.
      try {
        const wipedMethods = await this.userErasurePort.deleteWithdrawMethods(
          user._id,
        );
        if ((wipedMethods.deletedCount ?? 0) > 0) {
          this.deletionLogger.log(
            `Purged ${wipedMethods.deletedCount} withdraw method(s) for anonymized user ${userIdHex}`,
          );
        }
      } catch (error) {
        this.deletionLogger.error(
          `Withdraw-method purge failed for user ${userIdHex} — retrying next run`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }

      // #2227 — delete the member's PDPA export dossiers from R2. Erasure must
      // not leave a national-ID zip waiting out the retention sweep, and this
      // must run BEFORE the anonymizing $set below: a row marked anonymized
      // while the R2 objects survive would never be retried.
      try {
        await this.pdpaExportRetention?.purgeExportsForUser(user._id);
      } catch (error) {
        this.deletionLogger.error(
          `PDPA export purge failed for user ${userIdHex} — retrying next run`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }

      // #5862 review round 1, R1-L3: the member's data export claim
      // (`data-export-claim`, keyed on the member id, with the attempt's
      // time). A request gives it back when it ends, but one a crash or a
      // redeploy left stays until the member's next request takes it over.
      // Same retry rule as every step above. R1-L4: these steps' log lines
      // name the member by the last 6 characters of the id.
      try {
        const wiped = await this.userErasurePort.deleteDataExportClaim(
          user._id,
        );
        if ((wiped?.deletedCount ?? 0) > 0) {
          this.deletionLogger.log(
            `Purged the data export claim for anonymized userRef=${memberLogRef(userIdHex)}`,
          );
        }
      } catch (error) {
        this.deletionLogger.error(
          `Data export claim purge failed for userRef=${memberLogRef(userIdHex)}, retrying next run`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }

      // The uploaded avatar is a public object (profile-avatars is not a
      // private folder), so blanking avatar_url below left the photo served at
      // its URL. Delete it here, before the anonymizing $set, for the same
      // reason as the PDPA exports above. Only our own profile-avatars object
      // goes, and only when no other account points at it: the key names no
      // owner, and avatar_url once took client-supplied values. A LINE picture
      // or any other ref is left alone. The Drive archive copy and the edge
      // cache are not handled here.
      try {
        const avatar = user.avatar_url;
        if (
          this.storedMediaService.isStoredInFolder(
            avatar,
            MEDIA_FOLDER.PROFILE_AVATARS,
          )
        ) {
          const shared = await this.userAccountPort.exists({
            _id: { $ne: user._id },
            avatar_url: avatar,
          });
          if (shared) {
            this.deletionLogger.warn(
              `Avatar of user ${userIdHex} is also another account's avatar_url — left in place`,
            );
          } else if (
            await this.storedMediaService.deleteStoredInFolderStrict(
              avatar,
              MEDIA_FOLDER.PROFILE_AVATARS,
            )
          ) {
            this.deletionLogger.log(
              `Deleted the uploaded avatar for anonymized user ${userIdHex}`,
            );
          }
        }
      } catch (error) {
        this.deletionLogger.error(
          `Avatar delete failed for user ${userIdHex} — retrying next run`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }

      // #2292 — detach PDPA consent account-link bridge rows. Under PDPA s.33
      // (Right to Erasure) and s.39 (Consent Accountability), historical consent
      // audit events are retained for 5 years per statutory obligation (Notice row 12),
      // but the account-link bridge tying this erased person to physical install
      // IDs (consentId) must be severed so an erased user cannot continue to
      // be tracked across devices.
      try {
        const detached = await this.pdpaConsent?.detachUserOnAccountDeletion(
          user._id,
        );
        if ((detached?.detached ?? 0) > 0) {
          this.deletionLogger.log(
            `Detached ${detached?.detached} PDPA consent account-link(s) for anonymized user ${userIdHex}`,
          );
        }
      } catch (error) {
        this.deletionLogger.error(
          `PDPA consent link detachment failed for user ${userIdHex} — retrying next run`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }

      // #2819 — the invited-friend visits this member converted. Conversion
      // takes the ninety-day expiry off those rows (referral-visit-conversion.ts)
      // and the forget screen reaches only unconverted ones, so this is the
      // only step that removes them; without it they outlived the account for
      // good. They are found by the real user id conversion stamped on them.
      // Unconverted rows are left to the forget screen and their own expiry.
      // #6467 Part 7: through the port; skipped, as before, when no visit
      // model is wired.
      try {
        const wipedVisits = this.auxPort().hasReferralVisits()
          ? this.hasInjectedReferralPort
            ? await this.referralPort.deleteVisitsConvertedBy(user._id)
            : await this.auxPort().deleteReferralVisitsForUser(user._id)
          : 0;
        if (wipedVisits > 0) {
          this.deletionLogger.log(
            `Purged ${wipedVisits} converted referral visit(s) for anonymized user ${userIdHex}`,
          );
        }
      } catch (error) {
        this.deletionLogger.error(
          `Converted referral visit purge failed for user ${userIdHex} — retrying next run`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }

      // #4644: the member's sign-in identities (`user_identities`): the
      // wallet, LINE, Telegram, Google and Facebook ids the write below
      // removes from the account. An active row kept the pair claimed, so
      // with the read canary on a MiniPay sign-in by that wallet found this
      // erased account and the wallet could never register again. Deleted,
      // not released (UserIdentityService.purgeForUser says why). Before the
      // anonymizing write, with the same retry rule as every step above.
      try {
        const wiped = await this.userIdentities?.purgeForUser(user._id);
        if ((wiped?.identities ?? 0) > 0) {
          this.deletionLogger.log(
            `Purged ${wiped?.identities} sign-in identity record(s) for anonymized user ${userIdHex}`,
          );
        }
      } catch (error) {
        this.deletionLogger.error(
          `Sign-in identity purge failed for user ${userIdHex}, retrying next run`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }

      // #3478: the member's sign-in log (`member_sign_in_events`: time, IP,
      // User-Agent and any app build). Its 90-day expiry is retention, not
      // erasure, so the rows go with the account. Same retry rule as every
      // step above. A second, best-effort purge follows the anonymizing
      // write below.
      try {
        const wiped = await this.memberSignIns?.purgeForUser(user._id);
        if ((wiped?.signIns ?? 0) > 0) {
          this.deletionLogger.log(
            `Purged ${wiped?.signIns} sign-in log row(s) for anonymized user ${userIdHex}`,
          );
        }
      } catch (error) {
        this.deletionLogger.error(
          `Sign-in log purge failed for user ${userIdHex}, retrying next run`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }

      // P-L2 (#5862): the member's notification ledger
      // (`notificationdeliveries`): which notices went out and when, the
      // in-app rows' amounts and shop names (`vars`), and keys that can hold
      // an address (`security.email_changed` is keyed on the new one). The
      // admin Messages tab lists these rows. Deleted, not redacted, so the
      // tab lists nothing for an erased member. Same retry rule as every step
      // above; a second, best-effort purge follows the anonymizing write.
      try {
        const wiped = await this.userErasurePort.deleteNotificationLedger(
          user._id,
        );
        if ((wiped?.deletedCount ?? 0) > 0) {
          this.deletionLogger.log(
            `Purged ${wiped?.deletedCount} notification ledger row(s) for anonymized userRef=${memberLogRef(userIdHex)}`,
          );
        }
      } catch (error) {
        this.deletionLogger.error(
          `Notification ledger purge failed for userRef=${memberLogRef(userIdHex)}, retrying next run`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }

      // #5862 review round 1, follow-up B: what lets a notice still reach
      // the member: the push devices (`pushdevices`, the push tokens), the
      // notification preferences (`notificationpreferences`, the push, email
      // and LINE opt-ins) and the member's push retries (`push_outbox`, which
      // hold the rendered notice text), whatever their status. `quarantined`
      // rows are never pruned by the consumer, and `completed` ones wait out
      // its 7-day retention; an erased member needs none of them. Same retry
      // rule as the ledger, and like it a second, best-effort pass follows
      // the anonymizing write. NotificationService.dispatch also stops
      // before every channel for an erased member.
      const pushChannelSteps: ReadonlyArray<{
        what: string;
        purge: () => Promise<{ deletedCount: number }>;
      }> = [
        {
          what: 'push device',
          purge: async () => this.userErasurePort.deletePushDevices(user._id),
        },
        {
          what: 'notification preference',
          purge: async () =>
            this.userErasurePort.deleteNotificationPreferences(user._id),
        },
        {
          what: 'push retry',
          purge: async () => this.userErasurePort.deletePushRetries(user._id),
        },
      ];
      let pushChannelsPurged = true;
      for (const step of pushChannelSteps) {
        try {
          const wiped = await step.purge();
          if ((wiped?.deletedCount ?? 0) > 0) {
            this.deletionLogger.log(
              `Purged ${wiped?.deletedCount} ${step.what} row(s) for anonymized userRef=${memberLogRef(userIdHex)}`,
            );
          }
        } catch (error) {
          this.deletionLogger.error(
            `The ${step.what} purge failed for userRef=${memberLogRef(userIdHex)}, retrying next run`,
            error instanceof Error ? error.stack : String(error),
          );
          pushChannelsPurged = false;
          break;
        }
      }
      if (!pushChannelsPurged) continue;

      try {
        await this.userAccountPort.updateOne(
          { _id: user._id },
          {
            $set: {
              anonymized_at: now,
              disabled: true,
              address: '',
              avatar_url: '',
              birthdate: '',
              city: '',
              // Derived profile. Scored from this person's behaviour, so it has no
              // purpose once the account is anonymized. Reset to the schema
              // defaults rather than unset so the fields stay well-typed.
              credit_score: 0,
              credit_tier: 'none',
              email_mcb: '',
              gender: '',
              id_crossmint: '',
              id_firebase: `deleted:${String(user._id)}`,
              // #2781 / #2800 — the only identifiers kept, and only while those
              // logins at Google still have to go. The retry clears each one.
              ...(loginsLeft.length > 0
                ? { firebase_uids_pending_delete: loginsLeft }
                : {}),
              // #2803 — the number, only when Google could not be asked which
              // logins hold it. The same number is still at Google in those
              // logins; the retry drops it once they are found.
              ...(phonesLeft.length > 0
                ? { firebase_phones_pending_lookup: phonesLeft }
                : {}),
              id_line: '',
              id_telegram: '',
              id_twitter: '',
              legal_address: '',
              state: '',
              username: '',
              zip: '',
              // Release the MyCashback authorisation grant. `[]` rather than
              // unset: it matches the schema default, and the unique index keys
              // on `mycashback_linked_ids.0`, so an empty array drops out of the
              // index and frees the account for its genuine owner.
              //
              // `mycashback_linked_at` / `mycashback_linked_by` are deliberately
              // NOT cleared. They record which operation granted an authorisation
              // that moved real money, and a settled withdrawal can still be
              // disputed after the account is gone — that is exactly when the
              // provenance matters, since the contact fields are blanked. Neither
              // identifies the data subject: one is a timestamp, the other names
              // an operation (`backfill:unambiguous-phone`, `admin:<id>`).
              ...(releasedMyCashbackIds.length > 0
                ? { mycashback_link_released_at: now }
                : {}),
              mycashback_linked_ids: [],
            },
            $unset: {
              // #2781 — removed, never blanked. Production enforces unique email
              // and phone through sparse indexes, and a blank is a real value:
              // the first erasure claims it and every later one collided on it
              // (docs/mongo-index-baseline.md). Registration omits them the same
              // way.
              email: '',
              // #3670: when that email was attached. It goes with the address.
              email_linked_at: '',
              // #5724 slice 3.2: the undeliverable mark names the address by
              // its fingerprint, so it goes with the address too.
              email_undeliverable_at: '',
              email_undeliverable_reason: '',
              email_undeliverable_fingerprint: '',
              email_undeliverable_cleared_at: '',
              mobile: '',
              membership_tier: '',
              revenuecat_app_user_id: '',
              // Optional fields, so unset rather than blank — `''` would leave a
              // present-but-empty key that reads as "verified, no number".
              //
              // `verified_phone_e164` is the canonical E.164 identity Firebase
              // confirmed. `mobile` beside it was already blanked; this one was
              // added later and never joined the list, so an anonymized account
              // still carried a working phone number.
              verified_phone_e164: '',
              // The remaining federated sign-in links. `id_line`, `id_telegram`
              // and `id_twitter` were blanked above while these were not, which
              // left the account reachable through the providers that were
              // missed. `id_firebase` is deliberately rewritten rather than
              // removed, so it stays in the `$set`.
              id_google: '',
              id_facebook: '',
              id_password: '',
              // #3664: the retired password logins. Each one is also a login
              // field above, so the removal step already covered it.
              retired_password_uids: '',
              // #2803 — the phone logins. Any not removed yet are queued above.
              firebase_phone_uids: '',
              // Legacy identity documents. No longer schema fields, so `$set: ''`
              // would re-add the keys it was meant to clear. `$unset` removes any
              // value stored before collection was withdrawn, which also means an
              // account anonymized before the purge script runs is still cleaned.
              id_card: '',
              passport: '',
            },
          },
          // `id_card` / `passport` are no longer schema paths. Mongoose strict
          // would strip them from `$unset` and leave the national ID on an
          // anonymized document (identity-document-mongoose-strict.spec.ts).
          { strict: false },
        );
      } catch (error) {
        // #2781 — one account's final write failing must cost that account,
        // not the rest of the night. It stays due, is retried next run, and is
        // counted in tonight's alert.
        this.deletionLogger.error(
          `Anonymize write failed for user ${userIdHex} — retrying next run`,
          error instanceof Error ? error.stack : String(error),
        );
        continue;
      }
      erasedThisRun.add(userIdHex);
      if (releasedMyCashbackIds.length > 0) {
        this.deletionLogger.log(
          `Released MyCashback link(s) for anonymized user ${String(user._id)}: ${releasedMyCashbackIds
            .map(String)
            .join(', ')}`,
        );
      }

      // #3478 review L4: a sign-in that read this account before the
      // anonymizing write can land its log row after the purge above. The
      // account is now disabled, so later sign-ins are refused: purge once
      // more to catch that row. Best effort: the account is already erased,
      // so a failure is only logged, and the 90-day expiry removes the row.
      try {
        const late = await this.memberSignIns?.purgeForUser(user._id);
        if ((late?.signIns ?? 0) > 0) {
          this.deletionLogger.log(
            `Purged ${late?.signIns} late sign-in log row(s) for anonymized user ${userIdHex}`,
          );
        }
      } catch (error) {
        this.deletionLogger.error(
          `Second sign-in log purge failed for anonymized user ${userIdHex}; its rows expire within 90 days`,
          error instanceof Error ? error.stack : String(error),
        );
      }

      // P-L2 (#5862): a notice that read this account before the anonymizing
      // write can land its ledger row after the purge above. Best effort, as
      // the second sign-in log purge: the account is already erased, so a
      // failure is only logged.
      try {
        const late = await this.userErasurePort.deleteNotificationLedger(
          user._id,
        );
        if ((late?.deletedCount ?? 0) > 0) {
          this.deletionLogger.log(
            `Purged ${late?.deletedCount} late notification ledger row(s) for anonymized userRef=${memberLogRef(userIdHex)}`,
          );
        }
      } catch (error) {
        this.deletionLogger.error(
          `Second notification ledger purge failed for anonymized userRef=${memberLogRef(userIdHex)}`,
          error instanceof Error ? error.stack : String(error),
        );
      }

      // #5862 review round 2, R2-L2: a device registration, a preference
      // save or a push retry from a notice that read this account before the
      // anonymizing write can land after the purge above. The account is now
      // disabled, so later registrations and saves are refused: delete once
      // more. Best effort, as the second ledger purge: each step is tried,
      // and a failure is only logged.
      for (const step of pushChannelSteps) {
        try {
          const late = await step.purge();
          if ((late?.deletedCount ?? 0) > 0) {
            this.deletionLogger.log(
              `Purged ${late?.deletedCount} late ${step.what} row(s) for anonymized userRef=${memberLogRef(userIdHex)}`,
            );
          }
        } catch (error) {
          this.deletionLogger.error(
            `The second ${step.what} purge failed for anonymized userRef=${memberLogRef(userIdHex)}`,
            error instanceof Error ? error.stack : String(error),
          );
        }
      }

      // #4273 review round 1, M1: an admin note written while this account
      // was being erased can land after the inbox erasure above. The account
      // is now anonymized, so the inbox notes routes refuse it and this run
      // never comes back to it: purge the notes once more. Best effort, as
      // the second sign-in log purge: the account is already erased.
      try {
        const late = await this.supportInbox?.deleteNotesForUser(userIdHex);
        if ((late ?? 0) > 0) {
          this.deletionLogger.log(
            `Purged ${late} late support note(s) for anonymized user ${userIdHex}`,
          );
        }
      } catch (error) {
        this.deletionLogger.error(
          `Second support note purge failed for anonymized user ${userIdHex}; remove its notes by hand`,
          error instanceof Error ? error.stack : String(error),
        );
      }

      // PH-1.3: enqueue the PostHog person-deletion job only AFTER the Mongo
      // anonymize above has durably committed — never before, since the
      // deletion record's `distinct_id` and the anonymize are the two halves
      // of "this user is gone" and only one of them is retried by the next
      // cron tick's `anonymized_at: null` filter. A failure here does not
      // roll back the anonymize (already committed); it is logged loudly so
      // ops can backfill via `enqueueDeletion`/`suppress` directly.
      if (this.posthogPersonDeletion) {
        try {
          await this.posthogPersonDeletion.enqueueDeletion({
            distinctId: userIdHex,
            userId: userIdHex,
          });
        } catch (error) {
          this.deletionLogger.error(
            `PostHog person-deletion enqueue failed for anonymized user ${userIdHex} — needs manual backfill`,
            error instanceof Error ? error.stack : String(error),
          );
        }
      }

      tally.purged += 1;
      if (loginsLeft.length > 0) {
        tally.loginsQueued += loginsLeft.length;
        this.deletionLogger.warn(
          `Erased user ${userIdHex}; ${loginsLeft.length} Firebase login removal(s) queued for the next run`,
        );
      }
      if (phonesLeft.length > 0) {
        // Counted with the logins. It stands for at least one login still
        // holding the number, which may also be one queued above, so the
        // count can run one high for this account until Google answers.
        tally.loginsQueued += phonesLeft.length;
        this.deletionLogger.warn(
          `Erased user ${userIdHex}; the phone login lookup is queued for the next run`,
        );
      }
    }
  }

  /**
   * #2781 — one email to ops for a night where any erasure could not finish.
   * Before this, the only trace was an error line in the worker log, and the
   * erasure failed every night for weeks without anyone seeing it.
   *
   * Counts, the night and at most one fixed reason code: never a name, a
   * phone number, a user id or a login id. The one reason sent is
   * `missing_credential` (no FIREBASE_SERVICE_ACCOUNT_JSON, so login removal
   * was skipped tonight). A login held for the cutover project's key
   * (`secondary_credential_missing`) is counted in `loginsPending` with no
   * reason. One alert per night: the occurrence id is the date, so a rerun
   * cannot email twice.
   */
  private async alertIncompleteErasures(
    now: Date,
    accountsNotErased: number,
    loginsPending: number,
    reason?: string,
  ): Promise<void> {
    if (!this.opsAlerts || accountsNotErased + loginsPending === 0) return;
    const night = now.toISOString().slice(0, 10);
    await this.opsAlerts.dispatch({
      event: 'ops.account.erasure_incomplete',
      occurrenceId: `account-erasure:${night}`,
      batchSize: accountsNotErased + loginsPending,
      vars: {
        count: String(accountsNotErased),
        loginsPending: String(loginsPending),
        occurredAt: night,
        ...(reason ? { reason } : {}),
      },
    });
  }

  /**
   * Persist the language we write to this member in (`PATCH /user/locale`).
   *
   * Its own method rather than an entry in `SELF_EDITABLE_PROFILE_FIELDS`,
   * because the client calls it on every language change and at sign-in: a
   * narrow single-field update cannot be widened into a profile write by a
   * hostile body, and it keeps a high-frequency preference write off the
   * allowlist path that guards financial fields.
   *
   * Normalizes on the way in AND on the way out. In: a client may send a
   * region-tagged tag. Out: a document predating `User.locale` has no value at
   * all, and that must read as `en` — which is why this never throws for a
   * legacy row.
   */
  async updateLocale(
    id: string,
    locale: string,
  ): Promise<{ locale: UserLocale }> {
    const trimmed = String(id ?? '').trim();
    if (!EXACT_OBJECT_ID_HEX.test(trimmed)) {
      throw new BadRequestException('Invalid user id');
    }
    const normalized = normalizeUserLocale(locale);
    const updated = await this.writeUserOne(
      { _id: new Types.ObjectId(trimmed) },
      { $set: { locale: normalized } },
      { returnDocument: 'after', lean: true },
    );
    if (!updated) {
      throw new UnauthorizedException('User not found');
    }
    const stored = (updated as { locale?: unknown }).locale;
    return {
      locale: normalizeUserLocale(
        typeof stored === 'string' ? stored : undefined,
      ),
    };
  }

  updateCountry(updateCountryDto: UpdateCountryDto, id: string) {
    return this.writeUserOne(
      { _id: new Types.ObjectId(id) },
      { country: toIso2Server(updateCountryDto.country) },
      { returnDocument: 'after' },
    );
  }

  async getBalanceMyCashback(
    userId: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const user = await this.userAccountPort.findOne({
      _id: new Types.ObjectId(userId),
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }
    // #6962: `UserAccountPort.findOne` returns a hydrated Mongoose document
    // whose schema default (`market: 'TH'`) fills a missing stored market.
    // For country/region-scoped admin reads, read the stored `market` via
    // `findOneSelect` (`.lean()` on Mongo, raw column on Postgres) so a
    // member with no stored market fails closed with 403.
    if (!isHqCountrySet(access.countrySet)) {
      const leanMarket = await this.userAccountPort.findOneSelect(
        { _id: new Types.ObjectId(userId) },
        'market',
      );
      assertInScope(marketCodesOf(leanMarket ?? {}), access.countrySet);
    }
    // The old "no email AND no mobile => no match" guard is gone with the
    // heuristic it protected (#810). It existed because a phone-OTP customer has
    // no email and the email lookup then built `$regex: undefined`, which
    // MongoDB rejects (a 500 on GET /user/balance/me/mycashback). Nothing reads
    // those contact fields any more, so the guard could only do harm: it sat
    // AHEAD of the link check and would hide the balance of an explicitly linked
    // user who happens to have neither field. The link resolution below returns
    // the same `{ userMyCashback: null }` shape for a genuinely unlinked user.
    // let userMyCashback: UserMyCashback[] = null;
    // if (user?.mobile) {
    //   userMyCashback = await this.userMyCashbacksModel
    //     .find({
    //       phoneNumber: user.mobile,
    //     })
    //     .lean();
    // }
    // if (userMyCashback?.length < 1) {
    //   if (user?.email) {
    //     userMyCashback = await this.userMyCashbacksModel
    //       .find({
    //         email: user.email,
    //       })
    //       .lean();
    //   }
    // }
    // const mobileData = user?.mobile?.includes('+66')
    //   ? user?.mobile?.slice(3)
    //   : user?.mobile;
    // const mobile = '0' + mobileData;
    // if (userMyCashback?.length < 1) {
    //   userMyCashback = await this.userMyCashbacksModel
    //     .find({
    //       phoneNumber: mobile,
    //     })
    //     .lean();
    // }

    // #810 — read ONLY explicitly linked MyCashback accounts.
    //
    // This previously matched `phoneNumber` (both Thai formats) with an `email`
    // fallback. That is the same heuristic the withdraw path used to settle
    // money against, and it silently aggregated every account sharing a recycled
    // Thai mobile. This surface must agree with the withdraw path exactly —
    // showing a balance here that the money path will not honour (or vice versa)
    // is how the customer ends up unable to see what is being debited. Both now
    // resolve through `resolveLinkedMyCashbackIds`.
    const linkedMyCashbackIds = resolveLinkedMyCashbackIds(user);
    if (linkedMyCashbackIds.length < 1) {
      return { userMyCashback: null, user };
    }

    const myCashbackDataList = (await this.auxPort().findMyCashbacksByIds(
      linkedMyCashbackIds,
    )) as Array<{
      balance?: Array<{ currency?: string; amount?: number }>;
    }>;

    if (myCashbackDataList.length < 1) {
      return { userMyCashback: null, user };
    }

    const myCashbackDataGroupCurrency = myCashbackDataList.reduce(
      (acc, cashback) => {
        cashback.balance?.forEach((balance) => {
          const currency = balance.currency || 'THB'; // Default to THB if no currency specified
          acc[currency] = {
            ...balance,
            amount: (acc[currency]?.amount || 0) + (balance.amount || 0),
          };
        });
        return acc;
      },
      {},
    );
    return {
      userMyCashback: myCashbackDataList.map(toPublicMyCashbackRow),
      sumBalance: myCashbackDataGroupCurrency,
      user,
    };
  }

  // `isOwnedMyCashbackRecord` was deleted with the heuristic it post-filtered
  // (#810). It decided MyCashback-account ownership from a matching email or
  // phone number, which is precisely the inference that let a recycled Thai
  // mobile hand one customer another's balance. Ownership is now a persisted
  // link (`mycashback_linked_ids`), so there is nothing left to post-filter —
  // only linked ids are ever fetched. Do not reintroduce a matcher here.
}
