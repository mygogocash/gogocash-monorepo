import { createHash } from 'node:crypto';

import {
  Inject,
  Optional,
  BadRequestException,
  Injectable,
  Logger,
  type OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ClientSession,
  Connection,
  isValidObjectId,
  Model,
  Types,
} from 'mongoose';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  isMongoDuplicateKey,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';
import {
  TransactionPort,
  type TransactionToken,
} from 'src/data-access/transaction.port';
import { User, UserDocument } from 'src/user/schemas/user.schema';
import { rawMergeLinkLoader, storedObjectId } from 'src/user/merged-account';
import {
  ensureUserReferralCode,
  forwardMergedInviter,
  resolveReferralCodeToUserId,
} from 'src/user/referral-code.util';
import { toIso2Server } from 'src/utils/country';
import type { MarketAvailability } from '@gogocash/contracts';

import { MarketAvailabilityService } from 'src/market-availability/market-availability.service';
import { toLaunchedMarket } from 'src/utils/market';

import { AccountRegistrationPort } from './account-registration.port';
import type { RegistrationUserWrite } from './account-registration.port';
import {
  assertRegistrationSourceEnabled,
  RegistrationSource,
} from './registration-source.manifest';

/**
 * Notify the REFERRER that an invited friend created their account. Injected
 * rather than imported so this service stays free of the notification module.
 */
export type ReferralFriendJoinedNotifyHook = (input: {
  userId: string;
  idempotencyKey: string;
  /**
   * The `referral_bonus_eligible` stamp saved on the new friend in the same
   * write that created them (#3101), or `null` when none was saved. Decides
   * whether the message may promise the inviter a cash share.
   */
  friendBonusEligible: boolean | null;
}) => Promise<unknown>;

/**
 * DI token for the hook above. A bare function type carries no runtime token,
 * so Nest needs this to inject it — without it the parameter silently stays
 * undefined and no referrer is ever told, which is precisely the class of
 * quiet failure this change set exists to remove.
 */
export const REFERRAL_FRIEND_JOINED_NOTIFY = Symbol(
  'REFERRAL_FRIEND_JOINED_NOTIFY',
);

/** A committed invite, captured for the post-commit friend-joined message. */
interface JoinedReferralPair {
  refereeId: string;
  referrerId: string;
  friendBonusEligible: boolean | null;
}

/**
 * Supplies the purchase window to stamp on a newly referred friend (#2598).
 *
 * Composed at the Nest call site — the same seam the notify hook above uses —
 * so this service keeps no dependency on the point module. Optional: when it is
 * absent no stamp is written, and an unstamped friend reads as the shipped 90,
 * which is exactly what every friend referred before this existed already gets.
 */
export const REFERRAL_WINDOW_DAYS_PROVIDER = Symbol(
  'REFERRAL_WINDOW_DAYS_PROVIDER',
);

export type ReferralWindowDaysProvider = () => Promise<number>;

/**
 * Supplies the admin Referral bonus switch to save on a new account (#3101).
 *
 * Composed at the Nest call site, like the window provider above, so this
 * service keeps no dependency on the point module. Optional: when it is absent
 * or its read fails, the account gets NO stamp. An unstamped account is
 * unknown, and its purchases wait for the backfill instead of settling, while
 * a stamped `false` would settle them for good. A registration is never
 * blocked on a programme lookup.
 */
export const REFERRAL_BONUS_SWITCH_PROVIDER = Symbol(
  'REFERRAL_BONUS_SWITCH_PROVIDER',
);

export type ReferralBonusSwitchProvider = () => Promise<boolean>;

export type ReferralSignupAttachedAnalyticsHook = (input: {
  referrerId: string;
  signupSource: string;
}) => void;

export const REFERRAL_SIGNUP_ATTACHED_ANALYTICS = Symbol(
  'REFERRAL_SIGNUP_ATTACHED_ANALYTICS',
);
import { QuestTaskTransactionService } from './quest-task-transaction.service';
import { QuestRevisionFenceService } from './quest-revision-fence.service';

