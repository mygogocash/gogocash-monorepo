import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { amountBand } from '@gogocash/analytics-schema';
import { buildWithdrawUserSummary } from './admin-user-summary';
import { cutMoney2 } from './cut-money';
import { resolveLinkedMyCashbackIds } from 'src/user/mycashback-link';
import {
  CreateManualWithdrawRequestDto,
  CreateWithdrawDto,
  GETSignDTO,
  GetWithdrawTransactionsDTO,
  MarkWithdrawPaidDto,
  PreviewWithdrawFeeDto,
  RequestCreateRewardList,
} from './dto/create-withdraw.dto';
import {
  WithdrawFeeCoupon,
  type WithdrawFeeCouponDocument,
} from './schemas/withdraw-fee-coupon.schema';
import { WithdrawFeeCouponRedemption } from './schemas/withdraw-fee-coupon-redemption.schema';
import {
  GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY,
  GoGoPassBenefitRedemption,
} from './schemas/gogopass-benefit-redemption.schema';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import {
  resolveGoGoPassBenefitMonth,
  resolveGoGoPassWithdrawWaiver,
} from 'src/customer-billing/gogopass-benefits';
import {
  revenueCatBenefitMembershipFilter,
  revenueCatMembershipQualifiesForBenefitAt,
} from 'src/customer-billing/revenuecat-benefit-eligibility';
import { GoGoPassIndexReadinessService } from 'src/customer-billing/gogopass-index-readiness.service';
import {
  REVENUECAT_OPTIONS,
  type RevenueCatOptions,
} from 'src/customer-billing/revenuecat.types';
import {
  evaluatePayoutIdentifier,
  normalizePayoutDigits,
  SEEDED_COUNTRIES,
} from '@gogocash/contracts';
import { CreateWithdrawMethod } from './dto/update-withdraw.dto';
import { CorrectWithdrawPayoutDetailsDto } from './dto/correct-withdraw-payout-details.dto';
import { payoutCorrectionSatisfiedBy } from './payout-detail-correction';
import {
  memberPartnerReversalLines,
  partnerReversalStillOwedThb,
} from './partner-reversal-wallet';
import { CountriesService } from 'src/countries/countries.service';
import { MarketAvailabilityService } from 'src/market-availability/market-availability.service';
import {
  assertMarketWithdrawalOpen,
  assertWithdrawalRequestsEnabled,
  assertPayoutRailAllowedForMarket,
  assertWithdrawalRequestsEnabledForMarket,
  assertWithdrawalSettlementsEnabled,
} from './withdraw-gate';
import { provenPayoutWallet, signsInWithMiniPayWallet } from './payout-wallet';
import {
  PAYOUT_WALLET_COOLDOWN_MS,
  assertPayoutWalletCooldownOver,
  payoutWalletNotSignInWallet,
  payoutWalletProofRequired,
} from './manual-payout-wallet';
import { ReauthProofService } from 'src/auth/reauth-proof.service';
import { QuestPrizeConfirmationService } from 'src/quest-provisional-score/quest-prize-confirmation.service';
import type { ReauthProofMethod } from 'src/auth/schemas/reauth-proof.schema';
import { isAddSignInStepUpEnabled } from 'src/auth/add-sign-in-step-up-switch';
import {
  findManualStablecoinChain,
  resolveManualPayoutChain,
} from './manual-stablecoin-registry';
import { canonicalConversionStatus } from 'src/common/conversion-status';
import { resolvePaidOnlyWithdrawFrom } from 'src/common/confirmed-conversion';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import { systemFlag } from 'src/common/transaction-flag-source';
import { isBoundedAdminMoneyAmount } from 'src/common/admin-money-amount';
import { resolveMemberRejectionFields } from 'src/common/conversion-rejection-reason';
import { resolvePublicOfferLogo } from 'src/offer/offer-logo.util';
import {
  adminPaidOnlyFactsProjection,
  labelAwaitingPartnerPayment,
} from 'src/common/awaiting-partner-payment';
import {
  adminPartnerReversalProjection,
  labelOpenPartnerReversal,
} from 'src/common/partner-reversal';
import {
  AWAITING_PAYOUT_DETAILS,
  WITHDRAW_RELEASED_STATUSES,
  WITHDRAW_RETURNED,
  isSettledWithdrawStatus,
  isUnsentReservedWithdrawStatus,
  reservedWithdrawStatusMongoMatch,
  settledWithdrawStatusMongoMatch,
} from './withdraw-status';
import { withdrawSlaPauseFields } from './withdraw-sla-clock';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { MongoWithdrawReadAdapter } from './withdraw-read.mongo.adapter';
import { MongoAccountClosurePayoutAdapter } from './account-closure-payout.mongo.adapter';
import { AccountClosurePayoutPort } from './account-closure-payout.port';
import { WithdrawReadPort, type WithdrawMemberRow } from './withdraw-read.port';
import {
  type WithdrawLedgerSums,
  groupWithdrawLedgerByCurrency,
  signedWalletAdjustment,
} from './withdraw-wallet-ledger';
import {
  type PayoutAccountRef,
  isPlainPayoutAccountNumber,
  isSamePayoutAccount,
  isUnfixedReturnedParent,
  payoutAccountKey,
  planSavedMethodCorrection,
  unfixedReturnedCompanionsFilter,
  unfixedReturnedTransferFilter,
  withdrawRowAccount,
  writtenAccountNumber,
} from './withdraw-returned';
import { decideWithdrawCommandReplay } from './withdraw-command-replay';
import {
  ACCOUNT_CLOSURE_NOT_PENDING,
  assertMemberIdempotencyKeyAllowed,
} from './account-closure-payout';
import {
  type AccountClosurePayoutCancelOutcome,
  type AccountClosurePayoutCancelSource,
  rejectPendingAccountClosurePayout,
} from './account-closure-payout-cancel';
import { assertMiniPayEnabled } from 'src/common/minipay-gate';
import {
  assertNotOwnMemberCredit,
  assertTwoPersonApproval,
} from 'src/admin/two-person-approval';
import {
  assertRewardKeyOpen,
  recordRewardKeyRefusal,
} from 'src/admin/rewards/reward-key-release';
import {
  RewardKeyRefusal,
  RewardKeyRelease,
} from 'src/admin/rewards/schemas/reward-key.schema';
import {
  applyWithdrawFeeCouponDiscount,
  formatWithdrawableBalance,
  hasWithdrawCurrencyPrecision,
  isWithdrawAmountAboveAvailableBalance,
  normalizeWithdrawAmount,
  normalizeWithdrawFeeCouponCode,
  remainingWithdrawFeeCouponUses,
  resolveWithdrawFeePreview,
  type WithdrawFeeCouponLike,
} from './resolve-withdraw-fee';
import { ethers, keccak256, solidityPacked } from 'ethers';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { User, UserDocument } from 'src/user/schemas/user.schema';
import {
  ClientSession,
  Connection,
  isValidObjectId,
  Model,
  type QueryFilter,
  Types,
} from 'mongoose';
import { InvolveService } from 'src/involve/involve.service';
import { Withdraw, type WithdrawDocument } from './schemas/withdraw.schema';
import { FeeRate } from './schemas/feeRate.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { WithdrawMethod } from './schemas/withdrawMethod.schema';
import {
  createFxWarmup,
  fetchExchangeRates,
  rateCurrencyUSD,
  sealFxWarmup,
  thaiBanks,
  type FxReadOptions,
} from 'src/utils/helper';
import { toMarket } from 'src/utils/market';
import {
  buildAutoMyCashbackWithdrawFields,
  shouldAutoIncludeMyCashback,
} from './withdraw-mycashback-auto';
import {
  bankTransferPayoutAmount,
  dualPayoutIncompleteConflict,
  evaluateDualPayoutSettlement,
  isSelfVoidedWithdraw,
  liveCompanionMongoFilter,
  notSelfVoidedMongoFilter,
  selfVoidedWithdrawConflict,
  type DualPayoutCompanionRow,
  WITHDRAW_MCB_HALF_INCOMPLETE,
} from './withdraw-dual-payout';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import {
  Conversion,
  isRewardConversionIdempotencyIndexReady,
} from './schemas/conversion.schema';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import {
  HQ_ACCESS,
  assertInScope,
  assertMintingIsHq,
  marketCodesOf,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { commitWalletAdjustment } from 'src/admin/wallets/wallet-adjustment-command';
import {
  MEMBER_CREDIT_STATE_PROJECTION,
  closedAccountCreditRefusal,
  disabledAccountCreditRefusal,
  frozenWalletCreditRefusal,
  isAccountClosed,
  isAccountDisabled,
  isWalletFrozen,
} from 'src/admin/wallets/frozen-wallet-refusal';
import {
  NOT_MERGED,
  mergedKeyOwners,
  refuseIfMerged,
} from 'src/user/merged-account-lock';
import {
  REWARD_CONVERSION_OFFER_NAME,
  REWARD_REASON_MAX,
  isRewardGrantToWalletAdjustmentEnabled,
  normalizeRewardFields,
  partnerReversalRowFromAdjustment,
  requireRewardAmount,
  rewardRowFromAdjustment,
  rewardRowFromConversion,
} from 'src/admin/rewards/reward-record';
import { assertRewardWithinCap } from 'src/admin/rewards/reward-cap';
import {
  compensationNotForOrderOffRefusal,
  readCompensationNotForOrder,
  sendsNotForOrderMark,
} from 'src/admin/rewards/compensation-order';
import {
  recordPayoutAfterWrite,
  recordPayoutSource,
  resolvePayoutRecordDualWrite,
  type PayoutDualWriteDb,
} from './payout-record-dual-write';
import { RewardList } from './schemas/rewardList.schema';
import { NotificationService } from 'src/notification/notification.service';
import {
  withdrawalNotificationInput,
  type WithdrawalNotificationEvent,
  type WithdrawalNotificationRecord,
} from './withdraw-notification';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { PointService } from 'src/point/point.service';
import { Quest } from 'src/point/schemas/quest.schema';
import { RequestCreateConversionReward } from 'src/user/dto/create-conversion-reward.dto';
import { RequestDistributeQuestRank } from 'src/user/dto/distribute-quest-rank.dto';
import {
  affSub1ForUserId,
  buildUserConversionScopeFilter,
  buildWithdrawableUserConversionsFilter,
} from './conversion-user-id.util';
import { buildConversionOfferLookupVariables } from './conversion-offer-identity.util';
import { buildConversionPayoutStages } from './conversion-payout-stages';
import { lockedCashbackOf } from './cashback-lock';
import {
  cappedConversionNet,
  effectiveMaxCap,
  purchaseTermsNet,
  resolveMaxCapEnforceFrom,
  storedPurchaseTerms,
} from './withdraw-conversion-cap';
import {
  mongoEq,
  mongoFilter,
  mongoSetUpdate,
  requireObjectId,
  requireOneOf,
  requireTrimmedString,
} from 'src/common/mongo-query';
import {
  legacyRankPayoutKey,
  legacySyntheticConversionId,
  questRankPayoutFilter,
} from 'src/tasks/legacy-reward-identity';
import {
  questPayoutDueAt,
  questWinnerSettleAt,
} from 'src/point/quest-payout-schedule';
import {
  assertLegacyRewardManifest,
  legacyQuestPayoutConfigChecksum,
  legacyRewardManifestKey,
  LegacyRewardManifest,
} from 'src/tasks/legacy-reward-manifest';
import { requireCanonicalEvmTransactionHash } from './evm-transaction-hash';
import {
  ChainRecordRejectedError,
  configuredWithdrawChainIds,
  requireSuccessfulChainRecord,
  requireSuccessfulExactChainReceipt,
  resolveWithdrawChainConfig,
} from './withdraw-chain';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { hashAnalyticsId } from 'src/analytics/actor-key';
import { isFeeExemptConversion } from './synthetic-payout-conversion';
import {
  memberConversionStatusWord,
  memberHoldFactsProjection,
  memberPaidOnlyFactsProjection,
} from './member-conversion-status';
import {
  mapWithdrawBlockReason,
  WITHDRAW_FAILURE_REASON,
  WithdrawBlockedError,
  type WithdrawBlockReason,
  type WithdrawFailureReason,
} from './withdraw-analytics';

const MAX_UINT256 = (1n << 256n) - 1n;
const CHAIN_RECORD_LEASE_MS = 10 * 60 * 1000;
const SIGNATURE_RESERVATION_METHOD = 'on_chain_signature';
const SIGNATURE_RECONCILIATION_GRACE_MS = 10 * 60 * 1000;
const WITHDRAW_METHOD_DUPLICATE_CODE = 'WITHDRAW_METHOD_DUPLICATE';
const WITHDRAW_METHOD_DUPLICATE_MESSAGE =
  'This payout method is already saved.';
const REWARD_IDEMPOTENCY_CONFLICT_MESSAGE =
  'This Idempotency-Key is already bound to a different reward grant.';

/** The 503 a fail-closed chain read answers when chain state is unknown. */
function chainStateUnavailable(): HttpException {
  return new HttpException(
    {
      message:
        'Withdrawal authorization is temporarily unavailable while chain state is being verified.',
    },
    503,
  );
}

type NormalizedRewardCommand = {
  rewardType: string;
  rewardAmount: number;
  rewardCurrency: 'THB' | 'USD';
  recipientId: string;
};

type GoGoPassWithdrawalBenefit = {
  membershipId: Types.ObjectId;
  periodStart: Date;
  periodEnd: Date;
  slot: number;
  discount: number;
  finalFee: number;
  remainingAfterClaim: number;
};

function isMongoDuplicateKeyError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    (error as { code?: unknown }).code === 11000
  );
}

function withdrawMethodDuplicateConflict(): ConflictException {
  return new ConflictException({
    code: WITHDRAW_METHOD_DUPLICATE_CODE,
    message: WITHDRAW_METHOD_DUPLICATE_MESSAGE,
  });
}

/**
 * #3114: Create Reward cannot name the order a compensation pays for, so it
 * refuses a new compensation with the switch on or off. A key that already
 * granted one replays before this check runs.
 */
const COMPENSATION_FROM_MEMBER_WALLET_MESSAGE =
  "Compensation must name its order. Give it from the member's page with Add extra cashback, type Compensation. Nothing was credited.";

function isCompensationRewardKind(value: unknown): boolean {
  return (
    typeof value === 'string' && value.trim().toLowerCase() === 'compensation'
  );
}

function normalizeRewardCommand(
  payload: RequestCreateConversionReward,
): NormalizedRewardCommand {
  const rewardType = requireTrimmedString(
    payload?.reward_type,
    200,
    'reward type',
  );
  const rewardAmount = Number(payload?.reward_amount);
  if (!isBoundedAdminMoneyAmount(rewardAmount, { allowZero: false })) {
    throw new BadRequestException(
      'reward amount must be positive, at most 100000000, and use at most 6 decimal places',
    );
  }
  const rewardCurrency = requireTrimmedString(
    payload?.reward_currency,
    3,
    'reward currency',
  ).toUpperCase();
  if (rewardCurrency !== 'THB' && rewardCurrency !== 'USD') {
    throw new BadRequestException('reward currency must be THB or USD');
  }
  const recipientId = requireTrimmedString(payload?.user, 24, 'reward user id');
  if (!Types.ObjectId.isValid(recipientId)) {
    throw new BadRequestException('reward user must be a valid member id');
  }
  return {
    rewardType,
    rewardAmount,
    rewardCurrency,
    recipientId,
  };
}

function requireRewardIdempotencyKey(value: string | undefined): string {
  const key = requireTrimmedString(value, 128, 'Idempotency-Key header');
  if (!/^[A-Za-z0-9._:-]+$/.test(key)) {
    throw new BadRequestException(
      'The Idempotency-Key header you provided is not valid.',
    );
  }
  return key;
}

function rewardEffectHash(
  command: NormalizedRewardCommand,
  userId: string,
  actorId: string,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        version: 2,
        actor_id: actorId,
        user_id: userId,
        reward_type: command.rewardType,
        reward_amount: command.rewardAmount,
        reward_currency: command.rewardCurrency,
      }),
    )
    .digest('hex');
}

function rewardProviderConversionId(idempotencyKey: string): string {
  const keyHash = createHash('sha256').update(idempotencyKey).digest('hex');
  return `admin-reward:${keyHash}`;
}

function numericRewardConversionId(providerConversionId: string): number {
  const digest = createHash('sha256')
    .update(`conversion\0${providerConversionId}`)
    .digest('hex');
  return Number.parseInt(digest.slice(0, 13), 16) + 1;
}

function assertRewardCommandWinner(
  existing: Record<string, unknown> | null,
  expected: {
    effectHash: string;
    providerConversionId: string;
    userId: string;
    rewardType: string;
    rewardAmount: number;
    rewardCurrency: string;
    actorId: string;
  },
): Record<string, unknown> {
  // #5384 (#5862 X1): a merge moves a reward conversion to the kept account
  // and pins the account it was granted to (`merged_from_user_id`, set only
  // when a merge moved or forwarded the row). A retry that names that
  // account is the same grant: it replays, never the conflict that invites
  // a second grant.
  const sameMember =
    existing &&
    (String(existing.user_id ?? '') === expected.userId ||
      (existing.merged_from_user_id !== undefined &&
        existing.merged_from_user_id !== null &&
        String(existing.merged_from_user_id) === expected.userId));
  const matches =
    existing &&
    existing.reward_idempotency_effect_hash === expected.effectHash &&
    existing.reward_idempotency_actor_id === expected.actorId &&
    sameMember &&
    existing.offer_name === 'reward_conversion_quest' &&
    existing.quest_synthetic_reward === true &&
    existing.conversion_status === 'approved' &&
    existing.source === 'involve' &&
    existing.provider_account === 'admin-reward' &&
    existing.provider_conversion_id === expected.providerConversionId &&
    existing.adv_sub1 === expected.rewardType &&
    Number(existing.payout) === expected.rewardAmount &&
    String(existing.currency) === expected.rewardCurrency;
  if (!matches) {
    throw new ConflictException(REWARD_IDEMPOTENCY_CONFLICT_MESSAGE);
  }
  return existing;
}

function canonicalUint256(value: unknown): string | null {
  const raw = String(value ?? '').trim();
  if (!/^\d+$/.test(raw)) return null;
  const parsed = BigInt(raw);
  return parsed <= MAX_UINT256 ? parsed.toString() : null;
}

/**
 * What `checkWithdrawMyCashback` reports. Every number here is derived from the
 * explicit MyCashback link and nothing else (#810).
 */
type MyCashbackBalanceSnapshot = {
  totalMyCashbackTHB: number;
  totalMyCashbackUSD: number;
  availableUSD: number;
  availableTHB: number;
  /**
   * The reserved figure, split so an operator can read the wallet without
   * opening anything: total, what actually left, what is still on hold, and
   * what is left. `available = total - withdrawn - pending`.
   *
   * The split exists because collapsing the two is a live misread. On the row
   * that prompted this, a member's MyCashback tile fell from 565.09 to 165.09
   * the moment a companion was booked, with nothing paid out — reporting that
   * 400 as "withdrawn" would have told the operator money had gone when it was
   * only held. The Finance tab already separates "Requested Withdraw" from
   * "Total Withdrawn" for the same reason.
   *
   * Both are derived from the SAME in-memory reserved rows that produce
   * `available`, so the four figures cannot disagree. `available` itself is
   * deliberately NOT recomputed from these: it is a money field consumed by
   * the customer app and by the companion payout cap, and re-associating the
   * float sum could shift it by an epsilon.
   */
  /** Settled: the payout left GoGoCash (approved | paid | completed). */
  withdrawnTHB: number;
  withdrawnUSD: number;
  /** Reserved but unsent (pending | awaiting_payout_details). */
  pendingTHB: number;
  pendingUSD: number;
  conversionIdMyCashback: Types.ObjectId[];
  /**
   * Set only when the subject is a `UserMyCashback` account that NO user holds
   * a link to — an unclaimed account, whose balance nobody is authorised to
   * withdraw. The totals above are zero in that case, deliberately: reporting
   * the account's own balance would put an "available" figure in front of the
   * operator that no link supports, and they act on it. Absent means the
   * subject is a user, so zero totals mean "nothing left", not "unclaimed".
   */
  myCashbackAccountUnlinked?: true;

  /**
   * Set only when the subject IS a user and that user holds NO MyCashback link.
   *
   * The sibling flag above answers "is this ACCOUNT unclaimed?". This answers
   * "is this MEMBER linked at all?" — a different question, and the one the
   * operator was left guessing at on /withdraw/:userId, where an unlinked
   * member and a linked member who has spent everything both rendered 0.00.
   *
   * It is a fact about the user's own `mycashback_linked_ids` and requires no
   * lookup by phone or email. It deliberately does NOT assert that a balance
   * exists somewhere: after #810 an unlinked member is fail-closed by design,
   * and resolving one by contact details is the cross-person defect that
   * change removed. See mycashback-link.ts.
   */
  myCashbackUserUnlinked?: true;
};

/**
 * #3928 — the FX policy for balance reads a person waits on (wallet screen,
 * home balance pill, iOS widget, wallet history, the admin ledger): answer from
 * a rate table up to the #3097 age limit and refresh it in the background.
 * Withdrawal gates (create, sign, fee preview, dual payout) leave it out and
 * wait for a table under 10 minutes old, as they always did.
 */
export const BALANCE_READ_FX: FxReadOptions = { staleWhileRevalidate: true };

/**
 * #6458 Part 3 — the FX options for a lock whose request reads no balance
 * before it: no warmed table, so a rate read inside refuses with the
 * retryable 503 (the retry warms).
 */
const unwarmedLockFx = (): FxReadOptions => ({ cacheOnly: createFxWarmup() });

@Injectable()
export class WithdrawService {
  private readonly logger = new Logger(WithdrawService.name);

  constructor(
    @InjectModel(User.name) private userModel: Model<User>,
    @InjectModel(Withdraw.name) private withdrawModel: Model<Withdraw>,
    @InjectModel(FeeRate.name) private feeRateModel: Model<FeeRate>,
    @InjectModel(Offer.name) private offerModel: Model<Offer>,
    @InjectModel(Conversion.name) private conversionModel: Model<Conversion>,
    @InjectModel(RewardList.name) private rewardListModel: Model<RewardList>,
    @InjectModel(Quest.name) private questModel: Model<Quest>,
    @InjectModel(WithdrawMethod.name)
    private withdrawMethodModel: Model<WithdrawMethod>,
    @InjectModel(UserMyCashback.name)
    private userMyCashbackModel: Model<UserMyCashback>,
    @InjectModel(WithdrawFeeCoupon.name)
    private withdrawFeeCouponModel: Model<WithdrawFeeCoupon>,
    @InjectModel(WithdrawFeeCouponRedemption.name)
    private withdrawFeeCouponRedemptionModel: Model<WithdrawFeeCouponRedemption>,
    @InjectModel(GoGoPassBenefitRedemption.name)
    private gogopassBenefitRedemptionModel: Model<GoGoPassBenefitRedemption>,
    @InjectModel(Membership.name)
    private membershipModel: Model<Membership>,
    @InjectModel(WalletAdjustment.name)
    private walletAdjustmentModel: Model<WalletAdjustment>,
    private readonly involveService: InvolveService,
    private readonly pointService: PointService,
    @InjectConnection() private readonly connection: Connection,
    private readonly adminActivity: AdminActivityService,
    private readonly notifications: NotificationService,
    // Required, not @Optional(): an ops alert that silently never fires is worse
    // than a loud boot failure, because nothing anywhere would say so. Nest
    // raising UnknownDependenciesException on a missing OpsAlertModule import is
    // caught by `ops-alert.module.spec.ts` before it can reach a deploy.
    private readonly opsAlerts: OpsAlertService,
    @Inject(REVENUECAT_OPTIONS)
    private readonly revenueCatOptions: RevenueCatOptions,
    private readonly gogopassIndexReadiness: GoGoPassIndexReadinessService,
    // Required for the same reason `opsAlerts` is: the per-market launch and
    // brake state moved off environment variables into `market_availability`,
    // and a gate that silently could not read it would fail OPEN on the money
    // path. A boot failure is the loud, correct alternative.
    private readonly marketAvailability: MarketAvailabilityService,
    @Optional() private readonly analytics?: AnalyticsService,
    @Optional() private readonly countries?: CountriesService,
    // #4661: spends the `payout_wallet` proof on the manual MiniPay route.
    // Optional and last, so every existing construction still compiles; when
    // it is missing, a payout to another wallet is refused (fail closed).
    @Optional() private readonly reauthProofs?: ReauthProofService,
    // #5484: the reward key store. Last and TS-optional so every hand-built
    // construction still compiles, but not @Optional(): a module that does
    // not register the schemas fails at boot. When the release model is
    // missing anyway, every reward grant is refused (fail closed); a missing
    // refusal model only skips the record, which never changes a refusal.
    @InjectModel(RewardKeyRefusal.name)
    private readonly rewardKeyRefusalModel?: Model<RewardKeyRefusal>,
    @InjectModel(RewardKeyRelease.name)
    private readonly rewardKeyReleaseModel?: Model<RewardKeyRelease>,
    // A provisional-score quest's rank prize waits until every order behind
    // it is approved. Optional and last so hand-built constructions compile;
    // when it is missing, such a prize is refused (fail closed).
    @Optional()
    private readonly prizeConfirmation?: QuestPrizeConfirmationService,
    // #6405 Part 25a: the balance gate's reads (checkWithdraw,
    // checkWithdrawMyCashback and findUserByLinkedMyCashbackId) go through
    // WithdrawReadPort. The withdraw, admin and tasks modules provide it.
    // @Optional() and last only so the many specs and recorded modules that
    // build this service without it keep working: they get the MongoDB
    // adapter over the six models above, which sends the same commands.
    @Optional()
    @Inject(WithdrawReadPort)
    withdrawReadPort?: WithdrawReadPort | null,
    // #6405 Part 20b: the cancel of an account-closure payout reads and
    // writes through AccountClosurePayoutPort, in one TransactionPort run.
    // The withdraw module provides both. @Optional() and last for the same
    // reason as withdrawReadPort: a module or spec that builds this service
    // without them gets the MongoDB adapters over the models and the
    // connection above, which send the same commands.
    @Optional()
    @Inject(AccountClosurePayoutPort)
    accountClosurePayoutPort?: AccountClosurePayoutPort | null,
    @Optional()
    @Inject(TransactionPort)
    transactionPort?: TransactionPort | null,
  ) {
    this.withdrawReads =
      withdrawReadPort ??
      new MongoWithdrawReadAdapter(
        userModel,
        feeRateModel,
        conversionModel,
        withdrawModel,
        walletAdjustmentModel,
        userMyCashbackModel,
      );
    this.accountClosurePayouts =
      accountClosurePayoutPort ??
      new MongoAccountClosurePayoutAdapter(
        userModel,
        withdrawModel,
        withdrawMethodModel,
      );
    this.transactions =
      transactionPort ?? new MongoTransactionAdapter(connection);
  }

  /** The balance gate's reads (#6405 Part 25a). Never undefined. */
  private readonly withdrawReads: WithdrawReadPort;
  /** #6405 Part 20b: the account-closure payout cancel's reads and writes. */
  private readonly accountClosurePayouts: AccountClosurePayoutPort;
  /** #6405 Part 20b: the account-closure payout cancel's transaction. */
  private readonly transactions: TransactionPort;

  /**
   * Runtime payout rails. Missing CountriesService (unit tests that
   * construct this class by hand) falls back to the seeded merchandising
   * tenants. Production always injects the registry so Create country can
   * open crypto for a new ISO-2 without a binary bump.
   */
  private async payoutRailCountries() {
    return this.countries
      ? (await this.countries.list()).countries
      : SEEDED_COUNTRIES;
  }

  /**
   * PDPA-safe withdraw funnel emit. Always called AFTER the durable write that
   * justifies the event — never inside `session.withTransaction` (Mongo may
   * retry the callback). Fire-and-forget: analytics must not fail a payout.
   */
  private captureWithdrawRequested(input: {
    userId: string;
    withdrawMethod: string;
    amount: number | undefined;
    currency?: string;
    withdrawalId?: string;
  }): void {
    if (!this.analytics) return;
    this.analytics
      .capture(
        'withdraw_requested',
        { userId: input.userId, platform: 'api' },
        {
          withdraw_method: input.withdrawMethod,
          amount_band: amountBand(input.amount),
          currency: input.currency,
          ...(input.withdrawalId
            ? {
                withdrawal_id_hash: hashAnalyticsId(
                  'withdrawal',
                  input.withdrawalId,
                ),
              }
            : {}),
        },
      )
      .catch((error: unknown) =>
        this.logger.error(
          `Analytics emit failed for withdraw_requested: ${
            error instanceof Error ? error.name : 'unknown error'
          }`,
        ),
      );
  }

  /**
   * Internal ops alert for a new withdrawal request.
   *
   * Same discipline as `captureWithdrawRequested`: called only AFTER the
   * reservation transaction has durably committed, never inside
   * `session.withTransaction` (Mongo may retry the callback), and never on an
   * idempotent replay.
   *
   * Fire-and-forget with an explicit `.catch()` rather than a bare `void`.
   * `OpsAlertService.dispatch` is documented never to throw — but a bare `void`
   * on a promise that rejects anyway is an UNHANDLED REJECTION, which terminates
   * the Node process. Staking API liveness on another class keeping a
   * documentation promise is not a trade worth making for an internal alert.
   *
   * PDPA: the member is identified only by the last 6 hex of their id. An ops
   * distribution mailbox is a wider audience than one inbox, so no email, phone,
   * bank account, or wallet address may cross this boundary.
   */
  private alertOpsWithdrawRequested(input: {
    userId: string;
    withdrawMethod: string;
    amount: number | undefined;
    currency?: string;
    withdrawalId: string;
  }): void {
    const amount = Number(input.amount ?? Number.NaN);
    this.opsAlerts
      .dispatch({
        event: 'ops.withdrawal.requested',
        // The withdrawal id is the occurrence identity, so a retried request that
        // resolves to the same record cannot produce a second alert.
        occurrenceId: input.withdrawalId,
        vars: {
          // #3106: cut to 2 decimals, never rounded.
          amount: Number.isFinite(amount) ? cutMoney2(amount).toFixed(2) : '',
          currency: input.currency ?? '',
          method: input.withdrawMethod,
          reference: input.withdrawalId,
          userRef: input.userId.slice(-6),
          occurredAt: new Date().toISOString(),
        },
      })
      .catch(() => {
        // Recipient and provider detail must not reach the logs; the event name
        // plus the ops ledger is enough to correlate.
        this.logger.error(
          'Ops alert for a new withdrawal request could not be dispatched.',
        );
      });
  }

  /**
   * Internal ops receipt after money actually left — bank Approve with slip,
   * or MiniPay mark-paid. Same PDPA and fire-and-forget rules as
   * {@link alertOpsWithdrawRequested}.
   */
  private alertOpsWithdrawPaid(input: {
    userId: string;
    withdrawMethod: string;
    amount: number | undefined;
    currency?: string;
    withdrawalId: string;
  }): void {
    const amount = Number(input.amount ?? Number.NaN);
    this.opsAlerts
      .dispatch({
        event: 'ops.withdrawal.paid',
        occurrenceId: input.withdrawalId,
        vars: {
          // #3106: cut to 2 decimals, never rounded.
          amount: Number.isFinite(amount) ? cutMoney2(amount).toFixed(2) : '',
          currency: input.currency ?? '',
          method: input.withdrawMethod,
          reference: input.withdrawalId,
          userRef: input.userId.slice(-6),
          occurredAt: new Date().toISOString(),
        },
      })
      .catch(() => {
        this.logger.error(
          'Ops alert for a paid withdrawal could not be dispatched.',
        );
      });
  }

  private captureWithdrawBlocked(input: {
    userId: string;
    blockReason: WithdrawBlockReason;
    amount?: number;
  }): void {
    if (!this.analytics) return;
    this.analytics
      .capture(
        'withdraw_blocked',
        { userId: input.userId, platform: 'api' },
        {
          block_reason: input.blockReason,
          amount_band: amountBand(input.amount),
        },
      )
      .catch((error: unknown) =>
        this.logger.error(
          `Analytics emit failed for withdraw_blocked: ${
            error instanceof Error ? error.name : 'unknown error'
          }`,
        ),
      );
  }

  private captureCashbackWithdrawSuccess(input: {
    userId: string;
    withdrawMethod: string;
    amount: number | undefined;
    createdAt?: Date | string | null;
    withdrawalId?: string;
  }): void {
    if (!this.analytics) return;
    let processing_duration_h: number | undefined;
    if (input.createdAt) {
      const createdMs = new Date(input.createdAt).getTime();
      if (Number.isFinite(createdMs)) {
        processing_duration_h =
          Math.round(((Date.now() - createdMs) / 3_600_000) * 100) / 100;
      }
    }
    this.analytics
      .capture(
        'cashback_withdraw_success',
        { userId: input.userId, platform: 'api' },
        {
          withdraw_method: input.withdrawMethod,
          amount_band: amountBand(input.amount),
          ...(processing_duration_h !== undefined
            ? { processing_duration_h }
            : {}),
          ...(input.withdrawalId
            ? {
                withdrawal_id_hash: hashAnalyticsId(
                  'withdrawal',
                  input.withdrawalId,
                ),
              }
            : {}),
        },
      )
      .catch((error: unknown) =>
        this.logger.error(
          `Analytics emit failed for cashback_withdraw_success: ${
            error instanceof Error ? error.name : 'unknown error'
          }`,
        ),
      );
  }

  private captureWithdrawFailed(input: {
    userId: string;
    failureReason: WithdrawFailureReason;
    amount?: number;
    withdrawalId?: string;
  }): void {
    if (!this.analytics) return;
    this.analytics
      .capture(
        'withdraw_failed',
        { userId: input.userId, platform: 'api' },
        {
          failure_reason: input.failureReason,
          amount_band: amountBand(input.amount),
          ...(input.withdrawalId
            ? {
                withdrawal_id_hash: hashAnalyticsId(
                  'withdrawal',
                  input.withdrawalId,
                ),
              }
            : {}),
        },
      )
      .catch((error: unknown) =>
        this.logger.error(
          `Analytics emit failed for withdraw_failed: ${
            error instanceof Error ? error.name : 'unknown error'
          }`,
        ),
      );
  }

  /**
   * Fire-and-forget notification for a withdrawal lifecycle transition.
   *
   * Called only AFTER the state transition has durably won, so a member is never
   * told about a transition that did not happen. Swallows every error: mail is
   * not allowed to fail a payout that already settled on-chain. Idempotency is
   * the notification service's job — the withdrawal id is the occurrence id, so
   * a replayed admin action cannot email twice.
   */
  private async notifyWithdrawTransition(
    event: WithdrawalNotificationEvent,
    record: WithdrawalNotificationRecord,
    /**
     * Member-facing explanation, only meaningful for `withdrawal.rejected`. Kept
     * out of `record` on purpose: this is notification copy, not a field of the
     * withdrawal document. Never pass the internal `flag_reason` through here —
     * "on_chain_record_failed" is an operator string, not an explanation.
     */
    reason?: string,
  ): Promise<void> {
    try {
      // Built by the shared helper so the admin bank-transfer approval formats
      // the same withdrawal exactly the way this service does.
      await this.notifications.dispatch(
        withdrawalNotificationInput(event, record, reason),
      );
    } catch {
      this.logger.error(
        `Withdrawal notification dispatch threw for event ${event}; the withdrawal transition is unaffected.`,
      );
    }
  }

