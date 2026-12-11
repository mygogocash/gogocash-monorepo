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
import type { WithdrawFeeCouponDocument } from './schemas/withdraw-fee-coupon.schema';
import { GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY } from './schemas/gogopass-benefit-redemption.schema';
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
import { resolvePublicOfferLogo } from 'src/offer/offer-logo.util';
import { labelAwaitingPartnerPayment } from 'src/common/awaiting-partner-payment';
import { labelOpenPartnerReversal } from 'src/common/partner-reversal';
import {
  isSettledWithdrawStatus,
  isUnsentReservedWithdrawStatus,
} from './withdraw-status';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { MongoWithdrawReadAdapter } from './withdraw-read.mongo.adapter';
import { MongoAccountClosurePayoutAdapter } from './account-closure-payout.mongo.adapter';
import { AccountClosurePayoutPort } from './account-closure-payout.port';
import { WithdrawReadPort, type WithdrawMemberRow } from './withdraw-read.port';
import {
  assertRewardCommandWinner,
  WithdrawStorePort,
} from './withdraw-store.port';
import { MongoWithdrawStoreAdapter } from './withdraw-store.mongo.adapter';
import {
  type WithdrawLedgerSums,
  groupWithdrawLedgerByCurrency,
  signedWalletAdjustment,
} from './withdraw-wallet-ledger';
import { systemFlag } from 'src/common/transaction-flag-source';
import { isBoundedAdminMoneyAmount } from 'src/common/admin-money-amount';
import { resolveMemberRejectionFields } from 'src/common/conversion-rejection-reason';
import {
  isPlainPayoutAccountNumber,
  isSamePayoutAccount,
  isUnfixedReturnedParent,
  payoutAccountKey,
  withdrawRowAccount,
} from './withdraw-returned';
import { decideWithdrawCommandReplay } from './withdraw-command-replay';
import {
  ACCOUNT_CLOSURE_ALREADY_FILED,
  ACCOUNT_CLOSURE_BALANCE_CHANGED,
  ACCOUNT_CLOSURE_NOT_PENDING,
  ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
  assertMemberIdempotencyKeyAllowed,
  closurePayoutAmountThb,
  closurePayoutAttemptNumber,
  isAccountClosurePayoutKey,
} from './account-closure-payout';
import {
  type AccountClosurePayoutCancelOutcome,
  type AccountClosurePayoutCancelSource,
} from './account-closure-payout-cancel';
import { assertMiniPayEnabled } from 'src/common/minipay-gate';
import { assertTwoPersonApproval } from 'src/admin/two-person-approval';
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
import { isValidObjectId, Types } from 'mongoose';
import { InvolveService } from 'src/involve/involve.service';
import type { WithdrawDocument } from './schemas/withdraw.schema';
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
  selfVoidedWithdrawConflict,
  type DualPayoutCompanionRow,
  WITHDRAW_MCB_HALF_INCOMPLETE,
} from './withdraw-dual-payout';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import {
  HQ_ACCESS,
  assertInScope,
  assertMintingIsHq,
  marketCodesOf,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { readCompensationNotForOrder } from 'src/admin/rewards/compensation-order';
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
import { NotificationService } from 'src/notification/notification.service';
import {
  withdrawalNotificationInput,
  type WithdrawalNotificationEvent,
  type WithdrawalNotificationRecord,
} from './withdraw-notification';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { PointService } from 'src/point/point.service';
import { RequestCreateConversionReward } from 'src/user/dto/create-conversion-reward.dto';
import { RequestDistributeQuestRank } from 'src/user/dto/distribute-quest-rank.dto';
import { affSub1ForUserId } from './conversion-user-id.util';
import { lockedCashbackOf } from './cashback-lock';
import {
  cappedConversionNet,
  effectiveMaxCap,
  purchaseTermsNet,
  resolveMaxCapEnforceFrom,
  storedPurchaseTerms,
} from './withdraw-conversion-cap';
import {
  requireOneOf,
  requireObjectId,
  requireTrimmedString,
} from 'src/common/mongo-query';
import { isRewardConversionIdempotencyIndexReady } from './schemas/conversion.schema';
import {
  legacyRankPayoutKey,
  legacySyntheticConversionId,
} from 'src/tasks/legacy-reward-identity';
import { questWinnerSettleAt } from 'src/point/quest-payout-schedule';
import {
  assertLegacyRewardManifest,
  legacyQuestPayoutConfigChecksum,
  legacyRewardManifestKey,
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
import { memberConversionStatusWord } from './member-conversion-status';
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

  private store?: WithdrawStorePort;
  private readonly involveService: InvolveService;
  private readonly pointService: PointService;
  private readonly adminActivity: AdminActivityService;
  private readonly notifications: NotificationService;
  private readonly opsAlerts: OpsAlertService;
  private readonly revenueCatOptions: RevenueCatOptions;
  private readonly gogopassIndexReadiness: GoGoPassIndexReadinessService;
  private readonly marketAvailability: MarketAvailabilityService;
  private readonly analytics?: AnalyticsService;
  private readonly countries?: CountriesService;
  private readonly reauthProofs?: ReauthProofService;
  private readonly prizeConfirmation?: QuestPrizeConfirmationService;
  /** The balance gate's reads (#6405 Part 25a). Never undefined. */
  private readonly withdrawReads: WithdrawReadPort;
  /** #6405 Part 20b: the account-closure payout cancel's reads and writes. */
  private readonly accountClosurePayouts: AccountClosurePayoutPort;
  /** #6405 Part 20b: the account-closure payout cancel's transaction. */
  private readonly transactions: TransactionPort;

  constructor(
    store: WithdrawStorePort,
    withdrawReadPort: WithdrawReadPort,
    involveService: InvolveService,
    pointService: PointService,
    adminActivity: AdminActivityService,
    notifications: NotificationService,
    opsAlerts: OpsAlertService,
    revenueCatOptions: RevenueCatOptions,
    gogopassIndexReadiness: GoGoPassIndexReadinessService,
    marketAvailability: MarketAvailabilityService,
    analytics?: AnalyticsService,
    countries?: CountriesService,
    reauthProofs?: ReauthProofService,
    prizeConfirmation?: QuestPrizeConfirmationService,
    accountClosurePayoutPort?: AccountClosurePayoutPort | null,
    transactionPort?: TransactionPort | null,
  );
  constructor(
    userModel: unknown,
    withdrawModel: unknown,
    feeRateModel: unknown,
    offerModel: unknown,
    conversionModel: unknown,
    rewardListModel: unknown,
    questModel: unknown,
    withdrawMethodModel: unknown,
    userMyCashbackModel: unknown,
    withdrawFeeCouponModel: unknown,
    withdrawFeeCouponRedemptionModel: unknown,
    gogopassBenefitRedemptionModel: unknown,
    membershipModel: unknown,
    walletAdjustmentModel: unknown,
    involveService: InvolveService,
    pointService: PointService,
    connection: unknown,
    adminActivity: AdminActivityService,
    notifications: NotificationService,
    opsAlerts: OpsAlertService,
    revenueCatOptions: RevenueCatOptions,
    gogopassIndexReadiness: GoGoPassIndexReadinessService,
    marketAvailability: MarketAvailabilityService,
    analytics?: AnalyticsService,
    countries?: CountriesService,
    reauthProofs?: ReauthProofService,
    rewardKeyRefusalModel?: unknown,
    rewardKeyReleaseModel?: unknown,
    prizeConfirmation?: QuestPrizeConfirmationService,
    withdrawReadPort?: WithdrawReadPort | null,
    accountClosurePayoutPort?: AccountClosurePayoutPort | null,
    transactionPort?: TransactionPort | null,
  );
  constructor(
    @Inject(WithdrawStorePort)
    storeOrUserModel: WithdrawStorePort | unknown,
    @Inject(WithdrawReadPort)
    withdrawReadPortOrWithdrawModel: WithdrawReadPort | unknown,
    @Inject(InvolveService) involveService: InvolveService | unknown,
    @Inject(PointService) pointService: PointService | unknown,
    @Inject(AdminActivityService) adminActivity: AdminActivityService | unknown,
    @Inject(NotificationService) notifications: NotificationService | unknown,
    @Inject(OpsAlertService) opsAlerts: OpsAlertService | unknown,
    @Inject(REVENUECAT_OPTIONS)
    revenueCatOptions: RevenueCatOptions | unknown,
    @Inject(GoGoPassIndexReadinessService)
    gogopassIndexReadiness: GoGoPassIndexReadinessService | unknown,
    @Inject(MarketAvailabilityService)
    marketAvailability: MarketAvailabilityService | unknown,
    @Optional()
    @Inject(AnalyticsService)
    analytics?: AnalyticsService | unknown,
    @Optional()
    @Inject(CountriesService)
    countries?: CountriesService | unknown,
    @Optional()
    @Inject(ReauthProofService)
    reauthProofs?: ReauthProofService | unknown,
    @Optional()
    @Inject(QuestPrizeConfirmationService)
    prizeConfirmation?: QuestPrizeConfirmationService | unknown,
    @Optional()
    @Inject(AccountClosurePayoutPort)
    accountClosurePayoutPort?: AccountClosurePayoutPort | unknown,
    @Optional()
    @Inject(TransactionPort)
    transactionPort?: TransactionPort | unknown,
    ..._legacyArgs: unknown[]
  ) {
    if (storeOrUserModel instanceof WithdrawStorePort) {
      this.store = storeOrUserModel;
      this.withdrawReads = withdrawReadPortOrWithdrawModel as WithdrawReadPort;
      this.involveService = involveService as InvolveService;
      this.pointService = pointService as PointService;
      this.adminActivity = adminActivity as AdminActivityService;
      this.notifications = notifications as NotificationService;
      this.opsAlerts = opsAlerts as OpsAlertService;
      this.revenueCatOptions = revenueCatOptions as RevenueCatOptions;
      this.gogopassIndexReadiness =
        gogopassIndexReadiness as GoGoPassIndexReadinessService;
      this.marketAvailability = marketAvailability as MarketAvailabilityService;
      this.analytics = analytics as AnalyticsService | undefined;
      this.countries = countries as CountriesService | undefined;
      this.reauthProofs = reauthProofs as ReauthProofService | undefined;
      this.prizeConfirmation = prizeConfirmation as
        QuestPrizeConfirmationService | undefined;
      this.accountClosurePayouts =
        (accountClosurePayoutPort as
          AccountClosurePayoutPort | null | undefined) ??
        (undefined as unknown as AccountClosurePayoutPort);
      this.transactions =
        (transactionPort as TransactionPort | null | undefined) ??
        (undefined as unknown as TransactionPort);
      return;
    }

    const args = arguments as unknown as unknown[];
    const userModel = args[0] as never;
    const withdrawModel = args[1] as never;
    const feeRateModel = args[2] as never;
    const offerModel = args[3] as never;
    const conversionModel = args[4] as never;
    const rewardListModel = args[5] as never;
    const questModel = args[6] as never;
    const withdrawMethodModel = args[7] as never;
    const userMyCashbackModel = args[8] as never;
    const withdrawFeeCouponModel = args[9] as never;
    const withdrawFeeCouponRedemptionModel = args[10] as never;
    const gogopassBenefitRedemptionModel = args[11] as never;
    const membershipModel = args[12] as never;
    const walletAdjustmentModel = args[13] as never;
    this.involveService = args[14] as InvolveService;
    this.pointService = args[15] as PointService;
    const connection = args[16] as never;
    this.adminActivity = args[17] as AdminActivityService;
    this.notifications = args[18] as NotificationService;
    this.opsAlerts = args[19] as OpsAlertService;
    this.revenueCatOptions = args[20] as RevenueCatOptions;
    this.gogopassIndexReadiness = args[21] as GoGoPassIndexReadinessService;
    this.marketAvailability = args[22] as MarketAvailabilityService;
    this.analytics = args[23] as AnalyticsService | undefined;
    this.countries = args[24] as CountriesService | undefined;
    this.reauthProofs = args[25] as ReauthProofService | undefined;
    const rewardKeyRefusalModel = args[26] as never;
    const rewardKeyReleaseModel = args[27] as never;
    this.prizeConfirmation = args[28] as
      QuestPrizeConfirmationService | undefined;
    const legacyWithdrawReadPort = args[29] as
      WithdrawReadPort | null | undefined;
    const legacyClosurePort = args[30] as
      AccountClosurePayoutPort | null | undefined;
    const legacyTxPort = args[31] as TransactionPort | null | undefined;

    this.withdrawReads =
      legacyWithdrawReadPort ??
      new MongoWithdrawReadAdapter(
        userModel,
        feeRateModel,
        conversionModel,
        withdrawModel,
        walletAdjustmentModel,
        userMyCashbackModel,
      );
    this.accountClosurePayouts =
      legacyClosurePort ??
      new MongoAccountClosurePayoutAdapter(
        userModel,
        withdrawModel,
        withdrawMethodModel,
      );
    this.transactions = legacyTxPort ?? new MongoTransactionAdapter(connection);
    this.store = new MongoWithdrawStoreAdapter(
      userModel,
      withdrawModel,
      feeRateModel,
      offerModel,
      conversionModel,
      rewardListModel,
      questModel,
      withdrawMethodModel,
      userMyCashbackModel,
      withdrawFeeCouponModel,
      withdrawFeeCouponRedemptionModel,
      gogopassBenefitRedemptionModel,
      membershipModel,
      walletAdjustmentModel,
      connection,
      this.adminActivity,
      rewardKeyRefusalModel,
      rewardKeyReleaseModel,
      this.accountClosurePayouts,
      this.transactions,
    );
  }

  /**
   * Resolves the persistence port lazily so callers using
   * `Object.create(WithdrawService.prototype)` with injected stand-in model
   * properties keep working without running the constructor.
   */
  private storePort(): WithdrawStorePort {
    if (this.store) return this.store;
    const raw = this as unknown as Record<string, any>;
    const accountClosure =
      raw.accountClosurePayouts ??
      new MongoAccountClosurePayoutAdapter(
        raw.userModel,
        raw.withdrawModel,
        raw.withdrawMethodModel,
      );
    const txPort =
      raw.transactions ?? new MongoTransactionAdapter(raw.connection);
    const lazyStore = new MongoWithdrawStoreAdapter(
      raw.userModel,
      raw.withdrawModel,
      raw.feeRateModel,
      raw.offerModel,
      raw.conversionModel,
      raw.rewardListModel,
      raw.questModel,
      raw.withdrawMethodModel,
      raw.userMyCashbackModel,
      raw.withdrawFeeCouponModel,
      raw.withdrawFeeCouponRedemptionModel,
      raw.gogopassBenefitRedemptionModel,
      raw.membershipModel,
      raw.walletAdjustmentModel,
      raw.connection,
      raw.adminActivity,
      raw.rewardKeyRefusalModel,
      raw.rewardKeyReleaseModel,
      accountClosure,
      txPort,
    );
    this.store = lazyStore;
    return lazyStore;
  }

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
    session?: unknown;
  }): Promise<GoGoPassWithdrawalBenefit | null> {
    const membership = await this.storePort().findQualifyingGoGoPassMembership(
      String(input.userId),
      input.now,
      revenueCatBenefitMembershipFilter(this.revenueCatOptions, input.now),
      input.session,
    );
    if (!membership?._id) return null;
    if (
      !revenueCatMembershipQualifiesForBenefitAt(
        membership,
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
    const endDate = membership.end_date as Date;
    const periodEnd = new Date(
      Math.min(period.endsAt.getTime(), endDate.getTime()),
    );
    const occupiedSlots =
      await this.storePort().findGoGoPassBenefitRedemptionSlots(
        String(input.userId),
        GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY,
        period.startsAt,
        input.session,
      );
    const waiver = resolveGoGoPassWithdrawWaiver({
      active: true,
      baseFee: input.baseFee,
      currency: input.currency,
      occupiedSlots,
    });
    if (!waiver.eligible) return null;

    return {
      membershipId: new Types.ObjectId(String(membership._id)),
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
    const requester = await this.storePort().findUserById(userId, 'requester');
    const market = requester?.market;
    return {
      ...(typeof market === 'string' && market.trim() ? { market } : {}),
      email: requester?.email,
    };
  }

  private async resolveUserMarket(userId: string): Promise<string | undefined> {
    const requester = await this.storePort().findUserById(userId, 'market');
    const market = requester?.market;
    return typeof market === 'string' && market.trim() ? market : undefined;
  }

  async lookupWithdrawFeeCoupon(codeRaw: string, userId: string) {
    const code = normalizeWithdrawFeeCouponCode(codeRaw);
    if (!code) {
      throw new HttpException({ message: 'Coupon code not found.' }, 400);
    }
    const found = await this.storePort().findWithdrawFeeCouponByCode(code);
    if (!found) {
      throw new HttpException({ message: 'Coupon code not found.' }, 400);
    }
    const coupon = this.toCouponLike(found);
    const userRedemptionCount =
      await this.storePort().countWithdrawFeeCouponRedemptions(
        found._id,
        userId,
      );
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
    const fee = await this.storePort().findFeeRate();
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
      const found = await this.storePort().findWithdrawFeeCouponByCode(code);
      if (!found) {
        throw new HttpException({ message: 'Coupon code not found.' }, 400);
      }
      coupon = this.toCouponLike(found);
      userRedemptionCount =
        await this.storePort().countWithdrawFeeCouponRedemptions(
          found._id,
          userId,
        );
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

    const user = await this.storePort().findUserById(
      authenticatedUserId,
      'byId',
    );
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
    const issuedBefore = await this.storePort().findWithdrawByIdempotencyKey(
      authenticatedUserId,
      authorizationKey,
    );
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
        const existingCommand =
          await this.storePort().findWithdrawByIdempotencyKey(
            authenticatedUserId,
            authorizationKey,
            session,
          );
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

        const activeAuthorization =
          await this.storePort().findActiveWithdrawAuthorization(
            authenticatedUserId,
            undefined,
            session,
          );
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
        const reservedWithdrawals =
          await this.storePort().findUserReservedWithdrawals(
            authenticatedUserId,
            {
              conversionIdsNonEmpty: true,
            },
          );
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
        const record = await this.storePort().createWithdrawRecord(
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
          session,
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
    const expired = await this.storePort().findExpiredSignatureReservations(
      userId,
      cutoff,
    );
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
        if (recordedCount === conversionIds.length) {
          unresolvedOutcome = true;
          await this.storePort().casUpdateSignatureReservationOutcome(
            {
              withdrawId: record._id,
              userId,
              method: SIGNATURE_RESERVATION_METHOD,
              cutoff,
              set: {
                authorization_state: 'executed_unclaimed',
                chain_record_confirmed_at: new Date(),
                ...systemFlag('signature_executed_unclaimed'),
              },
            },
            session,
          );
        } else {
          unresolvedOutcome = true;
          await this.storePort().casUpdateSignatureReservationOutcome(
            {
              withdrawId: record._id,
              userId,
              method: SIGNATURE_RESERVATION_METHOD,
              cutoff,
              set: {
                authorization_state: 'expired_unverified',
                ...systemFlag(
                  recordedCount === 0
                    ? 'signature_expired_chain_unconfirmed'
                    : 'signature_partial_chain_state',
                ),
              },
            },
            session,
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
    const user = await this.storePort().findUserById(id, 'full');
    if (!user) {
      throw new UnauthorizedException({
        message: 'Your session has expired. Please sign in again.',
      });
    }
    const fee = await this.storePort().findFeeRate();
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
    const allConversions =
      await this.storePort().findWithdrawableUserConversions(
        String(user._id),
        resolvePaidOnlyWithdrawFrom(),
      );
    const withdrawList = await this.storePort().findUserReservedWithdrawals(
      String(user._id),
    );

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
    const fee = await this.storePort().findFeeRate();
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
    let user: Record<string, unknown> | WithdrawMemberRow | null =
      await this.storePort().findUserById(id, 'full');
    let myCashbackOnly: {
      _id?: Types.ObjectId;
      email?: string;
      phoneNumber?: string;
      firstName?: string;
      lastName?: string;
    } | null = null;

    if (!user) {
      myCashbackOnly = await this.storePort().findUserMyCashbackById(id);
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
    const fee = await this.storePort().findFeeRate();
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
      this.storePort().findUserWithdrawList(String(user._id)),
      this.storePort().findUserWalletAdjustments(String(user._id)),
    ]);
    // Saved payout methods (distinct from withdrawList, which is past withdraw
    // REQUESTS). Support triages a member's bank details from these; a member who
    // saved a method but never withdrew has an empty withdrawList yet real methods
    // here. Same source as GET /withdraw/methods-list, admin-scoped via the guard.
    const withdrawMethods = await this.storePort().findUserWithdrawMethods(
      String(user._id),
      true,
    );
    const allConversions =
      await this.storePort().aggregateUserConversionsForLedger({
        userId: String(user._id),
        feeSystemPercent: Number(fee.system ?? 0),
        feeMaxCap: fee.max_cap,
        maxCapEnforceFrom,
        adminRewardRows: options.adminRewardRows,
        memberStatusWords: options.memberStatusWords,
        adminPaidOnlyFrom,
        paidOnlyFrom,
      });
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
          holdFacts as Record<string, unknown> | undefined,
          paidOnlyFacts as Record<string, unknown> | undefined,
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
    const groupedByStatus = allConversions.reduce<
      Record<string, { count: number; totalPayout: number; items: any[] }>
    >(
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
        const payout = Number(item.payoutNew ?? 0);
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
    return this.storePort().findWithdrawDetail(id, requesterId);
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
    session: unknown,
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
    const created = await this.storePort().createWithdrawRecord(
      // #1890 — inherit the parent's market so one payout is one bucket.
      { ...built.fields, market: options.market },
      session,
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
    const matched = await this.storePort().stampMyCashbackCompanionAmount(
      parentWithdrawId,
      companionAmount,
      session,
    );
    if (matched !== 1) {
      throw new ConflictException({
        statusCode: 409,
        code: WITHDRAW_MCB_HALF_INCOMPLETE,
        message:
          'MyCashback was requested but the parent withdrawal could not record the matching half.',
      });
    }
    return { id: created._id as Types.ObjectId, amount: companionAmount };
  }

  private async loadLiveCompanionRows(
    parentId: Types.ObjectId,
    session?: unknown,
  ): Promise<DualPayoutCompanionRow[]> {
    return this.storePort().findLiveCompanions(parentId, session);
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
    session?: unknown,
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
    session: unknown,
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
    const matchedCount = await this.storePort().settleLiveCompanions(
      parentId,
      previousStatus,
      nextStatus,
      session,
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
   *
   * `beforeBound` (#3113 Call 4) runs on this same read before the refusal,
   * so an account closure compares it with its plan first and answers a
   * drop with its retryable 409. Other withdrawals pass nothing.
   */
  private async assertWithinBalance(
    userId: string,
    amount: number | undefined,
    currency: string | undefined,
    fx: FxReadOptions,
    beforeBound?: (
      balance: Awaited<ReturnType<WithdrawService['checkWithdraw']>>,
    ) => void,
  ) {
    const balance = await this.checkWithdraw(userId, HQ_ACCESS, fx);
    beforeBound?.(balance);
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
    const user = await this.storePort().findUserById(id, 'full');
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
    const spentCommand = await this.findSpentWithdrawCommand(
      id,
      idempotencyKey,
    );
    if (spentCommand) {
      refuseOtherEffect(spentCommand);
      refuseFailedCommand(spentCommand);
      if (isRecordedCommand(spentCommand)) {
        return completedResponse(spentCommand, true);
      }
    }
    const activeAuthorizationBefore =
      await this.storePort().findActiveWithdrawAuthorization(String(user._id), [
        'issued',
        'expired_unverified',
        'executed_unclaimed',
      ]);
    const lockedFx =
      !activeAuthorizationBefore ||
      shouldAutoIncludeMyCashback(createWithdrawDto.include_mycashback)
        ? await this.warmWithdrawRates(id)
        : unwarmedLockFx();

    let reservation: {
      record: WithdrawDocument;
      autoRecordId: Types.ObjectId | undefined;
      replayed: boolean;
    };
    try {
      reservation = await this.runSerializedWithdraw(id, async (session) => {
        const existingCommand =
          await this.storePort().findWithdrawByIdempotencyKey(
            String(user._id),
            idempotencyKey,
            session,
          );
        if (existingCommand) {
          refuseOtherEffect(existingCommand);
          return {
            record: existingCommand,
            autoRecordId: undefined,
            replayed: true,
          };
        }

        const activeAuthorization =
          await this.storePort().findActiveWithdrawAuthorization(
            String(user._id),
            ['issued', 'expired_unverified', 'executed_unclaimed'],
            session,
          );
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
          const reusedEvidence = await this.storePort().findWithdrawByTxHash(
            transactionHash,
            activeAuthorization._id,
            session,
          );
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
          const promoted = await this.storePort().promoteActiveAuthorization(
            {
              withdrawId: activeAuthorization._id,
              userId: String(user._id),
              expectedState: activeAuthorization.authorization_state,
              set: {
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
              unsetKeys: [
                'chain_record_lease_until',
                'chain_record_lease_owner',
              ],
            },
            session,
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
            const feeRate = await this.storePort().findFeeRate();
            const companion = await this.createGatedMyCashbackCompanion(
              id,
              new Types.ObjectId(String(user._id)),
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
        const reservedConversions =
          await this.storePort().hasReservedWithdrawForConversionIds(
            String(user._id),
            normalizedConversionIds,
            session,
          );
        if (reservedConversions) {
          throw new ConflictException(
            'One or more conversions are already reserved by another withdrawal.',
          );
        }
        if (transactionHash) {
          const reusedEvidence = await this.storePort().findWithdrawByTxHash(
            transactionHash,
            undefined,
            session,
          );
          if (reusedEvidence) {
            throw new ConflictException(
              'This tx_hash is already recorded on another withdrawal',
            );
          }
        }
        const record = await this.storePort().createWithdrawRecord(
          {
            user_id: new Types.ObjectId(String(user._id)),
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
          session,
        );
        let autoRecordId: Types.ObjectId | undefined;
        if (shouldAutoIncludeMyCashback(createWithdrawDto.include_mycashback)) {
          const feeRate = await this.storePort().findFeeRate();
          const companion = await this.createGatedMyCashbackCompanion(
            id,
            new Types.ObjectId(String(user._id)),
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
      this.storePort().markChainRecordConfirmed(
        record._id,
        idempotencyKey,
        confirmedHash,
      );

    const throwDefinitiveChainFailure = async (
      record: WithdrawDocument,
    ): Promise<never> => {
      if (String(record.tx_hash ?? '').trim()) {
        await this.storePort().markChainRecordFailedWithExternalEvidence(
          record._id,
          String(record.tx_hash),
          systemFlag('chain_record_failed_after_external_submission'),
        );
        throw new HttpException(
          {
            message:
              'The payout evidence is preserved, but its chain record failed. The balance remains reserved for manual review.',
          },
          502,
        );
      }
      const { rolledBack, rejectedRecord } =
        await this.storePort().rollbackUnconfirmedChainRecord({
          withdrawId: record._id,
          benefitKey: GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY,
        });
      if (!rolledBack) {
        throw new ConflictException(
          'The withdrawal outcome changed while chain recording failed. It has been left reserved for manual review.',
        );
      }
      if (rejectedRecord) {
        this.captureWithdrawFailed({
          userId: String(rejectedRecord.user_id),
          failureReason: WITHDRAW_FAILURE_REASON.ON_CHAIN_RECORD_FAILED,
          amount: Number(rejectedRecord.amount_net ?? 0),
          withdrawalId: String(rejectedRecord._id),
        });
        await this.notifyWithdrawTransition(
          'withdrawal.rejected',
          rejectedRecord as unknown as WithdrawalNotificationRecord,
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

      const pending = await this.storePort().touchPendingChainRecord({
        withdrawId: dt._id,
        idempotencyKey,
        set: {
          ...systemFlag(
            dt.chain_record_broadcast_hash
              ? 'chain_record_receipt_pending'
              : 'chain_record_broadcast_unknown',
          ),
          chain_record_lease_until: new Date(
            Date.now() + CHAIN_RECORD_LEASE_MS,
          ),
        },
      });
      return processingResponse(pending ?? dt);
    }

    // Only a never-claimed `reserved` command may acquire a submission owner.
    // A stale `processing` lease is deliberately not reclaimable.
    leaseOwner = randomUUID();
    const claimed = await this.storePort().claimChainRecordProcessing({
      withdrawId: dt._id,
      idempotencyKey,
      chainId,
      leaseOwner,
      leaseUntil: new Date(Date.now() + CHAIN_RECORD_LEASE_MS),
    });
    if (!claimed) {
      const current = await this.storePort().findWithdrawById(String(dt._id));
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
          const broadcast = await this.storePort().markChainRecordBroadcast({
            withdrawId: workRecord._id,
            leaseOwner: leaseOwner as string,
            chainId,
            broadcastHash,
            broadcastAt: new Date(),
          });
          if (!broadcast) {
            const current = await this.storePort().findWithdrawById(
              String(workRecord._id),
            );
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
    const evidenced = await this.storePort().markChainRecordEvidenced({
      withdrawId: workRecord._id,
      hashRecord,
      confirmedAt: new Date(),
    });
    if (!evidenced) {
      const current = await this.storePort().findWithdrawById(
        String(workRecord._id),
      );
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
    const user = await this.storePort().findUserById(userId, 'full');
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
    const spentCommand = await this.findSpentWithdrawCommand(
      userId,
      idempotencyKey,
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
      user as {
        _id: unknown;
        id_firebase?: unknown;
        address?: unknown;
        sessions_revoked_at?: unknown;
      },
      canonicalAddress,
      dto.reauth_proof,
    );
    // #6458 Part 3: the balance below reads only the rates read here.
    const lockedFx = await this.warmWithdrawRates(userId);

    try {
      const command = await this.runSerializedWithdraw(
        userId,
        async (session) => {
          const existingCommand =
            await this.storePort().findWithdrawByIdempotencyKey(
              String(user._id),
              idempotencyKey,
              session,
            );
          if (existingCommand) {
            refuseOtherEffect(existingCommand);
            return { record: existingCommand, replayed: true };
          }
          const userEmail = typeof user.email === 'string' ? user.email : '';
          if (!userEmail || userEmail.trim().length === 0) {
            throw new HttpException(
              { message: 'Email required before requesting a withdrawal' },
              400,
            );
          }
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
              `Requested amount exceeds available balance (${formatWithdrawableBalance(availableUsd, currency)} USD)`,
            );
          }

          const fee = await this.storePort().findFeeRate();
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
            userId: new Types.ObjectId(String(user._id)),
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

          const created = await this.storePort().createWithdrawRecord(
            {
              user_id: user._id,
              market: this.denormalisedRowMarket(user),
              status: 'pending',
              address: canonicalAddress,
              account_name: user.username || '',
              bank_name: '',
              account_number: '',
              tx_hash: '',
              tx_hash_record: '',
              percent_fee: 0,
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
              payout_address_differs_from_signin_wallet: payoutWallet.differs,
              ...(payoutWallet.stepUpMethod
                ? {
                    payout_wallet_step_up_method: payoutWallet.stepUpMethod,
                    payout_wallet_cooldown_ends_at: payoutWallet.cooldownEndsAt,
                  }
                : {}),
              withdraw_fee_base: preview.base_fee,
              withdraw_fee_discount: preview.discount,
              withdraw_fee_final: preview.final_fee,
              ...(gogopassBenefit
                ? {
                    gogopass_fee_waiver: gogopassBenefit.discount,
                    gogopass_benefit_period_start: gogopassBenefit.periodStart,
                    gogopass_benefit_period_end: gogopassBenefit.periodEnd,
                    gogopass_benefit_slot: gogopassBenefit.slot,
                  }
                : {}),
            },
            session,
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
      if (err instanceof DuplicateKeyError) {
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
    const before = await this.storePort().findWithdrawById(withdrawId);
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
          const reusedEvidence = await this.storePort().findWithdrawByTxHash(
            canonicalTxHash,
            withdrawObjectId,
            session,
          );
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
          const paid = await this.storePort().casMarkWithdrawPaid(
            {
              withdrawId: withdrawObjectId,
              userId: before.user_id,
              chain: before.chain,
              currency: before.currency,
              amountNet: before.amount_net,
              address: before.address,
              set: {
                status: 'paid',
                tx_hash: canonicalTxHash,
                paid_by: actor.id,
                paid_at: new Date(),
              },
            },
            session,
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
          await this.storePort().recordAdminActivityInTx(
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
      if (err instanceof DuplicateKeyError) {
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
    const existing = await this.storePort().findWithdrawById(withdrawId);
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
    const before = await this.storePort().findWithdrawById(withdrawId);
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
        const primary = await this.storePort().casApproveWithdrawRequest(
          {
            withdrawId: withdrawObjectId,
            userId: before.user_id,
            payoutTxHash,
            set: {
              status: 'approved',
              approved_by: actor.id,
              approved_at: new Date(),
            },
          },
          session,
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
        await this.storePort().recordAdminActivityInTx(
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

    const existing = await this.storePort().findWithdrawById(withdrawId);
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
    command: string | { legacyEffectHash: string; since: Date },
  ): Promise<WithdrawDocument | null> {
    return this.storePort().findSpentWithdrawCommand(userId, command);
  }

  private async runSerializedWithdraw<T>(
    userId: string,
    work: (session: unknown, lockedUser: Record<string, unknown>) => Promise<T>,
  ): Promise<T> {
    return this.storePort().runSerializedWithdraw(userId, work);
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
    return this.storePort().rejectAccountClosurePayoutOnCancel(userId, source);
  }

  private async closureDeletionStillPending(
    userId: string,
    session: unknown,
  ): Promise<boolean> {
    return this.storePort().isClosureDeletionStillPending(userId, session);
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
    const user = await this.storePort().findUserById(id, 'full');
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
    // #3113 slice 2 / Call 4: the account-closure: key space is the server's.
    // Only the closure payout itself (options.accountClosure, never set by a
    // route) files under it, and it must always stay inside the closure key
    // family so the plan, lock guard, cancel and sweep all see every attempt.
    // Founder decisions: decision 17 (30 Oct 2026, the closure payout, one per
    // account as built in slice 1)
    // https://github.com/mygogocash/gogocash-monorepo/issues/3113#issuecomment-6517084746
    // and Call 4 Option A (re-file only after a rejected or returned attempt)
    // https://github.com/mygogocash/gogocash-monorepo/issues/3113#issuecomment-6858267911
    // recorded 11 Dec 2026:
    // https://github.com/mygogocash/gogocash-monorepo/issues/3113#issuecomment-7610671514
    if (options.accountClosure) {
      if (!isAccountClosurePayoutKey(idempotencyKey)) {
        throw new BadRequestException(
          'Account closure payouts must use an account-closure idempotency key.',
        );
      }
    } else {
      assertMemberIdempotencyKeyAllowed(idempotencyKey);
    }
    const currency = requireOneOf(
      String(createWithdrawDto.currency || 'THB')
        .trim()
        .toUpperCase(),
      ['THB', 'USD'] as const,
      'withdraw currency',
    );
    // Founder decision: #3113 decision 17 (30 Oct 2026), a closure files the
    // member's whole Confirmed THB balance as one fee-free bank withdrawal:
    // https://github.com/mygogocash/gogocash-monorepo/issues/3113#issuecomment-6517084746
    // (as built in slice 1:
    // https://github.com/mygogocash/gogocash-monorepo/issues/3113#issuecomment-6524219304).
    if (options.accountClosure && currency !== 'THB') {
      throw new BadRequestException(
        'Account closure payouts must be filed in THB.',
      );
    }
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
    const includeMyCashback =
      !options.accountClosure &&
      shouldAutoIncludeMyCashback(createWithdrawDto.include_mycashback);
    const idempotencyEffectHash = createHash('sha256')
      .update(
        JSON.stringify({
          account_name: accountName,
          account_number: accountNumber,
          amount_net: amountNet,
          bank_name: bankName,
          coupon_code: couponCode,
          currency,
          ...(includeMyCashback ? { include_mycashback: true } : {}),
        }),
      )
      .digest('hex');
    // The command this request's key names, for the read before the lock and
    // the one inside it (#5440): a supplied key by itself, and a legacy
    // request by its effect, for 24 hours. The `$type` lets the partial unique
    // index on (user_id, idempotency_key) serve the keyed read.
    const commandSelector = ():
      string | { legacyEffectHash: string; since: Date } =>
      suppliedIdempotencyKey
        ? suppliedIdempotencyKey
        : {
            legacyEffectHash: idempotencyEffectHash,
            since: new Date(Date.now() - 24 * 60 * 60 * 1000),
          };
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
    const spentCommand = await this.findSpentWithdrawCommand(
      id,
      commandSelector(),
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
    const lockedFx = await this.warmWithdrawRates(id);

    let command: {
      record: WithdrawDocument;
      replayed: boolean;
      companionAmount: number;
    };
    try {
      command = await this.runSerializedWithdraw(id, async (session) => {
        const existingCommand =
          await this.storePort().findWithdrawByIdempotencyKey(
            String(user._id),
            commandSelector(),
            session,
          );
        if (existingCommand) {
          refuseUnreplayable(existingCommand);
          return {
            record: existingCommand,
            replayed: true,
            companionAmount: 0,
          };
        }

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

        if (
          options.accountClosure &&
          (await this.storePort().hasBlockingAccountClosurePayout(
            String(user._id),
            ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
            session,
          ))
        ) {
          throw new ConflictException({
            statusCode: 409,
            code: ACCOUNT_CLOSURE_ALREADY_FILED,
            message:
              'An active or settled account-closure payout already exists for this account.',
          });
        }

        const unfixedReturns = (
          await this.storePort().findUnfixedReturnedTransfers(
            String(user._id),
            { selectOnlyAccountFields: true },
            session,
          )
        ).filter(isUnfixedReturnedParent);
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

        const fee = await this.storePort().findFeeRate();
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

        let balance: Awaited<ReturnType<WithdrawService['checkWithdraw']>>;
        if (options.accountClosure) {
          // A closure files the whole balance, so each locked balance read
          // must equal the plan, and each is compared before the upper-bound
          // refusal can answer. A balance that moved since planning, or
          // between the two reads, up or down, gets the retryable 409, so the
          // caller re-plans. Conversion approval and reversal do not take the
          // member lock, so the two reads can disagree. Filing the old amount
          // after a rise would leave money in a closing account; a drop must
          // re-plan too, not end as `insufficient_balance`. The second read
          // is the one the filing uses. Founder decision: #3113 decision 17
          // (30 Oct 2026), the whole Confirmed THB balance as one payout:
          // https://github.com/mygogocash/gogocash-monorepo/issues/3113#issuecomment-6517084746
          const assertWholeBalance = (read: { netAmountTHB?: unknown }) => {
            if (closurePayoutAmountThb(read.netAmountTHB) !== amountNet) {
              throw new ConflictException({
                statusCode: 409,
                code: ACCOUNT_CLOSURE_BALANCE_CHANGED,
                message:
                  'Available balance changed before the account-closure payout could be filed.',
              });
            }
          };
          assertWholeBalance(await this.checkWithdraw(id, HQ_ACCESS, lockedFx));
          balance = await this.assertWithinBalance(
            id,
            amountNet,
            currency,
            lockedFx,
            assertWholeBalance,
          );
        } else {
          await this.assertWithinBalance(id, amountNet, currency, lockedFx);
          balance = await this.checkWithdraw(id, HQ_ACCESS, lockedFx);
        }
        const availableBalance =
          currency === 'THB'
            ? Number(balance.netAmountTHB || 0)
            : Number(balance.netAmount || 0);

        let couponDoc: WithdrawFeeCouponDocument | null = null;
        let userRedemptionCount = 0;
        if (couponCodeRaw && couponCode) {
          couponDoc = await this.storePort().findWithdrawFeeCouponByCode(
            couponCode,
            session,
          );
          if (!couponDoc) {
            throw new HttpException({ message: 'Coupon code not found.' }, 400);
          }
          userRedemptionCount =
            await this.storePort().countWithdrawFeeCouponRedemptions(
              couponDoc._id,
              id,
              session,
            );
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

        const gogopassBenefit =
          couponDoc || options.accountClosure
            ? null
            : await this.resolveGoGoPassWithdrawalBenefit({
                userId: new Types.ObjectId(String(user._id)),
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

        if (options.accountClosure) {
          preview = {
            ...preview,
            discount: preview.base_fee,
            final_fee: 0,
            you_will_receive: amountNet,
          };
        }

        if (couponDoc) {
          const consumed = await this.storePort().consumeWithdrawFeeCoupon(
            couponDoc._id,
            Boolean(couponDoc.unlimited_quantity),
            session,
          );
          if (!consumed) {
            throw new HttpException(
              {
                message: couponDoc.unlimited_quantity
                  ? 'This coupon is disabled.'
                  : 'This coupon has no remaining uses.',
              },
              400,
            );
          }
        }

        const record = await this.storePort().createWithdrawRecord(
          {
            user_id: new Types.ObjectId(String(user._id)),
            market: this.denormalisedRowMarket(user),
            status: 'pending',
            address: '',
            account_name: accountName,
            bank_name: bankName,
            account_number: accountNumber,
            tx_hash: '',
            tx_hash_record: '',
            percent_fee: 0,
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
            ...(options.accountClosure ? { account_closure_payout: true } : {}),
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
          session,
        );

        if (couponDoc) {
          await this.storePort().createWithdrawFeeCouponRedemption(
            {
              coupon_id: couponDoc._id,
              user_id: new Types.ObjectId(String(user._id)),
              withdraw_id: record._id,
              code_snapshot: normalizeWithdrawFeeCouponCode(couponDoc.code),
              base_fee: preview.base_fee,
              discount_amount: preview.discount,
              final_fee: preview.final_fee,
            },
            session,
          );
        }
        if (gogopassBenefit) {
          await this.storePort().createGoGoPassBenefitRedemption(
            {
              user_id: new Types.ObjectId(String(user._id)),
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
            session,
          );
        }
        let companionAmount = 0;
        if (includeMyCashback) {
          const companion = await this.createGatedMyCashbackCompanion(
            id,
            new Types.ObjectId(String(user._id)),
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

        const actorLabel = options.accountClosure
          ? String(user._id)
          : (user.username as string | undefined) ||
            (user.email as string | undefined) ||
            String(user._id);
        await this.storePort().recordAdminActivityInTx(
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
                ? {
                    account_closure_payout: true,
                    closure_attempt: closurePayoutAttemptNumber(idempotencyKey),
                  }
                : {}),
            },
          },
          session,
        );
        if (couponDoc) {
          await this.storePort().recordAdminActivityInTx(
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
          await this.storePort().recordAdminActivityInTx(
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
    const user = await this.storePort().findUserById(id, 'full');
    if (!user) {
      throw new UnauthorizedException({ message: 'User not found' });
    }
    const page = Math.max(1, Math.trunc(Number(params.page)) || 1);
    const limit = Math.min(
      50,
      Math.max(1, Math.trunc(Number(params.limit)) || 10),
    );
    const skip = (page - 1) * limit;

    const { data, total, pending, approved, rejected } =
      await this.storePort().findWithdrawHistoryPage({
        userId: String(user._id),
        search: params.search,
        skip,
        limit,
      });
    const totalAmount = data.reduce(
      (acc, item) => acc + Number(item.amount_net ?? 0),
      0,
    );
    const dataall = { pending, approved, rejected };

    return {
      data: data.sort(
        (a, b) =>
          new Date(String(b.createdAt ?? 0)).getTime() -
          new Date(String(a.createdAt ?? 0)).getTime(),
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

    const user = await this.storePort().findUserById(
      authenticatedUserId.toString(),
      'full',
    );
    if (!user) {
      throw new UnauthorizedException({ message: 'User not found' });
    }
    // #4336 slice B2, privacy review L-P2: a closed (merged) account's token
    // can still pass the guard for up to 60 s after the merge (its session
    // cache). A bank account saved then would sit on an account nobody can
    // open, and no mover or sweep moves it. Refused as a money write to a
    // merged account is (409 MEMBER_ACCOUNT_MERGED), from a raw read of the
    // pointer (a hydrated row drops a malformed one).
    await this.storePort().refuseIfMemberMerged(String(user._id));
    // #1906 — refuse to persist a Thai fiat payout method for a market with no
    // fiat rail. Blocking only the withdrawal would still let a VN member save
    // a Thai bank account and believe it is a usable payout destination.
    assertPayoutRailAllowedForMarket(
      (user as { market?: string }).market,
      'bank',
      await this.payoutRailCountries(),
    );
    const dt = await this.storePort().createWithdrawMethod({
      userId: String(user._id),
      account_no: accountNo,
      account_name: createWithdrawMethod.account_name,
      bank_name: createWithdrawMethod.bank_name,
      bank_code: createWithdrawMethod.bank_code,
      is_default: createWithdrawMethod.is_default,
    });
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
    methodId: string,
    userId: string,
    patch: Partial<CreateWithdrawMethod>,
  ): Promise<{ fixedIds: string[]; unfixed: number }> {
    const none = { fixedIds: [] as string[], unfixed: 0 };
    const previous = (await this.storePort().findWithdrawMethodByIdAndOwner(
      methodId,
      userId,
    )) as {
      needs_update_at?: Date | null;
      account_no?: string;
      account_name?: string;
      bank_name?: string;
    } | null;
    if (!previous?.needs_update_at || !payoutAccountKey(previous.account_no)) {
      return none;
    }
    const rows = (
      await this.storePort().findUnfixedReturnedTransfers(userId)
    ).filter(
      (row) =>
        isUnfixedReturnedParent(row as never) &&
        isSamePayoutAccount(withdrawRowAccount(row as never), {
          accountNumber: previous.account_no,
          bankName: previous.bank_name,
        }),
    );
    const next = {
      account_number: String(patch.account_no ?? previous.account_no ?? ''),
      account_name: String(patch.account_name ?? previous.account_name ?? ''),
      bank_name: String(patch.bank_name ?? previous.bank_name ?? ''),
    };
    const fixedIds: string[] = [];
    let unfixed = 0;
    for (const row of rows) {
      if (payoutCorrectionSatisfiedBy(row, next)) {
        fixedIds.push(String(row._id));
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
    return this.storePort().findWithdrawMethodByIdAndOwner(id, userId);
  }

  async getMethodList(id: string) {
    const user = await this.storePort().findUserById(id, 'full');
    if (!user) {
      throw new UnauthorizedException({ message: 'User not found' });
    }
    return this.storePort().findUserWithdrawMethods(String(user._id), false);
  }

  // V-3: scope the delete to the owner so a member cannot delete another user's
  // saved payout method by guessing its _id (atomic findOneAndDelete).
  deleteMethodData(id: string, userId: string) {
    if (!isValidObjectId(id)) return null;
    return this.storePort().deleteWithdrawMethodByIdAndOwner(id, userId);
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
    const returnFix = identifiersChanged
      ? await this.returnedTransfersFixedBy(id, userId, patch)
      : { fixedIds: [] as string[], unfixed: 0 };
    const updated = await this.storePort().updateWithdrawMethodByIdAndOwner(
      id,
      userId,
      {
        ...patch,
        // The flag clears only when every return it stands for is fixed by
        // this edit, so the flag and the withdraw block never disagree.
        ...(identifiersChanged && returnFix.unfixed === 0
          ? { needs_update_at: null, needs_update_reason: null }
          : {}),
      },
    );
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
      await this.storePort().markReturnedTransfersFixed(
        userId,
        returnFix.fixedIds,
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

    const outcome = await this.storePort().correctPayoutDetailsInTx({
      userId: ownerId.toString(),
      accountNumber,
      accountName,
      bankName,
      ...(bankCode ? { bankCode } : {}),
      ...(methodId ? { methodId: methodId.toString() } : {}),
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
  }

  async adminAddRewardConversionForQuest(access: AdminGeoAccess = HQ_ACCESS) {
    assertMintingIsHq(access);
    const now = new Date();
    const questDate =
      await this.storePort().findDueLegacyRankQuestCandidate(now);

    if (!questDate) {
      // Paying nothing is the normal outcome of a daily run, not a fault.
      this.logger.debug(
        'No quest prize is due for adminAddRewardConversionForQuest',
      );
      // `false` lets the caller stop looping; every other exit paid a quest.
      return false;
    }
    const manifest = await this.storePort().findLegacyRewardManifest(
      legacyRewardManifestKey(String(questDate._id), 'rank'),
    );
    const questConfigChecksum = legacyQuestPayoutConfigChecksum(
      questDate as never,
    );
    if (questDate.legacy_payout_config_checksum !== questConfigChecksum) {
      throw new HttpException(
        { message: 'Legacy rank quest configuration checksum mismatch' },
        409,
      );
    }
    assertLegacyRewardManifest(
      manifest,
      String(questDate._id),
      'rank',
      Number(questDate.legacy_payout_reconciliation_version),
      questConfigChecksum,
    );
    const userReceivedReward = manifest.recipients;

    const questRewards = [
      ...((questDate as { rewards?: unknown[] }).rewards ?? []),
    ]
      .filter((item) => Number((item as { rank?: unknown })?.rank) >= 1)
      .sort(
        (a, b) =>
          Number((a as { rank?: unknown }).rank) -
          Number((b as { rank?: unknown }).rank),
      ) as Array<{ rank?: number; reward?: number; currency?: string }>;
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
    const startDate = new Date(questDate.start_date as string | Date);
    const endDate = new Date(questDate.end_date as string | Date);
    const rangeLabel = `${startDate.toLocaleDateString('en-CA')} - ${endDate.toLocaleDateString('en-CA')}`;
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
      const payoutKey = legacyRankPayoutKey(
        String(questDate._id),
        user.user_id,
        rank,
      );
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
        adv_sub1: rangeLabel,
        adv_sub2: `Reward Quest ${rangeLabel}`,
        adv_sub3: String(questDate._id ?? ''),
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

      await this.storePort().upsertLegacyRankConversion({
        payoutKey,
        data,
        expected: {
          questId: String(questDate._id),
          userId: String(user.user_id),
          rank,
          amount: Number(user.amount),
          currency: String(user.currency || 'THB'),
        },
      });
      list.push(data);
    }
    const completed = await this.storePort().completeLegacyRankQuestAndManifest(
      {
        manifestKey: manifest.manifest_key,
        manifestHash: manifest.manifest_hash,
        questConfigChecksum,
        questId: questDate._id,
      },
    );
    if (!completed) {
      throw new HttpException(
        { message: 'Legacy rank manifest completion fence was lost' },
        409,
      );
    }
    // Truthy: this run paid a quest, so the caller may look for another due one.
    return rewardList ?? true;
  }

  async createRewardList(
    payload: RequestCreateRewardList,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    assertMintingIsHq(access);
    return this.storePort().replaceQuestRewardList(payload.list);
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
        await this.storePort().recordConversionRewardRefusal({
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
    const userData = await this.storePort().findUserById(
      command.recipientId,
      'byId',
    );
    if (!userData) {
      throw new HttpException({ message: 'User not found' }, 400);
    }
    const userId = String(userData._id);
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
    return this.storePort().writeConversionRewardAsConversion({
      idempotencyKey,
      userId,
      data,
      expected,
      actor,
      command,
      idempotencyEffectHash,
      payload,
      questRank,
    });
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
    return this.storePort().grantRewardRecord({
      payload,
      userId,
      idempotencyKey,
      actor,
      expected,
      command: {
        rewardAmount: command.rewardAmount,
        rewardCurrency: command.rewardCurrency,
      },
      fields,
      notForOrder,
      amount,
    });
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

    const quest = await this.storePort().findQuestById(questId);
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
    const existingByRank =
      await this.storePort().findExistingQuestRankPrizeConversion({
        payoutKey,
        questId,
        rank,
        userId: reviewedUserId,
      });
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