export type VerifiedRegistrationInput = {
  source: string;
  user: Record<string, unknown> & { id_firebase: string };
  referral_id?: string;
  occurred_at?: Date;
};

export type VerifiedRegistrationResult = {
  user: UserDocument | Record<string, unknown>;
  created: boolean;
  source_event_id?: string;
};

/**
 * The User schema's ObjectId paths besides `_id` (user.schema.ts): one id
 * each, then lists of ids. The port answers them as hex strings.
 */
const USER_OBJECT_ID_PATHS = [
  'merged_into_user_id',
  'deletion_follows_user_id',
] as const;
const USER_OBJECT_ID_LIST_PATHS = [
  'merged_account_ids',
  'mycashback_linked_ids',
] as const;

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, stableValue(child)]),
    );
  }
  return value instanceof Date ? value.toISOString() : value;
}

function payloadHash(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(stableValue(value)))
    .digest('hex');
}

function canonicalizeRegistrationUser<T extends Record<string, unknown>>(
  user: T,
  availability: MarketAvailability,
): T {
  const canonical: Record<string, unknown> = { ...user };
  let dialCodeCountry = '';
  if (typeof user.country === 'string') {
    const iso2 = toIso2Server(user.country);
    if (iso2) {
      canonical.country = iso2;
      dialCodeCountry = iso2;
    } else {
      // Providers with no country signal send ''. Omit the field so the
      // schema default ('TH') applies — '' is a real value to legacy paths
      // that treat truthy country as present, and it used to leak through
      // on the Firebase/MiniPay/email paths while LINE hardcoded 'TH'.
      delete canonical.country;
    }
  }
  // #2801: production `users` carries UNIQUE sparse `email_1` and `mobile_1`
  // (see the PHANTOM PROD INDEXES note in user.schema.ts). Sparse skips only a
  // MISSING field — '' and null are real indexed values, so the first account
  // written with a blank claims it and every later signup fails with E11000.
  // Omit the field instead, as every registration caller must. Real values are
  // kept verbatim: normalising their case here could newly collide with a
  // stored row in the same index.
  for (const field of ['email', 'mobile'] as const) {
    const value = user[field];
    if (typeof value !== 'string' || value.trim() === '') {
      delete canonical[field];
    }
  }
  // Every account belongs to exactly one launch market, and this is the single
  // write point for it — no provider path sets it independently. Unknown or
  // absent input deliberately lands on the default (TH) so registration never
  // fails on an unlaunched region.
  //
  // #1908: the value is DERIVED here, never taken on trust from the client.
  // `user.market` is whatever the app's display-region picker held — a browse
  // filter the member flips freely and that geo-detection also sets — so a
  // Vietnamese member browsing the Thai catalog at signup was minted into TH
  // and settled in THB for the life of the account. `country` is the phone
  // dial-code country selected on the registration screen itself, which is a
  // property of the member rather than of what they were looking at, so it
  // decides the market whenever it is present. An unlaunched dial code still
  // counts as a phone signal: `toMarket` lands it on TH rather than handing
  // the decision back to the browsed region.
  //
  // The region is the fallback for the providers that carry no dial code at
  // all (Telegram, MiniPay SIWE, email OTP), which is the only case where it
  // is the best signal available.
  //
  // `country` only counts as a DIAL-CODE signal when a phone actually
  // accompanies it. The app's country picker defaults to its first entry
  // (Thailand) and the email/social paths post that untouched default, so
  // trusting `country` unconditionally would silently mint those members into
  // TH — trading a browsed-region bug for a picker-default bug, on the field
  // that selects the ledger currency lane.
  //
  // #1922: whichever signal wins, the result is held to the markets operators
  // have actually opened. Both inputs above are client-supplied — `country` is
  // a plain field on the registration payload, and on the no-dial-code
  // providers the browsed region decides outright — so a caller could otherwise
  // place its own account in a market that has not launched, and with it choose
  // the withdraw fee-region rule and the USD ledger lane. An unlaunched claim
  // lands on the default market instead; registration still never fails on this
  // field.
  //
  // #1953: that allowlist is the recorded `market_availability` state now, not
  // the `LAUNCHED_MARKETS` environment variable, so operators can open a market
  // from the admin panel instead of through a redeploy. It arrives as a
  // parameter because this function is pure and the read is not.
  const mobile = (user as { mobile?: unknown }).mobile;
  const hasPhoneSignal = typeof mobile === 'string' && mobile.trim() !== '';
  canonical.market = toLaunchedMarket(
    (hasPhoneSignal ? dialCodeCountry : '') || user.market,
    availability,
  );
  return canonical as T;
}