  private toCouponLike(doc: WithdrawFeeCouponDocument): WithdrawFeeCouponLike {
    return {
      _id: String(doc._id),
      code: doc.code,
      name: doc.name,
      discount_mode: doc.discount_mode,
      discount_value: doc.discount_value,
      currency: doc.currency,
      disabled: doc.disabled,
      start_at: doc.start_at,
      end_at: doc.end_at,
      quantity: doc.quantity,
      quantity_used: doc.quantity_used,
      unlimited_quantity: doc.unlimited_quantity,
      usage_per_user: doc.usage_per_user,
      applies_to: doc.applies_to,
      min_withdraw_amount: doc.min_withdraw_amount,
    };
  }

  private previewFailureMessage(reason: string): string {
    switch (reason) {
      case 'below_minimum':
        return 'Amount is below the minimum withdrawal.';
      case 'insufficient_balance':
        return 'Insufficient cashback balance.';
      case 'negative_receive':
        return 'Withdrawal amount is too low after fees.';
      case 'coupon_disabled':
        return 'This coupon is disabled.';
      case 'coupon_not_started':
        return 'This coupon is not active yet.';
      case 'coupon_expired':
        return 'This coupon has expired.';
      case 'coupon_exhausted':
        return 'This coupon has no remaining uses.';
      case 'coupon_user_limit':
        return 'You have already used this coupon.';
      case 'coupon_currency_mismatch':
        return 'This coupon does not apply to the selected currency.';
      case 'coupon_method_mismatch':
        return 'This coupon does not apply to the selected withdrawal method.';
      default:
        return 'Unable to preview withdrawal fee.';
    }
  }

  private async resolveGoGoPassWithdrawalBenefit(input: {
    userId: Types.ObjectId;
    baseFee: number;
    currency: string;
    now: Date;
    session?: ClientSession;
  }): Promise<GoGoPassWithdrawalBenefit | null> {
    const membershipQuery = this.membershipModel.findOne({
      user_id: input.userId,
      ...revenueCatBenefitMembershipFilter(this.revenueCatOptions, input.now),
    });
    if (input.session) membershipQuery.session(input.session);
    const membership = await membershipQuery.exec();
    if (!membership?._id) return null;
    if (
      !revenueCatMembershipQualifiesForBenefitAt(
        membership.toObject
          ? (membership.toObject() as unknown as Record<string, unknown>)
          : (membership as unknown as Record<string, unknown>),
        this.revenueCatOptions,
        input.now,
        input.now,
      )
    ) {
      return null;
    }
    await this.gogopassIndexReadiness.assertReady();

    const purchaseAnchor =
      membership.source === 'revenuecat'
        ? membership.original_purchase_at
        : membership.start_date;
    if (
      !(purchaseAnchor instanceof Date) ||
      Number.isNaN(purchaseAnchor.getTime())
    ) {
      return null;
    }

    let period: { startsAt: Date; endsAt: Date };
    try {
      period = resolveGoGoPassBenefitMonth(purchaseAnchor, input.now);
    } catch {
      return null;
    }
    const periodEnd = new Date(
      Math.min(period.endsAt.getTime(), membership.end_date.getTime()),
    );
    const redemptionsQuery = this.gogopassBenefitRedemptionModel.find({
      user_id: input.userId,
      benefit_key: GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY,
      period_start: period.startsAt,
    });
    if (input.session) redemptionsQuery.session(input.session);
    const occupiedSlots = (await redemptionsQuery.exec()).map(
      (redemption) => redemption.slot,
    );
    const waiver = resolveGoGoPassWithdrawWaiver({
      active: true,
      baseFee: input.baseFee,
      currency: input.currency,
      occupiedSlots,
    });
    if (!waiver.eligible) return null;

    return {
      membershipId: new Types.ObjectId(membership._id),
      periodStart: period.startsAt,
      periodEnd,
      slot: waiver.slot,
      discount: waiver.discount,
      finalFee: waiver.finalFee,
      remainingAfterClaim: Math.max(0, 2 - occupiedSlots.length - 1),
    };
  }

  /**
   * Launch market of the requesting user — selects the admin-authored
   * FeeRate.withdraw_regions rule (M0.3). Absent for pre-market accounts,
   * which keeps them on the historical THB/USD scalar lanes.
   */
  /**
   * #1890 / #1912 item 5 — the launch market to DENORMALISE onto a withdraw row
   * at creation, taken from the already-loaded requester document.
   *
   * Every intake lane loads the full user doc before it writes, so this costs
   * no extra read. It returns `undefined` (rather than `toMarket`'s TH
   * fallback) for a legacy account that carries no market: the row is left
   * unmarked instead of being stamped with a market the account never had.
   * The admin read filter folds unmarked rows into the TH view, so nothing
   * disappears — but nothing is asserted either.
   *
   * Miss a lane and the failure is silent: the row lists under TH and a VN
   * payout shows up in the Thai queue.
   */
  private denormalisedRowMarket(owner: unknown): string | undefined {
    const market = (owner as { market?: unknown } | null | undefined)?.market;
    return typeof market === 'string' && market.trim()
      ? toMarket(market)
      : undefined;
  }

  /**
   * The requesting member's market and email, for the scope check and the
   * two-person rule (#3113) on the admin money routes.
   */
  private async resolveWithdrawRequester(
    userId: string,
  ): Promise<{ market?: string; email?: unknown }> {
    const requester = (await this.userModel
      .findById(userId, { market: 1, email: 1 })
      .lean()) as { market?: unknown; email?: unknown } | null;
    const market = requester?.market;
    return {
      ...(typeof market === 'string' && market.trim() ? { market } : {}),
      email: requester?.email,
    };
  }

  private async resolveUserMarket(userId: string): Promise<string | undefined> {
    const requester = await this.userModel
      .findById(userId, { market: 1 })
      .lean();
    const market = (requester as { market?: unknown } | null)?.market;
    return typeof market === 'string' && market.trim() ? market : undefined;
  }

  async lookupWithdrawFeeCoupon(codeRaw: string, userId: string) {
    const code = normalizeWithdrawFeeCouponCode(codeRaw);
    if (!code) {
      throw new HttpException({ message: 'Coupon code not found.' }, 400);
    }
    const found = await this.withdrawFeeCouponModel.findOne({ code }).exec();
    if (!found) {
      throw new HttpException({ message: 'Coupon code not found.' }, 400);
    }
    const coupon = this.toCouponLike(found);
    const userRedemptionCount = await this.withdrawFeeCouponRedemptionModel
      .countDocuments({
        coupon_id: found._id,
        user_id: new Types.ObjectId(userId),
      })
      .exec();
    const applied = applyWithdrawFeeCouponDiscount({
      baseFee: 1,
      currency: coupon.currency,
      method: 'bank_transfer',
      coupon,
      userRedemptionCount,
    });
    if (applied.ok === false) {
      throw new HttpException(
        { message: this.previewFailureMessage(applied.reason) },
        400,
      );
    }
    return {
      code: applied.couponCode,
      name: applied.couponName,
      id: applied.couponId,
      discount_mode: coupon.discount_mode,
      remaining_uses: remainingWithdrawFeeCouponUses(
        coupon.usage_per_user,
        userRedemptionCount,
      ),
      usage_per_user: coupon.usage_per_user,
      start_at: coupon.start_at.toISOString(),
      end_at: coupon.end_at.toISOString(),
    };
  }

  async previewWithdrawFee(dto: PreviewWithdrawFeeDto, userId: string) {
    const currency = String(dto.currency || 'THB').toUpperCase();
    if (!hasWithdrawCurrencyPrecision(dto.amount, currency)) {
      throw new BadRequestException(
        currency === 'THB'
          ? 'THB withdrawal amounts must use at most 2 decimal places.'
          : 'Withdrawal amounts must use at most 6 decimal places.',
      );
    }
    const amount = normalizeWithdrawAmount(dto.amount, currency);
    const fee = await this.feeRateModel.findOne().exec();
    if (!fee) {
      throw new HttpException(
        {
          message:
            'Withdrawals are temporarily unavailable. Please try again later or contact support.',
        },
        400,
      );
    }

    const method = dto.method || 'bank_transfer';
    const balance = await this.checkWithdraw(userId);
    const availableBalance =
      currency === 'THB'
        ? Number(balance.netAmountTHB || 0)
        : Number(balance.netAmount || 0);

    let coupon: WithdrawFeeCouponLike | null = null;
    let userRedemptionCount = 0;
    if (dto.coupon_code?.trim()) {
      const code = normalizeWithdrawFeeCouponCode(dto.coupon_code);
      const found = await this.withdrawFeeCouponModel.findOne({ code }).exec();
      if (!found) {
        throw new HttpException({ message: 'Coupon code not found.' }, 400);
      }
      coupon = this.toCouponLike(found);
      userRedemptionCount = await this.withdrawFeeCouponRedemptionModel
        .countDocuments({
          coupon_id: found._id,
          user_id: new Types.ObjectId(userId),
        })
        .exec();
    }

    const preview = resolveWithdrawFeePreview({
      feeRate: fee,
      amount,
      availableBalance,
      currency,
      method,
      market: await this.resolveUserMarket(userId),
      countries: await this.payoutRailCountries(),
      coupon,
      userRedemptionCount,
    });

    if (preview.ok === false) {
      throw new HttpException(
        { message: this.previewFailureMessage(preview.reason) },
        400,
      );
    }
    if (coupon) return preview;
    const benefit = await this.resolveGoGoPassWithdrawalBenefit({
      userId: new Types.ObjectId(userId),
      baseFee: preview.base_fee,
      currency,
      now: new Date(),
    });
    if (!benefit) return preview;

    return {
      ...preview,
      discount: benefit.discount,
      final_fee: benefit.finalFee,
      you_will_receive: normalizeWithdrawAmount(
        amount - benefit.finalFee,
        currency,
      ),
      gogopass_waiver: {
        discount: benefit.discount,
        periodEnd: benefit.periodEnd.toISOString(),
        periodStart: benefit.periodStart.toISOString(),
        remainingAfterClaim: benefit.remainingAfterClaim,
        slot: benefit.slot,
      },
    };
  }

  async getSign(
    msg: GETSignDTO,
    authenticatedUserId: string | undefined,
  ): Promise<string> {
    assertWithdrawalSettlementsEnabled();
    if (
      !authenticatedUserId ||
      !isValidObjectId(authenticatedUserId) ||
      msg.userid !== authenticatedUserId
    ) {
      throw new ForbiddenException(
        'Withdrawal authorizations can only be issued for the signed-in user.',
      );
    }

    const user = await this.userModel.findById(authenticatedUserId);
    if (!user) {
      throw new UnauthorizedException({ message: 'User not found' });
    }
    // The signature reservation is the USD/stablecoin intake the per-market
    // launch valve exists to keep shut, and like create() (#1912 item 4) it
    // checked only the global switches, so a closed or braked market still got
    // a signed authorization. Only the market's own state is added: the
    // runbook keeps this lane under the settlement switch, not
    // WITHDRAWAL_REQUESTS_ENABLED. Before any reservation or signing.
    assertMarketWithdrawalOpen(
      (user as { market?: string }).market,
      await this.marketAvailability.getAvailability(),
    );
    // #5440: this refusal stays before the replay below, unlike the
    // withdrawal requests' replays: this one hands out a spendable payout
    // signature, and a frozen wallet must not get one.
    if (user.wallet_frozen) {
      throw new ForbiddenException({
        message: 'Your wallet is frozen. Contact support before withdrawing.',
      });
    }
    // #4655: sign only for the wallet this account signs in with (see
    // payout-wallet.ts). An address typed into the profile, sent with a
    // sign-in, or linked from Profile never receives a payout authorization.
    const payoutWallet = provenPayoutWallet(user);
    if (
      !payoutWallet ||
      !ethers.isAddress(msg.userAddress) ||
      ethers.getAddress(payoutWallet) !== ethers.getAddress(msg.userAddress)
    ) {
      throw new ForbiddenException(
        'The payout address does not match the wallet linked to this account.',
      );
    }

    const chain = resolveWithdrawChainConfig(msg.chain);
    const expireAt = BigInt(msg.expireAt);
    const now = BigInt(Math.floor(Date.now() / 1000));
    // Only reject far-future expiry here. The moving 30s minimum applies to newly
    // issued promises below; exact lost-response retries may reuse a durable
    // signature with fewer than 30 seconds remaining until its stored expiry.
    if (expireAt > now + 10n * 60n) {
      throw new BadRequestException(
        'Withdrawal authorization expiry must be 30 seconds to 10 minutes from now.',
      );
    }

    const requestedConversionIds = [
      ...new Set(msg.conversionIdHashes.map((id) => BigInt(id).toString())),
    ].sort((left, right) => (BigInt(left) < BigInt(right) ? -1 : 1));
    let requestedAmount: bigint;
    try {
      requestedAmount = ethers.parseUnits(
        msg.totalCashbackAmount,
        chain.decimal,
      );
    } catch {
      throw new BadRequestException('Invalid withdrawal amount.');
    }
    if (requestedAmount <= 0n) {
      throw new BadRequestException('Invalid withdrawal amount.');
    }

    // Validate signing configuration before committing a reservation. A crash
    // after commit is still safe: an exact retry reuses the durable command.
    const wallet = new ethers.Wallet(process.env.PRIVATE_KEY_WITHDRAW);
    const normalizedAddress = ethers.getAddress(payoutWallet);
    const authorizationEffectHash = createHash('sha256')
      .update(
        JSON.stringify({
          address: normalizedAddress.toLowerCase(),
          amount: requestedAmount.toString(),
          chain: chain.chainId,
          conversion_ids: requestedConversionIds,
          expire_at: expireAt.toString(),
        }),
      )
      .digest('hex');
    const authorizationKey = `signature:${authorizationEffectHash}`;
    const domain = {
      name: 'CashbackLedger',
      version: '1',
      chainId: chain.chainId,
      verifyingContract: chain.contract,
    };
    const types = {
      WithdrawAuthBatch: [
        { name: 'userid', type: 'string' },
        { name: 'userAddress', type: 'address' },
        { name: 'amount', type: 'uint256' },
        { name: 'expireAt', type: 'uint64' },
        { name: 'conversionIdsHash', type: 'bytes32' },
      ],
    };
    const signAuthorization = async (
      conversionIds: string[],
      amount: bigint,
    ) => {
      let conversionIdsHash = ethers.ZeroHash;
      for (const conversionId of conversionIds) {
        conversionIdsHash = keccak256(
          solidityPacked(
            ['bytes32', 'uint256'],
            [conversionIdsHash, conversionId],
          ),
        );
      }
      const signature = await wallet.signTypedData(domain, types, {
        userid: authenticatedUserId,
        userAddress: normalizedAddress,
        amount: amount.toString(),
        expireAt,
        conversionIdsHash,
      });
      return { conversionIdsHash, signature };
    };

    // An expired signature cannot simply disappear: it may have been mined.
    // Reconcile it against chain state before making another spendable promise.
    await this.reconcileExpiredSignatureReservations(authenticatedUserId);

    // #6458 Part 1: the chain is read here, before the per-member lock, so an
    // RPC answer (it has no time limit of its own) never holds the member's
    // withdrawal transaction open. The result, or the failure, is handed to
    // the work below and used where the read used to be, after the replay,
    // the expiry, the active authorization and the entitlement, so every
    // answer comes in the same order as before. A record that lands on chain
    // after this read is refused inside the lock by the reserved rows or the
    // active authorization: every record this server makes or signs for
    // follows a row committed under the same lock. An exact retry of an
    // issued signature is answered by the replay, which never needed chain
    // state, so it does not wait on the chain.
    // #6458 Part 3: the exchange rates the entitlement reads are read here
    // too, beside the chain read, and handed in (`lockedFx`).
    const issuedBefore = await this.withdrawModel
      .findOne(
        {
          user_id: new Types.ObjectId(authenticatedUserId),
          idempotency_key: { $eq: authorizationKey, $type: 'string' },
        },
        { _id: 1 },
      )
      .lean();
    const [recordedOnChain, lockedFx] = issuedBefore
      ? [undefined, unwarmedLockFx()]
      : await Promise.all([
          this.readRecordedConversionIds(authenticatedUserId),
          this.warmWithdrawRates(authenticatedUserId),
        ]);

    const reservation = await this.runSerializedWithdraw(
      authenticatedUserId,
      async (session, lockedUser) => {
        if (
          !lockedUser.address ||
          !ethers.isAddress(lockedUser.address) ||
          ethers.getAddress(lockedUser.address) !== normalizedAddress
        ) {
          throw new ConflictException(
            'The linked payout address changed while authorization was being prepared.',
          );
        }
        const existingCommand = await this.withdrawModel
          .findOne({
            user_id: new Types.ObjectId(authenticatedUserId),
            idempotency_key: authorizationKey,
          })
          .session(session)
          .exec();
        if (existingCommand) {
          const storedExpiryMs =
            existingCommand.authorization_expires_at instanceof Date
              ? existingCommand.authorization_expires_at.getTime()
              : new Date(
                  String(existingCommand.authorization_expires_at ?? ''),
                ).getTime();
          if (
            existingCommand.idempotency_effect_hash !==
              authorizationEffectHash ||
            existingCommand.method !== SIGNATURE_RESERVATION_METHOD ||
            existingCommand.status !== 'pending' ||
            existingCommand.authorization_state !== 'issued' ||
            existingCommand.authorization_slot_active !== true ||
            !existingCommand.authorization_signature ||
            !Number.isFinite(storedExpiryMs) ||
            Math.floor(storedExpiryMs / 1000) !== Number(expireAt) ||
            storedExpiryMs <= Date.now()
          ) {
            throw new ConflictException(
              'This withdrawal authorization is no longer reusable.',
            );
          }
          return {
            record: existingCommand,
            signature: existingCommand.authorization_signature,
          };
        }

        // The moving minimum protects only a newly issued spendable promise.
        // Exact lost-response retries above reuse their durable signature until
        // its stored expiry, even when fewer than 30 seconds remain.
        const lockedNow = BigInt(Math.floor(Date.now() / 1000));
        if (expireAt < lockedNow + 30n) {
          throw new BadRequestException(
            'Withdrawal authorization expiry must be 30 seconds to 10 minutes from now.',
          );
        }

        const activeAuthorization = await this.withdrawModel
          .findOne({
            user_id: new Types.ObjectId(authenticatedUserId),
            authorization_slot_active: true,
          })
          .session(session)
          .exec();
        if (activeAuthorization) {
          throw new ConflictException(
            'A withdrawal authorization is already active for this account.',
          );
        }

        // Derive the promise from the same authoritative ledger used by bank,
        // manual, and server-recorded withdrawals while holding their shared
        // per-user serialization lock.
        const entitlement = await this.checkWithdraw(
          authenticatedUserId,
          HQ_ACCESS,
          lockedFx,
        );
        // #6458 Part 1: read before the lock, above. A failed read answers
        // here, where it always did. No read at all means the issued command
        // seen before the lock is gone: fail closed the same way.
        if (!recordedOnChain) throw chainStateUnavailable();
        if ('failure' in recordedOnChain) throw recordedOnChain.failure;
        const reservedWithdrawals = await this.withdrawModel
          .find({
            user_id: new Types.ObjectId(authenticatedUserId),
            status: reservedWithdrawStatusMongoMatch(),
            conversion_id: { $ne: [] },
          })
          .select('conversion_id')
          .lean();
        const unavailableConversionIds = new Set([
          ...recordedOnChain.ids,
          ...reservedWithdrawals.flatMap((withdrawal) =>
            (withdrawal.conversion_id ?? [])
              .map(canonicalUint256)
              .filter((id): id is string => id !== null),
          ),
        ]);
        const serverConversionIds = [
          ...new Set(
            entitlement.data
              .map((conversion) => canonicalUint256(conversion.conversion_id))
              .filter((id): id is string => id !== null)
              .filter((id) => !unavailableConversionIds.has(id)),
          ),
        ].sort((left, right) => (BigInt(left) < BigInt(right) ? -1 : 1));
        if (
          serverConversionIds.length === 0 ||
          serverConversionIds.length !== msg.conversionIdHashes.length ||
          serverConversionIds.length !== requestedConversionIds.length ||
          serverConversionIds.some(
            (conversionId, index) =>
              conversionId !== requestedConversionIds[index],
          )
        ) {
          throw new ConflictException(
            'The requested conversions no longer match your available cashback.',
          );
        }

        const authoritativeAmount = String(entitlement.netAmount);
        let serverAmount: bigint;
        try {
          serverAmount = ethers.parseUnits(authoritativeAmount, chain.decimal);
        } catch {
          throw new BadRequestException('Invalid withdrawal amount.');
        }
        if (serverAmount <= 0n || requestedAmount !== serverAmount) {
          throw new ConflictException(
            'The requested amount no longer matches your available cashback.',
          );
        }
        const numericConversionIds = serverConversionIds.map(Number);
        if (
          numericConversionIds.some(
            (conversionId) => !Number.isSafeInteger(conversionId),
          )
        ) {
          throw new BadRequestException(
            'A conversion id is too large for this withdrawal ledger.',
          );
        }

        const amount = Number(authoritativeAmount);
        const { conversionIdsHash, signature } = await signAuthorization(
          serverConversionIds,
          serverAmount,
        );
        const [record] = await this.withdrawModel.create(
          [
            {
              user_id: new Types.ObjectId(authenticatedUserId),
              // #1890 — signature-reservation lane. Easy to miss because it
              // shares no field list with the other intakes.
              market: this.denormalisedRowMarket(user),
              status: 'pending',
              address: normalizedAddress,
              tx_hash: '',
              tx_hash_record: '',
              percent_fee: 0,
              amount_total: amount,
              amount_net: amount,
              method: SIGNATURE_RESERVATION_METHOD,
              currency: 'USD',
              conversion_id: numericConversionIds,
              mycashback_id: [],
              chain: String(chain.chainId),
              idempotency_key: authorizationKey,
              idempotency_effect_hash: authorizationEffectHash,
              chain_record_state: 'reserved',
              authorization_expires_at: new Date(Number(expireAt) * 1000),
              authorization_state: 'issued',
              authorization_request_hash: authorizationEffectHash,
              authorization_signature: signature,
              authorization_amount_atomic: serverAmount.toString(),
              authorization_conversion_hash: conversionIdsHash,
              authorization_chain_id: chain.chainId,
              authorization_contract: chain.contract.toLowerCase(),
              authorization_slot_active: true,
            },
          ],
          { session },
        );
        return { record, signature };
      },
    );
    return reservation.signature;
  }

  /**
   * Releases an expired EIP-712 reservation only after the signature is no
   * longer executable plus a conservative chain-finality grace period, and a
   * fail-closed chain read verifies whether its conversions were recorded. A
   * fully recorded batch becomes approved. Absence or a partial batch remains
   * reserved for manual review: without the contract source in this repository,
   * absence is not strong enough evidence that no payout occurred.
   */
  async reconcileExpiredSignatureReservations(userId: string): Promise<void> {
    if (!isValidObjectId(userId)) return;
    const cutoff = new Date(Date.now() - SIGNATURE_RECONCILIATION_GRACE_MS);
    const expired = await this.withdrawModel
      .find({
        user_id: new Types.ObjectId(userId),
        method: SIGNATURE_RESERVATION_METHOD,
        status: 'pending',
        authorization_expires_at: { $lte: cutoff },
      })
      .lean();
    if (expired.length === 0) return;

    const chainIds = [
      ...new Set(
        expired
          .map((record) => Number(record.chain))
          .filter((chainId) => {
            try {
              resolveWithdrawChainConfig(chainId);
              return true;
            } catch {
              return false;
            }
          }),
      ),
    ];
    if (chainIds.length === 0 || chainIds.length > expired.length) {
      throw new HttpException(
        {
          message:
            'An expired withdrawal authorization requires manual chain review.',
        },
        503,
      );
    }
    const chainState = new Map<number, Set<string>>();
    await Promise.all(
      chainIds.map(async (chainId) => {
        chainState.set(
          chainId,
          new Set(
            await this.getConversionIdsWithdrawedByUserId(
              userId,
              chainId,
              true,
            ),
          ),
        );
      }),
    );

    let unresolvedOutcome = false;
    await this.runSerializedWithdraw(userId, async (session) => {
      for (const record of expired) {
        const conversionIds = (record.conversion_id ?? [])
          .map(canonicalUint256)
          .filter((id): id is string => id !== null);
        const recorded = chainState.get(Number(record.chain));
        if (!recorded || conversionIds.length === 0) {
          unresolvedOutcome = true;
          continue;
        }
        const recordedCount = conversionIds.filter((conversionId) =>
          recorded.has(conversionId),
        ).length;
        const filter = {
          _id: record._id,
          user_id: new Types.ObjectId(userId),
          method: SIGNATURE_RESERVATION_METHOD,
          status: 'pending',
          authorization_slot_active: true,
          authorization_expires_at: { $lte: cutoff },
        };
        // #5305: each hold is the system's own flag (`systemFlag`), so the
        // admin cannot remove it as their own.
        if (recordedCount === conversionIds.length) {
          unresolvedOutcome = true;
          await this.withdrawModel.findOneAndUpdate(
            filter,
            {
              $set: {
                authorization_state: 'executed_unclaimed',
                chain_record_confirmed_at: new Date(),
                ...systemFlag('signature_executed_unclaimed'),
              },
            },
            { session },
          );
        } else {
          unresolvedOutcome = true;
          await this.withdrawModel.findOneAndUpdate(
            filter,
            {
              $set: {
                authorization_state: 'expired_unverified',
                ...systemFlag(
                  recordedCount === 0
                    ? 'signature_expired_chain_unconfirmed'
                    : 'signature_partial_chain_state',
                ),
              },
            },
            { session },
          );
        }
      }
    });

    if (unresolvedOutcome) {
      throw new HttpException(
        {
          message:
            'An expired withdrawal authorization requires manual chain review.',
        },
        503,
      );
    }
  }