@Injectable()
export class AccountRegistrationService implements OnModuleInit {
  constructor(
    @Optional() private readonly legacyConnection: Connection | undefined,
    @Optional() private readonly legacyUserModel: Model<User> | undefined,
    private readonly registration: AccountRegistrationPort,
    private readonly transactions: QuestTaskTransactionService,
    private readonly revisionFence: QuestRevisionFenceService,
    private readonly marketAvailability: MarketAvailabilityService,
    /**
     * Optional so this service keeps no dependency on the notification module.
     * Composed at the Nest call site, exactly like the referral BONUS hook.
     */
    @Optional()
    @Inject(REFERRAL_FRIEND_JOINED_NOTIFY)
    private readonly referralJoinNotify?: ReferralFriendJoinedNotifyHook,
    @Optional()
    @Inject(REFERRAL_SIGNUP_ATTACHED_ANALYTICS)
    private readonly referralSignupAttached?: ReferralSignupAttachedAnalyticsHook,
    @Optional()
    @Inject(REFERRAL_WINDOW_DAYS_PROVIDER)
    private readonly referralWindowDays?: ReferralWindowDaysProvider,
    @Optional()
    @Inject(REFERRAL_BONUS_SWITCH_PROVIDER)
    private readonly referralBonusSwitch?: ReferralBonusSwitchProvider,
    @Optional()
    @Inject(TransactionPort)
    private readonly txPort?: TransactionPort,
  ) {}

  private readonly logger = new Logger(AccountRegistrationService.name);

  /**
   * #8973: every sign-up runs in a transaction, from the TransactionPort or,
   * for a service built by hand, the MongoDB connection. With neither, the
   * boot fails here. Without this check, a module that left out both still
   * booted, and every sign-up answered 503 at request time.
   */
  onModuleInit(): void {
    if (!this.txPort && !this.legacyConnection) {
      throw new Error(
        'AccountRegistrationService cannot start without transaction support: the module that builds it must provide TransactionPort (TRANSACTION_PORT_PROVIDER).',
      );
    }
  }

  /**
   * The Referral bonus switch to save on a new account (#3101), or `null`
   * when there is no value to save.
   *
   * Only a boolean actually read from the provider is saved. An absent
   * provider, a failed read or any other answer saves NOTHING: the account is
   * left unknown, so its purchases wait for the backfill instead of being
   * settled. Never invent eligibility in either direction, and never block a
   * registration on a programme lookup.
   *
   * A failed read is logged with the new account's id, so the account can be
   * found and stamped by hand.
   */
  private async referralBonusEligibleStamp(
    accountId: Types.ObjectId,
  ): Promise<boolean | null> {
    try {
      const value = await this.referralBonusSwitch?.();
      return typeof value === 'boolean' ? value : null;
    } catch (error) {
      this.logger.warn(
        `Referral bonus switch unreadable at registration; account ${accountId.toHexString()} ` +
          `saved with no bonus stamp (${error instanceof Error ? error.name : 'UnknownError'}).`,
      );
      return null;
    }
  }

  /**
   * The referral fields to write on a newly created account.
   *
   * The window is stamped HERE, once, rather than read live when a purchase is
   * judged (#2598). An operator lowering the setting must not shorten a window
   * a friend was already promised — the number is shown to customers, so moving
   * it under an existing friend would retract a stated promise.
   *
   * A failed or absent lookup stamps nothing, and an unstamped friend reads as
   * the shipped 90. That is the same window every account referred before this
   * existed already has, so the quiet path is the correct one rather than a
   * degraded one.
   *
   * The Referral bonus switch is saved on EVERY new account, invited or not
   * (#3101): a friend linked to an inviter after sign-up, by the nightly
   * repair or an inviter's claim, is judged by the value saved here.
   */
  private async referralFieldsFor(
    referrerId: Types.ObjectId | null,
    accountId: Types.ObjectId,
  ): Promise<Record<string, unknown>> {
    const stamp = await this.referralBonusEligibleStamp(accountId);
    const bonusStamp = stamp === null ? {} : { referral_bonus_eligible: stamp };
    if (!referrerId) return bonusStamp;
    let windowDays: number | undefined;
    try {
      const days = await this.referralWindowDays?.();
      if (typeof days === 'number' && Number.isInteger(days) && days >= 1) {
        windowDays = days;
      }
    } catch {
      // Never block a registration on a programme lookup.
    }
    return {
      referred_by: referrerId.toHexString(),
      ...bonusStamp,
      ...(windowDays === undefined ? {} : { referral_window_days: windowDays }),
    };
  }

  async registerVerified(
    input: VerifiedRegistrationInput,
  ): Promise<VerifiedRegistrationResult> {
    this.assertRegistrationTermsEvidence(input.user);
    const source = assertRegistrationSourceEnabled(input.source).source;
    // Read before any write. A failure here refuses the registration rather
    // than guessing a placement: the market decides the ledger currency, fee
    // region and payout rails for the life of the account, and removing a
    // market never moves accounts already in it, so a wrong guess is permanent
    // and needs a support action to undo. A refused signup is merely retried.
    const availability = await this.marketAvailability.getAvailability();
    const canonicalInput: VerifiedRegistrationInput = {
      ...input,
      user: canonicalizeRegistrationUser(input.user, availability),
    };
    if (!canonicalInput.user.id_firebase?.trim()) {
      throw new BadRequestException(
        'Verified registration identity is missing.',
      );
    }

    if (!(await this.transactions.durableJournalRequired())) {
      const legacyResult = await this.registerLegacyCompatible(
        canonicalInput,
        source,
      );
      await this.allocateReferralCodeBestEffort(legacyResult);
      return this.withCallerUser(legacyResult);
    }

    // Deliberately before startSession and every source mutation. After the
    // rollout fence exists, flag-off stops evaluation but never source-fact
    // journaling. An unprepared standalone Mongo retains legacy auth only.
    await this.transactions.assertReady();
    const preparedInput: VerifiedRegistrationInput = {
      ...canonicalInput,
      user: {
        ...canonicalInput.user,
        _id:
          canonicalInput.user._id instanceof Types.ObjectId
            ? canonicalInput.user._id
            : new Types.ObjectId(),
      },
    };
    return this.withCallerUser(
      await this.registerTaskV2Transaction(preparedInput, source),
    );
  }

  private async runInTx<T>(
    fn: (tx: TransactionToken, session?: ClientSession) => Promise<T>,
  ): Promise<T> {
    if (this.txPort) {
      return this.txPort.run((tx) => fn(tx));
    }
    if (!this.legacyConnection) {
      throw new ServiceUnavailableException(
        'TransactionPort is required for AccountRegistrationService.',
      );
    }
    const session = await this.legacyConnection.startSession();
    let out!: T;
    try {
      await session.withTransaction(async () => {
        out = await fn(mongoTokenFor(session), session);
      });
      return out;
    } finally {
      await session.endSession();
    }
  }