  async getConversionIdsWithdrawedByUserId(
    userId: string,
    chainId: number,
    failClosed = false,
  ): Promise<string[]> {
    try {
      const abi = [
        {
          inputs: [{ internalType: 'string', name: 'userid', type: 'string' }],
          name: 'getConversionIdsByUserId',
          outputs: [{ internalType: 'uint256[]', name: '', type: 'uint256[]' }],
          stateMutability: 'view',
          type: 'function',
        },
      ];
      const chain = resolveWithdrawChainConfig(chainId);

      // console.log('Using contract address:', contractAddress);
      // console.log('Using contract address:', rpc);

      const provider = new ethers.JsonRpcProvider(chain.rpc);
      // const provider = new ethers.JsonRpcProvider(process.env.RPC_URL_POLYGON);
      const contract = new ethers.Contract(chain.contract, abi, provider);
      const conversionIds = await contract.getConversionIdsByUserId(userId);
      // Preserve uint256 precision and one runtime type. Number(id) both loses
      // large ids and made the downstream string lookup fail open.
      const conversionIdsStringArray: string[] = conversionIds.map((id) =>
        id.toString(),
      );
      return conversionIdsStringArray;
    } catch (error) {
      this.logger.error(
        `Unable to read on-chain conversion ids for chain ${chainId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      if (failClosed) {
        throw chainStateUnavailable();
      }
      return [];
    }
  }

  /**
   * #6458 Part 1: the conversion ids recorded on every configured chain, read
   * fail-closed, for getSign to hand to the work inside its lock. A failed
   * read is kept, not thrown, so the lock answers it where it always did.
   */
  private async readRecordedConversionIds(
    userId: string,
  ): Promise<{ ids: string[] } | { failure: unknown }> {
    try {
      const withdrawnByChain = await Promise.all(
        configuredWithdrawChainIds().map((chainId) =>
          this.getConversionIdsWithdrawedByUserId(userId, chainId, true),
        ),
      );
      return { ids: withdrawnByChain.flat() };
    } catch (failure) {
      return { failure };
    }
  }
  async checkWithdraw2(id: string, requireChainState = false) {
    const user = await this.userModel.findOne({
      _id: new Types.ObjectId(id),
    });
    if (!user) {
      throw new UnauthorizedException({
        message: 'Your session has expired. Please sign in again.',
      });
    }
    const fee = await this.feeRateModel.findOne().exec();
    if (!fee) {
      // Missing fee-rate config is an operational problem, not a client one.
      this.logger.error('Withdrawal blocked: no FeeRate document configured.');
      throw new HttpException(
        {
          message:
            'Withdrawals are temporarily unavailable. Please try again later or contact support.',
        },
        400,
      );
    }
    // console.log('Checking withdraw for user:', user._id.toString());
    const conversionIdsWithdrawedPolygon =
      await this.getConversionIdsWithdrawedByUserId(
        user._id.toString(),
        Number(process.env.CHAIN_ID_WITHDRAW_POLYGON),
        requireChainState,
      );

    const conversionIdsWithdrawedBNB =
      await this.getConversionIdsWithdrawedByUserId(
        user._id.toString(),
        Number(process.env.CHAIN_ID_WITHDRAW_BNB),
        requireChainState,
      );

    const conversionIdsWithdrawedSonic =
      await this.getConversionIdsWithdrawedByUserId(
        user._id.toString(),
        Number(process.env.CHAIN_ID_WITHDRAW_SONIC),
        requireChainState,
      );

    const conversionIdsWithdrawedCelo =
      await this.getConversionIdsWithdrawedByUserId(
        user._id.toString(),
        Number(process.env.CHAIN_ID_WITHDRAW_CELO),
        requireChainState,
      );
    // console.log('conversionIdsWithdrawed:', conversionIdsWithdrawed);
    const conversionIdsWithdrawed = [
      ...conversionIdsWithdrawedPolygon,
      ...conversionIdsWithdrawedBNB,
      ...conversionIdsWithdrawedSonic,
      ...conversionIdsWithdrawedCelo,
    ];
    // console.log('conversionIdsWithdrawed total:', conversionIdsWithdrawed);
    // const conversions = await this.involveService.getConversionAll({
    //   page: 1,
    //   limit: 10,
    // });

    // let allConversions = conversions.data.data;
    // let currentPage = 1;

    // while (conversions.data.nextPage) {
    //   currentPage++;
    //   const nextConversions = await this.involveService.getConversionAll({
    //     page: currentPage,
    //     limit: 10,
    //   });
    //   allConversions = allConversions.concat(nextConversions.data.data);
    //   conversions.data.nextPage = nextConversions.data.nextPage;
    // }
    const allConversions = await this.conversionModel
      .find(
        buildWithdrawableUserConversionsFilter(
          user._id,
          resolvePaidOnlyWithdrawFrom(),
        ),
      )
      .lean();
    const withdrawList = await this.withdrawModel
      .find({
        user_id: new Types.ObjectId(user._id),
        status: reservedWithdrawStatusMongoMatch(),
      })
      .lean();

    const withdrawnConversionIds = withdrawList.flatMap(
      (withdraw) => withdraw.conversion_id,
    );
    // console.log('withdrawnConversionIds', withdrawnConversionIds);

    const approvedList = allConversions.filter(
      (item) =>
        !withdrawnConversionIds.includes(item.conversion_id) &&
        !conversionIdsWithdrawed.includes(item.conversion_id?.toString()),
    );

    const groupedByCurrency = approvedList.reduce(
      (acc, item) => {
        const currency = item.currency || 'unknown';
        if (!acc[currency]) {
          acc[currency] = [];
        }
        acc[currency].push(item);
        return acc;
      },
      {} as Record<string, any[]>,
    );

    const totalPayoutByCurrency = Object.entries(groupedByCurrency).reduce(
      (acc, [currency, items]) => {
        const totalPayout = (items as any[]).reduce(
          (sum, item) => sum + (Number(item.payout || 0) || 0),
          0,
        );
        acc[currency] = totalPayout;
        return acc;
      },
      {} as Record<string, number>,
    );

    // Convert to USD
    const totalPayoutInUSD = await Promise.all(
      Object.entries(totalPayoutByCurrency).map(async ([currency, amount]) => {
        if (currency === 'USD') {
          return { currency, amount, usdAmount: amount };
        }
        // You'll need to implement currency conversion logic here
        const usdAmount = await this.convertCurrencyUsd(currency, amount);
        // const usdAmount = amount; // Placeholder - implement actual conversion
        return {
          currency,
          amount,
          usdAmount: usdAmount.usdAmount,
          exchangeRate: usdAmount.exchangeRate,
        };
      }),
    );

    // Convert to THB
    const totalPayoutInTHB = await Promise.all(
      Object.entries(totalPayoutByCurrency).map(async ([currency, amount]) => {
        // You'll need to implement currency conversion logic here
        const thbAmount = await this.convertCurrencyThb(currency, amount);
        // const usdAmount = amount; // Placeholder - implement actual conversion
        return {
          currency,
          amount,
          thbAmount: thbAmount.amount,
          exchangeRate: thbAmount.exchangeRate,
        };
      }),
    );

    const totalUSDAmount = totalPayoutInUSD.reduce(
      (sum, item) => sum + (item.usdAmount || 0),
      0,
    );

    const totalTHBAmount = totalPayoutInTHB.reduce(
      (sum, item) => sum + (item.thbAmount || 0),
      0,
    );
    // Calculate total amount after fee deduction
    const feePercentage = fee.system; // Using system fee rate
    const fee_withdraw_thb = fee.fee_withdraw_thb;
    const fee_withdraw_usd = fee.fee_withdraw_usd;
    const feeAmount = (totalUSDAmount * feePercentage) / 100;
    const netTotalUsd = totalUSDAmount - feeAmount - fee_withdraw_usd;
    const netAmount = isNaN(netTotalUsd) ? 0 : netTotalUsd;

    const feeAmountTHB = (totalTHBAmount * feePercentage) / 100;
    const netTotalThb = totalTHBAmount - feeAmountTHB - fee_withdraw_thb;
    const netAmountTHB = isNaN(netTotalThb) ? 0 : netTotalThb;

    // Check if net amount meets minimum withdrawal threshold
    const minimumWithdrawal = fee.minimum_withdraw_thb; // You can make this configurable
    if (netAmountTHB < minimumWithdrawal) {
      throw new HttpException(
        {
          message: `Minimum withdrawal amount is $${minimumWithdrawal}. Current net amount: $${netAmount.toFixed(2)}`,
          fee,
        },
        400,
      );
    }
    return {
      totalPayoutInUSD,
      netAmount: netAmount.toFixed(2),
      feeAmount: feeAmount.toFixed(2),
      totalUSDAmount: totalUSDAmount.toFixed(2),
      feePercentage,
      totalTHBAmount: totalTHBAmount.toFixed(2),
      feeAmountTHB: feeAmountTHB.toFixed(2),
      netAmountTHB: netAmountTHB.toFixed(2),
      data: approvedList,
      fee,
    };
  }

  async checkWithdraw(
    id: string,
    access: AdminGeoAccess = HQ_ACCESS,
    // #3928 — BALANCE_READ_FX for display reads only; gates keep the default.
    fx: FxReadOptions = {},
  ) {
    if (!id || !isValidObjectId(id)) {
      throw new UnauthorizedException({ message: 'User not found' });
    }

    const [user, fee] = await Promise.all([
      this.withdrawReads.findMember(id),
      this.withdrawReads.findFeeRate(),
    ]);
    if (!user) {
      throw new UnauthorizedException({ message: 'User not found' });
    }
    assertInScope(marketCodesOf(user), access.countrySet);
    if (!fee) {
      this.logger.error('Withdrawal blocked: no FeeRate document configured.');
      throw new HttpException(
        {
          message:
            'Withdrawals are temporarily unavailable. Please try again later or contact support.',
        },
        400,
      );
    }

    // #998: Max cap only on/after customer-app disclosure (Fee system % always).
    const maxCapEnforceFrom = resolveMaxCapEnforceFrom(
      process.env.MAX_CAP_ENFORCE_FROM,
    );
    // #3107 D3: from the cut-over, an Involve order approved at or after it
    // counts only once the partner has paid GGC. Unset is today's rule.
    const paidOnlyFrom = resolvePaidOnlyWithdrawFrom();

    const [allConversions, withdrawList, walletAdjustments] = await Promise.all(
      [
        // prod-readiness F7: join the per-offer max_cap (source-pinned lookup,
        // identical to listCheckWithdrawNew) so the balance gate caps each
        // conversion at offer.max_cap ?? fee.max_cap — the same ceiling the
        // customer display applies — instead of the flat global fee.max_cap.
        // #998: datetime_conversion is required so pre-disclosure rows stay
        // fee-only (no Max cap) via effectiveMaxCap below.
        this.withdrawReads.withdrawableConversions(
          user._id,
          paidOnlyFrom,
          fee.max_cap,
        ),
        // Every settled spelling MUST stay in the deduction set: once a
        // withdrawal reaches 'approved'/'paid' (or carries the legacy
        // 'completed'), dropping it here re-credits the balance and allows a
        // second withdrawal of the same funds (double-withdraw). The set is
        // owned by withdraw-status.ts so it cannot drift per call site.
        this.withdrawReads.reservedWithdrawals(user._id),
        this.withdrawReads.walletAdjustments(user._id),
      ],
    );

    const unresolvedManualPolicy = allConversions.some(
      (item) =>
        (item.catalog_offer_source === 'manual' ||
          item.attribution_source === 'shop_detail_manual') &&
        item.catalog_policy_resolved !== true,
    );
    if (unresolvedManualPolicy) {
      throw new HttpException(
        {
          statusCode: 503,
          code: 'MANUAL_CASHBACK_POLICY_UNRESOLVED',
          message:
            'Cashback balance is temporarily unavailable while an offer policy is verified.',
        },
        503,
      );
    }

    const payoutConversionGroupCurrency = allConversions.reduce(
      (acc, item) => {
        const currency = item.currency || 'USD';
        if (!acc[currency]) {
          acc[currency] = 0;
        }

        const terms = storedPurchaseTerms(item, fee.max_cap);
        const locked = lockedCashbackOf(item);
        if (isFeeExemptConversion(item)) {
          // Payouts GoGoCash minted — quest prizes and referral bonuses — are
          // uncapped and fee-exempt. The fee was already taken out of the
          // brand cashback that funded them, so charging it here takes it
          // twice and the member receives less than they were promised.
          acc[currency] += item.payout;
        } else if (locked !== null) {
          // #3106: an order locked at Confirmed pays the locked cashback; a
          // later partner change to `payout` does not re-price it.
          acc[currency] += locked;
        } else if (terms) {
          // #3106: a purchase stored with its brand terms pays on those terms,
          // cut to 2 decimals per line — the terms branch of payoutNew.
          acc[currency] += purchaseTermsNet(item.payout, terms);
        } else {
          // prod-readiness F7 + #998: fee first, then Max cap only on/after
          // disclosure cutoff. Pre-cutoff → Infinity cap → fee-only net
          // (FeeRate.system % to GoGoCash). Matches listCheckWithdrawNew.payoutNew.
          const configuredCap =
            typeof item.max_cap === 'number' ? item.max_cap : fee.max_cap;
          const maxCap = effectiveMaxCap({
            datetimeConversion: item.datetime_conversion,
            // SEC-9: an undated row is judged by when we first stored it.
            firstStoredAt: item.createdAt,
            cutoff: maxCapEnforceFrom,
            offerMaxCap: configuredCap,
            feeMaxCap: fee.max_cap,
          });
          acc[currency] += cappedConversionNet(item.payout, fee.system, maxCap);
        }
        return acc;
      },
      {} as Record<string, number>,
    );

    // get withdrawn ---------------------

    const withdrawnAmountByCurrency = withdrawList.reduce(
      (acc, withdraw) => {
        const currency =
          withdraw.currency == 'USDT' || withdraw.currency == 'USDC'
            ? 'USD'
            : withdraw.currency;
        if (!acc[currency]) {
          acc[currency] = 0;
        }
        // The lean row as stored (#6405 Part 25a): the cast only restates the
        // type main's schema gave it; the sum is unchanged.
        acc[currency] += (withdraw.amount_total || 0) as number;
        return acc;
      },
      {} as Record<string, number>,
    );

    const availablePayoutByCurrency = Object.entries(
      payoutConversionGroupCurrency,
    ).reduce(
      (acc, [currency, amount]) => {
        // const withdrawn = withdrawnAmountByCurrency[currency] || 0;
        // console.log('withdrawn', withdrawn);
        // acc[currency] = amount - withdrawn;
        acc[currency] = amount;
        return acc;
      },
      {} as Record<string, number>,
    );

    // Administrative credits/debits are a real ledger, not display-only
    // annotations. Convert each signed entry into both authoritative balance
    // currencies so every withdrawal gate observes the same result. The sign
    // rule is shared with the wallet summary (listCheckWithdrawNew).
    const adjustmentAmounts = walletAdjustments.map(signedWalletAdjustment);

    // #3928 — every conversion, and the MyCashback balance, in one round. Each
    // group used to wait for the one before it, so a cold or slow FX site cost
    // one full wait per group: 20 s at the 5 s timeout. The groups do not
    // depend on each other, and the shared rate table fetches each base once.
    const [
      sumWithdrawInUSD,
      sumWithdrawInTHB,
      payoutInUSD,
      payoutInTHB,
      adjustmentInUSD,
      adjustmentInTHB,
      MCBCashback,
    ] = await Promise.all([
      Promise.all(
        Object.entries(withdrawnAmountByCurrency).map(
          async ([currency, amount]) => {
            if (currency === 'USD') {
              return { currency, amount, usdAmount: amount };
            }
            const converted = await this.convertCurrencyUsd(
              currency,
              amount,
              fx,
            );
            return {
              currency,
              amount,
              usdAmount: converted.usdAmount,
              exchangeRate: converted.exchangeRate,
            };
          },
        ),
      ),
      Promise.all(
        Object.entries(withdrawnAmountByCurrency).map(
          async ([currency, amount]) => {
            if (currency === 'THB') {
              return { currency, amount, thbAmount: amount };
            }
            const converted = await this.convertCurrencyThb(
              currency,
              amount,
              fx,
            );
            return {
              currency,
              amount,
              thbAmount: converted.amount,
              exchangeRate: converted.exchangeRate,
            };
          },
        ),
      ),
      Promise.all(
        Object.entries(availablePayoutByCurrency).map(
          async ([currency, amount]) => {
            if (currency === 'USD') {
              return { currency, amount, usdAmount: amount };
            }
            const converted = await this.convertCurrencyUsd(
              currency,
              amount,
              fx,
            );
            return {
              currency,
              amount,
              usdAmount: converted.usdAmount,
              exchangeRate: converted.exchangeRate,
            };
          },
        ),
      ),
      Promise.all(
        Object.entries(availablePayoutByCurrency).map(
          async ([currency, amount]) => {
            if (currency === 'THB') {
              return { currency, amount, thbAmount: amount };
            }
            const converted = await this.convertCurrencyThb(
              currency,
              amount,
              fx,
            );
            return {
              currency,
              amount,
              thbAmount: converted.amount,
              exchangeRate: converted.exchangeRate,
            };
          },
        ),
      ),
      Promise.all(
        adjustmentAmounts.map(async ({ amount, currency }) => {
          if (
            currency === 'USD' ||
            currency === 'USDT' ||
            currency === 'USDC' ||
            currency === 'CUSD'
          ) {
            return amount;
          }
          return (
            (await this.convertCurrencyUsd(currency, amount, fx)).usdAmount || 0
          );
        }),
      ),
      Promise.all(
        adjustmentAmounts.map(async ({ amount, currency }) => {
          if (currency === 'THB') return amount;
          return (
            (await this.convertCurrencyThb(currency, amount, fx)).amount || 0
          );
        }),
      ),
      this.checkWithdrawMyCashback(id, user, undefined, fx),
    ]);

    const _totalPayoutUSD = payoutInUSD.reduce(
      (sum, item) => sum + (item.usdAmount || 0),
      0,
    );

    const _totalPayoutTHB = payoutInTHB.reduce(
      (sum, item) => sum + (item.thbAmount || 0),
      0,
    );

    const _sumWithdrawInUSD = sumWithdrawInUSD.reduce(
      (sum, item) => sum + (item.usdAmount || 0),
      0,
    );

    const _sumWithdrawInTHB = sumWithdrawInTHB.reduce(
      (sum, item) => sum + (item.thbAmount || 0),
      0,
    );

    const walletAdjustmentUSD = adjustmentInUSD.reduce(
      (sum, amount) => sum + amount,
      0,
    );
    const walletAdjustmentTHB = adjustmentInTHB.reduce(
      (sum, amount) => sum + amount,
      0,
    );

    const totalPayoutUSD = isNaN(_totalPayoutUSD)
      ? 0
      : _totalPayoutUSD - _sumWithdrawInUSD + walletAdjustmentUSD;
    const totalPayoutTHB = isNaN(_totalPayoutTHB)
      ? 0
      : _totalPayoutTHB - _sumWithdrawInTHB + walletAdjustmentTHB;

    // Calculate total amount after fee deduction
    // const fee_withdraw_thb = fee.fee_withdraw_thb;
    // const fee_withdraw_usd = fee.fee_withdraw_usd;
    // const payoutTotalCutFeeUSD = totalPayoutUSD;
    // const netTotalUsd = payoutTotalCutFeeUSD - fee_withdraw_usd;
    const netTotalUsd = totalPayoutUSD;

    const availableWithdrawMCBUSD =
      netTotalUsd <= MCBCashback.availableUSD
        ? netTotalUsd
        : MCBCashback && MCBCashback.availableUSD > 0
          ? MCBCashback.availableUSD
          : 0;
    // const netTotalUsdIncludeMVC = netTotalUsd + availableWithdrawMCBUSD;

    const netAmount = isNaN(netTotalUsd)
      ? 0
      : netTotalUsd > 0
        ? netTotalUsd
        : 0;

    // const payoutTotalCutFeeTHB = totalPayoutTHB;
    // const netTotalThb = payoutTotalCutFeeTHB - fee_withdraw_thb;
    const netTotalThb = totalPayoutTHB;

    const availableWithdrawMCBTHB =
      netTotalThb <= MCBCashback.availableTHB
        ? netTotalThb
        : MCBCashback && MCBCashback.availableTHB > 0
          ? MCBCashback.availableTHB
          : 0;
    // const netTotalTHBIncludeMVC = netTotalThb + availableWithdrawMCBTHB;

    const netAmountTHB = isNaN(netTotalThb)
      ? 0
      : netTotalThb > 0
        ? netTotalThb
        : 0;
    // #3107 D3-B follow-up 1: when a partner take-back is bigger than the
    // balance, how much of it is still owed, so the wallet can say so
    // instead of a bare 0. Read only; the key is absent unless above 0.
    const amountStillOwedTHB = partnerReversalStillOwedThb(
      netTotalThb,
      walletAdjustments,
      adjustmentInTHB,
    );

    return {
      MCBCashback,
      availableWithdrawMCBTHB,
      availableWithdrawMCBUSD,
      // payoutTotalCutFeeUSD,
      // payoutTotalCutFeeTHB,
      totalPayoutTHB,
      totalPayoutUSD,
      walletAdjustmentTHB,
      walletAdjustmentUSD,
      ...(amountStillOwedTHB > 0 ? { amountStillOwedTHB } : {}),
      netAmountTHB,
      netAmount,
      feeAmountTHB: fee.fee_withdraw_thb,
      feeAmount: fee.fee_withdraw_usd,
      feePercentage: fee.system,
      data: allConversions,
      fee,
    };
  }

  /**
   * Admin "View info" for MyCashBack users passes a UserMyCashback `_id`, not an
   * app User `_id`. Resolve the User who OWNS that account — from the explicit
   * persisted link and nothing else (#810) — so the admin sees the same person
   * both sides of the ledger settle against.
   *
   * This replaced a matcher that `$or`-ed the MyCashback document's `email`
   * against `users.email` and its `phoneNumber` against `users.mobile` in both
   * Thai formats, then took `findOne` — the first arbitrary hit. Thai mobiles are
   * recycled and `UserMyCashback.buyerId` is unique per account, so an account
   * belonging to one customer resolved to a DIFFERENT customer as soon as their
   * old number was reissued, and the admin withdraw screens then blended two
   * people: one person's MyCashback balance beside another person's identity,
   * conversions and withdrawal history. That is the figure an operator uses to
   * adjudicate contested ownership and authorise a payout (see
   * scripts/backfill-mycashback-links.ts), so a wrong resolution here funds the
   * wrong person — and it disclosed the matched stranger's contact details and
   * transaction history to an admin who had asked about somebody else's account.
   *
   * Exact and single-valued: `uniq_user_mycashback_linked_id` allows an account
   * at most one owner. The port reads the hydrated document (`findOne().exec()`,
   * not `.lean()`) and answers its `toObject()`, which keeps `_id` and the
   * schema defaults — a bare `User` dropped `_id`, which is what broke the two
   * `user = await …` assignments at the call sites (#6405 Part 25a).
   *
   * Do not reintroduce a phone or email fallback. `null` means UNCLAIMED.
   */
  private async findUserByLinkedMyCashbackId(
    mycashbackId: Types.ObjectId | string,
  ): Promise<WithdrawMemberRow | null> {
    return this.withdrawReads.findMyCashbackOwner(mycashbackId);
  }

  /**
   * The MyCashback profile with an EMPTY withdraw ledger, returned when the
   * requested account is UNCLAIMED — no user holds a link to it (#810). Renders
   * the profile so the admin UI still has something to show (and does not take
   * an HTTP 401, which its axios layer treats as session expiry and redirects to
   * `/signin`), while every money figure stays zero: there is no user whose
   * conversions, withdrawals or balance this account belongs to.
   */
  private async emptyAdminWithdrawDetailFromMyCashback(mcb: {
    _id?: Types.ObjectId;
    email?: string;
    phoneNumber?: string;
    firstName?: string;
    lastName?: string;
  }) {
    const fee = await this.feeRateModel.findOne().exec();
    if (!fee) {
      this.logger.error('Withdrawal blocked: no FeeRate document configured.');
      throw new HttpException(
        {
          message:
            'Withdrawals are temporarily unavailable. Please try again later or contact support.',
        },
        400,
      );
    }
    return {
      totalsByStatusAndCurrency: [],
      data: {},
      fee,
      withdrawList: [],
      // Same contract as the linked-user path (#1222): saved payout methods are
      // distinct from withdraw history. An unclaimed MyCashback shell has none.
      withdrawMethods: [],
      withdrawSumByCurrency: {
        pending: {},
        approved: {},
      },
      allConversions: [],
      user: {
        _id: mcb._id ? String(mcb._id) : undefined,
        email: mcb.email ?? '',
        mobile: mcb.phoneNumber ?? '',
        firstName: mcb.firstName ?? '',
        lastName: mcb.lastName ?? '',
      },
      withdrawSumThbApproved: { netAmount: 0, count: 0 },
      withdrawSumUsdApproved: { netAmount: 0, count: 0 },
      withdrawSumThbPending: { netAmount: 0, count: 0 },
      withdrawSumUsdPending: { netAmount: 0, count: 0 },
      withdrawFeeSumThbApproved: { feeAmount: 0, count: 0 },
      withdrawSumThbInProgress: { grossAmount: 0, count: 0 },
      walletAdjustmentSumThb: { netAmount: 0, count: 0 },
      myCashbackOnly: true,
    };
  }

  async listCheckWithdrawNew(
    id: string,
    access: AdminGeoAccess = HQ_ACCESS,
    // #3928 — BALANCE_READ_FX from the wallet history and admin ledger reads.
    fx: FxReadOptions = {},
    // #3483 — admin route only: label reward rows in allConversions. The
    // customer `list-check` never sets it, so its response is unchanged.
    // #3095, #3107: member route only. Every row is sent as pending,
    // approved or rejected (`memberConversionStatusWord`) in the rows, the
    // buckets and the totals. The admin route never sets it, so admins
    // keep the stored status.
    options: { adminRewardRows?: boolean; memberStatusWords?: boolean } = {},
  ) {
    if (!isValidObjectId(id)) {
      throw new BadRequestException({ message: 'User not found' });
    }

    // #6405 Part 25a: the owner of a MyCashback account comes back from
    // WithdrawReadPort as a plain row; every use below reads only its fields.
    let user: UserDocument | WithdrawMemberRow | null =
      await this.userModel.findOne({
        _id: new Types.ObjectId(id),
      });
    let myCashbackOnly: {
      _id?: Types.ObjectId;
      email?: string;
      phoneNumber?: string;
      firstName?: string;
      lastName?: string;
    } | null = null;

    if (!user) {
      myCashbackOnly = await this.userMyCashbackModel.findById(id).lean();
      if (myCashbackOnly) {
        // #810 — the owner comes from the persisted link. Resolving it from the
        // MyCashback document's phone/email used to splice a stranger's
        // conversions, withdrawals and contact details onto this account's page
        // whenever its (recycled) number matched some other user's `mobile`.
        user = await this.findUserByLinkedMyCashbackId(myCashbackOnly._id);
        if (!user) {
          // Unlinked MyCashback has no users.market — country tokens fail closed.
          assertInScope([], access.countrySet);
          return this.emptyAdminWithdrawDetailFromMyCashback(myCashbackOnly);
        }
      }
    }

    if (!user) {
      // 404 (not 401): admin axios treats any 401 as session expiry → /signin.
      throw new NotFoundException({ message: 'User not found' });
    }
    assertInScope(marketCodesOf(user), access.countrySet);
    const fee = await this.feeRateModel.findOne().exec();
    if (!fee) {
      this.logger.error('Withdrawal blocked: no FeeRate document configured.');
      throw new HttpException(
        {
          message:
            'Withdrawals are temporarily unavailable. Please try again later or contact support.',
        },
        400,
      );
    }

    // #998: same disclosure cutoff as checkWithdraw (F7 lockstep).
    const maxCapEnforceFrom = resolveMaxCapEnforceFrom(
      process.env.MAX_CAP_ENFORCE_FROM,
    );
    // #3107 D3: member route only. An order that waits for the partner's
    // payment is sent as `pending` in the rows, buckets and totals, so every
    // app build shows it as Pending and its Available matches checkWithdraw.
    // The admin route keeps the stored status.
    const paidOnlyFrom = options.memberStatusWords
      ? resolvePaidOnlyWithdrawFrom()
      : null;
    // #3107 follow-up 6: admin route only (`adminRewardRows` is set by
    // `list-check-admin/:userId` alone). While the cut-over is set, an
    // approved order that waits for the partner's payment is marked for the
    // admin label; its stored status, buckets and totals are unchanged.
    const adminPaidOnlyFrom = options.adminRewardRows
      ? resolvePaidOnlyWithdrawFrom()
      : null;

    // Wallet adjustments ride along: the balance gate applies every one, so the
    // summary reports their net (walletAdjustmentSumThb below).
    const [withdrawList, walletAdjustments] = await Promise.all([
      this.withdrawModel
        .find({
          user_id: user._id, // user._id.toString(),
        })
        .sort({ createdAt: -1 })
        .lean(),
      this.walletAdjustmentModel
        .find({ user_id: new Types.ObjectId(user._id) })
        .lean(),
    ]);
    // Saved payout methods (distinct from withdrawList, which is past withdraw
    // REQUESTS). Support triages a member's bank details from these; a member who
    // saved a method but never withdrew has an empty withdrawList yet real methods
    // here. Same source as GET /withdraw/methods-list, admin-scoped via the guard.
    const withdrawMethods = await this.withdrawMethodModel
      .find({ user_id: user._id })
      .sort({ is_default: -1, createdAt: -1 })
      .lean();
    // const allConversions1 = await this.conversionModel
    //   .find({
    //     aff_sub1: { $regex: `user_id:${user._id.toString()}` },
    //   })
    //   .sort({ createdAt: -1 })
    //   .lean();

    const allConversions = await this.conversionModel
      .aggregate([
        {
          $match: buildUserConversionScopeFilter(user._id),
        },
        {
          // Source-constrained lookup: offer_id is only unique WITHIN a source
          // (Involve vs Optimise/Accesstrade can share a numeric offer_id). The
          // old naive localField/foreignField join matched offers regardless of
          // source, so once a second network shares an offer_id, $unwind fans
          // the conversion into multiple rows and the displayed cashback
          // DOUBLES. Pin offer.source to the CONVERSION's own source ($ifNull ->
          // 'involve' for legacy rows) and take a single match. For Involve-only
          // data (every offer carrying source:'involve' after the backfill /
          // next sync) this is byte-identical to the naive join.
          $lookup: {
            from: 'offers',
            let: buildConversionOfferLookupVariables(),
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
                      { $eq: ['$offer_id', '$$oid'] },
                    ],
                  },
                },
              },
              { $limit: 1 },
            ],
            as: 'offer',
          },
        },
        { $unwind: { path: '$offer', preserveNullAndEmptyArrays: true } },
        // #2848: the one payoutNew rule, shared with the admin conversion list
        // and the customer purchase list so the three cannot drift.
        ...buildConversionPayoutStages({
          feeSystemPercent: fee.system,
          feeMaxCap: fee.max_cap,
          maxCapEnforceFrom,
        }),
        {
          $project: {
            conversion_id: 1,
            adv_sub1: 1,
            adv_sub2: 1,
            adv_sub3: 1,
            adv_sub4: 1,
            adv_sub5: 1,
            aff_sub1: 1,
            aff_sub2: 1,
            aff_sub3: 1,
            aff_sub4: 1,
            aff_sub5: 1,
            affiliate_remarks: 1,
            // #3131 — the stored type; the member fields are built below.
            rejection_reason_type: 1,
            base_payout: 1,
            bonus_payout: 1,
            conversion_status: 1,
            // #1874 leftover: the wallet labels On hold vs Failed from the
            // pre-quarantine network status. `flag_reason` is never a row
            // field here; the member route reads it inside `member_hold`.
            original_conversion_status: '$raw.original_conversion_status',
            currency: 1,
            datetime_conversion: 1,
            merchant_id: 1,
            offer_id: 1,
            offer_name: 1,
            // Admin Brands Management display name — wallet prefers this over
            // the Involve network title (e.g. "Klook Travel" vs "Klook Travel - CPS").
            offer_name_display: {
              $ifNull: [
                '$offer.offer_name_display',
                { $ifNull: ['$offer.offer_name', null] },
              ],
            },
            // Wallet history shows each brand's logo (owner, 2026-10-23). The
            // card-logo fields only; resolved to `offer_logo` below and never
            // returned raw.
            offer_media: {
              logo_desktop: '$offer.logo_desktop',
              logo_mobile: '$offer.logo_mobile',
              logo_circle: '$offer.logo_circle',
              logo: '$offer.logo',
              banner: '$offer.banner',
              banner_mobile: '$offer.banner_mobile',
            },
            payout: 1,
            sale_amount: 1,
            add_point: 1,
            payoutNew: 1,
            catalog_policy_resolved: 1,
            _id: 1,
            // #3107 follow-up 6: the facts the admin label reads, on the admin
            // route and only while the cut-over is set. Deleted from every row
            // below.
            ...(adminPaidOnlyFrom ? adminPaidOnlyFactsProjection() : {}),
            // #3107 D3-B follow-up 2: the take-back marker, on the admin
            // route only, whatever the cut-over says. Deleted below.
            ...(options.adminRewardRows
              ? adminPartnerReversalProjection()
              : {}),
            // #3095: the facts `isHoldStillUnderReview` reads, on the member
            // route only. Deleted from every row below, so no hold fact
            // reaches a response.
            ...(options.memberStatusWords
              ? { member_hold: memberHoldFactsProjection() }
              : {}),
            // #3107 D3: the facts `isConfirmedConversion` reads, on the member
            // route and only while the cut-over is set. Deleted from every row below.
            ...(paidOnlyFrom
              ? { member_paid_only: memberPaidOnlyFactsProjection() }
              : {}),
          },
        },
        // {
        //   $group: {
        //     _id: {
        //       merchant_id: '$merchant_id',
        //       offer_name: '$offer.offer_name',
        //     },
        //     count: { $sum: 1 },
        //     totalPayout: { $sum: '$payoutNew' },
        //   },
        // },
        {
          $sort: { datetime_conversion: -1 },
        },
      ])
      .exec();
    // #3131: the server decides why a store turned an order down: a reason
    // type and the shop name, on ended purchases only (null otherwise),
    // from the STORED status, because a cancelled or reversed order with
    // no note is typed by its own word. The partner's note is never copied
    // into them. #3095, #3107: then, on the member route, each row is sent
    // as pending, approved or rejected (`memberConversionStatusWord`),
    // before the buckets and totals below. Amounts are not read or changed
    // here.
    for (const item of allConversions) {
      // The hold and paid-only facts never leave this loop, on any route.
      const holdFacts = item.member_hold;
      const paidOnlyFacts = item.member_paid_only;
      delete item.member_hold;
      delete item.member_paid_only;
      Object.assign(item, resolveMemberRejectionFields(item));
      if (options.memberStatusWords) {
        const word = memberConversionStatusWord(
          item,
          holdFacts,
          paidOnlyFacts,
          paidOnlyFrom,
        );
        if (word !== item.conversion_status) item.conversion_status = word;
      }
      // The brand's card logo, by the same rule as brand cards: null for a
      // minted payout (no offer joins) or a shop whose only "logo" is its cover.
      const media = item.offer_media;
      item.offer_logo =
        (media && typeof media === 'object' && resolvePublicOfferLogo(media)) ||
        null;
      delete item.offer_media;
    }
    // #3107 follow-up 6: on the admin route, while the cut-over is set, an
    // approved order that waits for the partner's payment is marked
    // `awaiting_partner_payment: true` for the admin label, before the
    // buckets below (they hold the same row objects). Its stored status,
    // buckets and totals stay as they are. The facts never leave this call.
    if (adminPaidOnlyFrom) {
      labelAwaitingPartnerPayment(allConversions, adminPaidOnlyFrom);
    }
    // #3107 D3-B follow-up 2: on the admin route, an order whose take-back
    // line is open is marked `partner_reversal_open: true` for the "Taken
    // back" label; its stored status, buckets and totals stay as they are.
    if (options.adminRewardRows) labelOpenPartnerReversal(allConversions);
    const groupedByStatus: Record<
      string,
      { count: number; totalPayout: number; items: any[] }
    > = allConversions.reduce(
      (acc, item) => {
        // Canonicalise so a legacy `paid` row lands in the SAME bucket as
        // `approved` instead of minting a separate one every consumer must
        // remember to add in (mobile wallet, admin cashback totals, withdraw
        // detail). `canonicalConversionStatus` deliberately does NOT default a
        // missing status to `pending` — status-less rows must stay 'unknown',
        // not silently join the pending-cashback bucket.
        const status =
          canonicalConversionStatus(item.conversion_status) || 'unknown';
        if (!acc[status]) {
          acc[status] = {
            count: 0,
            totalPayout: 0,
            items: [],
          };
        }
        acc[status].count += 1;

        // const payout =
        //   item.offer_name === 'reward_conversion_quest'
        //     ? item.payout
        //     : item.payout >= fee.max_cap
        //       ? fee.max_cap
        //       : item.payout;
        const payout = item.payoutNew || 0;
        acc[status].totalPayout += payout > 0 ? payout : 0;
        acc[status].items.push(item);
        return acc;
      },
      {} as Record<
        string,
        { count: number; totalPayout: number; items: any[] }
      >,
    );

    // #1351: was `item.status === 'approved'` exactly. `paid` is a live
    // terminal payout state (markWithdrawPaid writes it), so a settled
    // withdrawal fell into NEITHER this bucket nor the pending one below — the
    // customer's wallet row said "Success" while the "Already Withdrawn" tile
    // fed by this sum said 0. The shared predicate also folds in the legacy
    // `completed` spelling and tolerates padded/mixed-case stored values, which
    // the customer-app mapper already did (walletTransactions.ts#mapStatus).
    const withdrawSumByCurrencyApproved = withdrawList
      ?.filter((item) => isSettledWithdrawStatus(item.status))
      .reduce(
        (acc, withdraw) => {
          // Uppercase the group key: the branches below match 'USD' | 'USDT' |
          // 'USDC' | 'CUSD', and anything that misses them falls through to the
          // fiat FX converter, which 503s on a crypto ticker and takes the whole
          // withdraw summary down with it. Rows written before currencies were
          // normalised on write can still carry mixed case.
          const currency = (withdraw.currency || 'unknown').toUpperCase();
          if (!acc[currency]) {
            acc[currency] = {
              netAmount: 0,
              count: 0,
            };
          }
          acc[currency].netAmount += withdraw.amount_net || 0;
          acc[currency].count += 1;
          return acc;
        },
        {} as Record<string, { netAmount: number; count: number }>,
      );
    // Canonicalised for the same reason as the settled bucket above: a padded
    // ' Pending ' row rendered as pending to the customer but contributed 0 to
    // this total.
    const withdrawSumByCurrencyPending = withdrawList
      .filter((item) => isUnsentReservedWithdrawStatus(item.status))
      .reduce(
        (acc, withdraw) => {
          // Uppercase the group key: the branches below match 'USD' | 'USDT' |
          // 'USDC' | 'CUSD', and anything that misses them falls through to the
          // fiat FX converter, which 503s on a crypto ticker and takes the whole
          // withdraw summary down with it. Rows written before currencies were
          // normalised on write can still carry mixed case.
          const currency = (withdraw.currency || 'unknown').toUpperCase();
          if (!acc[currency]) {
            acc[currency] = {
              netAmount: 0,
              count: 0,
            };
          }
          acc[currency].netAmount += withdraw.amount_net || 0;
          acc[currency].count += 1;
          return acc;
        },
        {} as Record<string, { netAmount: number; count: number }>,
      );

    // What the withdrawable balance deducts but the sums above do not show:
    // the fee on each settled withdrawal and the gross of those still in
    // progress, over the GoGoCash rows checkWithdraw deducts (see
    // withdraw-wallet-ledger.ts), plus every wallet adjustment.
    const withdrawLedger = groupWithdrawLedgerByCurrency(withdrawList);
    const adjustmentAmounts = walletAdjustments.map(signedWalletAdjustment);

    // #3928 — the status totals and the withdrawal sums in one round, for the
    // reason checkWithdraw gives: each used to wait for the one before it
    // whenever a rate table had to be fetched.
    const [
      totalsByStatusAndCurrency,
      withdrawSumThbApproved,
      withdrawSumUsdApproved,
      withdrawSumThbPending,
      withdrawSumUsdPending,
      withdrawFeeThbApproved,
      withdrawThbInProgress,
      adjustmentInTHB,
    ] = await Promise.all([
      Promise.all(
        Object.entries(groupedByStatus).map(async ([status, statusData]) => {
          const currencyTotals = statusData.items.reduce(
            (acc, item) => {
              const currency = item.currency || 'USD';
              // F7 / #998: same payoutNew as the aggregation (fee + optional Max
              // cap after disclosure) — do not recompute with a second formula.
              const payout =
                typeof item.payoutNew === 'number' ? item.payoutNew : 0;

              if (!acc[currency]) {
                acc[currency] = 0;
              }
              acc[currency] += payout > 0 ? payout : 0;
              return acc;
            },
            {} as Record<string, number>,
          );

          const convertedTotals = await Promise.all(
            Object.entries(currencyTotals).map(async ([currency, amount]) => {
              const toUSD = await this.convertCurrencyUsd(
                currency,
                Number(amount),
                fx,
              );
              const toTHB = await this.convertCurrencyThb(
                currency,
                Number(amount),
                fx,
              );
              return {
                currency,
                amount,
                usdAmount: toUSD.usdAmount,
                thbAmount: toTHB.amount,
              };
            }),
          );

          const totalUSD = convertedTotals.reduce(
            (sum, item) => sum + (item.usdAmount || 0),
            0,
          );
          const totalTHB = convertedTotals.reduce(
            (sum, item) => sum + (item.thbAmount || 0),
            0,
          );

          return {
            status,
            count: statusData.count,
            totalPayout: statusData.totalPayout,
            currencyBreakdown: convertedTotals,
            totalUSD,
            totalTHB,
          };
        }),
      ),
      Object.entries(withdrawSumByCurrencyApproved).reduce(
        async (accPromise, [currency, item]) => {
          const acc = await accPromise;
          if (currency === 'THB') {
            acc.netAmount += item.netAmount || 0;
            acc.count += item.count || 0;
          } else if (
            currency === 'USD' ||
            currency === 'USDT' ||
            currency === 'USDC' ||
            currency === 'CUSD'
          ) {
            const toThb = await this.convertCurrencyThb(
              currency,
              item.netAmount,
              fx,
            );
            acc.netAmount += toThb.amount || 0;
            acc.count += item.count || 0;
          } else if (currency === 'CNY') {
            const toThb = await this.convertCurrencyThb(
              currency,
              item.netAmount,
              fx,
            );
            acc.netAmount += toThb.amount || 0;
            acc.count += item.count || 0;
          }
          return acc;
        },
        Promise.resolve({ netAmount: 0, count: 0 }),
      ),
      Object.entries(withdrawSumByCurrencyApproved).reduce(
        async (accPromise, [currency, item]) => {
          const acc = await accPromise;
          if (
            currency === 'USD' ||
            currency === 'USDT' ||
            currency === 'USDC' ||
            currency === 'CUSD'
          ) {
            acc.netAmount += item.netAmount || 0;
            acc.count += item.count || 0;
          } else if (currency === 'THB') {
            const toUsd = await this.convertCurrencyUsd(
              currency,
              item.netAmount,
              fx,
            );
            acc.netAmount += toUsd.usdAmount || 0;
            acc.count += item.count || 0;
          } else if (currency === 'CNY') {
            const toUsd = await this.convertCurrencyUsd(
              currency,
              item.netAmount,
              fx,
            );
            acc.netAmount += toUsd.usdAmount || 0;
            acc.count += item.count || 0;
          }
          return acc;
        },
        Promise.resolve({ netAmount: 0, count: 0 }),
      ),
      Object.entries(withdrawSumByCurrencyPending).reduce(
        async (accPromise, [currency, item]) => {
          const acc = await accPromise;
          if (currency === 'THB') {
            acc.netAmount += item.netAmount || 0;
            acc.count += item.count || 0;
          } else if (
            currency === 'USD' ||
            currency === 'USDT' ||
            currency === 'USDC' ||
            currency === 'CUSD'
          ) {
            const toThb = await this.convertCurrencyThb(
              currency,
              item.netAmount,
              fx,
            );
            acc.netAmount += toThb.amount || 0;
            acc.count += item.count || 0;
          } else if (currency === 'CNY') {
            const toThb = await this.convertCurrencyThb(
              currency,
              item.netAmount,
              fx,
            );
            acc.netAmount += toThb.amount || 0;
            acc.count += item.count || 0;
          }
          return acc;
        },
        Promise.resolve({ netAmount: 0, count: 0 }),
      ),
      Object.entries(withdrawSumByCurrencyPending).reduce(
        async (accPromise, [currency, item]) => {
          const acc = await accPromise;
          if (
            currency === 'USD' ||
            currency === 'USDT' ||
            currency === 'USDC' ||
            currency === 'CUSD'
          ) {
            acc.netAmount += item.netAmount || 0;
            acc.count += item.count || 0;
          } else if (currency === 'THB') {
            const toUsd = await this.convertCurrencyUsd(
              currency,
              item.netAmount,
              fx,
            );
            acc.netAmount += toUsd.usdAmount || 0;
            acc.count += item.count || 0;
          } else if (currency === 'CNY') {
            const toUsd = await this.convertCurrencyUsd(
              currency,
              item.netAmount,
              fx,
            );
            acc.netAmount += toUsd.usdAmount || 0;
            acc.count += item.count || 0;
          }
          return acc;
        },
        Promise.resolve({ netAmount: 0, count: 0 }),
      ),
      this.withdrawLedgerSumToThb(withdrawLedger.feesSettled, fx),
      this.withdrawLedgerSumToThb(withdrawLedger.inProgress, fx),
      // Converted entry by entry exactly as checkWithdraw does, so the two
      // reads report the same adjustment total.
      Promise.all(
        adjustmentAmounts.map(async ({ amount, currency }) => {
          if (currency === 'THB') return amount;
          return (
            (await this.convertCurrencyThb(currency, amount, fx)).amount || 0
          );
        }),
      ),
    ]);
    // #3107 D3-B follow-up 1: member route only (`memberStatusWords` is set
    // by `list-check` alone). Each partner take-back and restore line as its
    // own wallet row. The key is absent when there is none, so the answer is
    // unchanged for every other member and on the admin route. Display only:
    // the lines are already in walletAdjustmentSumThb.
    const partnerReversalLines = options.memberStatusWords
      ? memberPartnerReversalLines(walletAdjustments)
      : [];
    return {
      totalsByStatusAndCurrency,
      data: groupedByStatus,
      fee,
      withdrawList,
      withdrawMethods,
      withdrawSumByCurrency: {
        pending: withdrawSumByCurrencyPending,
        approved: withdrawSumByCurrencyApproved,
      },
      allConversions: options.adminRewardRows
        ? await this.withAdminRewardRows(
            allConversions,
            walletAdjustments as unknown as Array<Record<string, unknown>>,
          )
        : allConversions,
      // Allowlisted projection — see `admin-user-summary.ts`. This used to be
      // `{ email, mobile }`, which left the admin page rendering an em dash for
      // every other field and let `Account created` fall through to the linked
      // MyCashback document's date under a GoGoCash label.
      user: buildWithdrawUserSummary(user),
      withdrawSumThbApproved,
      withdrawSumUsdApproved,
      withdrawSumThbPending,
      withdrawSumUsdPending,
      // The rest of the withdrawable balance, in THB, so the wallet can show
      // every figure it is made of: approved − withdrawSumThbApproved −
      // withdrawFeeSumThbApproved − withdrawSumThbInProgress +
      // walletAdjustmentSumThb = checkWithdraw's netAmountTHB before its
      // clamp at 0 (withdraw.wallet-ledger.spec.ts).
      withdrawFeeSumThbApproved: {
        feeAmount: withdrawFeeThbApproved.amount,
        count: withdrawFeeThbApproved.count,
      },
      withdrawSumThbInProgress: {
        grossAmount: withdrawThbInProgress.amount,
        count: withdrawThbInProgress.count,
      },
      walletAdjustmentSumThb: {
        netAmount: adjustmentInTHB.reduce((sum, amount) => sum + amount, 0),
        count: adjustmentAmounts.filter(({ amount }) => amount !== 0).length,
      },
      ...(partnerReversalLines.length > 0 ? { partnerReversalLines } : {}),
    };
  }

  /**
   * #3483 step 4 — the admin's All conversions with every reward labelled.
   *
   * - Old `reward_conversion_quest` rows are already in the list (and in the
   *   status totals); they only gain labels. Given by comes from the grant's
   *   audit row, because the conversion kept only the admin id.
   * - `walletadjustments` credits — the new reward record and old "Add extra
   *   cashback" credits — are appended as display rows. They are already in
   *   the balance through `walletAdjustmentSumThb`, so they are deliberately
   *   NOT added to `data` / `totalsByStatusAndCurrency`: nothing is counted
   *   twice. Debits are not rewards and stay out.
   * - #3107 review r2 LOW 5: a partner take-back or restore line is appended as
   *   its own display row (`partnerReversalRowFromAdjustment`), never as a
   *   reward, and is likewise left out of `data` / `totalsByStatusAndCurrency`.
   *
   * Runs after every total is computed and only for the admin route.
   */
  private async withAdminRewardRows(
    conversions: Array<Record<string, unknown>>,
    adjustments: Array<Record<string, unknown>>,
  ): Promise<Array<Record<string, unknown>>> {
    const rewardConversions = conversions.filter(
      (row) => row.offer_name === REWARD_CONVERSION_OFFER_NAME,
    );
    const givenBy = rewardConversions.length
      ? await this.adminActivity.actorLabelsFor({
          entity_type: 'conversion',
          entity_ids: rewardConversions.map((row) => String(row._id)),
          action: 'conversion.reward_granted',
        })
      : new Map<string, string>();
    const labelled = conversions.map((row) => {
      if (row.offer_name !== REWARD_CONVERSION_OFFER_NAME) return row;
      const reward = rewardRowFromConversion(
        row,
        givenBy.get(String(row._id)) ?? null,
      );
      return {
        ...row,
        row_kind: reward.row_kind,
        reward_kind: reward.reward_kind,
        reason: reward.reason,
        reference: reward.reference,
        given_by: reward.given_by,
        given_at: reward.given_at,
      };
    });
    const adjustmentRows = adjustments.flatMap(
      (adjustment): Array<Record<string, unknown>> => {
        // #3107 review r2 LOW 5: a take-back or restore line is shown as what
        // it is, never as a reward.
        const line = partnerReversalRowFromAdjustment(adjustment);
        if (line) return [line];
        const reward = rewardRowFromAdjustment(adjustment);
        if (!reward) return [];
        return [
          {
            _id: reward.source_id,
            row_kind: reward.row_kind,
            reward_kind: reward.reward_kind,
            reason: reward.reason,
            reference: reward.reference,
            given_by: reward.given_by,
            given_at: reward.given_at,
            source: reward.source,
            offer_name: 'Wallet credit',
            conversion_status: 'approved',
            currency: reward.currency,
            payout: reward.amount,
            payoutNew: reward.amount,
            sale_amount: 0,
            datetime_conversion: reward.given_at,
          },
        ];
      },
    );
    const time = (row: Record<string, unknown>) => {
      const value = new Date(
        row.datetime_conversion as string | Date,
      ).getTime();
      return Number.isFinite(value) ? value : 0;
    };
    return [...labelled, ...adjustmentRows].sort((a, b) => time(b) - time(a));
  }

  /**
   * THB total of per-currency withdrawal sums, by the rule the neighbouring
   * `withdrawSumThbApproved` uses: THB as it is; USD, the USD-pegged
   * stablecoins and CNY through `convertCurrencyThb`; any other currency is
   * left out, as it is from every list-check withdrawal sum. Converted in one
   * round and added in key order, so the total is the one a sequential pass
   * would reach.
   */
  private async withdrawLedgerSumToThb(
    byCurrency: WithdrawLedgerSums,
    fx: FxReadOptions,
  ): Promise<{ amount: number; count: number }> {
    const converted = await Promise.all(
      Object.entries(byCurrency).map(async ([currency, item]) => {
        if (currency === 'THB') {
          return { amount: item.amount || 0, count: item.count || 0 };
        }
        if (
          currency === 'USD' ||
          currency === 'USDT' ||
          currency === 'USDC' ||
          currency === 'CUSD' ||
          currency === 'CNY'
        ) {
          const toThb = await this.convertCurrencyThb(
            currency,
            item.amount,
            fx,
          );
          return { amount: toThb.amount || 0, count: item.count || 0 };
        }
        return { amount: 0, count: 0 };
      }),
    );
    return converted.reduce(
      (acc, item) => ({
        amount: acc.amount + item.amount,
        count: acc.count + item.count,
      }),
      { amount: 0, count: 0 },
    );
  }

  async detailWithdraw(id: string, requesterId?: string) {
    return await this.withdrawModel
      .findOne({
        _id: new Types.ObjectId(id),
        // When a requester id is supplied (customer route), constrain to their
        // own withdrawals so the detail can't be enumerated by ObjectId.
        ...(requesterId ? { user_id: new Types.ObjectId(requesterId) } : {}),
      })
      .populate('user_id', 'email mobile')
      .lean();
  }

  /**
   * Book the opt-in MyCashback companion under the earn-to-unlock gate.
   * Throws BadRequest when include was requested but floors/fee/1A fail —
   * never silently skip a requested companion.
   */
  private async createGatedMyCashbackCompanion(
    userId: string,
    mongoUserId: Types.ObjectId,
    createWithdrawDto: {
      address?: string;
      account_name?: string;
      bank_name?: string;
      account_number?: string;
      tx_hash?: string;
      method?: string;
      currency?: string;
      amount_total?: number;
      rate?: number;
    },
    parentWithdrawId: Types.ObjectId,
    session: ClientSession,
    options: {
      ggcWithdrawFeeThb: number;
      availableGgcThb?: number;
      /**
       * #1890 — the parent withdrawal's denormalised market. Passed in rather
       * than re-read: the companion is part of the SAME payout and must never
       * end up in a different market bucket than its parent, which a second
       * lookup could allow if the account moved market mid-transaction.
       */
      market?: string;
      /** #6458 Part 3: inside the withdraw lock, the request's `lockedFx`. */
      fx: FxReadOptions;
    },
  ): Promise<{ id: Types.ObjectId; amount: number }> {
    const myCashback = await this.checkWithdrawMyCashback(
      userId,
      undefined,
      HQ_ACCESS,
      options.fx,
    );
    let availableGgcThb = options.availableGgcThb;
    if (availableGgcThb == null) {
      const balance = await this.checkWithdraw(userId, HQ_ACCESS, options.fx);
      availableGgcThb = Number(balance.netAmountTHB || 0);
    }
    const built = buildAutoMyCashbackWithdrawFields(
      createWithdrawDto,
      mongoUserId,
      myCashback,
      parentWithdrawId,
      {
        availableGgcThb,
        ggcWithdrawFeeThb: options.ggcWithdrawFeeThb,
      },
    );
    if (built.gateBlocked) {
      throw new BadRequestException({
        message:
          built.gateMessage ??
          'MyCashback cannot be included with this withdrawal.',
      });
    }
    if (!built.fields) {
      // #2766 — include_mycashback true must never silently skip the MCB half.
      throw new BadRequestException({
        statusCode: 400,
        code: WITHDRAW_MCB_HALF_INCOMPLETE,
        message:
          'MyCashback was requested but the matching companion could not be booked.',
      });
    }
    const [created] = await this.withdrawModel.create(
      // #1890 — inherit the parent's market so one payout is one bucket.
      [{ ...built.fields, market: options.market }],
      { session },
    );
    if (!created?._id) {
      throw new BadRequestException({
        statusCode: 400,
        code: WITHDRAW_MCB_HALF_INCOMPLETE,
        message:
          'MyCashback was requested but the matching companion could not be booked.',
      });
    }
    const companionAmount = Number(built.fields.amount_net);
    const stamped = await this.withdrawModel.updateOne(
      { _id: parentWithdrawId },
      { $set: { mycashback_companion_amount: companionAmount } },
      { session },
    );
    if (Number(stamped.matchedCount ?? 0) !== 1) {
      throw new ConflictException({
        statusCode: 409,
        code: WITHDRAW_MCB_HALF_INCOMPLETE,
        message:
          'MyCashback was requested but the parent withdrawal could not record the matching half.',
      });
    }
    return { id: created._id, amount: companionAmount };
  }

  private async loadLiveCompanionRows(
    parentId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<DualPayoutCompanionRow[]> {
    const query = this.withdrawModel.find(liveCompanionMongoFilter(parentId));
    if (session) query.session(session);
    return (await query.lean()) as DualPayoutCompanionRow[];
  }

  /**
   * #2766 — refuse before the parent write when the matching MCB half is
   * missing or not payable. Unit tests can observe that the parent CAS never
   * ran; the transaction still rolls the pair back if a later write fails.
   */
  private async assertDualPayoutReady(
    parentId: Types.ObjectId,
    previousStatus: string,
    nextStatus: string,
    expectedCompanionAmount: number | null | undefined,
    session?: ClientSession,
  ): Promise<DualPayoutCompanionRow[]> {
    const companions = await this.loadLiveCompanionRows(parentId, session);
    const ready = evaluateDualPayoutSettlement({
      expectedCompanionAmount,
      companions,
      previousStatus,
      nextStatus,
    });
    if (ready.ok === false) {
      throw dualPayoutIncompleteConflict(ready);
    }
    return companions;
  }

  /**
   * Idempotent replay of an already-settled parent. Pending companions must
   * not be promoted here — that would mark the MCB half complete without a
   * payout decision. Shortfall stays a 409.
   */
  private async assertDualPayoutReplaySettled(
    parentId: Types.ObjectId,
    settledStatus: string,
    expectedCompanionAmount: number | null | undefined,
  ): Promise<void> {
    const companions = await this.loadLiveCompanionRows(parentId);
    const replay = evaluateDualPayoutSettlement({
      expectedCompanionAmount,
      companions,
      previousStatus: settledStatus,
      nextStatus: settledStatus,
      companionUpdateMatchedCount: 0,
    });
    if (replay.ok === false) {
      throw dualPayoutIncompleteConflict(replay);
    }
  }

  /**
   * #2766 — settle live MyCashback companions with the parent, or refuse.
   * Must run in the same transaction as the parent status write.
   */
  private async assertAndSettleCompanions(
    parentId: Types.ObjectId,
    previousStatus: string,
    nextStatus: string,
    expectedCompanionAmount: number | null | undefined,
    session: ClientSession,
    companions?: DualPayoutCompanionRow[],
  ): Promise<number> {
    const live =
      companions ?? (await this.loadLiveCompanionRows(parentId, session));
    const before = evaluateDualPayoutSettlement({
      expectedCompanionAmount,
      companions: live,
      previousStatus,
      nextStatus,
    });
    if (before.ok === false) {
      throw dualPayoutIncompleteConflict(before);
    }
    const updated = await this.withdrawModel.updateMany(
      {
        ...liveCompanionMongoFilter(parentId),
        status: previousStatus,
      },
      { $set: { status: nextStatus } },
      { session },
    );
    const matchedCount = Number(
      updated.matchedCount ?? updated.modifiedCount ?? 0,
    );
    const after = evaluateDualPayoutSettlement({
      expectedCompanionAmount,
      companions: live,
      previousStatus,
      nextStatus,
      companionUpdateMatchedCount: matchedCount,
    });
    if (after.ok === false) {
      throw dualPayoutIncompleteConflict(after);
    }
    return matchedCount;
  }

  async checkWithdrawMyCashback(
    id: string,
    // `mycashback_linked_ids` is part of this contract on purpose (#810): it is
    // the ONLY input that authorises a MyCashback deduction. A caller that
    // hands over a projected user without it resolves to zero linked accounts
    // and silently stops deducting, so the field must be selected upstream.
    existingUser?: {
      _id: Types.ObjectId;
      email?: string;
      mobile?: string;
      market?: string;
      mycashback_linked_ids?: Types.ObjectId[];
    },
    access: AdminGeoAccess = HQ_ACCESS,
    // #3928 — BALANCE_READ_FX for display reads only; gates keep the default.
    fx: FxReadOptions = {},
  ): Promise<MyCashbackBalanceSnapshot> {
    let user =
      existingUser ??
      (isValidObjectId(id) ? await this.withdrawReads.findMember(id) : null);

    let myCashbackDataList = [];
    // True only for "the subject is a MyCashback account that NO user holds".
    // Distinguished from a linked user whose balance is genuinely zero, because
    // the operator has to be able to tell "unclaimed" from "nothing left".
    let myCashbackAccountUnlinked = false;

    // Admin detail routes pass a UserMyCashback `_id` when opening
    // /withdraw/:id?from=mycashback.
    //
    // #810 — resolve the OWNER from the link and then take the same
    // link-derived path as every other caller. This used to load the requested
    // document straight into `myCashbackDataList`, which was the one balance
    // source in the system that no link authorised: an account nobody has
    // claimed reported its full balance as available, and an operator
    // adjudicating contested ownership (see
    // scripts/backfill-mycashback-links.ts) reads exactly this figure before
    // authorising a payout. The companion resolution was the deleted
    // phone/email heuristic, so a recycled Thai mobile also put a stranger's
    // identity next to that balance.
    if (!user && isValidObjectId(id)) {
      const mcbById = await this.withdrawReads.findMyCashbackAccount(id);
      if (mcbById) {
        user = await this.findUserByLinkedMyCashbackId(mcbById._id);
        myCashbackAccountUnlinked = !user;
      }
    }

    // A resolved user with no link at all: the balance below is legitimately
    // zero, but "zero" and "nobody is linked" are different facts and the
    // operator has to be able to tell them apart.
    const myCashbackUserUnlinked =
      !!user && resolveLinkedMyCashbackIds(user).length === 0;

    if (!user && !myCashbackAccountUnlinked) {
      // Prefer 404 over 401 so admin BFF clients do not treat this as logout.
      throw new NotFoundException({ message: 'User not found' });
    }
    assertInScope(marketCodesOf(user ?? {}), access.countrySet);

    // if(!user?.mobile) {
    //   throw new UnauthorizedException({ message: 'User mobile not found' });
    // }

    if (user) {
      // #810 — settle ONLY against explicitly linked MyCashback accounts.
      //
      // This used to match `phoneNumber` (both Thai formats) with an `email`
      // fallback and aggregate every hit. Because a Thai mobile is recycled and
      // `buyerId` is unique per MyCashback account, that silently re-targeted
      // whose balance was debited — on production 47 users matched more than one
      // account and 11 settled withdrawals had aggregated 2-3 of them. Verifying
      // the phone does not help: `claimVerifiedPhone` writes `mobile` and
      // `verified_phone_e164` to the same recycled value.
      //
      // Fails CLOSED: an unlinked user resolves to no accounts, so the balance
      // below is zero and the deduction query matches nothing. Both sides of
      // the ledger are scoped to the account set this resolver returns, and
      // nothing else — see the deduction query below for why it must not also
      // narrow by `user_id`.
      const linkedMyCashbackIds = resolveLinkedMyCashbackIds(user);
      if (linkedMyCashbackIds.length > 0) {
        myCashbackDataList =
          await this.withdrawReads.myCashbackAccounts(linkedMyCashbackIds);
      }
    }

    if (myCashbackDataList?.length < 1) {
      return {
        totalMyCashbackTHB: 0,
        totalMyCashbackUSD: 0,
        availableUSD: 0,
        availableTHB: 0,
        // Zero rather than absent: no account is in scope, so nothing is held
        // and nothing was paid. An absent number would make the tile render a
        // dash where the honest answer is 0.00, and the unlinked/unclaimed
        // flags below — not a missing field — are what say "nobody may draw".
        withdrawnTHB: 0,
        withdrawnUSD: 0,
        pendingTHB: 0,
        pendingUSD: 0,
        conversionIdMyCashback: [],
        // Present ONLY for an unclaimed account, so every existing response is
        // byte-identical and the flag can never be read as "balance is zero".
        ...(myCashbackAccountUnlinked
          ? { myCashbackAccountUnlinked: true as const }
          : {}),
        ...(myCashbackUserUnlinked
          ? { myCashbackUserUnlinked: true as const }
          : {}),
      };
    }
    const myCashbackDataGroupCurrency = myCashbackDataList?.reduce(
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
      {} as Record<string, { amount: number; currency: string }>,
    );

    const myCashbackData: { amount: number; currency: string }[] = (
      Object.values(myCashbackDataGroupCurrency) as {
        amount: number;
        currency: string;
      }[]
    )?.map((item) => ({ amount: item.amount, currency: item.currency }));

    const rate = await rateCurrencyUSD(fx);
    const rateTHBtoUSD = rate['THB'];
    // #5862: no usable THB rate fails closed with fetchRate's 503, never NaN.
    if (!(Number.isFinite(rateTHBtoUSD) && rateTHBtoUSD > 0)) {
      throw new HttpException(
        { message: 'Currency conversion temporarily unavailable (USD)' },
        503,
      );
    }

    const totalMyCashbackUSD = myCashbackData.reduce((sum, b) => {
      if (b.currency === 'USD') {
        return sum + b.amount;
      } else {
        return sum + b.amount / rateTHBtoUSD;
      }
    }, 0);

    const totalMyCashbackTHB = myCashbackData.reduce((sum, b) => {
      if (b.currency === 'THB') {
        return sum + b.amount;
      } else {
        const usd = b.amount * rateTHBtoUSD;
        return sum + usd;
      }
    }, 0);

    const myCashbackObjectIds = myCashbackDataList
      .map((item) => item?._id)
      .filter(Boolean)
      .map((oid) => new Types.ObjectId(String(oid)));
    // Scoped BY ACCOUNT ONLY — the absence of a `user_id` filter is deliberate.
    //
    // Every satang credited above comes from an account in
    // `myCashbackObjectIds`, so every withdrawal ever settled against those
    // accounts must be deducted, whoever it was recorded under. A `user_id`
    // clause narrows the deduction side but not the balance side, and a
    // withdrawal booked against the SAME account under a DIFFERENT user then
    // goes invisible while that account's full balance is still credited: the
    // same real money pays out twice. That is reachable, not theoretical — the
    // 11 pre-#810 settled withdrawals were stamped by the old phone/email
    // heuristic and carry whichever user it happened to pick, so resolving one
    // of backfill's `contested` accounts in favour of the other user puts a
    // fresh user in front of an already-drawn balance. The
    // `uniq_user_mycashback_linked_id` index does not catch it, because the two
    // links never coexist.
    //
    // For rows written after #810 the clause would select nothing extra anyway:
    // that index allows an account at most one user, and
    // buildAutoMyCashbackWithdrawFields books the companion row under exactly
    // that linked user. So dropping it only changes historical or cross-user
    // rows — precisely where it under-deducted.
    //
    // Accepted cost, in the safe direction: a pre-#810 row stamped with 2-3
    // account ids is returned once and its FULL `amount_net` is deducted here
    // even when only part of that account set is linked to this user, and it is
    // deducted again in any other linked user's balance. That under-pays rather
    // than over-pays, is recoverable by hand, and only touches accounts that are
    // contested to begin with.
    //
    // The read takes every reserved status ('paid' included, so settled
    // MyCashback withdrawals stay deducted) and skips a companion an operator
    // has voided (#810): `mycashback_voided_at: null` matches both null and a
    // missing field, so every row written before that field still settles.
    const withdrawListApproved =
      await this.withdrawReads.myCashbackReservedWithdrawals(
        myCashbackObjectIds,
      );
    const totalWithdrawnUSD = withdrawListApproved.reduce((sum, w) => {
      if (w.currency === 'USD') {
        return sum + (w.amount_net || 0);
      } else {
        return sum + (w.amount_net || 0) / rateTHBtoUSD;
      }
    }, 0);

    const totalWithdrawnTHB = withdrawListApproved.reduce((sum, w) => {
      if (w.currency === 'THB') {
        return sum + (w.amount_net || 0);
      } else {
        return sum + (w.amount_net || 0) * rateTHBtoUSD;
      }
    }, 0);

    const availableUSD = totalMyCashbackUSD - totalWithdrawnUSD;
    const availableTHB = totalMyCashbackTHB - totalWithdrawnTHB;

    /**
     * The reserved total above, split into money that LEFT and money still on
     * hold, so the admin wallet tile can state all four figures without the
     * operator opening anything.
     *
     * Partitioned over the SAME `withdrawListApproved` rows, not a second
     * query. That query carries two clauses a re-query would be likely to drop
     * — the `mycashback_voided_at: null` void guard, and the deliberate absence
     * of a `user_id` filter — so re-deriving the set is how the parts come to
     * disagree with the whole. `isSettledWithdrawStatus` /
     * `isUnsentReservedWithdrawStatus` own the vocabulary; the status words are
     * never re-spelled here.
     *
     * The currency branches are copied verbatim from the two reduces above,
     * raw `===` comparison included. Normalising case in only the new figures
     * would make withdrawn + pending disagree with the unchanged `available`
     * for any legacy row whose stored currency is not byte-exactly 'THB'.
     * `rateTHBtoUSD` is THB-per-USD despite the name: USD→THB multiplies,
     * THB→USD divides.
     */
    const settledRows = withdrawListApproved.filter((w) =>
      isSettledWithdrawStatus(w.status),
    );
    const unsentRows = withdrawListApproved.filter((w) =>
      isUnsentReservedWithdrawStatus(w.status),
    );
    const sumUSD = (rows: typeof withdrawListApproved) =>
      rows.reduce((sum, w) => {
        if (w.currency === 'USD') {
          return sum + (w.amount_net || 0);
        } else {
          return sum + (w.amount_net || 0) / rateTHBtoUSD;
        }
      }, 0);
    const sumTHB = (rows: typeof withdrawListApproved) =>
      rows.reduce((sum, w) => {
        if (w.currency === 'THB') {
          return sum + (w.amount_net || 0);
        } else {
          return sum + (w.amount_net || 0) * rateTHBtoUSD;
        }
      }, 0);

    const data = {
      totalMyCashbackTHB,
      totalMyCashbackUSD,
      availableUSD,
      availableTHB,
      withdrawnTHB: sumTHB(settledRows),
      withdrawnUSD: sumUSD(settledRows),
      pendingTHB: sumTHB(unsentRows),
      pendingUSD: sumUSD(unsentRows),
      conversionIdMyCashback: myCashbackDataList.map((item) => item?._id),
    };
    return data;
  }

  // ── FX conversion (P1-FX): cached, timeout-bounded, fail-closed ─────────────

  /**
   * #6458 Part 3: reads, before the per-member lock opens, every rate table
   * the balance read inside it will need, by running that same read once
   * (`checkWithdraw`, which also reads the MyCashback balance the companion
   * reads), and returns the FX options for the reads inside the lock: only
   * the tables this read obtained, never a fetch (`FxReadOptions.cacheOnly`).
   * Whether each table is fresh or the outage's last good table is decided
   * here, once, and carried in:
   * - fresh: used inside while it is under 10 minutes old, else the request
   *   refuses with the retryable 503 and computes nothing (founder decision,
   *   15 Nov 2026: "Refuse and retry");
   * - the outage's last good table: used inside while it is under a day old,
   *   as the outage path uses it ("Keep outage table");
   * - no usable table: the read inside answers the same "Currency conversion
   *   temporarily unavailable" 503 as before.
   * The read's answer and errors are dropped here: the read inside the lock
   * answers them where it always did, so every refusal keeps its order.
   */
  private async warmWithdrawRates(userId: string): Promise<FxReadOptions> {
    const warmup = createFxWarmup();
    try {
      await this.checkWithdraw(userId, HQ_ACCESS, { warmInto: warmup });
    } catch {
      // Answered inside the lock, see above.
    }
    // Sealed: a read still in flight after a failed warm-up records nothing
    // the lock reads.
    return { cacheOnly: sealFxWarmup(warmup) };
  }

  /**
   * The `base -> target` rate, read from the shared per-base table in
   * utils/helper: one fetch of `base` prices both USD and THB, and the
   * MyCashback balance reads the same table.
   *
   * #3928 — with BALANCE_READ_FX (display reads), stale-while-revalidate:
   * while a table younger than the #3097 age limit exists, the balance answers
   * from it and the refresh runs in the background, so no member waits on the
   * free site (p99 was 20 s when it was slow). Without it (withdrawal gates)
   * a table past 10 minutes is refreshed first. Either way a failed refresh is
   * not retried for a minute, and the table it falls back to, from memory or
   * the stored snapshot, is still bounded by that age limit.
   *
   * FAIL-CLOSED: with no table young enough we THROW. We never return null —
   * callers do `value || 0`, so a null would silently zero a foreign-currency
   * amount and corrupt the balance (under-counting withdrawals = over-stating
   * available).
   */
  private async fetchRate(
    base: string,
    target: string,
    fx: FxReadOptions = {},
  ): Promise<number> {
    const rate = (await fetchExchangeRates(base, fx))?.[target];
    if (typeof rate === 'number' && Number.isFinite(rate) && rate > 0) {
      return rate;
    }
    throw new HttpException(
      { message: `Currency conversion temporarily unavailable (${base})` },
      503,
    );
  }

  /**
   * USD-pegged stablecoin tickers are not ISO 4217 codes, and the upstream FX
   * provider is a fiat service. It happens to alias USDT/USDC to `base: USD`,
   * which is the only reason those have worked — it 404s on cUSD, and fetchRate
   * turns that into a 503 that takes the entire withdraw summary down with it
   * (that endpoint backs both the customer withdraw screen and the admin
   * per-user ledger). Resolve the peg ourselves at the FX seam instead of
   * depending on a third party's undocumented aliasing.
   */
  private static readonly USD_PEGGED_FX_CODES = new Set([
    'USD',
    'USDT',
    'USDC',
    'CUSD',
  ]);

  private normalizeFxBase(currency: string): string {
    return WithdrawService.USD_PEGGED_FX_CODES.has(
      String(currency ?? '').toUpperCase(),
    )
      ? 'USD'
      : currency;
  }

  async convertCurrencyUsd(
    currency: string,
    amount: number,
    fx: FxReadOptions = {},
  ): Promise<{ usdAmount: number | null; exchangeRate: number | null }> {
    if (this.normalizeFxBase(currency) === 'USD') {
      return { usdAmount: amount, exchangeRate: 1 };
    }
    const exchangeRate = await this.fetchRate(currency, 'USD', fx);
    return { usdAmount: amount * exchangeRate, exchangeRate };
  }

  async convertCurrencyThb(
    currency: string,
    amount: number,
    fx: FxReadOptions = {},
  ): Promise<{ amount: number | null; exchangeRate: number | null }> {
    if (currency === 'THB') {
      return { amount: amount, exchangeRate: 1 };
    }
    // See normalizeFxBase: cUSD 404s upstream, and USDT/USDC only resolve
    // because the provider silently aliases them to USD.
    const exchangeRate = await this.fetchRate(
      this.normalizeFxBase(currency),
      'THB',
      fx,
    );
    return { amount: amount * exchangeRate, exchangeRate };
  }

  // async createFeeRate() {
  //   return await this.feeRateModel.create({
  //     system: 5,
  //     store: 5,
  //   });
  // }

  async createRecordOnChain(
    userId: string,
    chainId: number,
    conversionIds: number[],
    onBroadcast?: (transactionHash: string) => Promise<void>,
  ): Promise<string> {
    assertWithdrawalSettlementsEnabled();
    const abi = [
      {
        inputs: [
          { internalType: 'string', name: 'userid', type: 'string' },
          {
            internalType: 'uint256[]',
            name: 'conversionIds',
            type: 'uint256[]',
          },
        ],
        name: 'recordConversionId',
        outputs: [],
        stateMutability: 'nonpayable',
        type: 'function',
      },
    ];
    const chain = resolveWithdrawChainConfig(chainId);

    // console.log('Using contract address:', contractAddress);
    // console.log('Using contract address:', rpc);

    const provider = new ethers.JsonRpcProvider(chain.rpc);
    // const provider = new ethers.JsonRpcProvider(process.env.RPC_URL_POLYGON);
    const wallet = new ethers.Wallet(
      process.env.PRIVATE_KEY_WITHDRAW,
      provider,
    );
    const contract = new ethers.Contract(chain.contract, abi, wallet);
    const submission = await contract.recordConversionId(userId, conversionIds);
    const broadcastHash = requireCanonicalEvmTransactionHash(submission.hash);
    await onBroadcast?.(broadcastHash);
    return requireSuccessfulChainRecord(submission);
  }

  async getChainRecordReceiptState(
    chainId: number,
    transactionHash: string,
  ): Promise<'pending' | 'recorded' | 'rejected'> {
    const chain = resolveWithdrawChainConfig(chainId);
    const hash = requireCanonicalEvmTransactionHash(transactionHash);
    let receipt: Awaited<
      ReturnType<ethers.JsonRpcProvider['getTransactionReceipt']>
    >;
    try {
      receipt = await new ethers.JsonRpcProvider(
        chain.rpc,
      ).getTransactionReceipt(hash);
    } catch {
      throw new HttpException(
        {
          message:
            'The chain-record transaction is still being verified. Your balance remains reserved.',
        },
        503,
      );
    }
    if (!receipt) return 'pending';
    if (
      requireCanonicalEvmTransactionHash(receipt.hash) !==
      requireCanonicalEvmTransactionHash(hash)
    ) {
      throw new HttpException(
        {
          message:
            'The chain-record receipt did not match the submitted transaction. Your balance remains reserved.',
        },
        503,
      );
    }
    if (Number(receipt.status) === 1) return 'recorded';
    if (Number(receipt.status) === 0) return 'rejected';
    throw new HttpException(
      {
        message:
          'The chain-record transaction returned an unknown receipt state. Your balance remains reserved.',
      },
      503,
    );
  }
  /**
   * Server-side balance gate shared by the on-chain `create` and `bank-transfer`
   * withdraw paths (V-2). Re-derives the user's available balance via
   * {@link checkWithdraw} — which already reconciles pending/approved/paid
   * withdrawals — and refuses any request above it, so a client-supplied
   * `amount_net` can never forge a payout larger than the funds actually owed.
   * Currency-aware: THB compares whole satang, while $-pegged tokens
   * (USD/USDT/USDC) compare six-decimal minor units; the balance is cut,
   * never rounded (#3106).
   */
  private async assertWithinBalance(
    userId: string,
    amount: number | undefined,
    currency: string | undefined,
    fx: FxReadOptions,
  ) {
    const balance = await this.checkWithdraw(userId, HQ_ACCESS, fx);
    const normalizedCurrency = currency?.toUpperCase();
    const available =
      normalizedCurrency === 'THB'
        ? Number(balance?.netAmountTHB ?? 0)
        : Number(balance?.netAmount ?? 0);
    const requested = Number(amount ?? 0);
    if (
      !Number.isFinite(requested) ||
      requested <= 0 ||
      isWithdrawAmountAboveAvailableBalance({
        amount: requested,
        availableBalance: available,
        currency: normalizedCurrency ?? 'USD',
      })
    ) {
      throw new WithdrawBlockedError(
        'insufficient_balance',
        requested,
        // #3106: the text prints the most the gate allows, at the lane's precision.
        `Requested amount exceeds available balance (${formatWithdrawableBalance(available, normalizedCurrency ?? 'USD')} ${normalizedCurrency === 'THB' ? 'THB' : 'USD'})`,
      );
    }
    return balance;
  }

  /** Re-emit `withdraw_blocked` only after a transaction has aborted. */
  private rethrowAfterWithdrawBlock(userId: string, err: unknown): never {
    if (err instanceof WithdrawBlockedError) {
      this.captureWithdrawBlocked({
        userId,
        blockReason: mapWithdrawBlockReason(err.blockCause),
        amount: err.amount,
      });
    }
    throw err;
  }

  async create(
    createWithdrawDto: CreateWithdrawDto,
    id: string,
    idempotencyKeyRaw?: string,
  ) {
    // This legacy on-chain route both reserves the request and broadcasts a
    // chain-record transaction in one call. It cannot operate in intake-only
    // mode: reject before any database work unless both controls are open.
    assertWithdrawalRequestsEnabled();
    assertWithdrawalSettlementsEnabled();
    const chainId = Number(createWithdrawDto.chain);
    const chain = resolveWithdrawChainConfig(chainId);
    const user = await this.userModel.findOne({
      _id: new Types.ObjectId(id),
    });
    if (!user) {
      throw new UnauthorizedException({ message: 'User not found' });
    }
    // #1912 item 4 — this legacy on-chain lane checked only the global valves,
    // so the per-market launch switch failed OPEN here while both sibling
    // intake paths honoured it. The rail is effectively dead (settlement always
    // 503s), but the gap should not outlive it.
    assertWithdrawalRequestsEnabledForMarket(
      (user as { market?: string }).market,
      await this.marketAvailability.getAvailability(),
    );
    const amountNet = Number(createWithdrawDto.amount_net ?? 0);
    const transactionHash = createWithdrawDto.tx_hash
      ? requireCanonicalEvmTransactionHash(createWithdrawDto.tx_hash)
      : '';
    const suppliedIdempotencyKey = idempotencyKeyRaw?.trim();
    // Legacy web3 callers already carry stable transaction evidence. Preserve
    // that compatibility while requiring a durable command key for the newer
    // reserve-before-chain path when no tx hash exists.
    const idempotencyKey = suppliedIdempotencyKey
      ? requireTrimmedString(
          suppliedIdempotencyKey,
          128,
          'Idempotency-Key header',
        )
      : transactionHash
        ? `tx:${transactionHash}`
        : null;
    if (!idempotencyKey) {
      throw new BadRequestException(
        'Idempotency-Key header is required for an on-chain withdrawal.',
      );
    }
    if (!/^[A-Za-z0-9._:-]+$/.test(idempotencyKey)) {
      throw new BadRequestException(
        'The Idempotency-Key header you provided is not valid.',
      );
    }
    // #3113 slice 2: the account-closure: key space is the server's.
    assertMemberIdempotencyKeyAllowed(idempotencyKey);
    const normalizedConversionIds = [
      ...new Set(createWithdrawDto.conversion_ids ?? []),
    ].sort((left, right) => left - right);
    if (normalizedConversionIds.length === 0) {
      throw new BadRequestException(
        'At least one conversion id is required for an on-chain withdrawal.',
      );
    }
    const method = requireTrimmedString(
      createWithdrawDto.method || 'on_chain',
      64,
      'withdraw method',
    ).toLowerCase();
    if (method === 'bank_transfer' || method === 'minipay_manual') {
      throw new BadRequestException(
        'This withdrawal method is not valid for the on-chain endpoint.',
      );
    }
    const idempotencyEffectHash = createHash('sha256')
      .update(
        JSON.stringify({
          address: String(createWithdrawDto.address ?? '')
            .trim()
            .toLowerCase(),
          amount_net: amountNet,
          chain: chainId,
          conversion_ids: normalizedConversionIds,
          currency: String(createWithdrawDto.currency ?? '').toUpperCase(),
          method,
          tx_hash: transactionHash,
        }),
      )
      .digest('hex');
    const refuseOtherEffect = (existingCommand: WithdrawDocument) => {
      if (existingCommand.idempotency_effect_hash !== idempotencyEffectHash) {
        throw new ConflictException(
          'This Idempotency-Key is already bound to a different withdrawal.',
        );
      }
    };
    const completedResponse = (record: WithdrawDocument, reused: boolean) => ({
      message: 'Withdraw request created',
      data: record,
      status: 'success',
      reused,
    });
    // A command that failed, or that is recorded on chain, is finished: its
    // retry answers without any more chain work.
    const refuseFailedCommand = (record: WithdrawDocument) => {
      if (
        record.status === 'rejected' ||
        record.chain_record_state === 'failed'
      ) {
        throw new HttpException(
          {
            message:
              'This withdrawal command previously failed. Start a new withdrawal to retry.',
          },
          409,
        );
      }
    };
    const isRecordedCommand = (record: WithdrawDocument) =>
      Boolean(record.tx_hash_record) ||
      record.chain_record_state === 'recorded';
    // For the read before the lock and the one inside it. The `$type` lets
    // the partial unique index on (user_id, idempotency_key) serve them.
    const keyedCommand: QueryFilter<Withdraw> = {
      idempotency_key: { $eq: idempotencyKey, $type: 'string' },
    };
    // #5440: a spent key whose command is finished answers before
    // runSerializedWithdraw refuses a merged account or a frozen wallet, as
    // its replay after the lock does. A command still recording on chain goes
    // on to the lock: finishing its record sends a chain transaction signed
    // with the server's key, which a merged account or a frozen wallet must
    // not get.
    const spentCommand = await this.findSpentWithdrawCommand(id, keyedCommand);
    if (spentCommand) {
      refuseOtherEffect(spentCommand);
      refuseFailedCommand(spentCommand);
      if (isRecordedCommand(spentCommand)) {
        return completedResponse(spentCommand, true);
      }
    }
    // #6458 Part 3: the balance below reads only the rates read here. A
    // signed withdrawal (an active authorization) is promoted without a
    // balance read, so it reads none unless it asks for its MyCashback half.
    // If the authorization is gone by the lock, the balance read refuses with
    // the retryable 503 and the retry reads them.
    const activeAuthorizationBefore = await this.withdrawModel
      .findOne(
        {
          user_id: new Types.ObjectId(user._id),
          authorization_slot_active: true,
          authorization_state: {
            $in: ['issued', 'expired_unverified', 'executed_unclaimed'],
          },
          status: 'pending',
        },
        { _id: 1 },
      )
      .lean();
    const lockedFx =
      !activeAuthorizationBefore ||
      shouldAutoIncludeMyCashback(createWithdrawDto.include_mycashback)
        ? await this.warmWithdrawRates(id)
        : unwarmedLockFx();

    // P1-TX + #41: reserve balance in a per-user serialized transaction BEFORE
    // any on-chain call. Two concurrent on-chain withdraw requests contend on
    // withdraw_lock_seq; the loser retries and re-evaluates balance against the
    // now-committed pending record from the winner — closing the TOCTOU where
    // both pass assertWithinBalance then both call createRecordOnChain.
    let reservation: {
      record: WithdrawDocument;
      autoRecordId: Types.ObjectId | undefined;
      replayed: boolean;
    };
    try {
      reservation = await this.runSerializedWithdraw(id, async (session) => {
        const existingCommand = await this.withdrawModel
          .findOne({
            user_id: new Types.ObjectId(user._id),
            ...keyedCommand,
          })
          .session(session)
          .exec();
        if (existingCommand) {
          refuseOtherEffect(existingCommand);
          return {
            record: existingCommand,
            autoRecordId: undefined,
            replayed: true,
          };
        }

        const activeAuthorization = await this.withdrawModel
          .findOne({
            user_id: new Types.ObjectId(user._id),
            authorization_slot_active: true,
            authorization_state: {
              $in: ['issued', 'expired_unverified', 'executed_unclaimed'],
            },
            status: 'pending',
          })
          .session(session)
          .exec();
        if (activeAuthorization) {
          if (!transactionHash) {
            throw new ConflictException(
              'A signed withdrawal must include its on-chain transaction hash.',
            );
          }
          let submittedAmountAtomic: bigint;
          try {
            submittedAmountAtomic = ethers.parseUnits(
              String(amountNet),
              chain.decimal,
            );
          } catch {
            throw new BadRequestException('Invalid withdrawal amount.');
          }
          const authorizationConversionIds = (
            activeAuthorization.conversion_id ?? []
          )
            .map(canonicalUint256)
            .filter((conversionId): conversionId is string =>
              Boolean(conversionId),
            )
            .sort((left, right) => (BigInt(left) < BigInt(right) ? -1 : 1));
          const submittedConversionIds = normalizedConversionIds.map(String);
          const submittedAddress = createWithdrawDto.address
            ? ethers.getAddress(createWithdrawDto.address)
            : ethers.getAddress(activeAuthorization.address);
          if (
            activeAuthorization.authorization_chain_id !== chainId ||
            String(activeAuthorization.authorization_contract).toLowerCase() !==
              chain.contract.toLowerCase() ||
            String(activeAuthorization.authorization_amount_atomic) !==
              submittedAmountAtomic.toString() ||
            ethers.getAddress(activeAuthorization.address) !==
              submittedAddress ||
            authorizationConversionIds.length !==
              submittedConversionIds.length ||
            authorizationConversionIds.some(
              (conversionId, index) =>
                conversionId !== submittedConversionIds[index],
            )
          ) {
            throw new ConflictException(
              'The submitted withdrawal does not match the active signed authorization.',
            );
          }
          const reusedEvidence = await this.withdrawModel
            .findOne({
              _id: { $ne: activeAuthorization._id },
              tx_hash: { $regex: `^${transactionHash}$`, $options: 'i' },
            })
            .session(session)
            .exec();
          if (reusedEvidence) {
            throw new ConflictException(
              'This tx_hash is already recorded on another withdrawal',
            );
          }
          const alreadyRecorded =
            activeAuthorization.authorization_state === 'executed_unclaimed';
          const submittedCurrency = String(
            createWithdrawDto.currency || 'USD',
          ).toUpperCase();
          if (!['USD', 'USDT', 'USDC', 'CUSD'].includes(submittedCurrency)) {
            throw new ConflictException(
              'The submitted currency does not match the signed USD authorization.',
            );
          }
          const promoted = await this.withdrawModel.findOneAndUpdate(
            {
              _id: activeAuthorization._id,
              user_id: new Types.ObjectId(user._id),
              authorization_slot_active: true,
              authorization_state: activeAuthorization.authorization_state,
              status: 'pending',
            },
            {
              $set: {
                address: submittedAddress,
                amount_total: amountNet,
                amount_net: amountNet,
                method,
                currency: submittedCurrency,
                tx_hash: transactionHash,
                idempotency_key: idempotencyKey,
                idempotency_effect_hash: idempotencyEffectHash,
                authorization_state: 'submitted',
                authorization_slot_active: false,
                chain_record_state: alreadyRecorded ? 'recorded' : 'reserved',
                chain_record_chain_id: chainId,
                chain_record_attempts: 0,
                ...(alreadyRecorded
                  ? { chain_record_confirmed_at: new Date() }
                  : {}),
              },
              $unset: {
                chain_record_lease_until: 1,
                chain_record_lease_owner: 1,
              },
            },
            { returnDocument: 'after', session },
          );
          if (!promoted) {
            throw new ConflictException(
              'The signed withdrawal changed before it could be submitted.',
            );
          }
          let autoRecordId: Types.ObjectId | undefined;
          if (
            shouldAutoIncludeMyCashback(createWithdrawDto.include_mycashback)
          ) {
            const feeRate = await this.feeRateModel.findOne().exec();
            const companion = await this.createGatedMyCashbackCompanion(
              id,
              new Types.ObjectId(user._id),
              {
                ...createWithdrawDto,
                amount_total: amountNet,
                method,
                tx_hash: transactionHash,
              },
              promoted._id,
              session,
              {
                ggcWithdrawFeeThb: Number(feeRate?.fee_withdraw_thb ?? 0),
                market: this.denormalisedRowMarket(user),
                fx: lockedFx,
              },
            );
            autoRecordId = companion.id;
          }
          return {
            record: promoted,
            autoRecordId,
            replayed: false,
          };
        }
        // #4661: without an active authorization this lane stores the body's
        // address for an admin to approve. It may name only the account's
        // MiniPay sign-in wallet (provenPayoutWallet, #4655); no address stays
        // allowed, as before.
        const bodyAddress = String(createWithdrawDto.address ?? '')
          .trim()
          .toLowerCase();
        if (bodyAddress && bodyAddress !== provenPayoutWallet(user)) {
          throw payoutWalletNotSignInWallet();
        }
        const balance = await this.assertWithinBalance(
          id,
          amountNet,
          createWithdrawDto.currency,
          lockedFx,
        );
        const eligibleConversionIds = new Set(
          (balance.data ?? [])
            .map((conversion) => canonicalUint256(conversion.conversion_id))
            .filter((conversionId): conversionId is string =>
              Boolean(conversionId),
            ),
        );
        if (
          normalizedConversionIds.some(
            (conversionId) => !eligibleConversionIds.has(String(conversionId)),
          )
        ) {
          throw new ConflictException(
            'One or more conversions are not available to this account.',
          );
        }
        const reservedConversions = await this.withdrawModel
          .findOne({
            user_id: new Types.ObjectId(user._id),
            status: reservedWithdrawStatusMongoMatch(),
            conversion_id: { $in: normalizedConversionIds },
          })
          .session(session)
          .exec();
        if (reservedConversions) {
          throw new ConflictException(
            'One or more conversions are already reserved by another withdrawal.',
          );
        }
        if (transactionHash) {
          const reusedEvidence = await this.withdrawModel
            .findOne({
              tx_hash: { $regex: `^${transactionHash}$`, $options: 'i' },
            })
            .session(session)
            .exec();
          if (reusedEvidence) {
            throw new ConflictException(
              'This tx_hash is already recorded on another withdrawal',
            );
          }
        }
        const [record] = await this.withdrawModel.create(
          [
            {
              user_id: new Types.ObjectId(user._id),
              // #1890 — legacy on-chain lane.
              market: this.denormalisedRowMarket(user),
              // V-2b: always 'pending'. The server no longer self-approves from a
              // client-supplied tx_hash — an admin confirms on-chain settlement via
              // approveWithdrawRequest. Balance is already reserved either way:
              // checkWithdraw counts 'pending' against available, same as 'approved'.
              status: 'pending',
              address: createWithdrawDto.address || '',
              account_name: createWithdrawDto.account_name || '',
              bank_name: createWithdrawDto.bank_name || '',
              account_number: createWithdrawDto.account_number || '',
              tx_hash: transactionHash,
              tx_hash_record: '',
              percent_fee: createWithdrawDto.percent_fee || 0,
              amount_total: amountNet,
              amount_net: amountNet,
              method,
              currency: createWithdrawDto.currency || '',
              conversion_id: normalizedConversionIds,
              rate: createWithdrawDto?.rate || 0,
              mycashback_id: [],
              mycashback_companion_amount: 0,
              idempotency_key: idempotencyKey,
              idempotency_effect_hash: idempotencyEffectHash,
              // `reserved` proves no external submission owner has claimed the
              // command yet. Only this state may transition into a broadcast.
              chain_record_state: 'reserved',
              chain_record_chain_id: chainId,
              chain_record_attempts: 0,
            },
          ],
          { session },
        );
        let autoRecordId: Types.ObjectId | undefined;
        if (shouldAutoIncludeMyCashback(createWithdrawDto.include_mycashback)) {
          const feeRate = await this.feeRateModel.findOne().exec();
          const companion = await this.createGatedMyCashbackCompanion(
            id,
            new Types.ObjectId(user._id),
            {
              ...createWithdrawDto,
              amount_total: amountNet,
              method,
              tx_hash: transactionHash,
            },
            record._id,
            session,
            {
              ggcWithdrawFeeThb: Number(feeRate?.fee_withdraw_thb ?? 0),
              market: this.denormalisedRowMarket(user),
              fx: lockedFx,
            },
          );
          autoRecordId = companion.id;
        }
        return { record, autoRecordId, replayed: false };
      });
    } catch (err: unknown) {
      this.rethrowAfterWithdrawBlock(id, err);
    }
    // Emit only after the reservation transaction committed, and never on
    // idempotent replay — a lost-response retry must not double-count funnel.
    if (!reservation.replayed) {
      this.captureWithdrawRequested({
        userId: id,
        withdrawMethod: method,
        amount: amountNet,
        currency: createWithdrawDto.currency,
        withdrawalId: String(reservation.record._id),
      });
      this.alertOpsWithdrawRequested({
        userId: id,
        withdrawMethod: method,
        amount: amountNet,
        currency: createWithdrawDto.currency,
        withdrawalId: String(reservation.record._id),
      });
    }
    const dt = reservation.record;

    const processingResponse = (record: WithdrawDocument) => ({
      message: 'Withdraw request is still processing',
      data: record,
      status: 'processing',
      reused: true,
    });
    refuseFailedCommand(dt);
    if (isRecordedCommand(dt)) {
      return completedResponse(dt, reservation.replayed);
    }

    const markChainRecordConfirmed = async (
      record: WithdrawDocument,
      confirmedHash?: string,
    ) =>
      this.withdrawModel.findOneAndUpdate(
        {
          _id: record._id,
          status: 'pending',
          idempotency_key: idempotencyKey,
          chain_record_state: { $ne: 'failed' },
        },
        {
          $set: {
            ...(confirmedHash ? { tx_hash_record: confirmedHash } : {}),
            chain_record_state: 'recorded',
            chain_record_confirmed_at: new Date(),
          },
          $unset: {
            chain_record_lease_until: 1,
            chain_record_lease_owner: 1,
          },
        },
        { returnDocument: 'after' },
      );

    const throwDefinitiveChainFailure = async (
      record: WithdrawDocument,
    ): Promise<never> => {
      if (String(record.tx_hash ?? '').trim()) {
        await this.withdrawModel.findOneAndUpdate(
          {
            _id: record._id,
            status: 'pending',
            tx_hash: String(record.tx_hash),
            chain_record_state: { $in: ['processing', 'broadcast'] },
          },
          {
            $set: {
              chain_record_state: 'failed',
              // #5305: the system's own flag.
              ...systemFlag('chain_record_failed_after_external_submission'),
            },
            $unset: {
              chain_record_lease_until: 1,
              chain_record_lease_owner: 1,
            },
          },
          { returnDocument: 'after' },
        );
        throw new HttpException(
          {
            message:
              'The payout evidence is preserved, but its chain record failed. The balance remains reserved for manual review.',
          },
          502,
        );
      }
      const rollbackSession = await this.connection.startSession();
      let rolledBack = false;
      // Captured for the member notification below. withTransaction may re-run
      // this callback on a transient error, so this is assigned (not appended to)
      // and only read after `rolledBack` proves the rollback durably won.
      let rejectedRecord: {
        _id: unknown;
        user_id: unknown;
        amount_net?: number;
        currency?: string;
        method?: string;
      } | null = null;
      try {
        await rollbackSession.withTransaction(async () => {
          const primary = await this.withdrawModel.findOneAndUpdate(
            {
              _id: record._id,
              status: 'pending',
              tx_hash_record: { $in: ['', null] },
              chain_record_state: { $in: ['processing', 'broadcast'] },
            },
            {
              $set: {
                status: 'rejected',
                chain_record_state: 'failed',
                flag_reason: 'on_chain_record_failed',
              },
              $unset: {
                chain_record_lease_until: 1,
                chain_record_lease_owner: 1,
              },
            },
            { returnDocument: 'after', session: rollbackSession },
          );
          if (!primary) return;
          await this.withdrawModel.updateMany(
            { parent_withdraw_id: record._id, status: 'pending' },
            {
              $set: {
                status: 'rejected',
                flag_reason: 'on_chain_record_failed',
              },
            },
            { session: rollbackSession },
          );
          const releasedGoGoPassBenefit =
            await this.gogopassBenefitRedemptionModel.findOneAndDelete(
              {
                benefit_key: GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY,
                withdraw_id: record._id,
              },
              { session: rollbackSession },
            );
          if (releasedGoGoPassBenefit) {
            await this.adminActivity.appendRequired(
              {
                actor_type: 'system',
                actor_id: 'withdraw-chain-rollback',
                actor_label: 'withdraw-chain-rollback',
                action: 'withdraw.gogopass_benefit.released',
                entity_type: 'gogopass_benefit_redemption',
                entity_id: String(releasedGoGoPassBenefit._id ?? record._id),
                summary:
                  'Released GoGoPass benefit after definitive chain-record failure',
                metadata: {
                  benefit_key: GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY,
                  reason: 'on_chain_record_failed',
                  withdraw_id: String(record._id),
                },
              },
              rollbackSession,
            );
          }
          rolledBack = true;
          rejectedRecord = primary;
        });
      } finally {
        await rollbackSession.endSession();
      }
      if (!rolledBack) {
        throw new ConflictException(
          'The withdrawal outcome changed while chain recording failed. It has been left reserved for manual review.',
        );
      }
      // Only reachable once the rejection is durable. The member is owed this
      // one more than any other lifecycle mail: they asked for money, the
      // request died, and the copy is what tells them the balance was NOT taken.
      // Companion rows (parent_withdraw_id) are rejected in the same
      // transaction but deliberately do NOT get their own email — one request,
      // one notification.
      if (rejectedRecord) {
        this.captureWithdrawFailed({
          userId: String(rejectedRecord.user_id),
          failureReason: WITHDRAW_FAILURE_REASON.ON_CHAIN_RECORD_FAILED,
          amount: Number(rejectedRecord.amount_net ?? 0),
          withdrawalId: String(rejectedRecord._id),
        });
        await this.notifyWithdrawTransition(
          'withdrawal.rejected',
          rejectedRecord,
          'the payout could not be recorded on-chain',
        );
      }
      throw new HttpException(
        {
          message:
            "We couldn't complete your withdrawal right now. No funds were moved — please try again shortly or contact support.",
        },
        502,
      );
    };

    let workRecord = dt;
    let leaseOwner: string | null = null;
    if (reservation.replayed && dt.chain_record_state !== 'reserved') {
      const now = new Date();
      const leaseUntil = dt.chain_record_lease_until
        ? new Date(dt.chain_record_lease_until)
        : null;
      if (
        dt.chain_record_state === 'processing' &&
        leaseUntil &&
        leaseUntil > now
      ) {
        return processingResponse(dt);
      }

      if (dt.chain_record_broadcast_hash) {
        const receiptState = await this.getChainRecordReceiptState(
          chainId,
          dt.chain_record_broadcast_hash,
        );
        if (receiptState === 'rejected') {
          return throwDefinitiveChainFailure(dt);
        }
        if (receiptState === 'recorded') {
          const reconciled = await markChainRecordConfirmed(
            dt,
            dt.chain_record_broadcast_hash,
          );
          if (reconciled) return completedResponse(reconciled, true);
        }
      }

      // Positive contract state can recover a process that died immediately
      // after broadcast. Negative state is UNKNOWN: lease expiry is never
      // permission to send a second blockchain transaction.
      const onChainIds = new Set(
        await this.getConversionIdsWithdrawedByUserId(id, chainId, true),
      );
      if (
        normalizedConversionIds.every((conversionId) =>
          onChainIds.has(String(conversionId)),
        )
      ) {
        const reconciled = await markChainRecordConfirmed(
          dt,
          dt.chain_record_broadcast_hash,
        );
        if (reconciled) return completedResponse(reconciled, true);
      }

      const pending = await this.withdrawModel.findOneAndUpdate(
        {
          _id: dt._id,
          status: 'pending',
          idempotency_key: idempotencyKey,
          chain_record_state: { $in: ['processing', 'broadcast'] },
        },
        {
          $set: {
            // #5305: the system's own flag.
            ...systemFlag(
              dt.chain_record_broadcast_hash
                ? 'chain_record_receipt_pending'
                : 'chain_record_broadcast_unknown',
            ),
            chain_record_lease_until: new Date(
              Date.now() + CHAIN_RECORD_LEASE_MS,
            ),
          },
        },
        { returnDocument: 'after' },
      );
      return processingResponse(pending ?? dt);
    }

    // Only a never-claimed `reserved` command may acquire a submission owner.
    // A stale `processing` lease is deliberately not reclaimable.
    leaseOwner = randomUUID();
    const claimed = await this.withdrawModel.findOneAndUpdate(
      {
        _id: dt._id,
        status: 'pending',
        idempotency_key: idempotencyKey,
        chain_record_state: 'reserved',
      },
      {
        $set: {
          chain_record_state: 'processing',
          chain_record_chain_id: chainId,
          chain_record_lease_owner: leaseOwner,
          chain_record_lease_until: new Date(
            Date.now() + CHAIN_RECORD_LEASE_MS,
          ),
        },
        $inc: { chain_record_attempts: 1 },
      },
      { returnDocument: 'after' },
    );
    if (!claimed) {
      const current = await this.withdrawModel.findById(dt._id);
      if (
        current?.tx_hash_record ||
        current?.chain_record_state === 'recorded'
      ) {
        return completedResponse(current, true);
      }
      if (
        current?.status === 'rejected' ||
        current?.chain_record_state === 'failed'
      ) {
        throw new ConflictException(
          'This withdrawal command previously failed.',
        );
      }
      return processingResponse(current ?? dt);
    }
    workRecord = claimed;

    let hashRecord: string;
    try {
      hashRecord = await this.createRecordOnChain(
        user._id.toString(),
        chainId,
        normalizedConversionIds,
        async (broadcastHash) => {
          const broadcast = await this.withdrawModel.findOneAndUpdate(
            {
              _id: workRecord._id,
              status: 'pending',
              chain_record_state: 'processing',
              chain_record_lease_owner: leaseOwner,
            },
            {
              $set: {
                chain_record_state: 'broadcast',
                chain_record_chain_id: chainId,
                chain_record_broadcast_hash: broadcastHash,
                chain_record_broadcast_at: new Date(),
              },
              $unset: {
                chain_record_lease_until: 1,
                chain_record_lease_owner: 1,
              },
            },
            { returnDocument: 'after' },
          );
          if (!broadcast) {
            const current = await this.withdrawModel.findById(workRecord._id);
            if (current?.chain_record_state === 'recorded') return;
            if (
              current?.status === 'rejected' ||
              current?.chain_record_state === 'failed'
            ) {
              throw new ChainRecordRejectedError(
                'The chain-record transaction was rejected during reconciliation.',
              );
            }
            throw new ConflictException(
              'The chain transaction was submitted, but its evidence could not be attached. The balance remains reserved for reconciliation.',
            );
          }
          workRecord = broadcast;
        },
      );
    } catch (error) {
      this.logger.error(
        `Withdrawal on-chain record failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      if (!(error instanceof ChainRecordRejectedError)) {
        throw new HttpException(
          {
            message:
              'The chain-record outcome is still being verified. Your balance remains reserved; retry this same request shortly.',
          },
          503,
        );
      }
      return throwDefinitiveChainFailure(workRecord);
    }
    const evidenced = await this.withdrawModel.findOneAndUpdate(
      {
        _id: workRecord._id,
        status: 'pending',
        tx_hash_record: { $in: ['', null] },
        chain_record_state: { $in: ['processing', 'broadcast'] },
      },
      {
        $set: {
          tx_hash_record: hashRecord,
          chain_record_state: 'recorded',
          chain_record_confirmed_at: new Date(),
        },
        $unset: {
          chain_record_lease_until: 1,
          chain_record_lease_owner: 1,
        },
      },
      { returnDocument: 'after' },
    );
    if (!evidenced) {
      const current = await this.withdrawModel.findById(workRecord._id);
      if (
        current?.tx_hash_record ||
        current?.chain_record_state === 'recorded'
      ) {
        return completedResponse(current, true);
      }
      throw new ConflictException(
        'The withdrawal changed before chain evidence could be attached. It requires manual review.',
      );
    }
    return completedResponse(evidenced, reservation.replayed);
  }

  /**
   * #4661: whether a manual MiniPay request may name `address`, and what its
   * row records about that.
   *
   * - The account's MiniPay sign-in wallet (provenPayoutWallet, #4655): as
   *   before, with no proof.
   * - An account that does not sign in with a MiniPay wallet: as before (a
   *   founder call), and its row is flagged for the paying admin.
   * - Any other wallet of a MiniPay sign-up: refused while
   *   ADD_SIGN_IN_STEP_UP_ENABLED is off. While it is on, only with a
   *   `payout_wallet` proof from POST /auth/reauth/add-sign-in (#4417),
   *   spent here once; the payout then waits PAYOUT_WALLET_COOLDOWN_MS
   *   before it can be marked paid.
   *
   * Runs before the per-member lock, so the proof is spent exactly once even
   * when the transaction retries. A later refusal (email, balance, one
   * pending request) leaves it spent, and the member confirms again. The
   * proof is never logged.
   */
  private async checkManualPayoutWallet(
    user: {
      _id: unknown;
      id_firebase?: unknown;
      address?: unknown;
      sessions_revoked_at?: unknown;
    },
    address: string,
    reauthProof: unknown,
  ): Promise<{
    differs: boolean;
    stepUpMethod?: ReauthProofMethod;
    cooldownEndsAt?: Date;
  }> {
    const signInWallet = provenPayoutWallet(user);
    if (signInWallet !== null && address === signInWallet) {
      return { differs: false };
    }
    // Founder call (#4661): an account that does not sign in with a MiniPay
    // wallet keeps today's rule; only the admin flag is new for it.
    if (!signsInWithMiniPayWallet(user)) {
      return { differs: true };
    }
    // Fail closed until the #4417 step-up regime is live.
    if (!isAddSignInStepUpEnabled()) {
      throw payoutWalletNotSignInWallet();
    }
    if (!this.reauthProofs) {
      this.logger.error(
        'ReauthProofService is not wired; refusing a manual payout to another wallet',
      );
      throw payoutWalletProofRequired();
    }
    const userId = String(user._id);
    const now = new Date();
    const spent = await this.reauthProofs.consume({
      proof: typeof reauthProof === 'string' ? reauthProof : '',
      userId,
      purpose: 'payout_wallet',
      subject: userId,
      issuedAfter:
        user.sessions_revoked_at instanceof Date
          ? user.sessions_revoked_at
          : undefined,
      now,
    });
    // `=== false`, as in AuthService.spendAddSignInProof.
    if (spent.ok === false) {
      this.logger.warn(
        // #5862 P-L3: the last 6 characters of the id, never the full id.
        `Manual payout to another wallet refused for userRef=${userId.slice(-6)}: ${spent.reason}`,
      );
      throw payoutWalletProofRequired();
    }
    return {
      differs: true,
      stepUpMethod: spent.method,
      cooldownEndsAt: new Date(now.getTime() + PAYOUT_WALLET_COOLDOWN_MS),
    };
  }

  /**
   * MiniPay manual withdraw request.
   *
   * No on-chain call — the user's wallet is custodial (MiniPay) and they can
   * not sign contract calls. Admin fulfils the request externally, then
   * marks the record paid via {@link markWithdrawPaid}.
   *
   * Rejects if the user already has a pending manual request (one-at-a-time)
   * or if their session doesn't carry an email (tight coupling with the
   * blocking email modal on the client — server enforces the same contract).
   */
  async createManualWithdrawRequest(
    dto: CreateManualWithdrawRequestDto,
    userId: string,
    idempotencyKeyRaw?: string,
  ) {
    assertMiniPayEnabled();
    assertWithdrawalRequestsEnabled();
    // Persist the currency UPPERCASE. Every downstream comparison in this
    // service tests against 'USD' | 'USDT' | 'USDC' | 'CUSD' on the raw stored
    // value, and the per-currency reporting reducers key off `withdraw.currency`
    // without normalising. USDT/USDC happen to be uppercase already, but the DTO
    // takes MiniPay's "cUSD" branding on the wire, so storing it verbatim made
    // every CUSD branch unreachable and pushed cUSD rows into the fiat FX
    // converter — which 503s, because "cUSD" is not an exchangerate-api base.
    const currency = dto.currency.toUpperCase();
    const amount = normalizeWithdrawAmount(dto.amount, currency);
    const idempotencyKey = idempotencyKeyRaw?.trim()
      ? requireTrimmedString(idempotencyKeyRaw, 128, 'Idempotency-Key header')
      : null;
    if (!idempotencyKey) {
      throw new BadRequestException(
        'Idempotency-Key header is required for a MiniPay withdrawal.',
      );
    }
    if (!/^[A-Za-z0-9._:-]+$/.test(idempotencyKey)) {
      throw new BadRequestException(
        'The Idempotency-Key header you provided is not valid.',
      );
    }
    // #3113 slice 2: the account-closure: key space is the server's.
    assertMemberIdempotencyKeyAllowed(idempotencyKey);
    // M1 — the payout chain must be allowlisted and carry the requested
    // asset. Absent means CELO, the lane's historical default. Non-default
    // chains must additionally be env-configured BEFORE a balance is
    // reserved — never take a reservation we provably cannot settle; CELO
    // keeps its pre-M1 intake semantics (settlement re-verifies the env).
    const payoutChain = findManualStablecoinChain(dto.chain ?? 'CELO');
    if (!payoutChain || !payoutChain.currencies.includes(currency)) {
      throw new BadRequestException(
        'This payout chain/asset pair is not available.',
      );
    }
    if (
      payoutChain.chain !== 'CELO' &&
      resolveManualPayoutChain(payoutChain.chain) === null
    ) {
      throw new BadRequestException(
        'This payout chain/asset pair is not available.',
      );
    }
    const canonicalAddress = dto.address.trim().toLowerCase();
    const idempotencyEffectHash = createHash('sha256')
      .update(
        JSON.stringify({
          address: canonicalAddress,
          amount,
          currency,
          method: 'minipay_manual',
          // Replay compatibility: CELO requests keep the pre-M1 hash shape so
          // an in-flight retry across the deploy boundary still replays; only
          // non-default chains extend the effect identity.
          ...(payoutChain.chain === 'CELO' ? {} : { chain: payoutChain.chain }),
        }),
      )
      .digest('hex');
    const user = await this.userModel.findOne({
      _id: new Types.ObjectId(userId),
    });
    if (!user) {
      throw new UnauthorizedException({ message: 'User not found' });
    }
    // M1 — per-market launch valve, layered under the global switches above.
    assertWithdrawalRequestsEnabledForMarket(
      (user as { market?: string }).market,
      await this.marketAvailability.getAvailability(),
    );
    const refuseOtherEffect = (existingCommand: WithdrawDocument) => {
      if (existingCommand.idempotency_effect_hash !== idempotencyEffectHash) {
        throw new ConflictException(
          'This Idempotency-Key is already bound to a different withdrawal.',
        );
      }
    };
    // For the read before the lock and the one inside it. The `$type` lets
    // the partial unique index on (user_id, idempotency_key) serve them.
    const keyedCommand: QueryFilter<Withdraw> = {
      idempotency_key: { $eq: idempotencyKey, $type: 'string' },
    };
    // #5440: a spent key answers before the reconcile and the proof below
    // (a retry's proof was spent by its first send), and before
    // runSerializedWithdraw refuses a merged account or a frozen wallet.
    const spentCommand = await this.findSpentWithdrawCommand(
      userId,
      keyedCommand,
    );
    if (spentCommand) {
      refuseOtherEffect(spentCommand);
      return { success: true, data: spentCommand, reused: true };
    }
    await this.reconcileExpiredSignatureReservations(userId);
    // #4661: a MiniPay sign-up is paid only to its MiniPay sign-in wallet,
    // unless the member just proved it is them. The proof is spent here,
    // once, before the per-member lock.
    const payoutWallet = await this.checkManualPayoutWallet(
      user,
      canonicalAddress,
      dto.reauth_proof,
    );
    // #6458 Part 3: the balance below reads only the rates read here.
    const lockedFx = await this.warmWithdrawRates(userId);

    try {
      const command = await this.runSerializedWithdraw(
        userId,
        async (session) => {
          const existingCommand = await this.withdrawModel
            .findOne({
              user_id: new Types.ObjectId(user._id),
              ...keyedCommand,
            })
            .session(session)
            .exec();
          if (existingCommand) {
            refuseOtherEffect(existingCommand);
            return { record: existingCommand, replayed: true };
          }
          if (!user.email || user.email.trim().length === 0) {
            throw new HttpException(
              { message: 'Email required before requesting a withdrawal' },
              400,
            );
          }
          // USDT/USDC are $1-pegged. This read occurs only after acquiring the
          // shared user lock, so every withdrawal mode sees prior reservations.
          const balance = await this.checkWithdraw(userId, HQ_ACCESS, lockedFx);
          const availableUsd = Number(balance?.netAmount ?? 0);
          if (
            !Number.isFinite(availableUsd) ||
            isWithdrawAmountAboveAvailableBalance({
              amount,
              availableBalance: availableUsd,
              currency,
            })
          ) {
            throw new WithdrawBlockedError(
              'insufficient_balance',
              amount,
              // #3106: the text prints the most the gate allows, at six decimals.
              `Requested amount exceeds available balance (${formatWithdrawableBalance(availableUsd, currency)} USD)`,
            );
          }

          // Same fee preview as bank-transfer / preview-fee (#2185 Phase 1a).
          // Without this the app quotes $1 / min $5 while intake persisted
          // amount_net === amount and percent_fee: 0 — ops then acknowledged
          // the gross on-chain and the fee was never charged.
          const fee = await this.feeRateModel.findOne().exec();
          if (!fee) {
            throw new HttpException(
              {
                message:
                  'Withdrawals are temporarily unavailable. Please try again later or contact support.',
              },
              400,
            );
          }
          const requesterMarket = (user as { market?: string }).market;
          let preview = resolveWithdrawFeePreview({
            feeRate: fee,
            amount,
            availableBalance: availableUsd,
            currency,
            method: 'minipay_manual',
            market: requesterMarket,
            countries: await this.payoutRailCountries(),
          });
          if (preview.ok === false) {
            if (
              preview.reason === 'below_minimum' ||
              preview.reason === 'insufficient_balance' ||
              preview.reason === 'negative_receive'
            ) {
              throw new WithdrawBlockedError(
                preview.reason,
                amount,
                this.previewFailureMessage(preview.reason),
              );
            }
            throw new HttpException(
              { message: this.previewFailureMessage(preview.reason) },
              400,
            );
          }

          const gogopassBenefit = await this.resolveGoGoPassWithdrawalBenefit({
            userId: new Types.ObjectId(user._id),
            baseFee: preview.base_fee,
            currency,
            now: new Date(),
            session,
          });
          if (gogopassBenefit) {
            preview = {
              ...preview,
              discount: gogopassBenefit.discount,
              final_fee: gogopassBenefit.finalFee,
              you_will_receive: normalizeWithdrawAmount(
                amount - gogopassBenefit.finalFee,
                currency,
              ),
            };
          }

          const [created] = await this.withdrawModel.create(
            [
              {
                user_id: user._id,
                // #1890 — MiniPay manual lane.
                market: this.denormalisedRowMarket(user),
                status: 'pending',
                address: canonicalAddress,
                account_name: user.username || '',
                bank_name: '',
                account_number: '',
                tx_hash: '',
                tx_hash_record: '',
                percent_fee: 0,
                // Gross reserved from balance; net is what ops acknowledge
                // on-chain after the withdraw fee (markWithdrawPaid binds
                // acknowledged_amount to amount_net).
                amount_total: amount,
                amount_net: preview.you_will_receive,
                method: 'minipay_manual',
                currency,
                chain: payoutChain.chain,
                conversion_id: [],
                mycashback_id: [],
                rate: 0,
                withdraw_mode: 'manual',
                idempotency_key: idempotencyKey,
                idempotency_effect_hash: idempotencyEffectHash,
                // #4661: what the payout wallet check found, for the paying admin.
                payout_address_differs_from_signin_wallet: payoutWallet.differs,
                ...(payoutWallet.stepUpMethod
                  ? {
                      payout_wallet_step_up_method: payoutWallet.stepUpMethod,
                      payout_wallet_cooldown_ends_at:
                        payoutWallet.cooldownEndsAt,
                    }
                  : {}),
                withdraw_fee_base: preview.base_fee,
                withdraw_fee_discount: preview.discount,
                withdraw_fee_final: preview.final_fee,
                ...(gogopassBenefit
                  ? {
                      gogopass_fee_waiver: gogopassBenefit.discount,
                      gogopass_benefit_period_start:
                        gogopassBenefit.periodStart,
                      gogopass_benefit_period_end: gogopassBenefit.periodEnd,
                      gogopass_benefit_slot: gogopassBenefit.slot,
                    }
                  : {}),
              },
            ],
            { session },
          );
          return { record: created, replayed: false };
        },
      );
      if (!command.replayed) {
        this.captureWithdrawRequested({
          userId,
          withdrawMethod: 'minipay_manual',
          amount,
          currency,
          withdrawalId: String(command.record._id),
        });
        this.alertOpsWithdrawRequested({
          userId,
          withdrawMethod: 'minipay_manual',
          amount: command.record.amount_net ?? amount,
          currency,
          withdrawalId: String(command.record._id),
        });
        await this.notifyWithdrawTransition('withdrawal.requested', {
          _id: command.record._id,
          user_id: user._id,
          amount_net: command.record.amount_net,
          currency: command.record.currency,
          method: command.record.method,
        });
      }
      return {
        success: true,
        data: command.record,
        reused: command.replayed,
      };
    } catch (err: unknown) {
      if (err instanceof WithdrawBlockedError) {
        this.captureWithdrawBlocked({
          userId,
          blockReason: mapWithdrawBlockReason(err.blockCause),
          amount: err.amount,
        });
        throw err;
      }
      // Duplicate-key error from the partial unique index on
      // (user_id, withdraw_mode: "manual", status: "pending") means another
      // request for this user slipped through concurrently.
      if (
        err &&
        typeof err === 'object' &&
        'code' in err &&
        (err as { code?: number }).code === 11000
      ) {
        throw new HttpException(
          {
            message:
              'You already have a pending withdrawal request. Please wait for it to be processed.',
          },
          409,
        );
      }
      throw err;
    }
  }

  /** Read-only payout receipt validation; this never broadcasts a transaction. */
  async requireSuccessfulPayoutReceipt(
    chainId: number,
    transactionHash: string,
    expectedTarget?: string,
  ) {
    const chain = resolveWithdrawChainConfig(chainId);
    return requireSuccessfulExactChainReceipt({
      expectedChainId: chain.chainId,
      expectedTarget,
      provider: new ethers.JsonRpcProvider(chain.rpc),
      transactionHash,
    });
  }

  /**
   * The repository owns the withdrawal-contract address, expected recipient,
   * and expected amount, but it does not contain the deployed payout function
   * ABI or settlement event semantics. We can therefore prove a successful
   * call reached the exact configured contract, but cannot prove that call paid
   * this record rather than invoking another successful function (including
   * recordConversionId). Keep the reservation until those semantics exist.
   */
  async assertAutoPayoutEvidence(record: WithdrawDocument): Promise<void> {
    const transactionHash = String(record.tx_hash ?? '').trim();
    if (!transactionHash) {
      throw new ConflictException(
        'A customer payout transaction hash is required. The server recordConversionId receipt is not payout settlement evidence.',
      );
    }
    if (
      !record.address ||
      !ethers.isAddress(record.address) ||
      !Number.isFinite(Number(record.amount_net)) ||
      Number(record.amount_net) <= 0
    ) {
      throw new HttpException(
        {
          message:
            'The expected payout recipient or amount is incomplete. The balance remains reserved for manual review.',
        },
        503,
      );
    }

    const chainId = Number(
      record.authorization_chain_id ??
        record.chain_record_chain_id ??
        record.chain,
    );
    let chain;
    try {
      chain = resolveWithdrawChainConfig(chainId);
    } catch {
      throw new HttpException(
        {
          message:
            'The payout chain configuration cannot be verified. The balance remains reserved for manual review.',
        },
        503,
      );
    }
    const expectedContract = String(
      record.authorization_contract || chain.contract,
    ).trim();
    if (
      !ethers.isAddress(expectedContract) ||
      ethers.getAddress(expectedContract) !== ethers.getAddress(chain.contract)
    ) {
      throw new HttpException(
        {
          message:
            'The stored payout contract does not match the configured withdrawal contract. The balance remains reserved for manual review.',
        },
        503,
      );
    }

    await this.requireSuccessfulPayoutReceipt(
      chain.chainId,
      transactionHash,
      expectedContract,
    );
    throw new HttpException(
      {
        message:
          'The payout receipt is successful and targets the configured contract, but this service cannot safely bind it to the expected recipient and amount because the deployed payout ABI or settlement event contract is not present in this repository. The balance remains reserved for manual review.',
      },
      503,
    );
  }

  /**
   * Manual stablecoin payouts are admin-sent treasury transfers on a
   * registry-allowlisted chain (M1 generalized this beyond the original
   * Celo + USDT/USDC/cUSD trio — see manual-stablecoin-registry.ts).
   * Trust model unchanged: complete request fields + a successful on-chain
   * receipt for the attached TXID. We do not bind ERC-20 Transfer logs (no
   * authoritative contract addresses in-repo); admin review + TXID is the
   * settlement gate.
   */
  async assertManualPayoutEvidence(
    record: WithdrawDocument,
    transactionHash: string,
  ): Promise<void> {
    const currency = String(record.currency ?? '').toUpperCase();
    const payoutChain = resolveManualPayoutChain(record.chain);
    if (
      !payoutChain ||
      !payoutChain.currencies.includes(currency) ||
      !record.address ||
      !ethers.isAddress(record.address) ||
      !Number.isFinite(Number(record.amount_net)) ||
      Number(record.amount_net) <= 0
    ) {
      throw new HttpException(
        {
          message:
            'The expected stablecoin payout details are incomplete. The balance remains reserved for manual review.',
        },
        503,
      );
    }
    await this.requireSuccessfulPayoutReceipt(
      payoutChain.chainId,
      transactionHash,
    );
  }

  /**
   * Admin action: record that the MiniPay manual payout has been sent on-chain.
   * Idempotent — if the record is already paid, returns it unchanged rather
   * than double-paying.
   */
  async markWithdrawPaid(
    withdrawId: string,
    dto: MarkWithdrawPaidDto,
    actor: AdminActor,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    assertWithdrawalSettlementsEnabled();
    if (!Types.ObjectId.isValid(withdrawId)) {
      throw new HttpException({ message: 'Invalid withdraw id' }, 400);
    }
    const withdrawObjectId = new Types.ObjectId(withdrawId);
    const canonicalTxHash = requireCanonicalEvmTransactionHash(dto.tx_hash);
    const before = await this.withdrawModel.findById(withdrawObjectId);
    if (!before) {
      throw new HttpException({ message: 'Withdraw not found' }, 404);
    }
    const requester = await this.resolveWithdrawRequester(
      String(before.user_id ?? ''),
    );
    assertInScope(
      marketCodesOf({ market: requester.market }),
      access.countrySet,
    );
    // #3113 two-person rule: the admin paying is not the requesting member.
    assertTwoPersonApproval({
      approverEmail: actor.email,
      requesterEmail: requester.email,
    });
    if (before.withdraw_mode !== 'manual') {
      throw new HttpException(
        { message: 'Only manual withdrawals can be marked paid' },
        400,
      );
    }
    if (
      before.status === 'paid' &&
      String(before.tx_hash ?? '').toLowerCase() === canonicalTxHash
    ) {
      await this.assertDualPayoutReplaySettled(
        withdrawObjectId,
        'paid',
        before.mycashback_companion_amount,
      );
      return { success: true, data: before };
    }
    if (before.status !== 'pending') {
      throw new HttpException(
        {
          message:
            before.status === 'paid'
              ? 'This withdrawal was already paid with different payout evidence.'
              : `This withdrawal can only be marked paid while it is pending (it is currently ${before.status}).`,
        },
        409,
      );
    }
    // #4809: a row whose own MyCashback void stamp is set (#810) is never
    // marked paid. Refused before the receipt check and any write.
    if (isSelfVoidedWithdraw(before)) {
      throw selfVoidedWithdrawConflict('admin');
    }
    // #4661: a payout to a wallet that is not the member's sign-in wallet
    // waits out its cool-down. Refused before the receipt check and any write.
    assertPayoutWalletCooldownOver(before, new Date());
    const acknowledgedCurrency = dto.acknowledged_currency.toUpperCase();
    const acknowledgedRecipient = dto.acknowledged_recipient.toLowerCase();
    const expectedCurrency = String(before.currency ?? '').toUpperCase();
    const expectedRecipient = String(before.address ?? '').toLowerCase();
    const expectedAmount = Number(before.amount_net);
    if (
      dto.acknowledged_chain !== String(before.chain ?? '').toUpperCase() ||
      acknowledgedCurrency !== expectedCurrency ||
      acknowledgedRecipient !== expectedRecipient ||
      !Number.isFinite(expectedAmount) ||
      Math.abs(dto.acknowledged_amount - expectedAmount) > 1e-9
    ) {
      throw new ConflictException(
        'The acknowledged payout details no longer match this withdrawal. Refresh and verify the full payout tuple before continuing.',
      );
    }
    await this.assertManualPayoutEvidence(before, canonicalTxHash);

    let updated: WithdrawDocument | null;
    try {
      updated = await this.runSerializedWithdraw(
        String(before.user_id),
        async (session) => {
          const reusedEvidence = await this.withdrawModel
            .findOne({
              _id: { $ne: withdrawObjectId },
              tx_hash: { $regex: `^${canonicalTxHash}$`, $options: 'i' },
            })
            .session(session)
            .exec();
          if (reusedEvidence) {
            throw new ConflictException(
              'This tx_hash is already recorded on another withdrawal',
            );
          }
          const companions = await this.assertDualPayoutReady(
            withdrawObjectId,
            'pending',
            'paid',
            before.mycashback_companion_amount,
            session,
          );
          const paid = await this.withdrawModel.findOneAndUpdate(
            {
              _id: withdrawObjectId,
              user_id: before.user_id,
              status: 'pending',
              withdraw_mode: 'manual',
              chain: before.chain,
              currency: before.currency,
              amount_net: before.amount_net,
              address: before.address,
              // #4809: still unvoided, as the receipt check can take a while.
              ...notSelfVoidedMongoFilter(),
            },
            {
              $set: {
                status: 'paid',
                tx_hash: canonicalTxHash,
                paid_by: actor.id,
                paid_at: new Date(),
              },
            },
            { returnDocument: 'after', session },
          );
          if (!paid) return null;
          await this.assertAndSettleCompanions(
            withdrawObjectId,
            'pending',
            'paid',
            before.mycashback_companion_amount,
            session,
            companions,
          );
          await this.adminActivity.appendRequired(
            {
              actor_type: 'admin',
              actor_id: actor.id,
              actor_label: actor.label,
              action: 'withdraw.marked_paid',
              entity_type: 'withdraw',
              entity_id: withdrawId,
              summary: 'Marked manual withdrawal paid',
              metadata: {
                tx_hash: canonicalTxHash,
                chain: paid.chain,
                amount_net: paid.amount_net,
                currency: paid.currency,
                recipient: paid.address,
                payout_recorded_at: paid.paid_at,
              },
            },
            session,
          );
          return paid;
        },
      );
    } catch (err: unknown) {
      if (
        err &&
        typeof err === 'object' &&
        'code' in err &&
        (err as { code?: number }).code === 11000
      ) {
        throw new HttpException(
          { message: 'This tx_hash is already recorded on another withdrawal' },
          409,
        );
      }
      throw err;
    }

    if (updated) {
      // Only the CAS winner notifies / emits; the already-paid early return
      // above does not, so a replayed mark-paid sends one email and one event.
      this.captureCashbackWithdrawSuccess({
        userId: String(updated.user_id),
        withdrawMethod: String(updated.method || 'minipay_manual'),
        amount: Number(updated.amount_net ?? 0),
        createdAt: (updated as { createdAt?: Date }).createdAt,
        withdrawalId: String(updated._id),
      });
      await this.notifyWithdrawTransition('withdrawal.paid', {
        _id: updated._id,
        user_id: updated.user_id,
        amount_net: updated.amount_net,
        currency: updated.currency,
        method: updated.method,
      });
      this.alertOpsWithdrawPaid({
        userId: String(updated.user_id),
        withdrawMethod: String(updated.method || 'minipay_manual'),
        amount: Number(updated.amount_net ?? 0),
        currency: updated.currency,
        withdrawalId: String(updated._id),
      });
      return { success: true, data: updated };
    }

    // The CAS did not win. Re-read only to classify the authoritative state;
    // never issue a second mutation from this branch.
    const existing = await this.withdrawModel.findById(withdrawObjectId);
    if (!existing) {
      throw new HttpException({ message: 'Withdraw not found' }, 404);
    }
    if (
      existing.status === 'paid' &&
      String(existing.tx_hash ?? '').toLowerCase() === canonicalTxHash
    ) {
      return { success: true, data: existing };
    }
    // #4809: voided while the receipt was being verified.
    if (isSelfVoidedWithdraw(existing)) {
      throw selfVoidedWithdrawConflict('admin');
    }
    if (
      existing.status === 'pending' &&
      (existing.chain !== before.chain ||
        existing.currency !== before.currency ||
        existing.amount_net !== before.amount_net ||
        existing.address !== before.address)
    ) {
      throw new ConflictException(
        'The acknowledged payout details no longer match this withdrawal. Refresh and verify the full payout tuple before continuing.',
      );
    }
    throw new HttpException(
      {
        message:
          existing.status === 'paid'
            ? 'This withdrawal was already paid with different payout evidence.'
            : `This withdrawal can only be marked paid while it is pending (it is currently ${existing.status}).`,
      },
      409,
    );
  }

  /**
   * Admin action (V-2b): approve a pending withdrawal — e.g. confirm the
   * on-chain withdrawal tx actually settled. Replaces the old client-tx_hash ->
   * 'approved' self-promotion. Idempotent on already-approved; refuses any other
   * terminal state so a paid/rejected row cannot be flipped back to approved.
   */
  async approveWithdrawRequest(
    withdrawId: string,
    actor: AdminActor,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    assertWithdrawalSettlementsEnabled();
    if (!isValidObjectId(withdrawId)) {
      throw new HttpException({ message: 'Invalid withdraw id' }, 400);
    }
    const withdrawObjectId = new Types.ObjectId(withdrawId);
    const before = await this.withdrawModel.findById(withdrawObjectId);
    if (!before) {
      throw new HttpException({ message: 'Withdraw not found' }, 404);
    }
    const requester = await this.resolveWithdrawRequester(
      String(before.user_id ?? ''),
    );
    assertInScope(
      marketCodesOf({ market: requester.market }),
      access.countrySet,
    );
    // #3113 two-person rule: the admin approving is not the requesting member.
    assertTwoPersonApproval({
      approverEmail: actor.email,
      requesterEmail: requester.email,
    });
    if (before.withdraw_mode === 'manual') {
      throw new HttpException(
        { message: 'Manual withdrawals must be completed with mark-paid.' },
        409,
      );
    }
    if (before.method === 'bank_transfer') {
      throw new HttpException(
        {
          message:
            'Bank transfers must be approved through the evidence-verified admin workflow.',
        },
        409,
      );
    }
    if (before.status === 'approved') {
      await this.assertDualPayoutReplaySettled(
        withdrawObjectId,
        'approved',
        before.mycashback_companion_amount,
      );
      return { success: true, data: before };
    }
    if (before.status !== 'pending') {
      throw new HttpException(
        {
          message: `Only pending withdrawals can be approved (current: ${before.status})`,
        },
        409,
      );
    }
    // #4809: a row whose own MyCashback void stamp is set (#810) is never
    // approved. Refused before the evidence check and any write.
    if (isSelfVoidedWithdraw(before)) {
      throw selfVoidedWithdrawConflict('admin');
    }
    await this.assertAutoPayoutEvidence(before);
    const payoutTxHash = requireCanonicalEvmTransactionHash(before.tx_hash);
    const approval = await this.runSerializedWithdraw(
      String(before.user_id),
      async (session) => {
        const companions = await this.assertDualPayoutReady(
          withdrawObjectId,
          'pending',
          'approved',
          before.mycashback_companion_amount,
          session,
        );
        const primary = await this.withdrawModel.findOneAndUpdate(
          {
            _id: withdrawObjectId,
            user_id: before.user_id,
            status: 'pending',
            withdraw_mode: { $ne: 'manual' },
            tx_hash: payoutTxHash,
            // #4809: still unvoided, as the evidence check can take a while.
            ...notSelfVoidedMongoFilter(),
          },
          {
            $set: {
              status: 'approved',
              approved_by: actor.id,
              approved_at: new Date(),
            },
          },
          { returnDocument: 'after', session },
        );
        if (!primary) return { companionCount: 0, primary: null };
        const companionCount = await this.assertAndSettleCompanions(
          withdrawObjectId,
          'pending',
          'approved',
          before.mycashback_companion_amount,
          session,
          companions,
        );
        await this.adminActivity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'withdraw.approved',
            entity_type: 'withdraw',
            entity_id: withdrawId,
            summary: 'Approved withdrawal payout',
            metadata: {
              amount_net: primary.amount_net,
              currency: primary.currency,
              method: primary.method,
              companion_status_changes: companionCount,
            },
          },
          session,
        );
        return {
          companionCount,
          primary,
        };
      },
    );
    const updated = approval.primary;
    if (updated) {
      // Only the CAS winner notifies / emits. The already-approved early
      // return above deliberately does not, so an admin double-click sends
      // one email and one analytics event, matching markWithdrawPaid.
      this.captureCashbackWithdrawSuccess({
        userId: String(updated.user_id),
        withdrawMethod: String(updated.method || 'minipay_auto'),
        amount: Number(updated.amount_net ?? 0),
        createdAt: (updated as { createdAt?: Date }).createdAt,
        withdrawalId: String(updated._id),
      });
      await this.notifyWithdrawTransition('withdrawal.paid', {
        _id: updated._id,
        user_id: updated.user_id,
        amount_net: updated.amount_net,
        currency: updated.currency,
        method: updated.method,
      });
      this.alertOpsWithdrawPaid({
        userId: String(updated.user_id),
        withdrawMethod: String(updated.method || 'bank_transfer'),
        amount: Number(updated.amount_net ?? 0),
        currency: updated.currency,
        withdrawalId: String(updated._id),
      });
      return { success: true, data: updated };
    }