  private async registerTaskV2Transaction(
    input: VerifiedRegistrationInput,
    source: RegistrationSource,
  ): Promise<VerifiedRegistrationResult> {
    let result: VerifiedRegistrationResult | undefined;
    let joinedPair: JoinedReferralPair | null = null;
    await this.runInTx(async (tx, session) => {
      const existing = await this.registration.findUserByFirebase(
        input.user.id_firebase,
        tx,
      );
      if (existing) {
        await this.recordRegistrationTermsAcceptance(
          String(existing._id),
          existing,
          tx,
          false,
        );
        result = { user: existing, created: false };
        return;
      }

      const userId = input.user._id as Types.ObjectId;
      const referrerId = await this.resolveEligibleReferral(
        input.referral_id,
        userId,
        tx,
        session,
      );
      const referralFields = await this.referralFieldsFor(referrerId, userId);
      const userDocument = {
        ...input.user,
        _id: userId,
        // The bonus stamp on every account (#3101); `referred_by` only when
        // somebody invited them.
        ...referralFields,
        ...(referrerId ? {} : { referred_by: undefined }),
      };
      const user = await this.registration.createUser(
        this.portUser(userDocument),
        tx,
      );
      await this.recordRegistrationTermsAcceptance(
        userId.toHexString(),
        input.user,
        tx,
        true,
      );

      // Captured for the post-commit notification below. Deliberately not
      // sent from inside the transaction: a rollback must not leave a member
      // told about a friend who was never actually registered.
      joinedPair = referrerId
        ? {
            refereeId: userId.toHexString(),
            referrerId: referrerId.toHexString(),
            // The stamp exactly as written above, so the message and every
            // later payout for this friend read the same answer (#3101).
            friendBonusEligible:
              typeof referralFields.referral_bonus_eligible === 'boolean'
                ? referralFields.referral_bonus_eligible
                : null,
          }
        : null;
      // No points are written here. Referral points come from a live quest's
      // friend_referral task and nowhere else — the flat 50-point signup
      // bonus was removed with #2352. `User.referred_by`, set above, is the
      // durable record of who invited whom, and is what the invited-friends
      // list and the referrer lookup both read.

      const occurredAt = input.occurred_at ?? new Date();
      if (tx) {
        await this.revisionFence.freezeMatchingInSession(occurredAt, tx);
      }
      const sourceEventId = `account:${userId.toHexString()}:created:v1`;
      await this.registration.insertAccountTransition(
        {
          transition_id: sourceEventId,
          user_id: userId.toHexString(),
          version: 1,
          registration_source: source,
          ...(referrerId ? { referrer_id: referrerId.toHexString() } : {}),
          occurred_at: occurredAt,
          payload_hash: payloadHash({
            user_id: userId.toHexString(),
            source,
            referrer_id: referrerId?.toHexString() ?? null,
          }),
        },
        tx,
      );
      await this.registration.insertAccountOutbox(
        {
          source_type: 'account_registration',
          source_event_id: sourceEventId,
          aggregate_id: userId.toHexString(),
          event_type: 'account_created',
          transition_version: 1,
          occurred_at: occurredAt,
          payload: {
            user_id: userId.toHexString(),
            registration_source: source,
            referrer_id: referrerId?.toHexString() ?? null,
          },
          status: 'pending',
          attempts: 0,
          available_at: occurredAt,
        },
        tx,
      );
      result = { user, created: true, source_event_id: sourceEventId };
    });

    if (!result) {
      throw new Error('Registration transaction completed without an outcome.');
    }

    await this.allocateReferralCodeBestEffort(result);
    await this.notifyReferrerOfJoinBestEffort(joinedPair, source);
    return result;
  }

  /**
   * Tell the referrer that their friend signed up.
   *
   * Until now the only referral message in the system fired when the friend
   * SPENT — so someone could invite a friend, watch nothing happen for days,
   * and reasonably conclude the invite was broken. This closes that silence.
   *
   * Best effort, after the commit, and swallowed on failure: the account and
   * the referral edge are already durable, and mail must never turn a
   * successful registration into a retried one. The base referral payout key is
   * the occurrence id, so the notification layer's idempotency fence has the
   * same grain as the ledger's.
   */
  private async notifyReferrerOfJoinBestEffort(
    pair: JoinedReferralPair | null,
    signupSource: string,
  ): Promise<void> {
    if (!pair) {
      return;
    }
    try {
      this.referralSignupAttached?.({
        referrerId: pair.referrerId,
        signupSource,
      });
    } catch {
      // Analytics must never turn a successful registration into a retry.
    }
    if (!this.referralJoinNotify) {
      return;
    }
    try {
      await this.referralJoinNotify({
        userId: pair.referrerId,
        idempotencyKey: `referral:base:v1:referrer:${pair.referrerId}:referee:${pair.refereeId}`,
        friendBonusEligible: pair.friendBonusEligible,
      });
    } catch {
      // Intentionally silent — see above.
    }
  }

  /**
   * Give a freshly created account its referral code.
   *
   * Runs AFTER the registration write (and outside any transaction) on
   * purpose: a duplicate-key error inside a Mongo transaction aborts the whole
   * registration, whereas out here a freak candidate collision is just a retry
   * and a still-missing code is backfillable (npm run backfill:referral-codes).
   * Guarded + idempotent, never throws.
   */
  private async allocateReferralCodeBestEffort(
    result: VerifiedRegistrationResult,
  ): Promise<void> {
    const createdUserId = (result.user as { _id?: unknown })?._id;
    if (result.created && createdUserId) {
      if (this.registration.ensureReferralCode) {
        await this.registration.ensureReferralCode(String(createdUserId));
      } else if (this.legacyUserModel) {
        await ensureUserReferralCode(
          this.legacyUserModel,
          new Types.ObjectId(String(createdUserId)),
        );
      }
    }
  }

  private async resolveEligibleReferral(
    referralId: string | undefined,
    userId: Types.ObjectId,
    tx: TransactionToken | null,
    session?: ClientSession,
  ): Promise<Types.ObjectId | undefined> {
    if (!referralId || referralId === 'undefined' || referralId === 'null') {
      return undefined;
    }
    if (!isValidObjectId(referralId)) {
      const codeOwnerHex = this.registration.resolveReferralCodeToUserId
        ? await this.registration.resolveReferralCodeToUserId(referralId, tx)
        : this.legacyUserModel
          ? ((
              await resolveReferralCodeToUserId(
                this.legacyUserModel,
                referralId,
                session,
              )
            )?.toHexString() ?? null)
          : null;
      if (!codeOwnerHex) return undefined;
      const codeOwnerId = new Types.ObjectId(codeOwnerHex);
      return codeOwnerId.equals(userId) ? undefined : codeOwnerId;
    }
    const referrerId = new Types.ObjectId(referralId);
    if (referrerId.equals(userId)) return undefined;
    if (this.registration.resolveKeptInviter) {
      const keptHex = await this.registration.resolveKeptInviter(
        referrerId.toHexString(),
        tx,
      );
      if (!keptHex) return undefined;
      const kept = new Types.ObjectId(keptHex);
      return kept.equals(userId) ? undefined : kept;
    }
    if (!this.legacyUserModel) return undefined;
    const referrer = await rawMergeLinkLoader(
      this.legacyUserModel,
      session,
    )(referrerId);
    if (!referrer) return undefined;
    try {
      const kept = await forwardMergedInviter(
        this.legacyUserModel,
        referrer,
        session,
      );
      return kept.equals(userId) ? undefined : kept;
    } catch {
      return undefined;
    }
  }