    const existing = await this.withdrawModel.findById(withdrawObjectId);
    if (!existing) {
      throw new HttpException({ message: 'Withdraw not found' }, 404);
    }
    if (existing.withdraw_mode === 'manual') {
      throw new HttpException(
        { message: 'Manual withdrawals must be completed with mark-paid.' },
        409,
      );
    }
    if (existing.status === 'approved') {
      return { success: true, data: existing };
    }
    // #4809: voided while the evidence was being verified.
    if (isSelfVoidedWithdraw(existing)) {
      throw selfVoidedWithdrawConflict('admin');
    }
    throw new HttpException(
      {
        message: `Only pending withdrawals can be approved (current: ${existing.status})`,
      },
      409,
    );
  }

  /**
   * #5440: the withdrawal command a request's Idempotency-Key names, read
   * before the request's first `runSerializedWithdraw` call (the
   * expired-reservation reconcile makes one too). That lock refuses a merged
   * account (409) and a frozen wallet (403) before its work reads the key, and
   * a spent key must answer before every refusal (gogocash-money-write,
   * section 2). The read inside the lock stays the one that decides a write;
   * this one only answers a retry early.
   *
   * Hydrated, as the read inside the lock is, so a replay answered here is the
   * same answer. When the member holds no such command, it also looks on each
   * account of the member's merge chain (the pointers read raw): merge slice
   * B2 moves a closed account's withdrawals to the kept account (#5384).
   */
  private async findSpentWithdrawCommand(
    userId: string,
    command: QueryFilter<Withdraw>,
  ): Promise<WithdrawDocument | null> {
    const memberId = new Types.ObjectId(userId);
    const own = await this.withdrawModel
      .findOne({ ...command, user_id: memberId })
      .exec();
    if (own) return own;
    const owners = await mergedKeyOwners(this.userModel, memberId);
    if (!owners || owners.length < 2) return null;
    return this.withdrawModel
      .findOne({ ...command, user_id: { $in: owners } })
      .exec();
  }

  /**
   * Runs a withdraw balance-check + insert inside a per-user serialized Mongo
   * transaction (P1-TX). The $inc on the user doc is a pure serialization point:
   * two concurrent withdrawals for the same user contend on it, so the loser
   * hits a WriteConflict, retries the whole callback, and re-evaluates the
   * balance against the now-committed first withdrawal — closing the TOCTOU
   * where both reads see the same balance and both insert. Requires a replica
   * set (confirmed for staging/prod).
   *
   * #4336 (#5199 review M2): a merged (closed) account is not locked, so no
   * withdrawal, reconcile or payout approval runs on it; one that waited out
   * the merge is refused on its retry (`merged-account-lock.ts`).
   */
  private async runSerializedWithdraw<T>(
    userId: string,
    work: (session: ClientSession, lockedUser: User) => Promise<T>,
  ): Promise<T> {
    const session = await this.connection.startSession();
    try {
      let result: T | undefined;
      await session.withTransaction(async () => {
        const userObjectId = new Types.ObjectId(userId);
        const user = await this.userModel.findOneAndUpdate(
          { _id: userObjectId, wallet_frozen: { $ne: true }, ...NOT_MERGED },
          { $inc: { withdraw_lock_seq: 1 } },
          { session },
        );
        if (!user) {
          // The merged check first, through the shared lean read (#5199
          // round 2 F2): a hydrated read drops a pointer that is not an id,
          // which would answer "frozen" instead of the merged 409.
          await refuseIfMerged(this.userModel, userObjectId, session);
          const existing = await this.userModel.findOne(
            { _id: userObjectId },
            { _id: 1, wallet_frozen: 1 },
            { session },
          );
          if (existing) {
            throw new WithdrawBlockedError(
              'wallet_frozen',
              undefined,
              'Your wallet is frozen. Contact support before withdrawing.',
              403,
            );
          }
          throw new UnauthorizedException({ message: 'User not found' });
        }
        result = await work(session, user);
      });
      return result as T;
    } finally {
      await session.endSession();
    }
  }

  /**
   * #5862 R-L6: rejects the member's still-unsent account-closure payout when
   * they cancel their deletion (account-closure-payout-cancel.ts), through the
   * same release the admin reject and the payout-details expiry use. Review
   * round 1, L-6: the daily deletion run calls it too (`daily_sweep`), for a
   * cancel whose own reject failed.
   */
  rejectAccountClosurePayoutOnCancel(
    userId: string,
    source: AccountClosurePayoutCancelSource = 'cancel',
  ): Promise<AccountClosurePayoutCancelOutcome> {
    return rejectPendingAccountClosurePayout(
      {
        store: this.accountClosurePayouts,
        transactions: this.transactions,
        adminActivity: this.adminActivity,
        goGoPassBenefitRedemptionModel: this.gogopassBenefitRedemptionModel,
        withdrawFeeCouponRedemptionModel: this.withdrawFeeCouponRedemptionModel,
        withdrawFeeCouponModel: this.withdrawFeeCouponModel,
      },
      userId,
      source,
    );
  }

  /**
   * #5862 R-L6: whether the member's deletion is still pending, read in the
   * closure write's own transaction after it locked the member row. The lock
   * write and a cancel's write meet on that row, so the cancel either lands
   * first (read here as not pending) or waits for this write to commit and
   * then rejects what it filed.
   */
  private async closureDeletionStillPending(
    userId: string,
    session: ClientSession,
  ): Promise<boolean> {
    // Hydrated, so a stored value that is not a date reads as absent: no
    // deletion pending, and nothing is filed (fails closed).
    const member = (await this.userModel.findOne(
      { _id: new Types.ObjectId(userId) },
      { deletion_requested_at: 1 },
      { session },
    )) as { deletion_requested_at?: unknown } | null;
    return member?.deletion_requested_at instanceof Date;
  }

  async createBankTransfer(
    createWithdrawDto: CreateWithdrawDto,
    id: string,
    idempotencyKeyRaw?: string,
    // #3113 decision 17: set only by AccountClosurePayoutService, never by a
    // route (the controller passes three arguments).
    options: { accountClosure?: boolean } = {},
  ) {
    assertWithdrawalRequestsEnabled();
    // console.log(createWithdrawDto);
    const user = await this.userModel.findOne({
      _id: new Types.ObjectId(id),
    });
    if (!user) {
      throw new UnauthorizedException({ message: 'User not found' });
    }
    // M1 — per-market launch valve, layered under the global switches above.
    assertWithdrawalRequestsEnabledForMarket(
      (user as { market?: string }).market,
      await this.marketAvailability.getAvailability(),
    );
    // #1906 — the market must actually have a fiat rail. Checked here, before
    // the idempotency key is minted and well before runSerializedWithdraw opens
    // its transaction, so a rejected request leaves no reservation or coupon
    // state behind. The client tab gating is presentation only; installed older
    // binaries still reach this endpoint.
    assertPayoutRailAllowedForMarket(
      (user as { market?: string }).market,
      'bank',
      await this.payoutRailCountries(),
    );
    // New clients persist a command key. Older installed clients are reconciled
    // by effect inside the same per-user serialized transaction for a bounded
    // retry window, so a lost response does not create a second payout.
    const suppliedIdempotencyKey = idempotencyKeyRaw?.trim()
      ? requireTrimmedString(idempotencyKeyRaw, 128, 'Idempotency-Key header')
      : null;
    const idempotencyKey = suppliedIdempotencyKey ?? `legacy:${randomUUID()}`;
    if (!/^[A-Za-z0-9._:-]+$/.test(idempotencyKey)) {
      throw new BadRequestException(
        'The Idempotency-Key header you provided is not valid.',
      );
    }
    // #3113 slice 2: the account-closure: key space is the server's. Only the
    // closure payout itself (options.accountClosure, never set by a route)
    // files under it.
    if (!options.accountClosure) {
      assertMemberIdempotencyKeyAllowed(idempotencyKey);
    }
    const currency = requireOneOf(
      String(createWithdrawDto.currency || 'THB')
        .trim()
        .toUpperCase(),
      ['THB', 'USD'] as const,
      'withdraw currency',
    );
    const requestedAmountNet = Number(createWithdrawDto.amount_net ?? 0);
    if (!hasWithdrawCurrencyPrecision(requestedAmountNet, currency)) {
      throw new BadRequestException(
        currency === 'THB'
          ? 'THB withdrawal amounts must use at most 2 decimal places.'
          : 'USD withdrawal amounts must use at most 6 decimal places.',
      );
    }
    const amountNet = normalizeWithdrawAmount(requestedAmountNet, currency);
    const accountName = requireTrimmedString(
      createWithdrawDto.account_name,
      160,
      'account name',
    );
    const accountNumber = requireTrimmedString(
      createWithdrawDto.account_number,
      64,
      'account number',
    );
    const bankName = requireTrimmedString(
      createWithdrawDto.bank_name,
      160,
      'bank name',
    );
    // An account-closure payout carries no coupon: its fee is already waived.
    const couponCodeRaw = options.accountClosure
      ? undefined
      : createWithdrawDto.coupon_code?.trim();
    const couponCode = couponCodeRaw
      ? normalizeWithdrawFeeCouponCode(couponCodeRaw)
      : null;
    const idempotencyEffectHash = createHash('sha256')
      .update(
        JSON.stringify({
          account_name: accountName,
          account_number: accountNumber,
          amount_net: amountNet,
          bank_name: bankName,
          coupon_code: couponCode,
          currency,
          ...(shouldAutoIncludeMyCashback(createWithdrawDto.include_mycashback)
            ? { include_mycashback: true }
            : {}),
        }),
      )
      .digest('hex');
    // The command this request's key names, for the read before the lock and
    // the one inside it (#5440): a supplied key by itself, and a legacy
    // request by its effect, for 24 hours. The `$type` lets the partial unique
    // index on (user_id, idempotency_key) serve the keyed read.
    const keyedCommand = (): QueryFilter<Withdraw> =>
      suppliedIdempotencyKey
        ? {
            idempotency_key: { $eq: suppliedIdempotencyKey, $type: 'string' },
          }
        : {
            idempotency_key: /^legacy:/,
            idempotency_effect_hash: idempotencyEffectHash,
            // A released command (rejected, or returned by the bank #3113)
            // holds no money, so a fresh request is not its retry.
            status: { $nin: [...WITHDRAW_RELEASED_STATUSES] },
            createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
          };
    // #1351. The supplied-key lookup is unbounded by design (the unique index
    // makes a second row with this key un-insertable, so the row must still be
    // found), which means it can surface a command that has ALREADY been paid.
    // Replaying that as a fresh success is what let a customer submit a
    // withdrawal and receive nothing.
    const refuseUnreplayable = (existingCommand: WithdrawDocument) => {
      const decision = decideWithdrawCommandReplay({
        storedEffectHash: existingCommand.idempotency_effect_hash,
        incomingEffectHash: idempotencyEffectHash,
        storedStatus: existingCommand.status,
      });
      if (decision.kind === 'conflict') {
        throw new ConflictException({
          statusCode: 409,
          code: decision.code,
          message: decision.message,
        });
      }
    };
    // #5440: a spent key answers before the reconcile below, and before
    // runSerializedWithdraw refuses a merged account or a frozen wallet.
    const spentCommand = await this.findSpentWithdrawCommand(
      id,
      keyedCommand(),
    );
    if (spentCommand) {
      refuseUnreplayable(spentCommand);
      return {
        message: 'Withdraw request created',
        data: spentCommand,
        status: 'success',
        reused: true,
      };
    }
    await this.reconcileExpiredSignatureReservations(id);
    // #6458 Part 3: the balance below reads only the rates read here.
    const lockedFx = await this.warmWithdrawRates(id);

    // V-2 + P1-TX: balance gate, coupon eligibility, inventory, and writes all
    // run inside the per-user serialized transaction so concurrent redeems cannot
    // bypass usage_per_user / quantity checks with a stale pre-txn count.
    let command: {
      record: WithdrawDocument;
      replayed: boolean;
      companionAmount: number;
    };
    try {
      command = await this.runSerializedWithdraw(id, async (session) => {
        const existingCommand = await this.withdrawModel
          .findOne({
            user_id: new Types.ObjectId(user._id),
            ...keyedCommand(),
          })
          .session(session)
          .exec();
        if (existingCommand) {
          refuseUnreplayable(existingCommand);
          return {
            record: existingCommand,
            replayed: true,
            companionAmount: 0,
          };
        }

        // #5862 R-L6: a closure payout files only while the deletion is still
        // pending on the member row this write locked, so a cancel that lands
        // between the plan and this write files nothing (and one that lands
        // after it is rejected by the cancel). After the replay, so a retried
        // closure command still answers its first row.
        if (
          options.accountClosure &&
          !(await this.closureDeletionStillPending(id, session))
        ) {
          throw new ConflictException({
            statusCode: 409,
            code: ACCOUNT_CLOSURE_NOT_PENDING,
            message:
              'The account deletion was cancelled, so nothing was filed.',
          });
        }

        // #3113: the bank sent a transfer to this account back and the member
        // has not fixed it yet. Refused before anything is reserved, after the
        // replay lookup so a retried earlier command still resolves. Compared
        // by `isSamePayoutAccount` on BOTH sides: the stored snapshot keeps
        // what the member typed, so '123-4-56789-0' and '1234567890' are one
        // account, and so are a PromptPay phone's '812345678', '0812345678'
        // and '+66812345678'. Read inside the serialized transaction, parent
        // rows only.
        const unfixedReturns = (
          await this.withdrawModel
            .find(unfixedReturnedTransferFilter(new Types.ObjectId(user._id)), {
              account_number: 1,
              bank_name: 1,
              parent_withdraw_id: 1,
              return_fixed_at: 1,
              status: 1,
            })
            .session(session)
            .exec()
        ).filter(isUnfixedReturnedParent);
        // Fails closed: the comparison keys on digits only, so a number with
        // any other character ('O012345678' for '0012345678') could name the
        // returned account and still key as another. While a return is
        // outstanding, such a number is refused rather than guessed at.
        const returnedToAccount =
          unfixedReturns.length > 0 &&
          (!isPlainPayoutAccountNumber(accountNumber) ||
            unfixedReturns.some((row) =>
              isSamePayoutAccount(withdrawRowAccount(row), {
                accountNumber,
                bankName,
              }),
            ));
        if (returnedToAccount) {
          throw new ConflictException({
            statusCode: 409,
            code: 'PAYOUT_ACCOUNT_RETURNED',
            message:
              'Your bank returned the last transfer to this account. Update your bank details in the GoGoCash app, or withdraw to a different account.',
          });
        }

        const fee = await this.feeRateModel.findOne().exec();
        if (!fee) {
          this.logger.error(
            'Withdrawal blocked: no FeeRate document configured.',
          );
          throw new HttpException(
            {
              message:
                'Withdrawals are temporarily unavailable. Please try again later or contact support.',
            },
            400,
          );
        }

        await this.assertWithinBalance(id, amountNet, currency, lockedFx);

        const balance = await this.checkWithdraw(id, HQ_ACCESS, lockedFx);
        const availableBalance =
          currency === 'THB'
            ? Number(balance.netAmountTHB || 0)
            : Number(balance.netAmount || 0);

        let couponDoc: WithdrawFeeCouponDocument | null = null;
        let userRedemptionCount = 0;
        if (couponCodeRaw) {
          couponDoc = await this.withdrawFeeCouponModel
            .findOne({ code: couponCode })
            .session(session)
            .exec();
          if (!couponDoc) {
            throw new HttpException({ message: 'Coupon code not found.' }, 400);
          }
          userRedemptionCount = await this.withdrawFeeCouponRedemptionModel
            .countDocuments({
              coupon_id: couponDoc._id,
              user_id: new Types.ObjectId(id),
            })
            .session(session)
            .exec();
        }

        let preview = resolveWithdrawFeePreview({
          feeRate: fee,
          amount: amountNet,
          availableBalance,
          currency,
          method: 'bank_transfer',
          market: await this.resolveUserMarket(id),
          countries: await this.payoutRailCountries(),
          coupon: couponDoc ? this.toCouponLike(couponDoc) : null,
          userRedemptionCount,
        });
        if (preview.ok === false) {
          if (
            preview.reason === 'below_minimum' ||
            preview.reason === 'insufficient_balance' ||
            preview.reason === 'negative_receive'
          ) {
            throw new WithdrawBlockedError(
              preview.reason,
              amountNet,
              this.previewFailureMessage(preview.reason),
            );
          }
          throw new HttpException(
            { message: this.previewFailureMessage(preview.reason) },
            400,
          );
        }

        // A closure payout never spends one of the member's GoGoPass waivers.
        const gogopassBenefit =
          couponDoc || options.accountClosure
            ? null
            : await this.resolveGoGoPassWithdrawalBenefit({
                userId: new Types.ObjectId(user._id),
                baseFee: preview.base_fee,
                currency,
                now: new Date(),
                session,
              });
        if (gogopassBenefit) {
          preview = {
            ...preview,
            discount: gogopassBenefit.discount,
            final_fee: gogopassBenefit.finalFee,
            you_will_receive: normalizeWithdrawAmount(
              amountNet - gogopassBenefit.finalFee,
              currency,
            ),
          };
        }

        // #3113 decision 17 (founder, 30 Oct 2026): no fee on an
        // account-closure payout. The base fee is kept and fully discounted,
        // so the row still says what the fee would have been, and
        // `account_closure_payout` says why it was not charged.
        if (options.accountClosure) {
          preview = {
            ...preview,
            discount: preview.base_fee,
            final_fee: 0,
            you_will_receive: amountNet,
          };
        }

        if (couponDoc && !couponDoc.unlimited_quantity) {
          const fresh = await this.withdrawFeeCouponModel
            .findOneAndUpdate(
              {
                _id: couponDoc._id,
                disabled: { $ne: true },
                $expr: {
                  $lt: ['$quantity_used', { $ifNull: ['$quantity', 0] }],
                },
              },
              { $inc: { quantity_used: 1 } },
              { returnDocument: 'after', session },
            )
            .exec();
          if (!fresh) {
            throw new HttpException(
              { message: 'This coupon has no remaining uses.' },
              400,
            );
          }
        } else if (couponDoc) {
          const freshUnlimited = await this.withdrawFeeCouponModel
            .findOneAndUpdate(
              { _id: couponDoc._id, disabled: { $ne: true } },
              { $inc: { quantity_used: 1 } },
              { returnDocument: 'after', session },
            )
            .exec();
          if (!freshUnlimited) {
            throw new HttpException(
              { message: 'This coupon is disabled.' },
              400,
            );
          }
        }

        const [record] = await this.withdrawModel.create(
          [
            {
              user_id: new Types.ObjectId(user._id),
              // #1890 — bank-transfer lane.
              market: this.denormalisedRowMarket(user),
              status: 'pending',
              address: '',
              account_name: accountName,
              bank_name: bankName,
              account_number: accountNumber,
              tx_hash: '',
              tx_hash_record: '',
              percent_fee: 0,
              // amount_total reserves balance in checkWithdraw(), so it must be
              // derived from the amount the server just validated. Trusting the
              // body here lets amount_net=500 + amount_total=0 reserve nothing.
              amount_total: amountNet,
              amount_net: amountNet,
              method: 'bank_transfer',
              currency,
              conversion_id: createWithdrawDto.conversion_ids || [],
              mycashback_id: [],
              mycashback_companion_amount: 0,
              idempotency_key: idempotencyKey,
              idempotency_effect_hash: idempotencyEffectHash,
              withdraw_fee_base: preview.base_fee,
              withdraw_fee_discount: preview.discount,
              withdraw_fee_final: preview.final_fee,
              ...(options.accountClosure
                ? { account_closure_payout: true }
                : {}),
              ...(gogopassBenefit
                ? {
                    gogopass_fee_waiver: gogopassBenefit.discount,
                    gogopass_benefit_period_start: gogopassBenefit.periodStart,
                    gogopass_benefit_period_end: gogopassBenefit.periodEnd,
                    gogopass_benefit_slot: gogopassBenefit.slot,
                  }
                : {}),
              ...(couponDoc
                ? {
                    coupon_id: couponDoc._id,
                    coupon_code: normalizeWithdrawFeeCouponCode(couponDoc.code),
                  }
                : {}),
            },
          ],
          { session },
        );

        if (couponDoc) {
          await this.withdrawFeeCouponRedemptionModel.create(
            [
              {
                coupon_id: couponDoc._id,
                user_id: new Types.ObjectId(user._id),
                withdraw_id: record._id,
                code_snapshot: normalizeWithdrawFeeCouponCode(couponDoc.code),
                base_fee: preview.base_fee,
                discount_amount: preview.discount,
                final_fee: preview.final_fee,
              },
            ],
            { session },
          );
        }
        if (gogopassBenefit) {
          await this.gogopassBenefitRedemptionModel.create(
            [
              {
                user_id: new Types.ObjectId(user._id),
                membership_id: gogopassBenefit.membershipId,
                withdraw_id: record._id,
                benefit_key: GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY,
                period_start: gogopassBenefit.periodStart,
                period_end: gogopassBenefit.periodEnd,
                slot: gogopassBenefit.slot,
                base_fee: preview.base_fee,
                discount_amount: gogopassBenefit.discount,
                final_fee: gogopassBenefit.finalFee,
                policy_version: 'gogopass-v1',
              },
            ],
            { session },
          );
        }
        let companionAmount = 0;
        if (shouldAutoIncludeMyCashback(createWithdrawDto.include_mycashback)) {
          const companion = await this.createGatedMyCashbackCompanion(
            id,
            new Types.ObjectId(user._id),
            {
              ...createWithdrawDto,
              amount_total: amountNet,
              method: 'bank_transfer',
            },
            record._id,
            session,
            {
              ggcWithdrawFeeThb: Number(preview.final_fee ?? 0),
              availableGgcThb: availableBalance,
              market: this.denormalisedRowMarket(user),
              fx: lockedFx,
            },
          );
          companionAmount = companion.amount;
        }

        // The closure payout's audit row names the member by id only: the
        // account is about to be erased, and paying does not need the label.
        const actorLabel = options.accountClosure
          ? String(user._id)
          : user.username || user.email || String(user._id);
        await this.adminActivity.appendRequired(
          {
            actor_type: 'customer',
            actor_id: String(user._id),
            actor_label: actorLabel,
            action: 'withdraw.created',
            entity_type: 'withdraw',
            entity_id: String(record._id),
            summary: options.accountClosure
              ? `Account closure payout ${amountNet} ${currency}, no fee`
              : `Bank transfer withdraw ${amountNet} ${currency}`,
            metadata: {
              amount_net: amountNet,
              currency,
              method: 'bank_transfer',
              coupon_code: couponCodeRaw
                ? normalizeWithdrawFeeCouponCode(couponCodeRaw)
                : undefined,
              withdraw_fee_final: record.withdraw_fee_final,
              ...(options.accountClosure
                ? { account_closure_payout: true }
                : {}),
            },
          },
          session,
        );
        if (couponDoc) {
          await this.adminActivity.appendRequired(
            {
              actor_type: 'customer',
              actor_id: String(user._id),
              actor_label: actorLabel,
              action: 'withdraw.fee_coupon.redeemed',
              entity_type: 'withdraw_fee_coupon',
              entity_id: String(couponDoc._id),
              summary: `Redeemed fee coupon ${normalizeWithdrawFeeCouponCode(couponDoc.code)}`,
              metadata: {
                withdraw_id: String(record._id),
                discount: record.withdraw_fee_discount,
                final_fee: record.withdraw_fee_final,
              },
            },
            session,
          );
        }
        if (gogopassBenefit) {
          await this.adminActivity.appendRequired(
            {
              actor_type: 'customer',
              actor_id: String(user._id),
              actor_label: actorLabel,
              action: 'withdraw.gogopass_fee_waiver.redeemed',
              entity_type: 'gogopass_benefit_redemption',
              entity_id: String(record._id),
              summary: `Redeemed GoGoPass withdrawal fee waiver slot ${gogopassBenefit.slot}`,
              metadata: {
                withdraw_id: String(record._id),
                benefit_key: GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY,
                slot: gogopassBenefit.slot,
                period_start: gogopassBenefit.periodStart.toISOString(),
                period_end: gogopassBenefit.periodEnd.toISOString(),
                discount: gogopassBenefit.discount,
                final_fee: gogopassBenefit.finalFee,
              },
            },
            session,
          );
        }

        return { record, replayed: false, companionAmount };
      });
    } catch (err: unknown) {
      this.rethrowAfterWithdrawBlock(id, err);
    }
    if (!command.replayed) {
      const transferAmount = bankTransferPayoutAmount(
        amountNet,
        command.companionAmount,
        command.record.withdraw_fee_final,
      );
      this.captureWithdrawRequested({
        userId: id,
        withdrawMethod: 'bank_transfer',
        amount: amountNet,
        currency,
        withdrawalId: String(command.record._id),
      });
      this.alertOpsWithdrawRequested({
        userId: id,
        withdrawMethod: 'bank_transfer',
        amount: transferAmount,
        currency,
        withdrawalId: String(command.record._id),
      });
    }
    const dt = command.record;

    return {
      message: 'Withdraw request created',
      data: dt,
      status: 'success',
      reused: command.replayed,
    };
  }

  async findAll(params: GetWithdrawTransactionsDTO, id: string) {
    const user = await this.userModel.findOne({ _id: new Types.ObjectId(id) });
    if (!user) {
      throw new UnauthorizedException({ message: 'User not found' });
    }
    const page = Math.max(1, Math.trunc(Number(params.page)) || 1);
    // Capped here as well as in the DTO.
    const limit = Math.min(
      50,
      Math.max(1, Math.trunc(Number(params.limit)) || 10),
    );
    const skip = (page - 1) * limit;

    const query: any = { user_id: new Types.ObjectId(user._id) };

    if (params.search) {
      // Matched literally: the search box is text, not a regular expression.
      const search = escapeRegexLiteral(params.search);
      query.$or = [
        { address: { $regex: search, $options: 'i' } },
        { account_name: { $regex: search, $options: 'i' } },
        { bank_name: { $regex: search, $options: 'i' } },
        { account_number: { $regex: search, $options: 'i' } },
      ];
    }

    const [data, total] = await Promise.all([
      this.withdrawModel
        .find(query)
        .skip(skip)
        .limit(limit)
        .sort({ createdAt: -1 })
        .lean(),
      this.withdrawModel.countDocuments(query),
    ]);
    const totalAmount = data.reduce((acc, item) => acc + item.amount_net, 0);
    // #1351: `approved` counted only the literal 'approved', so a member whose
    // withdrawal was settled through mark-paid ('paid') — or a legacy
    // 'completed' row — saw every counter read 0 while the row itself was
    // listed. Counting the whole settled set keeps the summary and the list
    // describing the same withdrawals.
    const dataall = {
      pending: await this.withdrawModel.countDocuments({
        user_id: new Types.ObjectId(user._id),
        status: 'pending',
      }),
      approved: await this.withdrawModel.countDocuments({
        user_id: new Types.ObjectId(user._id),
        status: settledWithdrawStatusMongoMatch(),
      }),
      // Ended without the money arriving: rejected, or returned by the bank
      // (#3113, refunded in full like a rejection).
      rejected: await this.withdrawModel.countDocuments({
        user_id: new Types.ObjectId(user._id),
        status: { $in: [...WITHDRAW_RELEASED_STATUSES] },
      }),
    };

    return {
      data: data.sort(
        (a, b) =>
          new Date((b as any).createdAt).getTime() -
          new Date((a as any).createdAt).getTime(),
      ),
      pagination: { total, page, limit, totalPages: Math.ceil(total / limit) },
      totalAmount,
      ...dataall,
    };
  }

  async createWithdrawMethod(
    createWithdrawMethod: CreateWithdrawMethod,
    id: string,
  ) {
    if (typeof id !== 'string') {
      throw new BadRequestException('The user id you provided is not valid.');
    }
    const authenticatedUserId = requireObjectId(id, 'user id');

    const rawAccountNo: unknown = createWithdrawMethod?.account_no;
    if (typeof rawAccountNo !== 'string') {
      throw new BadRequestException(
        'The account number you provided is not valid.',
      );
    }
    const accountNo = requireTrimmedString(
      rawAccountNo,
      rawAccountNo.length,
      'account number',
    );
    if (accountNo !== rawAccountNo || !/^[0-9]+$/.test(accountNo)) {
      throw new BadRequestException(
        'The account number you provided is not valid.',
      );
    }

    const user = await this.userModel.findOne({
      _id: authenticatedUserId,
    });
    if (!user) {
      throw new UnauthorizedException({ message: 'User not found' });
    }
    // #4336 slice B2, privacy review L-P2: a closed (merged) account's token
    // can still pass the guard for up to 60 s after the merge (its session
    // cache). A bank account saved then would sit on an account nobody can
    // open, and no mover or sweep moves it. Refused as a money write to a
    // merged account is (409 MEMBER_ACCOUNT_MERGED), from a raw read of the
    // pointer (a hydrated row drops a malformed one).
    await refuseIfMerged(this.userModel, new Types.ObjectId(user._id));
    // #1906 — refuse to persist a Thai fiat payout method for a market with no
    // fiat rail. Blocking only the withdrawal would still let a VN member save
    // a Thai bank account and believe it is a usable payout destination.
    assertPayoutRailAllowedForMarket(
      (user as { market?: string }).market,
      'bank',
      await this.payoutRailCountries(),
    );
    const ownerId = new Types.ObjectId(user._id);
    const checkDup = await this.withdrawMethodModel.findOne({
      account_no: mongoEq(accountNo),
      user_id: ownerId,
    });
    if (checkDup) {
      throw withdrawMethodDuplicateConflict();
    }
    let dt: unknown;
    try {
      dt = await this.withdrawMethodModel.create({
        account_no: accountNo,
        account_name: createWithdrawMethod.account_name,
        bank_name: createWithdrawMethod.bank_name,
        bank_code: createWithdrawMethod.bank_code,
        is_default: createWithdrawMethod.is_default,
        user_id: ownerId,
      });
    } catch (error) {
      // The pre-check keeps the common response cheap, while the compound
      // unique index is the authority for concurrent writers.
      if (isMongoDuplicateKeyError(error)) {
        throw withdrawMethodDuplicateConflict();
      }
      throw error;
    }
    return {
      message: 'Withdraw method created',
      data: dt,
      status: 'success',
    };
  }

  /**
   * Returned bank transfers (#3113) to the account this saved method held
   * before the edit, split into those the edit fixes (every flagged field
   * changes) and those it does not. Only a method the admin flagged is
   * looked at; an ordinary edit reads no withdrawal. Parent rows only, matched
   * as one account by `isSamePayoutAccount` (the digits; a PromptPay phone with
   * or without its leading 0): a MyCashback half is fixed with its parent, and
   * a return to another account is not this method's.
   */
  private async returnedTransfersFixedBy(
    ownerFilter: Record<string, unknown>,
    userId: string,
    patch: Partial<CreateWithdrawMethod>,
  ): Promise<{ fixedIds: Types.ObjectId[]; unfixed: number }> {
    const none = { fixedIds: [] as Types.ObjectId[], unfixed: 0 };
    const previous = (await this.withdrawMethodModel.findOne(ownerFilter)) as
      (Partial<WithdrawMethod> & { needs_update_at?: Date | null }) | null;
    if (!previous?.needs_update_at || !payoutAccountKey(previous.account_no)) {
      return none;
    }
    const rows = (
      await this.withdrawModel
        .find(
          mongoFilter(
            unfixedReturnedTransferFilter(requireObjectId(userId, 'user id')),
          ),
        )
        .exec()
    ).filter(
      (row) =>
        isUnfixedReturnedParent(row) &&
        isSamePayoutAccount(withdrawRowAccount(row), {
          accountNumber: previous.account_no,
          bankName: previous.bank_name,
        }),
    );
    const next = {
      account_number: String(patch.account_no ?? previous.account_no ?? ''),
      account_name: String(patch.account_name ?? previous.account_name ?? ''),
      bank_name: String(patch.bank_name ?? previous.bank_name ?? ''),
    };
    const fixedIds: Types.ObjectId[] = [];
    let unfixed = 0;
    for (const row of rows) {
      if (payoutCorrectionSatisfiedBy(row, next)) {
        fixedIds.push(row._id as Types.ObjectId);
      } else {
        unfixed += 1;
      }
    }
    return { fixedIds, unfixed };
  }

  getBankList() {
    return thaiBanks;
  }

  // V-3: scope by owner so a member can only read their OWN saved payout method
  // (was findById on a raw id — any user could read another's bank details).
  getMethodId(id: string, userId: string) {
    if (!isValidObjectId(id)) return null;
    return this.withdrawMethodModel.findOne({
      _id: new Types.ObjectId(id),
      user_id: new Types.ObjectId(userId),
    });
  }

  async getMethodList(id: string) {
    const user = await this.userModel.findOne({
      _id: new Types.ObjectId(id),
    });
    if (!user) {
      throw new UnauthorizedException({ message: 'User not found' });
    }
    return this.withdrawMethodModel.find({
      user_id: new Types.ObjectId(user._id),
    });
  }

  // V-3: scope the delete to the owner so a member cannot delete another user's
  // saved payout method by guessing its _id (atomic findOneAndDelete).
  deleteMethodData(id: string, userId: string) {
    if (!isValidObjectId(id)) return null;
    return this.withdrawMethodModel.findOneAndDelete({
      _id: new Types.ObjectId(id),
      user_id: new Types.ObjectId(userId),
    });
  }

  // V-3: scope the update to the owner so a member cannot overwrite another
  // user's bank details (payout-redirect) by guessing its _id.
  async updateMethodData(
    id: string,
    userId: string,
    updateData: Partial<CreateWithdrawMethod>,
  ) {
    // A bad/non-owned id must fail loudly, not resolve to `null` — the client
    // reads the returned record, so a silent null looks like a lost save.
    if (!isValidObjectId(id)) {
      throw new NotFoundException('Withdraw method not found');
    }
    const patch: Partial<CreateWithdrawMethod> = {};
    if (updateData.account_no !== undefined) {
      patch.account_no = updateData.account_no;
    }
    if (updateData.account_name !== undefined) {
      patch.account_name = updateData.account_name;
    }
    if (updateData.bank_name !== undefined) {
      patch.bank_name = updateData.bank_name;
    }
    if (updateData.bank_code !== undefined) {
      patch.bank_code = updateData.bank_code;
    }
    if (updateData.is_default !== undefined) {
      patch.is_default = updateData.is_default;
    }
    // #3113: editing the account itself is the member fixing a method a
    // returned transfer flagged. The default toggle alone fixes nothing.
    const identifiersChanged =
      patch.account_no !== undefined ||
      patch.account_name !== undefined ||
      patch.bank_name !== undefined ||
      patch.bank_code !== undefined;
    const ownerFilter = mongoFilter({
      _id: requireObjectId(id),
      user_id: requireObjectId(userId, 'user id'),
    });
    const returnFix = identifiersChanged
      ? await this.returnedTransfersFixedBy(ownerFilter, userId, patch)
      : { fixedIds: [] as Types.ObjectId[], unfixed: 0 };
    let updated: unknown;
    try {
      updated = await this.withdrawMethodModel.findOneAndUpdate(
        ownerFilter,
        mongoSetUpdate({
          ...patch,
          // The flag clears only when every return it stands for is fixed by
          // this edit, so the flag and the withdraw block never disagree.
          ...(identifiersChanged && returnFix.unfixed === 0
            ? { needs_update_at: null, needs_update_reason: null }
            : {}),
        }),
        { returnDocument: 'after' },
      );
    } catch (error) {
      if (isMongoDuplicateKeyError(error)) {
        throw withdrawMethodDuplicateConflict();
      }
      throw error;
    }
    // No match means the method does not exist or is not owned by this caller.
    if (!updated) {
      throw new NotFoundException('Withdraw method not found');
    }
    if (returnFix.fixedIds.length > 0) {
      // After the method write on purpose: if this write fails, the block on
      // the old account stays (fail closed) and the correction panel still
      // offers the fix. Conditional on the row still being an unfixed return.
      // The MyCashback halves that came back with these parents are fixed in
      // the same write.
      await this.withdrawModel.updateMany(
        mongoFilter({
          user_id: requireObjectId(userId, 'user id'),
          status: WITHDRAW_RETURNED,
          return_fixed_at: null,
          $or: [
            { _id: { $in: returnFix.fixedIds } },
            { parent_withdraw_id: { $in: returnFix.fixedIds } },
          ],
        }),
        mongoSetUpdate({ return_fixed_at: new Date() }),
      );
    }
    // Match createWithdrawMethod's envelope so the client reads the same
    // `{ message, data, status }` shape on both create and edit (issue: edit
    // save returned the bare document, so `response.data` was undefined).
    return {
      message: 'Withdraw method updated',
      data: updated,
      status: 'success',
    };
  }

  /**
   * Member correction of reserved bank-transfer snapshots that are waiting
   * on updated payout identifiers. Amounts are CAS-matched and never written.
   * Staff cannot type the replacement number; only the signed-in owner can.
   *
   * #3113: also the fix for a returned transfer. Its money is already back in
   * Available, so the returned row keeps its status, amounts and the snapshot
   * of where the money went; the correction only marks the return fixed
   * (which lifts the createBankTransfer block on that account) and updates and
   * unflags the saved payout method. Only returns to the account being
   * corrected are fixed: the held rows' account, the named method's account,
   * or, with neither, the single account the bank refused.
   */
  async correctPayoutDetails(
    userId: string | undefined,
    body: CorrectWithdrawPayoutDetailsDto,
  ) {
    if (!userId) {
      throw new UnauthorizedException({ message: 'User not found' });
    }
    const ownerId = requireObjectId(userId, 'user id');
    const accountNumber = normalizePayoutDigits(
      requireTrimmedString(body.account_number, 20, 'account number'),
    );
    const accountName = requireTrimmedString(
      body.account_name,
      160,
      'account name',
    );
    const bankName = requireTrimmedString(body.bank_name, 160, 'bank name');
    const bankCodeRaw = body.bank_code;
    const bankCode =
      typeof bankCodeRaw === 'string' && bankCodeRaw.trim()
        ? requireTrimmedString(bankCodeRaw, 8, 'bank code')
        : undefined;
    const identifier = evaluatePayoutIdentifier({
      accountName,
      bankName,
      accountNumber,
      bankCode,
    });
    if (identifier.ok !== true) {
      throw new BadRequestException(identifier.message);
    }
    const methodIdRaw = body.method_id;
    const methodId =
      typeof methodIdRaw === 'string' && methodIdRaw.trim()
        ? requireObjectId(methodIdRaw, 'method id')
        : undefined;

    let session: ClientSession | undefined;
    try {
      session = await this.connection.startSession();
      let outcome = {
        updatedIds: [] as string[],
        returnedFixedIds: [] as string[],
        methodUpdated: false,
      };
      await session.withTransaction(async () => {
        const held = await this.withdrawModel
          .find({
            user_id: ownerId,
            method: 'bank_transfer',
            status: AWAITING_PAYOUT_DETAILS,
          })
          .session(session)
          .exec();
        // #4809: a row whose own MyCashback void stamp is set (#810) never
        // goes back to pending here, and it names no account for the rest of
        // this correction. Its amount no longer settles against a MyCashback
        // balance, so paying it could pay the same money twice.
        const rows = held.filter((row) => !isSelfVoidedWithdraw(row));
        const voidedHeld = held.length - rows.length;
        // #3113: the account this correction is for. A returned transfer is
        // fixed only when it went to that account (`isSamePayoutAccount`);
        // a return to any other account keeps its block, and its saved method
        // keeps its number. The held rows name their account, and so does a
        // saved method the member picked.
        const targetAccounts: PayoutAccountRef[] = rows.map((row) =>
          withdrawRowAccount(row),
        );
        if (methodId) {
          const namedMethod = await this.withdrawMethodModel
            .findOne(mongoFilter({ _id: methodId, user_id: ownerId }))
            .session(session)
            .exec();
          if (!namedMethod) {
            throw new NotFoundException('Withdraw method not found');
          }
          targetAccounts.push({
            accountNumber: namedMethod.account_no,
            bankName: namedMethod.bank_name,
          });
        }
        // Parent rows only: a MyCashback half carries no ask of its own and
        // is fixed with its parent below.
        const unfixedReturns = (
          await this.withdrawModel
            .find(unfixedReturnedTransferFilter(ownerId))
            .session(session)
            .exec()
        ).filter(isUnfixedReturnedParent);
        if (rows.length === 0 && !methodId) {
          // Only returned transfers and no method named: the account is the
          // one the bank refused, when there is exactly one. With several,
          // fixing them all would rewrite unrelated accounts to this number.
          // A held row or a named method always names the account, even when
          // its stored number has no digit, so it never falls back here.
          const returnedAccounts: PayoutAccountRef[] = [];
          for (const row of unfixedReturns) {
            const account = withdrawRowAccount(row);
            if (!payoutAccountKey(account.accountNumber)) continue;
            if (
              !returnedAccounts.some((known) =>
                isSamePayoutAccount(known, account),
              )
            ) {
              returnedAccounts.push(account);
            }
          }
          if (returnedAccounts.length > 1) {
            throw new ConflictException({
              statusCode: 409,
              code: 'PAYOUT_CORRECTION_ACCOUNT_AMBIGUOUS',
              message:
                'Transfers to more than one of your bank accounts came back. Update each account from your saved payout methods.',
            });
          }
          targetAccounts.push(...returnedAccounts);
        }
        const returnedRows = unfixedReturns.filter((row) =>
          targetAccounts.some((account) =>
            isSamePayoutAccount(account, withdrawRowAccount(row)),
          ),
        );
        // The createBankTransfer block by another door: a held withdrawal
        // moved onto an account whose returned transfer is still unfixed
        // would be paid to the account the bank refused. A return this call
        // fixes is not counted: it is fixed by changing what it flagged
        // (assertFlaggedFieldsChanged below), so a flagged number already
        // has to change, and a name-only fix may keep it.
        const submittedAccount = { accountNumber, bankName };
        const returnedElsewhere = unfixedReturns.some(
          (row) =>
            !returnedRows.includes(row) &&
            isSamePayoutAccount(withdrawRowAccount(row), submittedAccount),
        );
        if (returnedElsewhere) {
          throw new ConflictException({
            statusCode: 409,
            code: 'PAYOUT_ACCOUNT_RETURNED',
            message:
              'Your bank returned the last transfer to this account. Update that account first, or use a different account.',
          });
        }
        if (!rows.length && !returnedRows.length) {
          // #4809: the only requests waiting were voided by an operator.
          if (voidedHeld > 0) {
            throw selfVoidedWithdrawConflict('member');
          }
          throw new NotFoundException(
            'No withdrawal is waiting for updated bank details.',
          );
        }

        // The member must change what was flagged; resubmitting the same
        // identifiers is not a fix, for a hold or a returned transfer.
        // Same rule as the payout-method editor (payoutCorrectionSatisfiedBy).
        const corrected = {
          account_number: accountNumber,
          account_name: accountName,
          bank_name: bankName,
        };
        const assertFlaggedFieldsChanged = (row: {
          payout_correction_fields?: unknown;
          account_number?: unknown;
          account_name?: unknown;
          bank_name?: unknown;
        }) => {
          if (!payoutCorrectionSatisfiedBy(row, corrected)) {
            throw new BadRequestException(
              'Correct the flagged payout details. The new value must be different.',
            );
          }
        };

        // Accounts whose saved methods take the corrected identifiers, in row
        // order (held rows, then returns), each with the account numbers its
        // rows stored, as stored, so the copy written like the snapshot is
        // the one rewritten.
        const correctedAccounts: Array<{
          account: PayoutAccountRef;
          snapshots: Set<string>;
        }> = [];
        const addCorrectedAccount = (account: PayoutAccountRef) => {
          if (!payoutAccountKey(account.accountNumber)) return;
          const known = correctedAccounts.find((entry) =>
            isSamePayoutAccount(entry.account, account),
          );
          const snapshot = writtenAccountNumber(account.accountNumber);
          if (known) known.snapshots.add(snapshot);
          else
            correctedAccounts.push({ account, snapshots: new Set([snapshot]) });
        };
        const updatedIds: string[] = [];
        for (const row of rows) {
          const previousNumber = String(row.account_number ?? '');
          const previousName = String(row.account_name ?? '');
          const previousBank = String(row.bank_name ?? '');
          assertFlaggedFieldsChanged(row);

          const nextRow = await this.withdrawModel
            .findOneAndUpdate(
              mongoFilter({
                _id: row._id,
                user_id: ownerId,
                method: 'bank_transfer',
                status: AWAITING_PAYOUT_DETAILS,
                amount_net: row.amount_net,
                amount_total: row.amount_total,
              }),
              mongoSetUpdate({
                account_number: accountNumber,
                account_name: accountName,
                bank_name: bankName,
                status: 'pending',
                payout_correction_corrected_at: new Date(),
                payout_correction_previous_account_number: previousNumber,
                payout_correction_previous_account_name: previousName,
                payout_correction_previous_bank_name: previousBank,
                // #3113: the member's fix ends the pause on the 3-day payout
                // clock. Main rows only: a MyCashback half has no clock.
                ...(row.parent_withdraw_id
                  ? {}
                  : withdrawSlaPauseFields({
                      previousStatus: row.status,
                      nextStatus: 'pending',
                      row,
                      now: new Date(),
                    })),
              }),
              { returnDocument: 'after', session },
            )
            .exec();
          if (!nextRow) {
            throw new ConflictException(
              'The withdrawal changed while you were editing. Refresh and try again.',
            );
          }
          updatedIds.push(String(nextRow._id));
          addCorrectedAccount({
            accountNumber: previousNumber,
            bankName: previousBank,
          });
        }

        const returnedFixedIds: string[] = [];
        for (const row of returnedRows) {
          assertFlaggedFieldsChanged(row);
          const fixed = await this.withdrawModel
            .findOneAndUpdate(
              mongoFilter({
                _id: row._id,
                user_id: ownerId,
                method: 'bank_transfer',
                status: WITHDRAW_RETURNED,
                return_fixed_at: null,
              }),
              mongoSetUpdate({ return_fixed_at: new Date() }),
              { returnDocument: 'after', session },
            )
            .exec();
          if (!fixed) {
            throw new ConflictException(
              'The withdrawal changed while you were editing. Refresh and try again.',
            );
          }
          returnedFixedIds.push(String(fixed._id));
          addCorrectedAccount(withdrawRowAccount(row));
        }
        if (returnedRows.length > 0) {
          // The MyCashback halves came back with these parents and carry no
          // ask of their own, so they are fixed with them.
          await this.withdrawModel.updateMany(
            mongoFilter(
              unfixedReturnedCompanionsFilter(
                ownerId,
                returnedRows.map((row) => row._id),
              ),
            ),
            mongoSetUpdate({ return_fixed_at: new Date() }),
            { session },
          );
        }

        // Clears the returned-transfer flag (#3113) with the correction.
        const methodPatch: Record<string, string | null> = {
          account_no: accountNumber,
          account_name: accountName,
          bank_name: bankName,
          needs_update_at: null,
          needs_update_reason: null,
        };
        if (bankCode) methodPatch.bank_code = bankCode;

        let methodUpdated = false;
        if (methodId) {
          let updatedMethod: unknown;
          try {
            updatedMethod = await this.withdrawMethodModel.findOneAndUpdate(
              mongoFilter({
                _id: methodId,
                user_id: ownerId,
              }),
              mongoSetUpdate(methodPatch),
              { returnDocument: 'after', session },
            );
          } catch (error) {
            if (isMongoDuplicateKeyError(error)) {
              throw withdrawMethodDuplicateConflict();
            }
            throw error;
          }
          if (!updatedMethod) {
            throw new NotFoundException('Withdraw method not found');
          }
          methodUpdated = true;
        } else if (correctedAccounts.length > 0) {
          // Saved methods are matched the way the admin flagged them when the
          // transfer came back (`isSamePayoutAccount`). At most ONE method
          // takes the new number, and none when another method already holds
          // it, or the unique {user_id, account_no} index refuses the fix
          // (E11000). A copy whose number already is the corrected account
          // takes the corrected name, bank and bank code and loses its flag;
          // a copy still holding a replaced number is left as it is, flag
          // included.
          const savedMethods = (await this.withdrawMethodModel
            .find(mongoFilter({ user_id: ownerId }), {
              account_no: 1,
              bank_name: 1,
            })
            .session(session)
            .exec()) as Array<{
            _id: Types.ObjectId;
            account_no?: unknown;
            bank_name?: unknown;
          }>;
          const plan = planSavedMethodCorrection(
            savedMethods,
            correctedAccounts,
            { accountNumber, bankName },
          );
          const copyPatch: Record<string, string> = {
            account_name: accountName,
            bank_name: bankName,
          };
          if (bankCode) copyPatch.bank_code = bankCode;
          const writes: Array<[Types.ObjectId[], Record<string, unknown>]> = [
            [plan.rewrite, methodPatch],
            [
              plan.unflagOnly,
              {
                ...copyPatch,
                needs_update_at: null,
                needs_update_reason: null,
              },
            ],
          ];
          let modified = 0;
          try {
            for (const [ids, patch] of writes) {
              if (ids.length === 0) continue;
              const result = await this.withdrawMethodModel.updateMany(
                mongoFilter({ _id: { $in: ids }, user_id: ownerId }),
                mongoSetUpdate(patch),
                { session },
              );
              modified += result.modifiedCount ?? 0;
            }
          } catch (error) {
            if (isMongoDuplicateKeyError(error)) {
              throw withdrawMethodDuplicateConflict();
            }
            throw error;
          }
          methodUpdated = modified > 0;
        }

        outcome = { updatedIds, returnedFixedIds, methodUpdated };
      });

      return {
        message: 'Payout details updated',
        data: {
          updated: outcome.updatedIds.length,
          returned_fixed: outcome.returnedFixedIds.length,
          withdraw_ids: [...outcome.updatedIds, ...outcome.returnedFixedIds],
          method_updated: outcome.methodUpdated,
        },
        status: 'success',
      };
    } finally {
      await session?.endSession();
    }
  }

  private async assertLegacyRankPayoutWinner(
    payoutKey: string,
    expected: {
      questId: string;
      userId: string;
      rank: number;
      amount: number;
      currency: string;
    },
  ) {
    const winner = await this.conversionModel
      .findOne({ quest_payout_key: payoutKey })
      .lean();
    const matches =
      winner &&
      String(winner.user_id ?? '') === expected.userId &&
      winner.aff_sub1 === affSub1ForUserId(expected.userId) &&
      winner.offer_name === 'reward_conversion_quest' &&
      String(winner.adv_sub3 ?? '') === expected.questId &&
      String(winner.adv_sub5 ?? '') === String(expected.rank) &&
      Number(winner.payout) === expected.amount &&
      String(winner.currency || 'THB') === expected.currency &&
      String(winner.source || 'involve') === 'involve' &&
      String(winner.provider_account || '') === 'legacy-quest' &&
      String(winner.provider_conversion_id || '') === payoutKey &&
      winner.quest_synthetic_reward === true;
    if (!matches) {
      throw new HttpException(
        {
          message: 'Legacy rank payout identity conflicts with existing effect',
        },
        409,
      );
    }
    return winner;
  }

  async adminAddRewardConversionForQuest(access: AdminGeoAccess = HQ_ACCESS) {
    assertMintingIsHq(access);
    const now = new Date();
    /*
      Due is computed from the quest's OWN end date, not matched in the query.

      `questPayoutDueAt` is end + delay, and `reward_distribution_scheduled_at`
      is not a reliable stand-in for it: it is null on every quest saved before
      the field existed, so matching on it in Mongo would silently skip the
      whole existing catalogue. Reading the candidates and deciding in code is
      exact and needs no backfill; the candidate set is small by construction
      (closed, reconciled, unpaid).
    */
    const candidates = await this.questModel.find({
      status: 'close',
      legacy_payout_reconciliation_status: 'ready',
      legacy_payout_reconciliation_version: 1,
      legacy_rank_payout_completed_at: { $exists: false },
      // Any quest, on its own numbers. Everything that makes this safe is
      // already per quest: the closed status above, the reconciliation
      // version, the config checksum checked below, the frozen winner list
      // keyed by this quest id, and payout keys that carry quest id + rank.
      ...questRankPayoutFilter(),
    });
    const questDate = candidates.find((candidate) => {
      const dueAt = questPayoutDueAt(candidate as never);
      return dueAt !== null && dueAt.getTime() <= now.getTime();
    });

    if (!questDate) {
      // Paying nothing is the normal outcome of a daily run, not a fault.
      this.logger.debug(
        'No quest prize is due for adminAddRewardConversionForQuest',
      );
      // `false` lets the caller stop looping; every other exit paid a quest.
      return false;
    }
    const manifestCollection =
      this.questModel.db.collection<LegacyRewardManifest>(
        'legacyrewardmanifests',
      );
    const manifest = await manifestCollection.findOne({
      manifest_key: legacyRewardManifestKey(questDate._id, 'rank'),
    });
    const questConfigChecksum = legacyQuestPayoutConfigChecksum(
      questDate.toObject?.() ?? questDate,
    );
    if (questDate.legacy_payout_config_checksum !== questConfigChecksum) {
      throw new HttpException(
        { message: 'Legacy rank quest configuration checksum mismatch' },
        409,
      );
    }
    assertLegacyRewardManifest(
      manifest,
      questDate._id,
      'rank',
      Number(questDate.legacy_payout_reconciliation_version),
      questConfigChecksum,
    );
    const userReceivedReward = manifest.recipients;

    const questRewards = [...((questDate as any).rewards ?? [])]
      .filter((item) => Number(item?.rank) >= 1)
      .sort((a, b) => Number(a.rank) - Number(b.rank));
    const rewardList =
      questRewards.length > 0 ? { name: 'quest', data: questRewards } : null;

    const payableRecipients = userReceivedReward.filter(
      (recipient) => !recipient.excluded,
    );
    if (!rewardList && payableRecipients.length > 0) {
      throw new HttpException(
        {
          message:
            'This legacy quest has no immutable reward snapshot. Reconcile it before enabling payouts.',
        },
        409,
      );
    }

    const list = [];
    const rewardsByRank = new Map(
      (rewardList?.data ?? []).map((item) => [Number(item.rank), item]),
    );
    for (let i = 0; i < userReceivedReward.length; i++) {
      if (userReceivedReward[i].excluded) continue;
      const rank = Number(userReceivedReward[i].rank);
      const rankReward =
        rewardsByRank.get(rank) ?? rewardList?.data?.[rank - 1] ?? null;
      if (
        !rankReward ||
        Number(rankReward.reward) !== Number(userReceivedReward[i].amount) ||
        String(rankReward.currency || 'THB') !==
          String(userReceivedReward[i].currency || 'THB')
      ) {
        throw new HttpException(
          { message: 'Legacy rank recipient manifest economics mismatch' },
          409,
        );
      }
      const user = userReceivedReward[i];
      const payoutKey = legacyRankPayoutKey(questDate._id, user.user_id, rank);
      if (user.payout_key !== payoutKey) {
        throw new HttpException(
          { message: 'Legacy rank recipient manifest identity mismatch' },
          409,
        );
      }
      const data = {
        conversion_id: legacySyntheticConversionId(payoutKey),
        provider_conversion_id: payoutKey,
        provider_account: 'legacy-quest',
        quest_payout_key: payoutKey,
        offer_id: 0,
        offer_name: 'reward_conversion_quest',
        merchant_id: 0,
        aff_sub2: '',
        aff_sub3: '',
        aff_sub4: '',
        aff_sub5: '',
        adv_sub1: `${questDate.start_date.toLocaleDateString('en-CA')} - ${questDate.end_date.toLocaleDateString('en-CA')}`, // "Reward Quest 2024-01-01 - 2024-01-31"
        adv_sub2: `Reward Quest ${questDate.start_date.toLocaleDateString('en-CA')} - ${questDate.end_date.toLocaleDateString('en-CA')}`,
        adv_sub3: questDate?._id.toString() || '', // quest ID
        adv_sub4: 0,
        adv_sub5: String(rank),
        conversion_status: 'approved',
        datetime_conversion: now,
        affiliate_remarks: '',
        base_payout: 0,
        bonus_payout: 0,
        // change data
        aff_sub1: `user_id:${user.user_id}`, // "user_id:68bf99fed9667685c1637607"
        // P1-COLLSCAN: persist the indexed user_id alongside the legacy aff_sub1.
        ...(isValidObjectId(user.user_id)
          ? { user_id: new Types.ObjectId(user.user_id) }
          : {}),
        currency: user.currency || 'THB',
        payout: Number(user.amount),
        sale_amount: 0,
        source: 'involve',
        quest_synthetic_reward: true,
      };
      const payoutData = Number(user.amount);

      data.payout = payoutData;

      // console.log('data', data);
      try {
        const payoutWrite = await this.conversionModel.updateOne(
          { quest_payout_key: payoutKey },
          { $setOnInsert: data },
          { upsert: true },
        );
        if (payoutWrite.matchedCount === 1 && !payoutWrite.upsertedCount) {
          await this.assertLegacyRankPayoutWinner(payoutKey, {
            questId: questDate._id.toString(),
            userId: String(user.user_id),
            rank,
            amount: Number(user.amount),
            currency: String(user.currency || 'THB'),
          });
        }
      } catch (error) {
        if ((error as { code?: number })?.code !== 11000) throw error;
        await this.assertLegacyRankPayoutWinner(payoutKey, {
          questId: questDate._id.toString(),
          userId: String(user.user_id),
          rank,
          amount: Number(user.amount),
          currency: String(user.currency || 'THB'),
        });
      }
      // #3114 S2b: the prize's payout record, after its write; never throws.
      await recordPayoutAfterWrite(
        this.connection.db as unknown as PayoutDualWriteDb,
        { origin: 'conversions', match: { quest_payout_key: payoutKey } },
      );
      list.push(data);
    }
    const manifestCompletion = await manifestCollection.updateOne(
      {
        manifest_key: manifest.manifest_key,
        manifest_hash: manifest.manifest_hash,
        quest_config_checksum: questConfigChecksum,
        status: { $in: ['ready', 'completed'] },
      },
      { $set: { status: 'completed', completed_at: new Date() } },
    );
    if (manifestCompletion.matchedCount !== 1) {
      throw new HttpException(
        { message: 'Legacy rank manifest completion fence was lost' },
        409,
      );
    }
    await this.questModel.findOneAndUpdate(
      {
        _id: questDate._id,
        legacy_payout_reconciliation_status: 'ready',
        legacy_payout_reconciliation_version: 1,
        legacy_payout_config_checksum: questConfigChecksum,
        legacy_rank_payout_completed_at: { $exists: false },
      },
      {
        $set: {
          legacy_rank_payout_completed_at: new Date(),
          reward_status: true,
        },
      },
      { returnDocument: 'after' },
    );
    // Truthy: this run paid a quest, so the caller may look for another due one.
    return rewardList ?? true;
  }

  async createRewardList(
    payload: RequestCreateRewardList,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    assertMintingIsHq(access);
    const has = await this.rewardListModel.findOne({ name: 'quest' });
    if (has) {
      await this.rewardListModel.deleteOne({ name: 'quest' });
    }
    const data = await this.rewardListModel.create({
      name: 'quest',
      data: payload.list,
    });
    return data;
  }

  /**
   * #5484 (founder answer 4 Nov 2026, option B): Create Reward's single give,
   * which the quest rank prize also calls. When Create Reward is refused for
   * a reason that is final for its key (`rewardKeyRefusalCode`), the refusal
   * is recorded after its transaction ended, so a money approver can later
   * release the key. Recording never throws and never changes the refusal
   * the caller gets. A quest rank prize refusal is not recorded.
   */
  async createConversionReward(
    payload: RequestCreateConversionReward,
    idempotencyKeyRaw: string | undefined,
    actor: AdminActor,
    access: AdminGeoAccess = HQ_ACCESS,
    questRank?: {
      questId: string;
      rank: number;
      payoutKey: string;
      /** #4368: written on the activity event only, never in the effect hash. */
      reason: string;
    },
  ) {
    try {
      return await this.writeConversionReward(
        payload,
        idempotencyKeyRaw,
        actor,
        access,
        questRank,
      );
    } catch (error) {
      if (!questRank) {
        await recordRewardKeyRefusal(this.rewardKeyRefusalModel, {
          error,
          key: idempotencyKeyRaw,
          user: payload?.user,
          actor,
          source: 'single',
        });
      }
      throw error;
    }
  }

  private async writeConversionReward(
    payload: RequestCreateConversionReward,
    idempotencyKeyRaw: string | undefined,
    actor: AdminActor,
    access: AdminGeoAccess,
    questRank:
      | {
          questId: string;
          rank: number;
          payoutKey: string;
          reason: string;
        }
      | undefined,
  ) {
    if (!isRewardConversionIdempotencyIndexReady()) {
      throw new ServiceUnavailableException({
        code: 'REWARD_CONVERSION_IDEMPOTENCY_INDEX_NOT_READY',
        message:
          'Reward grants are disabled until their idempotency index is audited and verified.',
      });
    }
    assertMintingIsHq(access);
    const idempotencyKey = requireRewardIdempotencyKey(idempotencyKeyRaw);
    const command = normalizeRewardCommand(payload);
    const userData = await this.userModel.findById(command.recipientId);
    if (!userData) {
      throw new HttpException({ message: 'User not found' }, 400);
    }
    const userId = userData._id.toString();
    const idempotencyEffectHash = rewardEffectHash(command, userId, actor.id);
    const providerConversionId = rewardProviderConversionId(idempotencyKey);
    const data = {
      conversion_id: numericRewardConversionId(providerConversionId),
      provider_conversion_id: providerConversionId,
      provider_account: 'admin-reward',
      offer_id: 0,
      offer_name: 'reward_conversion_quest',
      merchant_id: 0,
      aff_sub2: '',
      aff_sub3: '',
      aff_sub4: '',
      aff_sub5: '',
      adv_sub1: command.rewardType,
      adv_sub2: command.rewardType,
      adv_sub3: questRank?.questId ?? '',
      adv_sub4: '',
      adv_sub5: questRank ? String(questRank.rank) : '',
      ...(questRank ? { quest_payout_key: questRank.payoutKey } : {}),
      conversion_status: 'approved',
      datetime_conversion: new Date(),
      affiliate_remarks: '',
      base_payout: 0,
      bonus_payout: 0,
      aff_sub1: affSub1ForUserId(userId),
      // P1-COLLSCAN: persist the indexed user_id alongside the legacy aff_sub1.
      user_id: userData._id,
      currency: command.rewardCurrency,
      payout: command.rewardAmount,
      sale_amount: 0,
      source: 'involve',
      // This admin grant is a quest/reward payout, not an affiliate sale. The
      // explicit marker keeps all analytics and task consumers fail-closed;
      // legacy rows remain recognizable by the reserved offer_name above.
      quest_synthetic_reward: true,
      reward_idempotency_key: idempotencyKey,
      reward_idempotency_effect_hash: idempotencyEffectHash,
      reward_idempotency_actor_id: actor.id,
    };

    const expected = {
      effectHash: idempotencyEffectHash,
      providerConversionId,
      userId,
      rewardType: command.rewardType,
      rewardAmount: command.rewardAmount,
      rewardCurrency: command.rewardCurrency,
      actorId: actor.id,
    };
    // #3483 step 8: with the switch on, Create Reward writes the one reward
    // record. Quest rank payouts keep the conversion path either way.
    if (!questRank && isRewardGrantToWalletAdjustmentEnabled()) {
      return this.grantRewardRecord(
        payload,
        command,
        userId,
        idempotencyKey,
        actor,
        expected,
      );
    }
    // #3114 S2b: the payout record joins the grant's transaction. The mode is
    // decided before it starts, so reading the index can never abort a grant.
    const payoutRecordsDb = this.connection.db as unknown as PayoutDualWriteDb;
    const payoutRecordMode =
      await resolvePayoutRecordDualWrite(payoutRecordsDb);
    let createdConversionId: Types.ObjectId | undefined;
    const session = await this.connection.startSession();
    let conversion: Record<string, unknown> | undefined;
    try {
      await session.withTransaction(async () => {
        createdConversionId = undefined;
        const existing = (await this.conversionModel
          .findOne({ reward_idempotency_key: idempotencyKey })
          .session(session)
          .exec()) as unknown as Record<string, unknown> | null;
        if (existing) {
          conversion = assertRewardCommandWinner(existing, expected);
          return;
        }
        // #3483: a key already spent on a reward record (switch on, then
        // rolled back) must not pay a second time as a conversion.
        if (!questRank) {
          const spent = await this.walletAdjustmentModel
            .findOne({
              user_id: new Types.ObjectId(userId),
              idempotency_key: idempotencyKey,
            })
            .session(session)
            .exec();
          if (spent) {
            throw new ConflictException({
              code: 'REWARD_KEY_ALREADY_GRANTED_AS_RECORD',
              message:
                'This reward was already given as a reward record. Nothing was credited a second time.',
            });
          }
        }

        // #4179: the mark, after the replay and the spent-key checks. It is
        // checked as the record path checks it (400 for a mark on another
        // kind or a bad ticket), so it never becomes a conversion; a
        // well-formed mark waits for the record switch, since a conversion
        // keeps no kind, mark or ticket.
        if (!questRank && sendsNotForOrderMark(payload?.not_for_order)) {
          const sent = payload as unknown as Record<string, unknown>;
          readCompensationNotForOrder({
            reward_kind: sent.reward_kind,
            not_for_order: sent.not_for_order,
            reference: sent.reference,
            order_partner: sent.order_partner,
            order_shop_offer_id: sent.order_shop_offer_id,
            order_number: sent.order_number,
          });
          throw compensationNotForOrderOffRefusal();
        }
        // #3114: after the replay and the spent-key checks, before the write.
        if (!questRank && isCompensationRewardKind(payload?.reward_kind)) {
          throw new BadRequestException({
            code: 'COMPENSATION_FROM_MEMBER_WALLET',
            message: COMPENSATION_FROM_MEMBER_WALLET_MESSAGE,
          });
        }
        // #3504 S0: at most 10,000.00 THB or 300.00 USD per reward (decision
        // A), after the replay and spent-key checks so a key that already
        // paid replays. Quest rank prizes keep today's rules.
        if (!questRank) {
          assertRewardWithinCap(command.rewardAmount, command.rewardCurrency);
        }
        // #5124: a frozen wallet takes no reward (decision A on #3504). The
        // member row is locked in this transaction, the per-member
        // serialization point withdrawals and wallet adjustments use, so a
        // freeze that lands after the lookup above is still refused. Quest
        // rank prizes skip only this frozen refusal, until the founder
        // answers batch question 5.
        // #4336 (#5199 review M2, round 2 F1): every grant, a quest rank
        // prize included, locks the member row, so it waits for a merge, and
        // a merged account is not locked: refused with the 409. A quest rank
        // prize is not forwarded to the kept account (a founder decision).
        const memberId = new Types.ObjectId(userId);
        const member = await this.userModel
          .findOneAndUpdate(
            { _id: memberId, ...NOT_MERGED },
            { $inc: { withdraw_lock_seq: 1 } },
            {
              returnDocument: 'after',
              session,
              // #5862 R-M1: the email too, for the own-account refusal.
              projection: { ...MEMBER_CREDIT_STATE_PROJECTION, email: 1 },
            },
          )
          .lean()
          .exec();
        if (!member) {
          await refuseIfMerged(this.userModel, memberId, session);
          throw new HttpException({ message: 'User not found' }, 400);
        }
        // #5484: a key a money approver released never pays, a quest rank
        // prize included, nor a key recorded as refused for another member.
        // Read after the member lock, the row the release also locks, so a
        // release racing this grant conflicts with it; and before the closed
        // and frozen checks, so the answer says why.
        await assertRewardKeyOpen(
          {
            releases: this.rewardKeyReleaseModel,
            refusals: this.rewardKeyRefusalModel,
          },
          idempotencyKey,
          memberId,
          session,
        );
        // #5862 R-M1: no reward to the granting admin's own member account,
        // a quest rank prize included (another admin can pay it), read from
        // the locked row after the key checks above.
        assertNotOwnMemberCredit({
          adminEmail: actor.email,
          memberEmail: (member as { email?: unknown }).email,
        });
        // #3504 S0: a closed account (#5124's rule: anonymized, or a deletion
        // scheduled) takes no reward either, read from the same locked row and
        // checked before the frozen wallet. Quest rank prizes keep today's
        // rules; a merged account was refused by the lock above.
        if (!questRank && isAccountClosed(member)) {
          throw closedAccountCreditRefusal();
        }
        // #5376 (founder, 3 Nov 2026): nor a disabled account (it cannot
        // sign in), from the same locked row, after closed (anonymizing also
        // sets `disabled`) and before frozen.
        if (!questRank && isAccountDisabled(member)) {
          throw disabledAccountCreditRefusal();
        }
        if (!questRank && isWalletFrozen(member)) {
          throw frozenWalletCreditRefusal();
        }
        [conversion] = (await this.conversionModel.create([data], {
          session,
        })) as unknown as Record<string, unknown>[];
        await this.adminActivity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'conversion.reward_granted',
            entity_type: 'conversion',
            entity_id: String(conversion._id),
            summary: `Granted ${command.rewardAmount} ${command.rewardCurrency} reward`,
            metadata: {
              user_id: userId,
              reward_type: command.rewardType,
              amount: command.rewardAmount,
              currency: command.rewardCurrency,
              idempotency_effect_hash: idempotencyEffectHash,
              ...(questRank
                ? {
                    quest_id: questRank.questId,
                    rank: questRank.rank,
                    reason: questRank.reason,
                  }
                : {}),
            },
          },
          session,
        );
        createdConversionId = conversion._id as Types.ObjectId;
        if (payoutRecordMode === 'apply') {
          await recordPayoutSource(
            payoutRecordsDb,
            { origin: 'conversions', match: { _id: createdConversionId } },
            { mode: 'apply', now: new Date(), session },
          );
        }
      });
    } catch (error) {
      createdConversionId = undefined;
      if (!isMongoDuplicateKeyError(error)) throw error;
      const winner = (await this.conversionModel
        .findOne(
          questRank
            ? {
                $or: [
                  { reward_idempotency_key: idempotencyKey },
                  { quest_payout_key: questRank.payoutKey },
                  {
                    offer_name: 'reward_conversion_quest',
                    quest_synthetic_reward: true,
                    conversion_status: 'approved',
                    adv_sub3: questRank.questId,
                    adv_sub5: String(questRank.rank),
                  },
                ],
              }
            : { reward_idempotency_key: idempotencyKey },
        )
        .exec()) as unknown as Record<string, unknown> | null;
      if (
        questRank &&
        winner &&
        String(winner.user_id ?? '') === expected.userId &&
        Number(winner.payout) === expected.rewardAmount &&
        String(winner.currency || 'THB') === expected.rewardCurrency
      ) {
        conversion = winner;
      } else if (questRank && winner) {
        throw new ConflictException({
          code: 'QUEST_RANK_ALREADY_PAID',
          message:
            'This rank already has a prize conversion that does not match.',
        });
      } else {
        conversion = assertRewardCommandWinner(winner, expected);
      }
    } finally {
      await session.endSession();
    }

    if (!conversion) {
      throw new ConflictException('Reward grant was not committed');
    }
    // #3114 S2b: the dry run logs after the commit, outside the session.
    if (createdConversionId && payoutRecordMode === 'dry-run') {
      await recordPayoutAfterWrite(
        payoutRecordsDb,
        { origin: 'conversions', match: { _id: createdConversionId } },
        'dry-run',
      );
    }
    return conversion;
  }

  /**
   * #3483: Create Reward as the one reward record — a `walletadjustments`
   * credit with `reward_kind`, `reason` and `reference`, through the same
   * writer as "Add extra cashback" (per-user lock, unique
   * `user_id + idempotency_key`, effect-hash replay check, audit row in the
   * same transaction). HQ-only, superadmin, Idempotency-Key and
   * X-Expected-Admin-Id are already enforced by the caller.
   *
   * A key that already granted a conversion (switch flipped between a lost
   * response and its retry) returns that conversion instead of paying twice.
   */
  private async grantRewardRecord(
    payload: RequestCreateConversionReward,
    command: NormalizedRewardCommand,
    userId: string,
    idempotencyKey: string,
    actor: AdminActor,
    expected: Parameters<typeof assertRewardCommandWinner>[1],
  ): Promise<Record<string, unknown>> {
    const fields = normalizeRewardFields({
      reward_kind: payload?.reward_kind,
      reason: payload?.reason,
      reference: payload?.reference,
    });
    // #4179: the mark's body checks, before the key is read. The route takes
    // no order field (the pipe refuses one); read them anyway, so a mark with
    // one is refused here too.
    const sent = payload as unknown as Record<string, unknown> | undefined;
    const notForOrder = readCompensationNotForOrder({
      reward_kind: fields.reward_kind,
      not_for_order: sent?.not_for_order,
      reference: fields.reference,
      order_partner: sent?.order_partner,
      order_shop_offer_id: sent?.order_shop_offer_id,
      order_number: sent?.order_number,
    });
    const amount = requireRewardAmount(command.rewardAmount);

    const priorConversion = (await this.conversionModel
      .findOne({ reward_idempotency_key: idempotencyKey })
      .exec()) as unknown as Record<string, unknown> | null;
    if (priorConversion) {
      return assertRewardCommandWinner(priorConversion, expected);
    }

    const adjustment = await commitWalletAdjustment(
      {
        userModel: this.userModel as never,
        walletAdjustmentModel: this.walletAdjustmentModel as never,
        connection: this.connection,
        adminActivity: this.adminActivity,
      },
      {
        userId,
        effect: {
          type: 'credit',
          amount,
          currency: command.rewardCurrency,
          reason: fields.reason,
          reward_kind: fields.reward_kind,
          ...(fields.reference ? { reference: fields.reference } : {}),
          ...(notForOrder ? { not_for_order: true as const } : {}),
        },
        actor,
        idempotencyKey,
        refuseClosedAccount: true,
        // #5376: and a disabled account, after closed and before frozen.
        refuseDisabledAccount: true,
        beforeWrite: async (session) => {
          const racing = await this.conversionModel
            .findOne({ reward_idempotency_key: idempotencyKey })
            .session(session)
            .exec();
          if (racing) {
            throw new ConflictException({
              code: 'REWARD_KEY_ALREADY_GRANTED_AS_CONVERSION',
              message:
                'This reward was already given as a conversion. Nothing was credited a second time.',
            });
          }
          // #5484: a released key never pays, nor a key recorded as refused
          // for another member. beforeWrite runs after the writer's member
          // lock, so a racing release meets this grant there.
          await assertRewardKeyOpen(
            {
              releases: this.rewardKeyReleaseModel,
              refusals: this.rewardKeyRefusalModel,
            },
            idempotencyKey,
            userId,
            session,
          );
          // #3114: the record path refuses a new compensation too, after the
          // racing check. A replay of a granted key never reaches this.
          // #4179: unless it is marked not for an order, with its ticket.
          if (fields.reward_kind === 'compensation' && !notForOrder) {
            throw new BadRequestException({
              code: 'COMPENSATION_FROM_MEMBER_WALLET',
              message: COMPENSATION_FROM_MEMBER_WALLET_MESSAGE,
            });
          }
          // #3504 S0: the cap, after the replay and racing-conversion checks.
          assertRewardWithinCap(amount, command.rewardCurrency);
        },
        activity: (adjustmentId) => ({
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'conversion.reward_granted',
          entity_type: 'wallet_adjustment',
          entity_id: adjustmentId,
          summary: `Granted ${amount} ${command.rewardCurrency} ${fields.reward_kind}`,
          metadata: {
            record: 'wallet_adjustment',
            adjustment_id: adjustmentId,
            user_id: userId,
            reward_kind: fields.reward_kind,
            reason: fields.reason,
            reference: fields.reference ?? null,
            // #4179: the reference above is then the support ticket.
            ...(notForOrder ? { not_for_order: true } : {}),
            amount,
            currency: command.rewardCurrency,
          },
        }),
      },
    );
    return { ...adjustment, record: 'wallet_adjustment' };
  }

  async distributeQuestRank(
    payload: RequestDistributeQuestRank,
    idempotencyKeyRaw: string | undefined,
    actor: AdminActor,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    if (!isRewardConversionIdempotencyIndexReady()) {
      throw new ServiceUnavailableException({
        code: 'REWARD_CONVERSION_IDEMPOTENCY_INDEX_NOT_READY',
        message:
          'Reward grants are disabled until their idempotency index is audited and verified.',
      });
    }
    assertMintingIsHq(access);
    const idempotencyKey = requireRewardIdempotencyKey(idempotencyKeyRaw);
    const questId = requireTrimmedString(payload?.quest_id, 24, 'quest id');
    if (!Types.ObjectId.isValid(questId)) {
      throw new BadRequestException('quest id must be a valid id');
    }
    const rank = Number(payload?.rank);
    if (!Number.isSafeInteger(rank) || rank < 1 || rank > 100) {
      throw new BadRequestException('rank must be an integer from 1 to 100');
    }
    const expectedAmount = Number(payload?.expected_amount);
    if (!isBoundedAdminMoneyAmount(expectedAmount, { allowZero: false })) {
      throw new BadRequestException(
        'expected amount must be positive, at most 100000000, and use at most 6 decimal places',
      );
    }
    const expectedCurrency = requireTrimmedString(
      payload?.expected_currency,
      3,
      'expected currency',
    ).toUpperCase();
    if (expectedCurrency !== 'THB' && expectedCurrency !== 'USD') {
      throw new BadRequestException('expected currency must be THB or USD');
    }
    const reviewedUserId = requireTrimmedString(
      payload?.user,
      24,
      'reward user id',
    );
    if (!Types.ObjectId.isValid(reviewedUserId)) {
      throw new BadRequestException('reward user must be a valid member id');
    }
    // #4368: the pipe refuses a missing reason first; checked again here, as
    // every field is. It goes on the activity event only, so a retry with
    // another reason still answers the first credit.
    const reason = requireTrimmedString(
      payload?.reason,
      REWARD_REASON_MAX,
      'reason',
    );

    const quest = await this.questModel.findById(questId).lean();
    if (!quest) {
      throw new NotFoundException({ message: 'Quest not found' });
    }
    const end = quest.end_date
      ? new Date(String(quest.end_date)).getTime()
      : NaN;
    if (!Number.isFinite(end) || Date.now() <= end) {
      throw new ConflictException({
        code: 'QUEST_WINNERS_NOT_FINAL',
        message: 'This round is still running, so ranks can still change.',
      });
    }
    const settlesAt = questWinnerSettleAt(quest as never);
    if (!settlesAt || Date.now() < settlesAt.getTime()) {
      throw new ConflictException({
        code: 'QUEST_WINNERS_NOT_FINAL',
        message: 'This round is still settling late approvals.',
      });
    }

    const board = await this.pointService.getQuestAdminLeaderboard(
      questId,
      access,
    );
    if (board?.data_source === 'latest_available') {
      throw new ConflictException({
        code: 'QUEST_LEADERBOARD_NOT_AUTHORITATIVE',
        message:
          'This quest has no points in its own window, so the standings on screen are from another round.',
      });
    }
    const row = (board?.data ?? []).find(
      (candidate: { rank?: number }) => Number(candidate.rank) === rank,
    );
    if (!row) {
      throw new ConflictException({
        code: 'QUEST_RANK_HOLDER_CHANGED',
        message: 'That rank has no winner on the current board.',
      });
    }
    if (String(row.user_id) !== reviewedUserId) {
      throw new ConflictException({
        code: 'QUEST_RANK_HOLDER_CHANGED',
        message:
          'That rank now belongs to a different member. Reload the list.',
      });
    }
    if (Number(row.reward) <= 0) {
      throw new BadRequestException({
        code: 'QUEST_RANK_NOT_FUNDED',
        message: 'That rank has no prize configured.',
      });
    }
    if (
      Number(row.reward) !== expectedAmount ||
      String(row.currency || 'THB').toUpperCase() !== expectedCurrency
    ) {
      throw new ConflictException({
        code: 'QUEST_REWARD_MISMATCH',
        message:
          'The prize on that rank no longer matches the amount reviewed.',
      });
    }

    const payoutKey = legacyRankPayoutKey(questId, reviewedUserId, rank);
    const existingByRank = (await this.conversionModel
      .findOne({
        $or: [
          { quest_payout_key: payoutKey },
          {
            offer_name: 'reward_conversion_quest',
            quest_synthetic_reward: true,
            conversion_status: 'approved',
            adv_sub3: questId,
            adv_sub5: String(rank),
          },
          {
            offer_name: 'reward_conversion_quest',
            quest_synthetic_reward: true,
            conversion_status: 'approved',
            adv_sub3: questId,
            user_id: Types.ObjectId.isValid(reviewedUserId)
              ? new Types.ObjectId(reviewedUserId)
              : reviewedUserId,
          },
        ],
      })
      .lean()) as unknown as Record<string, unknown> | null;
    if (existingByRank) {
      if (
        existingByRank.adv_sub5 !== undefined &&
        String(existingByRank.adv_sub5) !== String(rank) &&
        String(existingByRank.user_id ?? '') === reviewedUserId
      ) {
        throw new ConflictException({
          code: 'QUEST_USER_ALREADY_PAID',
          message:
            'This member already received a prize conversion for another rank in this round.',
        });
      }
      if (
        String(existingByRank.user_id ?? '') !== reviewedUserId ||
        Number(existingByRank.payout) !== expectedAmount ||
        String(existingByRank.currency || 'THB') !== expectedCurrency
      ) {
        throw new ConflictException({
          code: 'QUEST_RANK_ALREADY_PAID',
          message:
            'This rank already has a prize conversion that does not match.',
        });
      }
      return existingByRank;
    }

    if ((quest as { provisional_scoring?: unknown }).provisional_scoring) {
      const confirmation = this.prizeConfirmation
        ? await this.prizeConfirmation.check(
            quest as never,
            rank,
            reviewedUserId,
          )
        : ({ confirmed: false, reason: 'check_unavailable' } as const);
      if (confirmation.confirmed === false) {
        if (confirmation.reason === 'orders_not_confirmed') {
          throw new ConflictException({
            code: 'QUEST_PRIZE_ORDERS_NOT_CONFIRMED',
            message:
              'Some orders behind this rank are not yet approved by the partner, so the prize waits until they are.',
            unconfirmed_orders: confirmation.unconfirmedOrders,
          });
        }
        if (confirmation.reason === 'board_not_frozen') {
          throw new ConflictException({
            code: 'QUEST_PRIZE_BOARD_NOT_FROZEN',
            message:
              "This quest's scored board has not been frozen yet, so its ranks can still change.",
          });
        }
        if (confirmation.reason === 'holder_changed') {
          throw new ConflictException({
            code: 'QUEST_RANK_HOLDER_CHANGED',
            message:
              'The board changed while this prize was being checked. Reload and review the rank again.',
          });
        }
        if (confirmation.reason === 'check_unavailable') {
          throw new ConflictException({
            code: 'QUEST_PRIZE_CHECK_UNAVAILABLE',
            message:
              'The order check for quest prizes is not available on this server, so the prize is held.',
          });
        }
        throw new ConflictException({
          code: 'QUEST_PRIZE_BOARD_NOT_AUTHORITATIVE',
          message:
            "This quest's scored board is not being served, so its orders cannot be checked before paying. Scoring must be live with this quest on the allowlist.",
        });
      }
    }

    const rewardType = `GoGoQuest rank ${rank}`;
    return this.createConversionReward(
      {
        reward_type: rewardType,
        reward_amount: expectedAmount,
        reward_currency: expectedCurrency,
        user: reviewedUserId,
      },
      idempotencyKey,
      actor,
      access,
      {
        questId,
        rank,
        payoutKey,
        reason,
      },
    );
  }
}