  private async registerLegacyCompatible(
    input: VerifiedRegistrationInput,
    _source: RegistrationSource,
  ): Promise<VerifiedRegistrationResult> {
    let result: VerifiedRegistrationResult | undefined;
    try {
      await this.runInTx(async (tx, session) => {
        const existing = await this.registration.findUserByFirebase(
          input.user.id_firebase,
          tx,
        );
        if (existing) {
          await this.recordRegistrationTermsAcceptance(
            String(existing._id),
            existing,
            tx,
            false,
          );
          result = { user: existing, created: false };
          return;
        }

        const requestedId =
          input.user._id instanceof Types.ObjectId
            ? input.user._id
            : new Types.ObjectId();
        const referrerId = await this.resolveEligibleReferral(
          input.referral_id,
          requestedId,
          tx,
          session,
        );
        const user = await this.registration.upsertUserByFirebase(
          input.user.id_firebase,
          this.portUser({
            ...input.user,
            _id: requestedId,
            ...(await this.referralFieldsFor(referrerId, requestedId)),
          }),
          tx,
        );
        if (!user?._id) {
          throw new Error('Registration user upsert produced no account.');
        }
        const storedId = new Types.ObjectId(String(user._id));
        await this.recordRegistrationTermsAcceptance(
          storedId.toHexString(),
          input.user,
          tx,
          storedId.equals(requestedId),
        );
        result = {
          user,
          created: storedId.equals(requestedId),
        };
      });
    } catch (error) {
      if (!this.isTransactionUnsupportedTopology(error)) throw error;
      if (process.env.NODE_ENV === 'production') {
        throw new ServiceUnavailableException(
          'Registration requires transactional Terms audit storage.',
        );
      }
      return await this.registerLegacyCompensating(input);
    }
    if (!result) {
      throw new Error('Registration transaction completed without an outcome.');
    }
    return result;
  }

  private async registerLegacyCompensating(
    input: VerifiedRegistrationInput,
  ): Promise<VerifiedRegistrationResult> {
    const existing = await this.registration.findUserByFirebase(
      input.user.id_firebase,
      null,
    );
    if (existing) {
      await this.recordRegistrationTermsAcceptance(
        String(existing._id),
        existing,
        null,
        false,
      );
      return { user: existing, created: false };
    }

    const requestedId =
      input.user._id instanceof Types.ObjectId
        ? input.user._id
        : new Types.ObjectId();
    const referrerId = await this.resolveEligibleReferral(
      input.referral_id,
      requestedId,
      null,
    );
    await this.recordRegistrationTermsAcceptance(
      requestedId.toHexString(),
      input.user,
      null,
      false,
    );
    const userDocument = {
      ...input.user,
      _id: requestedId,
      ...(await this.referralFieldsFor(referrerId, requestedId)),
    };

    let user: UserDocument | Record<string, unknown>;
    try {
      const created = await this.registration.createUser(
        this.portUser(userDocument),
        null,
      );
      if (!created) {
        throw new Error('Registration user create produced no account.');
      }
      user = created;
    } catch (error: any) {
      // An acknowledged error can still follow a committed server write. Never
      // delete its acceptance evidence until exact ownership is disproved.
      const committed = await this.registration.findUserById(
        requestedId.toHexString(),
        null,
      );
      if (committed) {
        user = committed;
      } else {
        await this.deleteOwnedRegistrationAcceptance(
          requestedId.toHexString(),
          input.user,
        );
        if (
          !(error instanceof DuplicateKeyError) &&
          !isMongoDuplicateKey(error)
        ) {
          throw error;
        }
        const winner = await this.registration.findUserByFirebase(
          input.user.id_firebase,
          null,
        );
        if (!winner) throw error;
        await this.recordRegistrationTermsAcceptance(
          String(winner._id),
          winner,
          null,
          false,
        );
        return { user: winner, created: false };
      }
    }

    await this.appendRegistrationTermsDecision(
      requestedId.toHexString(),
      input.user,
      null,
    );
    return { user, created: true };
  }

  private isTransactionUnsupportedTopology(error: unknown): boolean {
    const candidate = error as {
      code?: number;
      codeName?: string;
      message?: string;
    };
    return (
      candidate?.code === 20 &&
      candidate?.codeName === 'IllegalOperation' &&
      /transaction(?: numbers are only allowed|s unsupported)/i.test(
        candidate?.message ?? '',
      )
    );
  }

  /**
   * The port answers plain rows whose ids are hex strings. Callers get the
   * account as before the move: `_id` and every other ObjectId path the
   * User schema declares hold ObjectIds. A hex string matches nothing on a
   * Mixed path (Point.user_id, Point.referral_id, UserIdentity.user_id) and
   * is stored as a string there.
   *
   * One difference from before the move: `mycashback_linked_ids` is a Mixed
   * list (`[Types.ObjectId]`, listed in audit/mixed-object-id-paths.ts), so
   * the Mongoose document handed each item back as stored, and an item
   * stored as a hex string stayed a string. The port answers every item as
   * hex, so each now comes back as an ObjectId, which is what a later write
   * to a Mixed path needs. No caller of `registerVerified` reads the list.
   */
  private withCallerUser(
    result: VerifiedRegistrationResult,
  ): VerifiedRegistrationResult {
    const user = result.user as Record<string, unknown> | null | undefined;
    const id = storedObjectId(user?._id);
    if (!user || !id) return result;
    const restored: Record<string, unknown> = { ...user, _id: id };
    for (const path of USER_OBJECT_ID_PATHS) {
      const value = storedObjectId(user[path]);
      if (value) restored[path] = value;
    }
    for (const path of USER_OBJECT_ID_LIST_PATHS) {
      const list = user[path];
      if (Array.isArray(list)) {
        restored[path] = list.map(
          (item: unknown) => storedObjectId(item) ?? item,
        );
      }
    }
    return { ...result, user: restored };
  }

  private portUser(document: Record<string, unknown>): RegistrationUserWrite {
    return { ...document, _id: String(document._id) };
  }

  private async deleteOwnedRegistrationAcceptance(
    userId: string,
    user: Record<string, unknown>,
  ): Promise<void> {
    await this.registration.deleteRegistrationTerms(
      {
        userId,
        version: String(user.terms_version_accepted),
        contentSha256: String(user.terms_content_sha256_accepted),
      },
      null,
    );
  }

  private async recordRegistrationTermsAcceptance(
    userId: string,
    user: Record<string, unknown>,
    tx: TransactionToken | null,
    appendDecision: boolean,
  ): Promise<void> {
    const version = user.terms_version_accepted;
    const contentSha256 = user.terms_content_sha256_accepted;
    const acceptedAt = user.terms_accepted_at;
    if (
      typeof version !== 'string' ||
      typeof contentSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(contentSha256) ||
      !(acceptedAt instanceof Date) ||
      Number.isNaN(acceptedAt.getTime())
    ) {
      throw new BadRequestException(
        'Registration Terms acceptance evidence is missing or invalid.',
      );
    }
    await this.registration.upsertTermsAcceptance(
      { userId, version, contentSha256, acceptedAt },
      tx,
    );
    if (appendDecision) {
      await this.appendRegistrationTermsDecision(userId, user, tx);
    }
  }

  private async appendRegistrationTermsDecision(
    userId: string,
    user: Record<string, unknown>,
    tx: TransactionToken | null,
  ): Promise<void> {
    const version = user.terms_version_accepted as string;
    const contentSha256 = user.terms_content_sha256_accepted as string;
    const acceptedAt = user.terms_accepted_at as Date;
    await this.registration.insertTermsDecision(
      { userId, version, contentSha256, acceptedAt },
      tx,
    );
  }

  private assertRegistrationTermsEvidence(user: Record<string, unknown>): void {
    const acceptedAt = user.terms_accepted_at;
    if (
      typeof user.terms_version_accepted !== 'string' ||
      !/^\d+\.\d+(?:\.\d+)?$/.test(user.terms_version_accepted) ||
      typeof user.terms_content_sha256_accepted !== 'string' ||
      !/^[a-f0-9]{64}$/.test(user.terms_content_sha256_accepted) ||
      !(acceptedAt instanceof Date) ||
      Number.isNaN(acceptedAt.getTime())
    ) {
      throw new BadRequestException(
        'Registration Terms acceptance evidence is missing or invalid.',
      );
    }
  }
}
