import {
  ConflictException,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import {
  CONVERSION_ORDER_NUMBER_KEYS_FIELD,
  Conversion,
} from 'src/withdraw/schemas/conversion.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { conversionRowMarket } from './conversion-row-market';
import { stampUpsizeMaxCapSnapshot } from 'src/withdraw/upsize-max-cap-snapshot';
import { cutMoney2 } from 'src/withdraw/cut-money';
import {
  PURCHASE_TERMS_SNAPSHOT_FIELDS,
  stampPurchaseTermsSnapshot,
} from 'src/withdraw/purchase-terms-snapshot';
import {
  CASHBACK_LOCK_FIELDS,
  type CashbackLockStage,
  isCashbackLockEnabled,
  lockConfirmedCashbackAndLog,
} from 'src/withdraw/cashback-lock';
import {
  type WriteFence,
  WriteFenceLostError,
  currentWriteFence,
} from 'src/common/scheduler-lock/scheduler-fence';
import { PARTNER_REVERSAL_ROW_FIELDS } from 'src/common/partner-reversal';
import {
  SYSTEM_FLAG_SOURCE,
  systemFlag,
} from 'src/common/transaction-flag-source';
import {
  PARTNER_REVERSAL_OPEN_CODE,
  PARTNER_REVERSAL_OPEN_MESSAGE,
  applyPartnerReversal,
  type PartnerReversalVerdict,
} from 'src/withdraw/partner-reversal-line';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';
import { upsizeMaxCapEnforceFromEnv } from 'src/withdraw/upsize-max-cap';
import { convertToUSDWithSource } from 'src/utils/helper';
import {
  INGEST_FX_PENDING_REASON,
  isLedgerCurrency,
  normalizeConversionCurrency,
  type PinnedIngestFx,
} from './conversion-currency-normalization';
import {
  enrichConversionWithUserId,
  isGuestAffSub,
  mergedConversionAttribution,
  parseUserIdFromAffSub1,
} from 'src/withdraw/conversion-user-id.util';
import {
  MergedAccountUnresolvedError,
  resolveMergedUserId,
  storedObjectId,
  type MergeLinkRow,
} from 'src/user/merged-account';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { amountBand } from '@gogocash/analytics-schema';
import { NotificationService } from 'src/notification/notification.service';
import {
  firstQueryValue,
  InvolvePostbackQuery,
  mapPostbackQueryToConversion,
  normalizeConversionStatus,
  sanitizePostbackQuery,
} from './involve-postback.mapper';
import {
  CONVERSION_UPDATE_RACED_REASON,
  ConversionLifecycleOptions,
  type ConversionLifecycleOutcome,
  QuestConversionLifecycleService,
} from 'src/quest-task-engine/conversion-lifecycle.service';
import { Deeplink, XTRA_CLICK_SOURCE } from './schemas/deeplink.schema';
import {
  applyAttributionQuarantine,
  applyCapCurrencyHold,
  applyCompensatedOrderHold,
  applyFlaggedProgrammeHold,
  applyPostbackIntegrityQuarantine,
  applyPostbackTrustQuarantine,
  CAP_CURRENCY_HOLD_FIELD,
  CAP_CURRENCY_MISMATCH_REASON,
  capCurrencyHoldOf,
  ORDER_COMPENSATED_REASON,
  POSTBACK_TRUST_QUARANTINE_REASONS,
  PREDATES_MINT_REASON,
  PROGRAMME_CASHBACK_NOT_ALLOWED_REASON,
  PROGRAMME_HOLD_FIELD,
  programmeHoldOf,
  programmeNoCashbackHoldEnabled,
  QUARANTINE_STATUS,
  UNATTRIBUTED_GUEST_REASON,
  UNATTRIBUTED_LINK_REASON,
  UNCONFIRMED_FIRST_APPROVAL_REASON,
  UNMATCHED_ATTRIBUTION_REASON,
} from './postback-attribution';
import {
  GototrackActivationEvent,
  GototrackActivationEventDocument,
  MANUAL_OFFER_ACTIVATION_SOURCE,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { ANALYTICS_SYSTEM_DISTINCT_ID } from 'src/withdraw/withdraw-analytics';
import { QuestProvisionalScoreCoordinator } from 'src/quest-provisional-score/quest-provisional-score.coordinator';
import { SponsorAttributionService } from 'src/sponsor/sponsor-attribution.service';
import { NetworkSource } from 'src/affiliate/affiliate-provider.interface';
import {
  capCurrencyGuardMode,
  type CapCurrencyGuardMode,
} from 'src/affiliate/cap-currency-guard';
import { canonicalConversionIdentity } from 'src/quest-task-engine/conversion-provider-identity';
import {
  type DerivedIdNetwork,
  isDerivedIdNetwork,
  isLegacyIdNetwork,
  legacyNetworkConversionId,
  networkConversionId,
} from 'src/affiliate/network-conversion-id';
import { TrackingTapService } from 'src/tracking-tap/tracking-tap.service';
import { tapOrderStateForStatus } from 'src/tracking-tap/tap-retention';
import { TAP_SNAPSHOT_FIELDS } from 'src/tracking-tap/tap-snapshot';
import {
  approvedConversionStatusMongoMatch,
  canonicalConversionStatus,
  isReleasableOriginalConversionStatus,
  isReleasableQuarantineReason,
  isRejectedConversionStatus,
  RELEASABLE_QUARANTINE_REASONS,
  type ReleasableQuarantineOriginalStatus,
} from 'src/common/conversion-status';
import {
  type PartnerStatusReceipt,
  partnerStatusWord,
} from 'src/common/partner-paid';
import {
  resolvePaidOnlyWithdrawFrom,
  waitsForPartnerPayment,
} from 'src/common/confirmed-conversion';
import {
  CLAIM_ATTACH_RAW_FIELDS,
  claimAttachRecordOf,
  claimAttachStateHash,
  MEMBER_CLAIM_ATTRIBUTION_SOURCE,
  type ClaimAttachRecord,
} from './claim-attach-unattributed';
import {
  AUTHORITATIVE_PULL_RELEASER,
  HOLD_RELEASE_FIELD,
  hasHoldReleaseField,
  holdReleaseOf,
  leftReviewableHold,
  type HoldReleaseReceipt,
} from './hold-release-receipt';
import {
  isLiveMember,
  isNoClickReceipt,
  mayAcceptNoClickOrder,
  NO_CLICK_MEMBER_PROJECTION,
  NO_CLICK_RECEIPT_SOURCE,
  noClickAcceptanceEnabled,
  noClickReceipt,
} from './no-click-acceptance';
import { FlaggedProgrammeHoldService } from './flagged-programme-hold.service';
import {
  HOLD_KEEP_FIELD,
  isHoldKept,
  NOT_KEPT_FILTER,
  type HoldKeepNoteChange,
  type HoldKeepRecord,
  type LegacyHoldKeep,
  withoutLegacyKeepStamp,
} from './hold-keep-record';
import { PROVIDER_SHOP_FIELDS, stampProviderShop } from './involve-shopee-shop';
import {
  PartnerOrderNoticeService,
  type RecordPartnerNoticeInput,
} from 'src/ops-alert/partner-order-notice.service';
import { INVOLVE_NOTICE_PARTNER } from 'src/ops-alert/partner-order-notice';
import { RejectionReasonService } from './rejection-reason.service';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import {
  ORDER_NUMBER_KEY_FIELDS,
  orderCompensationKeysFilter,
  orderNumberKeysOf,
} from 'src/admin/rewards/compensation-order';
import { orderNumberKeysAfterWrite } from 'src/withdraw/conversion-order-number-keys';

/**
 * SEC-9 — how far before the member's first tracking link a postback may be
 * dated before it is held. Involve sends zone-less local timestamps (parsed in
 * the server's zone, which is not Bangkok), and network clocks drift; a day
 * covers both while still catching a backdated purchase.
 */
const POSTBACK_MINT_CLOCK_SLACK_MS = 24 * 60 * 60 * 1000;

/**
 * Which `deeplinks.source` values count as a mint for a network. `source` must
 * be matched as "'involve' OR absent" for Involve — see {@link
 * ConversionIngestService.hasIssuedMint}. Null for a network we never mint for.
 *
 * #3111: an Impact mint writes a `source: 'impact'` receipt (impact.provider.ts),
 * so Impact counts like Optimise and AccessTrade.
 */
function mintSourceFilter(source: string): Record<string, unknown> | null {
  if (source === 'involve') {
    return {
      $or: [
        { source: 'involve' },
        { source: { $exists: false } },
        { source: XTRA_CLICK_SOURCE },
      ],
    };
  }
  return source === 'optimise' ||
    source === 'accesstrade' ||
    source === 'impact'
    ? { source }
    : null;
}

/** The release record `releaseQuarantinedAttribution` stamps on `raw`. */
const RELEASE_RECORD_FIELDS = [
  'released_at',
  'released_by',
  'released_from_status',
  'release_note',
] as const;

type ReleaseRecord = Partial<
  Record<(typeof RELEASE_RECORD_FIELDS)[number], unknown>
>;

/**
 * #5185 review round 1 (M1): the money fields a reviewed write (the release,
 * the claim attach) copies back from the row it read, with the type the
 * schema casts a filter value to. See `unchangedMoneyFilter`.
 */
const REVIEWED_WRITE_MONEY_FIELDS = [
  ['payout', 'number'],
  ['sale_amount', 'number'],
  ['currency', 'string'],
] as const;

/**
 * #5185 review round 1 (M1): equality on each money field the reviewed write
 * copies back, so a partner amount or currency change that lands between its
 * checks and its write is not overwritten by the stale copy: the write
 * matches nothing instead. A field the row lacks is not written back, so it
 * needs no clause. A value of another type (a legacy string amount, NaN) is
 * left out, because Mongoose casts the filter value to the schema type and
 * the equality could never match that row, which would refuse it for good.
 */
function unchangedMoneyFilter(
  stored: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    REVIEWED_WRITE_MONEY_FIELDS.flatMap(([field, type]) => {
      const value = stored[field];
      const comparable =
        type === 'number'
          ? typeof value === 'number' && Number.isFinite(value)
          : typeof value === 'string';
      return comparable ? [[field, value]] : [];
    }),
  );
}

/**
 * #5185 (#5740 review L4, review round 1 M1): the row the reviewed release
 * checked, as a clause of its write. Still held for the reason it read, with
 * no `hold_release` at all (a null or malformed one is closed too, as for the
 * Keep's write and the held screens: `hasHoldReleaseField`), still carrying
 * the original status the release restores, not waiting for a USD rate, and
 * with the same money it copies back. Two releases at once both pass the
 * checks, but only one write matches; and a network rejection that lands
 * during the click-proof read (it keeps the row held and sets
 * `raw.original_conversion_status: rejected`) is no longer overwritten by
 * the stale copy and paid.
 */
function releaseWriteGuard(
  stored: Record<string, unknown>,
  originalStatus: string,
): Record<string, unknown> {
  return {
    conversion_status: QUARANTINE_STATUS,
    flag_reason: stored.flag_reason,
    [HOLD_RELEASE_FIELD]: { $exists: false },
    'raw.original_conversion_status': originalStatus,
    ingest_fx_pending: { $ne: true },
    ...unchangedMoneyFilter(stored),
  };
}

/**
 * #5185 review round 1 (M1, the claim-attach half): the row the claim attach
 * checked, as a clause of its write: still held as an untagged link with no
 * other hold recorded, still carrying the original status it restores, not
 * waiting for a USD rate, not paid, and with the same money it copies back.
 * `user_id` and `attribution_source` need no clause: the lifecycle already
 * writes them only where the row has none.
 */
function claimAttachWriteGuard(
  stored: Record<string, unknown>,
  originalStatus: string,
): Record<string, unknown> {
  return {
    conversion_status: QUARANTINE_STATUS,
    flag_reason: UNATTRIBUTED_LINK_REASON,
    'raw.original_conversion_status': originalStatus,
    'raw.original_flag_reason': { $exists: false },
    ingest_fx_pending: { $ne: true },
    add_point: { $ne: true },
    ...unchangedMoneyFilter(stored),
  };
}

/**
 * The release's checks on the row itself, in its order. `stamp` names the
 * two answers recorded on the row (`persistReleaseRefusal`).
 */
type ReleaseRowCheck =
  | { releasable: true; originalStatus: string }
  | {
      releasable: false;
      reason: QuarantineReleaseRefusal;
      restored_status?: string;
      stamp?: 'original_status_not_releasable' | 'integrity_hold';
    };

/** The release's answer for a row check that refused. */
function releaseRefusalResult(
  check: Extract<ReleaseRowCheck, { releasable: false }>,
): QuarantineReleaseResult {
  return {
    released: false,
    reason: check.reason,
    ...(check.restored_status !== undefined
      ? { restored_status: check.restored_status }
      : {}),
  };
}

type StoredTrustState = {
  conversion_status?: unknown;
  flag_reason?: unknown;
  user_id?: unknown;
  aff_sub1?: unknown;
  hold_release?: unknown;
  // #3118 item 5: when the flagged-programme hold was first applied.
  programme_cashback_held_at?: unknown;
  // #5438 slice 2: when the cap-currency hold was first applied.
  cap_currency_held_at?: unknown;
  raw?: unknown;
  // #3114: the order fields orderNumberKeysOf reads (ORDER_NUMBER_KEY_FIELDS).
  conversion_id?: unknown;
  provider_conversion_id?: unknown;
  merchant_id?: unknown;
  offer_name?: unknown;
  adv_sub1?: unknown;
  adv_sub2?: unknown;
  adv_sub3?: unknown;
  adv_sub4?: unknown;
  adv_sub5?: unknown;
  quest_synthetic_reward?: unknown;
  reward_idempotency_key?: unknown;
  quest_payout_key?: unknown;
};

/**
 * #3133 F3: how far an Optimise, AccessTrade or Impact postback got, for its
 * notice log row. Only `upsertFromNetworkPostback` passes one; the pull never
 * does.
 */
interface NetworkNoticeTrail {
  /** `save` from the write onwards; a throw before it is a lookup failure. */
  phase: 'lookup' | 'save';
  /** Set only when the notice was skipped on purpose, never on a failure. */
  dropped?:
    | 'released_row_postback'
    | 'partner_reversal_refused'
    | 'impact_notice_without_mint';
}

/**
 * #3107: the lifecycle's verdict on one write, filled in place by
 * `storeConversion` for a caller that acts on it after the write.
 * `upsertFromPostback` passes one, for its tracked notice and its notice-log
 * row, and `upsertWithAttributionReceipt` for the Optimise and AccessTrade
 * notice-log row; every other caller reads the returned payload as before. One
 * object per call, so concurrent postbacks never share a verdict. It stays
 * empty when nothing was written (a refusal returns null before any write).
 */
interface ConversionWriteReceipt {
  outcome?: ConversionLifecycleOutcome['outcome'];
  /**
   * #3107 D3-B: true when the take-back line refused this notice
   * (`applyPartnerReversal`), so nothing of it was written. The postback
   * handlers note it as dropped (`partner_reversal_refused`), not saved.
   */
  partnerReversalRefused?: boolean;
}

/**
 * #3114: the hold a stored row carries, read back so a later write keeps it, or
 * null when the stored row is not held. A row is held when it is quarantined and
 * either flagged `order_compensated` or carries the compensation on `raw`: a row
 * held for an out-of-range amount keeps its own reason (applyCompensatedOrderHold).
 * A held row with no recorded adjustment id is still held: a missing field must
 * never release it.
 */
function heldCompensationOf(
  stored: StoredTrustState | null,
): { adjustmentId: string | null; compensatedAt: string | null } | null {
  if (
    !stored ||
    canonicalConversionStatus(stored.conversion_status) !== QUARANTINE_STATUS
  ) {
    return null;
  }
  const raw =
    stored.raw && typeof stored.raw === 'object'
      ? (stored.raw as Record<string, unknown>)
      : {};
  const adjustmentId =
    typeof raw.compensation_adjustment_id === 'string'
      ? raw.compensation_adjustment_id
      : null;
  if (
    adjustmentId === null &&
    stored.flag_reason !== ORDER_COMPENSATED_REASON
  ) {
    return null;
  }
  return {
    adjustmentId,
    compensatedAt:
      typeof raw.compensated_at === 'string' ? raw.compensated_at : null,
  };
}

/**
 * The forensic copy of a stored row's release, read from `raw`, or null when
 * there is none. It is carried forward exactly as before, so a revert still sees
 * the release. It never decides anything: a partner payload can write `raw`, and
 * the decision is the receipt (`holdReleaseOf`, hold-release-receipt.ts, #3108).
 */
function rawReleaseCopyOf(
  existing: StoredTrustState | null,
): ReleaseRecord | null {
  const raw =
    existing?.raw && typeof existing.raw === 'object'
      ? (existing.raw as Record<string, unknown>)
      : null;
  if (!raw || raw.released_at === undefined) return null;
  return Object.fromEntries(
    RELEASE_RECORD_FIELDS.filter((field) => raw[field] !== undefined).map(
      (field) => [field, raw[field]],
    ),
  );
}

/**
 * Carry a release record onto the payload's `raw`. The lifecycle writer
 * replaces `raw` wholesale, so a record left behind is a release forgotten.
 */
function withReviewedRelease(
  payload: Record<string, unknown>,
  release: ReleaseRecord | null,
): Record<string, unknown> {
  if (!release) return payload;
  const raw =
    payload.raw &&
    typeof payload.raw === 'object' &&
    !Array.isArray(payload.raw)
      ? (payload.raw as Record<string, unknown>)
      : {};
  return { ...payload, raw: { ...raw, ...release } };
}

/**
 * Carry a claim-attach's forensic record onto a re-read's `raw` (#3103). The
 * writer replaces `raw` wholesale; the stored values win over any same-named
 * partner keys. The decision itself lives in `attribution_source` and
 * `user_id`, which the lifecycle keeps on its own.
 */
function withMemberClaimRecord(
  payload: Record<string, unknown>,
  attachment: MemberClaimAttachment | null,
): Record<string, unknown> {
  if (!attachment) return payload;
  const raw =
    payload.raw &&
    typeof payload.raw === 'object' &&
    !Array.isArray(payload.raw)
      ? (payload.raw as Record<string, unknown>)
      : {};
  return { ...payload, raw: { ...raw, ...attachment.record } };
}

/**
 * Phase D — Involve echoes back the aff_sub2 we stamp on the click as the
 * activation event's ObjectId. Anything else is either legacy click data or a
 * garbage claim; only the 24-hex shape is worth a lookup.
 */
const OBJECT_ID_HEX_24 = /^[0-9a-fA-F]{24}$/;

/**
 * #1912 — why an ingest-time pricing refusal happened. The two cases need
 * OPPOSITE answers on a postback:
 *
 * - `retryable` — no USD rate was available (FX outage or a cold cache on a
 *   currency the provider does serve). The identical payload prices fine once
 *   the rate returns, so the provider must re-send it. ACKing 200 here is how
 *   a real, earned conversion disappears for good. #3097: partner postbacks
 *   and pulls no longer refuse on this — they store the row as pending in its
 *   original currency (`canDeferUnpricedIngest`). It remains for the admin
 *   lane and for a row that was already priced.
 * - `permanent` — a monetary field is not a number. No amount of retrying
 *   fixes a malformed payload, so keep the 200 and let the provider stop
 *   hammering a row that can never succeed.
 */
export type IngestPricingRefusal = 'retryable' | 'permanent';

/**
 * Mirrors `CONVERTIBLE_AMOUNT_FIELDS` in `conversion-currency-normalization.ts`
 * (private there). These are the fields the normalizer refuses on when they
 * are present but non-numeric.
 */
const CONVERTIBLE_AMOUNT_FIELDS = [
  'payout',
  'sale_amount',
  'base_payout',
  'bonus_payout',
] as const;

/**
 * A non-numeric monetary field can never be priced, whatever the FX cache
 * later does — so it classifies `permanent` even when the rate lookup is what
 * happened to fail first. Permanent beats retryable, never the reverse: the
 * cost of being wrong that way is one delayed row, not an infinite retry loop
 * over a payload that will always be garbage.
 */
function classifyPricingRefusal(
  conversion: Record<string, unknown>,
): IngestPricingRefusal {
  for (const field of CONVERTIBLE_AMOUNT_FIELDS) {
    const raw = conversion[field];
    if (raw === undefined || raw === null) continue;
    if (!Number.isFinite(Number(raw))) return 'permanent';
  }
  return 'retryable';
}

/**
 * Result of `priceConversionForLedger`: a priced row, or a typed refusal.
 * String discriminant to mirror `ConversionCurrencyNormalization`'s `outcome`.
 */
type LedgerPricing<T> =
  | {
      outcome: 'priced';
      priced: T;
      /**
       * #3097 — the stored row was waiting for a rate and this write prices
       * it. Its credit side effects were skipped while it waited, so this
       * write owns them even when the status did not move.
       */
      pricedFromFxPending?: boolean;
    }
  | { outcome: 'refused'; refusal: IngestPricingRefusal };

/** #3097 — what the pricing step reads back from an already-stored row. */
type StoredIngestFx = PinnedIngestFx & {
  flagged?: unknown;
  flag_reason?: unknown;
};

/**
 * #3097 — may a row with no usable USD rate be stored as pending in its
 * original currency instead of refused?
 *
 * Only for partner orders (real-time postbacks and the scheduled pulls), where
 * refusing loses the order: a postback is ACKed and never re-sent, and a pull
 * stops re-reading it once it leaves the window. The admin lane keeps the
 * refusal, because the operator sees it and can retry, and nothing would ever
 * re-price an admin row left waiting.
 *
 * And only when there is no stored row yet, or the stored row is itself still
 * waiting. A row that was already priced is left exactly as it is — replacing
 * a valued (possibly approved) row with an unvalued pending one would take
 * money a member can already see back out of their balance.
 */
function canDeferUnpricedIngest(
  adapter: ConversionLifecycleOptions['adapter'],
  existing: StoredIngestFx | null,
): boolean {
  if (adapter !== 'postback' && adapter !== 'authoritative_pull') return false;
  return existing === null || existing.ingest_fx_pending === true;
}

/** aff_sub1 resolved a user, aff_sub2 resolved an activation, and they
 * belong to DIFFERENT users. That is a replay (someone else's activation id
 * on your click) — never credit. Kept apart from UNMATCHED_ATTRIBUTION_REASON
 * because that reason is "we never minted for this user", which is a
 * different ops follow-up. */
const ACTIVATION_USER_MISMATCH_REASON = 'activation_user_mismatch';
const MANUAL_ACTIVATION_IDENTITY_MISMATCH_REASON =
  'manual_activation_identity_mismatch';
const MANUAL_ACTIVATION_EXPIRED_REASON = 'manual_activation_expired';
const ACTIVATION_RECEIPT_UNRESOLVED_REASON = 'activation_receipt_unresolved';
const MANUAL_ACTIVATION_RECEIPT_REQUIRED_REASON =
  'manual_activation_receipt_required';
const INTERNAL_ATTRIBUTION_FIELDS = [
  'activation_event_id',
  'attribution_source',
  'catalog_offer_id',
  'catalog_offer_source',
  'catalog_max_cap',
  'catalog_currency',
  'catalog_policy_version',
  'user_id',
  // #4336 review round 1 money M3: the merge pin decides who the inviter
  // bonus is for. Only `forwardMergedOwner` (and the merge itself) sets it.
  'merged_from_user_id',
  // #2845: the upsize Max cap decision is ours, written once after ingest by
  // `stampUpsizeMaxCapSnapshot`. No feed or replay may set or overwrite it.
  'upsize_window_matched',
  'upsize_max_cap_snapshot',
  'upsize_snapshot_at',
  // #3106: the purchase-time brand terms are ours, written once after the
  // first write by `stampPurchaseTermsSnapshot`. A feed that could set them
  // could set its own fee.
  ...PURCHASE_TERMS_SNAPSHOT_FIELDS,
  // #3106: the locked member cashback is ours, written once by
  // `lockConfirmedCashback` when the order is Confirmed. A feed that could set
  // it could set its own cashback.
  ...CASHBACK_LOCK_FIELDS,
  // #3109: the tap snapshot is ours, copied by `stampTapSnapshot` from the tap
  // record that `aff_sub3` names. No feed or replay may set it directly.
  ...TAP_SNAPSHOT_FIELDS,
  // #3131 — the reason type is ours, set by `RejectionReasonService` from the
  // partner's note. The note stays in `affiliate_remarks`; a feed must never
  // choose the type itself.
  'rejection_reason_type',
  // #2835: Shopee's shop on an Involve Shopee TH order is ours, copied once
  // from `adv_sub5` by `stampProviderShop`. A feed or a replay that could set
  // it could rewrite a shop already stored.
  ...PROVIDER_SHOP_FIELDS,
  // #3108: the release receipt is ours, written by the reviewed release and by
  // the authoritative pull's SEC-9 confirmation. A feed that could set it could
  // release its own hold.
  HOLD_RELEASE_FIELD,
  // #5218: the Keep record is ours, written only by `recordQuarantineKeep`. A
  // feed that could set it could turn Keep off; one that could clear it could
  // open a second Keep.
  HOLD_KEEP_FIELD,
  // #3118 item 5: the flagged-programme hold time is ours, written once by
  // `holdFlaggedProgrammeOrder`. A feed that could clear it could lift its
  // own hold.
  PROGRAMME_HOLD_FIELD,
  // #5438 slice 2: the cap-currency hold time is ours too, written once by
  // `holdCapCurrencyOrder`. A feed that could clear it could lift its own
  // hold.
  CAP_CURRENCY_HOLD_FIELD,
  // #3484: the partner word and the paid time are ours, written by
  // `recordPartnerStatus` from the word the ingest read before the fold. A feed
  // that could set them could mark its own order as paid.
  // #3107: the approval time is ours too, written by `recordApprovedTime` and,
  // with the status they restore, by a reviewed release or claim-attach
  // (`reviewedApprovalStamp`); a feed that could set it could date its own
  // approval before the paid-only cut-over.
  'partner_status',
  'partner_paid_at',
  'partner_approved_at',
  // #3107 D3-B: the take-back marker is ours, written by `applyPartnerReversal`
  // after the take-back line. A feed that could set it could open or close its
  // own take-back.
  ...PARTNER_REVERSAL_ROW_FIELDS,
  // #3132: the order-number keys are ours, computed by `stampOrderNumberKeys`
  // from the row's own order fields. A feed that could set them could make an
  // order findable under a number it does not name.
  'order_number_keys',
  // #5305: what an admin's note was written for is ours, written only by the
  // admin flag route. (`flag_source` is kept apart below: a feed may never
  // name a flag an admin's, but the system's own stamp must survive.)
  'admin_flag_reason_flagged',
  // `market` is deliberately NOT stripped here. It cannot be injected: both
  // postback lanes build their payload through `mapPostbackQueryToConversion`,
  // an explicit field whitelist, and the admin lane builds its payload
  // server-side. Stripping it would instead break the admin re-approval sweep
  // (tasks.service.ts), which REPLAYS a row we already wrote — it would
  // re-derive the market on every pass and re-file an old conversion if the
  // account has since moved market, violating the per-row immutability the
  // stamp promises.
] as const;

/**
 * #5862 W-1: the lifecycle adapters that replay a row we stored ourselves (the
 * admin re-approval sweep, a manual admin row), never a partner's payload.
 * Every other adapter, and none, is a partner lane: its `raw` loses the Keep
 * stamp (`withoutLegacyKeepStamp`), so a new partner lane is covered too.
 */
const INTERNAL_REPLAY_ADAPTERS: ReadonlySet<string> = new Set([
  'admin',
  'break_glass',
  'reconciliation',
] satisfies ConversionLifecycleOptions['adapter'][]);

/**
 * Removes every field a feed must not set: the internal attribution list above,
 * and any `referral_bonus_*` field (#3484). The referral bonus row is minted by
 * GoGoCash only, so a feed cannot name or price one.
 *
 * #5305: `flag_source` too, unless it is the system's own stamp. A feed that
 * could say `admin` could make a system hold one an admin may remove. The
 * system's stamp stays: the Involve postback mapper's soft flags write it
 * before this runs, and the guards between the two strips write it again. A
 * row replayed from storage (the admin re-approval sweep) keeps its stored
 * stamp either way: an `admin` stamp is simply not rewritten. Saying
 * `system` only keeps a hold, as a feed's own flag already does.
 */
function stripInternalAttributionFields(
  conversion: Record<string, unknown>,
): void {
  for (const field of INTERNAL_ATTRIBUTION_FIELDS) {
    delete conversion[field];
  }
  for (const key of Object.keys(conversion)) {
    if (key.startsWith('referral_bonus_')) delete conversion[key];
  }
  if (conversion.flag_source !== SYSTEM_FLAG_SOURCE) {
    delete conversion.flag_source;
  }
}

/**
 * Outcomes after which the stored row carries the partner's word (#3484): the
 * write kept this notice, so the stored status is the notice's own. #3107: the
 * postback's tracked notice is sent only after one of them.
 */
const PARTNER_WORD_WRITTEN_OUTCOMES: ReadonlySet<string> = new Set([
  'applied',
  'legacy_applied',
  'duplicate',
]);

type LockLogger = Pick<Logger, 'log' | 'warn'>;

/**
 * #6358 Part 2 A3: log lines held until the transaction they describe has
 * committed, so a retried attempt or an aborted one logs nothing.
 */
function heldLogLines(): LockLogger & {
  clear(): void;
  flushTo(logger: LockLogger): void;
} {
  const lines: Array<{ level: 'log' | 'warn'; message: unknown }> = [];
  return {
    log: (message: unknown) => {
      lines.push({ level: 'log', message });
    },
    warn: (message: unknown) => {
      lines.push({ level: 'warn', message });
    },
    clear: () => {
      lines.length = 0;
    },
    flushTo: (logger: LockLogger) => {
      for (const line of lines.splice(0)) logger[line.level](line.message);
    },
  };
}

/**
 * #3107 D3: true when this lifecycle write moved the row into approved. The
 * legacy path reports `legacy_applied` only for a new row or a status change.
 * The v2 path names `from_status` only once the row's lifecycle is initialized,
 * so a new row, and the first v2 write over a pre-v2 row, names none; the caller
 * stamps such an `applied` only when this ingest first stored the row. A
 * duplicate never counts, so a row approved before the stamp existed is never
 * stamped by a later re-read.
 */
function movedIntoApproved(
  outcome: ConversionLifecycleOutcome,
  stored: Record<string, unknown>,
): boolean {
  if (outcome.outcome === 'legacy_applied') {
    return canonicalConversionStatus(stored.conversion_status) === 'approved';
  }
  if (outcome.outcome === 'applied') {
    return (
      canonicalConversionStatus(
        outcome.to_status ?? stored.conversion_status,
      ) === 'approved' &&
      canonicalConversionStatus(outcome.from_status) !== 'approved'
    );
  }
  return false;
}

/**
 * #3107 D36 (founder decision): only the daily pull approves. The order-notice
 * log reason for an Involve postback that would have approved an order we
 * store, or recorded the partner's `paid` word for one, and so wrote nothing.
 */
const POSTBACK_AWAITS_PULL_REASON = 'postback_awaits_pull';

/**
 * #3107 (#4483 follow-up 3): the order-notice log reason for an Involve
 * postback that would have rewritten an order we already store as approved,
 * and so wrote nothing.
 */
const POSTBACK_ON_APPROVED_ORDER_REASON = 'postback_on_approved_order';

/**
 * #3107 D3-B: the order-notice log reason for a partner reversal the take-back
 * line refused (`applyPartnerReversal`): its line stands for it, so the notice
 * wrote nothing.
 */
const PARTNER_REVERSAL_REFUSED_REASON = 'partner_reversal_refused';

/**
 * #3107 (#4483 follow-up 3): true when an Involve postback must change nothing
 * because the order we store is already approved (a legacy `paid` row
 * included) and the postback keeps it approved. Such a postback could only
 * rewrite what the order pays (payout, sale amount, currency), its purchase
 * time, its flag and its partner word, and it is as easy to forge as an
 * approval, so, as with D36, those changes wait for the authenticated daily
 * pull, which applies Involve's own figures. A postback that rejects the order
 * still lands (decision B), and one that would move it back to pending or a
 * hold goes on to the lifecycle's forward-only guard, which refuses it.
 * Checked after `postbackAwaitsPull`, so Involve's `paid` word on an approved
 * order is still noted as `postback_awaits_pull`.
 *
 * Brake: the D36 brake, `INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED=false` (that
 * literal string only), restores the earlier rule. Read on every postback.
 */
function postbackKeepsApprovedOrder(
  stored: StoredTrustState | null,
  incomingStatus: unknown,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!stored) return false;
  if (env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED === 'false') return false;
  return (
    canonicalConversionStatus(stored.conversion_status) === 'approved' &&
    canonicalConversionStatus(incomingStatus) === 'approved'
  );
}

/**
 * #3107 D36: true when an Involve postback must change nothing and wait for the
 * authenticated daily pull. A postback carries one shared token and is easier
 * to forge than our own pull of the partner's API, so for an order we already
 * store it may no longer:
 *  - move it to approved (from pending, processing, a hold, rejected or a blank
 *    status), or
 *  - carry Involve's `paid` word, which sets the partner-paid signal
 *    (`partner_status`, `partner_paid_at`) that paid-only withdrawals and the
 *    referral bonus release money on.
 * A first-seen order is not judged here: it is stored, and a first-seen
 * approval is held by SEC-9 (`unconfirmed_first_approval`) until the pull
 * confirms it. A notice that keeps the order open, rejects it, or that an
 * earlier guard holds (`incomingStatus` is then `quarantined`) is written as
 * before.
 *
 * Brake: `INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED=false` (that literal string
 * only) restores the earlier rule. Read on every postback.
 */
function postbackAwaitsPull(
  stored: StoredTrustState | null,
  incomingStatus: unknown,
  partnerWord: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!stored) return false;
  if (env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED === 'false') return false;
  if (partnerWord === 'paid') return true;
  return (
    canonicalConversionStatus(incomingStatus) === 'approved' &&
    canonicalConversionStatus(stored.conversion_status) !== 'approved'
  );
}

/**
 * #3107 D3: the approval time a reviewed hold release or claim-attach writes
 * in the same lifecycle write as the status it restores. The member first sees
 * such an order as approved at that moment, so it is dated then: an order
 * bought before the paid-only cut-over and released after it waits for the
 * partner's payment like any order approved after it. Written only when the
 * restored status is approved and the row stores no approval time (absent or
 * null, the test `recordApprovedTime`'s filter makes); a stored time is kept,
 * so the stamp stays write-once. In the status write itself, a later failure
 * (the audit callback, the score) cannot leave the approved row unstamped, and
 * a release or attach refused or replayed before that write writes nothing.
 */
function reviewedApprovalStamp(
  stored: Record<string, unknown>,
  restoredStatus: string,
  at: Date,
): { partner_approved_at?: Date } {
  if (canonicalConversionStatus(restoredStatus) !== 'approved') return {};
  if (
    stored.partner_approved_at !== undefined &&
    stored.partner_approved_at !== null
  ) {
    return {};
  }
  return { partner_approved_at: at };
}

/**
 * The partner's own status word for one ingest, read before the paid -> approved
 * fold (#3484). An Involve pull passes the provider object, so its
 * `conversion_status` is the word. The AccessTrade and Optimise mappers fold
 * `conversion_status`, but keep the provider's own status in `raw`, the same
 * key they read. Other networks record no word.
 */
function partnerReceiptOf(
  conversion: Record<string, unknown>,
  network: NetworkSource,
): PartnerStatusReceipt | null {
  let word: string | undefined;
  if (network === 'involve') {
    word = partnerStatusWord(conversion.conversion_status);
  } else if (network === 'accesstrade' || network === 'optimise') {
    const raw = conversion.raw;
    const fields =
      raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    word = partnerStatusWord(fields.status ?? fields.conversion_status);
  }
  return word === undefined ? null : { network, word };
}

type ManualCatalogPolicy = {
  catalog_offer_id: number;
  catalog_offer_source: 'manual';
  catalog_max_cap: number;
  catalog_currency: string;
  catalog_policy_version: number;
};

type ManualOfferActivationIdentity = ManualCatalogPolicy & {
  _id: Types.ObjectId;
  offer_id: number;
  provider_offer_id: number;
  provider_merchant_id: number;
};

function resolveManualCatalogPolicy(
  value: Record<string, unknown>,
): ManualCatalogPolicy | null {
  const catalogOfferId = Number(value.catalog_offer_id);
  const catalogMaxCap = Number(value.catalog_max_cap);
  const catalogCurrency = String(value.catalog_currency ?? '')
    .trim()
    .toUpperCase();
  const catalogPolicyVersion = Number(value.catalog_policy_version);
  if (
    !Number.isSafeInteger(catalogOfferId) ||
    catalogOfferId <= 0 ||
    value.catalog_offer_source !== 'manual' ||
    !Number.isFinite(catalogMaxCap) ||
    catalogMaxCap < 0 ||
    !/^[A-Z]{3,8}$/.test(catalogCurrency) ||
    !Number.isSafeInteger(catalogPolicyVersion) ||
    catalogPolicyVersion <= 0
  ) {
    return null;
  }
  return {
    catalog_offer_id: catalogOfferId,
    catalog_offer_source: 'manual',
    catalog_max_cap: catalogMaxCap,
    catalog_currency: catalogCurrency,
    catalog_policy_version: catalogPolicyVersion,
  };
}

export type QuarantineReleaseRefusal =
  | 'reviewer_required'
  | 'lifecycle_unavailable'
  | 'not_found'
  | 'already_released'
  | 'not_quarantined'
  // #3097 — still waiting for a USD rate; its amounts are not ledger money yet.
  | 'fx_pending'
  | 'wrong_flag_reason'
  | 'original_status_missing'
  | 'original_status_not_releasable'
  // #3484 S1 review L6 — the restored row would be quarantined again by the same
  // integrity guard the claim-attach runs (a forged quest or referral-bonus name).
  | 'integrity_hold'
  // #3118: the flagged-programme hold switch is on and the order carries the
  // hold time, so it waits for that hold's own review. Not recorded on the row.
  | 'programme_hold'
  // #5438 slice 2: PROGRAM_CAP_CURRENCY_GUARD_ENABLED is 1 or dry-run and
  // the order carries the cap-currency hold time. Not recorded on the row.
  | 'cap_currency_hold'
  // #5185 (founder decision, 7 Nov 2026): the caller could not read the
  // row's click proof (`clickProofReadable`). Not recorded on the row, so a
  // re-read that works releases it.
  | 'click_proof_unread'
  | 'lifecycle_quarantined'
  | 'lifecycle_rejected';

export type QuarantineReleaseResult =
  | {
      released: true;
      conversion_id: string;
      restored_status: string;
      lifecycle_outcome: string;
    }
  | {
      released: false;
      reason: QuarantineReleaseRefusal;
      restored_status?: string;
    };

/**
 * Why a claim-attach (#3103) did not happen. Each one is an answer about this
 * row or member, reported to the operator rather than thrown.
 */
export type ClaimAttachRefusal =
  | 'reviewer_required'
  | 'reason_required'
  | 'idempotency_key_required'
  | 'user_id_invalid'
  | 'lifecycle_unavailable'
  | 'not_found'
  | 'not_involve'
  // More than one stored row answers to this conversion id; the legacy
  // lifecycle path addresses Involve rows by that id alone.
  | 'ambiguous_conversion_id'
  | 'already_attached'
  | 'already_attached_other_user'
  | 'not_quarantined'
  | 'wrong_flag_reason'
  | 'already_has_member'
  | 'already_paid'
  // #3097 — still waiting for a USD rate; its amounts are not ledger money yet.
  | 'fx_pending'
  // The hold replaced another machine verdict (raw.original_flag_reason).
  | 'other_hold_recorded'
  | 'original_status_missing'
  | 'original_status_not_releasable'
  // Restoring the status would trip the amount / forged-name integrity guard.
  | 'integrity_hold'
  // #3118: the flagged-programme hold switch is on and the order carries the
  // hold time, so it waits for that hold's own review.
  | 'programme_hold'
  // #5438 slice 2: PROGRAM_CAP_CURRENCY_GUARD_ENABLED is 1 or dry-run and
  // the order carries the cap-currency hold time.
  | 'cap_currency_hold'
  | 'user_not_found'
  | 'user_disabled'
  | 'user_deletion_pending'
  | 'preview_stale'
  | 'lifecycle_quarantined'
  | 'lifecycle_rejected'
  // #3114: the member was compensated for this order, so it is already paid.
  | 'order_compensated';

/** The part of a conversion a claim-attach changes, before and after. */
export type ClaimAttachSnapshot = {
  conversion_status: string | null;
  flag_reason: string | null;
  flagged: boolean;
  user_id: string | null;
  attribution_source: string | null;
  market: string | null;
};

export type ClaimAttachChange = {
  before: ClaimAttachSnapshot;
  after: ClaimAttachSnapshot;
};

export type ClaimAttachPreview =
  | ({
      attachable: true;
      conversion_id: string;
      user_id: string;
      restored_status: ReleasableQuarantineOriginalStatus;
      /** What the operator compares with the member's claim. */
      evidence: {
        offer_id: unknown;
        offer_name: unknown;
        currency: unknown;
        sale_amount: unknown;
        payout: unknown;
        datetime_conversion: unknown;
        merchant_order_refs: string[];
      };
      /** Fingerprint of every input to this decision; see claimAttachStateHash. */
      state_hash: string;
    } & ClaimAttachChange)
  | {
      attachable: false;
      conversion_id: string;
      reason: ClaimAttachRefusal;
      user_id?: string;
      restored_status?: string;
    };

export type ClaimAttachResult =
  | {
      attached: true;
      /** True when this idempotency key already attached the row. */
      replayed: boolean;
      conversion_id: string;
      user_id: string;
      restored_status: string;
    }
  | {
      attached: false;
      reason: ClaimAttachRefusal;
      user_id?: string;
      restored_status?: string;
    };

type ClaimAttachMember = {
  _id?: unknown;
  market?: unknown;
  disabled?: unknown;
  deletion_requested_at?: unknown;
};

/** A stored claim-attach an Involve re-read must keep (see #3103). */
type MemberClaimAttachment = {
  userId: string;
  record: ClaimAttachRecord;
};

/** Markers that a row's money already reached a member. */
const PAID_OUT_MARKERS = [
  'legacy_point_payout_key',
  'legacy_point_reconciled_at',
  'quest_payout_key',
  'referral_bonus_payout_key',
] as const;

/** Stored order references shown next to the claim's order number. */
const MERCHANT_ORDER_REF_FIELDS = [
  'adv_sub1',
  'adv_sub2',
  'adv_sub3',
  'adv_sub4',
  'adv_sub5',
] as const;

function nullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function storedUserIdOf(row: Record<string, unknown>): string | null {
  const direct =
    row.user_id === undefined || row.user_id === null
      ? ''
      : String(row.user_id).trim();
  if (direct) return direct;
  return parseUserIdFromAffSub1(
    typeof row.aff_sub1 === 'string' ? row.aff_sub1 : undefined,
  );
}

function claimAttachSnapshotOf(
  row: Record<string, unknown>,
): ClaimAttachSnapshot {
  return {
    conversion_status: nullableString(row.conversion_status),
    flag_reason: nullableString(row.flag_reason),
    flagged: row.flagged === true,
    user_id: storedUserIdOf(row),
    attribution_source: nullableString(row.attribution_source),
    market: nullableString(row.market),
  };
}

function rawOf(row: Record<string, unknown>): Record<string, unknown> {
  return row.raw && typeof row.raw === 'object' && !Array.isArray(row.raw)
    ? (row.raw as Record<string, unknown>)
    : {};
}

/** The member a stored row was claim-attached to, or null. */
function memberClaimUserOf(row: Record<string, unknown>): string | null {
  if (row.attribution_source !== MEMBER_CLAIM_ATTRIBUTION_SOURCE) return null;
  const userId =
    row.user_id === undefined || row.user_id === null
      ? ''
      : String(row.user_id).trim().toLowerCase();
  return OBJECT_ID_HEX_24.test(userId) ? userId : null;
}

/**
 * The claim attach's answer for a row a claim attach already gave a member:
 * another member's (`already_attached_other_user`), a replay of this same
 * request (same idempotency key), or `already_attached`. Null when the row
 * has no claim-attached member. Read before the attach's checks, and again
 * on the row as it is now when its write matched nothing (#5185 review
 * round 1, M1), so a double press that lost replays the first answer.
 */
function claimAttachAnswerForAttachedRow(
  stored: Record<string, unknown>,
  conversionId: string,
  userId: string,
  idempotencyKey: string,
): ClaimAttachResult | null {
  const attachedTo = memberClaimUserOf(stored);
  if (!attachedTo) return null;
  if (attachedTo !== userId) {
    return {
      attached: false,
      reason: 'already_attached_other_user',
      user_id: attachedTo,
    };
  }
  if (rawOf(stored).claim_attach_idempotency_key === idempotencyKey) {
    return {
      attached: true,
      replayed: true,
      conversion_id: conversionId,
      user_id: userId,
      restored_status: String(stored.conversion_status ?? ''),
    };
  }
  return { attached: false, reason: 'already_attached', user_id: userId };
}

/**
 * The release receipt on a stored released row (#3108). A partner row that
 * names a member gets the receipt only when the stored row carries that same
 * member: a receipt for one member is no receipt for another, and a row with no
 * member is no receipt for a named one (as in `findMemberClaimAttachment`). A
 * partner row that names no member is not checked against the stored one.
 * Trusts `hold_release` alone, never `raw`.
 *
 * #4336 review round 1 money M1: "the same member" is judged after merges
 * (`sameMember`). A merge moves the stored row to the kept account while the
 * partner still tags the closed one; a raw comparison held every re-pull of
 * such an order again.
 */
async function releaseReceiptFor(
  stored: StoredTrustState | null,
  claimedUserId: string | null,
  sameMember: (claimed: string, stored: string) => Promise<boolean>,
): Promise<HoldReleaseReceipt | null> {
  const receipt = holdReleaseOf(stored);
  if (!receipt || !stored) return null;
  const storedUserId = storedUserIdOf(stored);
  if (
    claimedUserId !== null &&
    (storedUserId === null || !(await sameMember(claimedUserId, storedUserId)))
  ) {
    return null;
  }
  return receipt;
}

@Injectable()
export class ConversionIngestService {
  private readonly logger = new Logger(ConversionIngestService.name);

  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
    // #1890 — read-only, and only ever `{ market: 1 }` by `_id`. REQUIRED, not
    // @Optional(): an optional model that is not wired resolves to `undefined`
    // and the market stamp silently stops, which is the exact failure mode
    // (an empty non-TH ledger that reads as "no earnings yet") this closes.
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @Optional()
    private readonly lifecycleService?: QuestConversionLifecycleService,
    @Optional()
    private readonly analytics?: AnalyticsService,
    @Optional()
    private readonly notifications?: NotificationService,
    // Phase D — Optional because InvolveModule is imported from many places
    // and older wirings may not yet register the GoGoTrack schema. Missing
    // model = feature no-op, not a crash.
    @Optional()
    @InjectModel(GototrackActivationEvent.name)
    private readonly activationEventModel?: Model<GototrackActivationEventDocument>,
    @Optional()
    private readonly provisionalScore?: QuestProvisionalScoreCoordinator,
    // #2464 — optional sponsor CPA observer. Missing module = no-op.
    @Optional()
    private readonly sponsorAttribution?: SponsorAttributionService,
    // #3109 — optional tap linker. Missing = no tap snapshot, no retention
    // update; the order is ingested exactly the same either way.
    @Optional()
    private readonly trackingTaps?: TrackingTapService,
    // #3133 C1 — the order-notice log and save-failure alert (OpsAlertModule).
    // Bookkeeping only, started and not awaited: see `notePartnerNotice`.
    @Optional()
    private readonly partnerNotices?: PartnerOrderNoticeService,
    // #3131 — types rejected orders. Optional so hand-built specs keep
    // compiling; involve.module.spec asserts InvolveModule provides it. When
    // missing, rows are stored untyped and the member list types them on read.
    @Optional()
    private readonly rejectionReasons?: RejectionReasonService,
    // #3106 — the Fee Structure singleton, read only to save a new purchase's
    // brand terms. Missing = nothing saved; the purchase keeps the live terms.
    @Optional()
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate>,
    // #3114: a member's compensations, read to hold a partner row for an order
    // already compensated. Missing = no new hold (a row already held keeps its
    // hold, see heldCompensationOf), so InvolveModule registers the model and
    // involve.module.spec asserts it is registered.
    @Optional()
    @InjectModel(WalletAdjustment.name)
    private readonly walletAdjustmentModel?: Model<WalletAdjustment>,
    // #3106: the brand-terms history the purchase-terms stamp reads.
    @Optional()
    @InjectModel(BrandTermsVersion.name)
    private readonly brandTermsVersionModel?: Model<BrandTermsVersion>,
    // #3118 item 5: the "Partner allows cashback: No" read for a new order.
    // Missing = no new hold (a row already held keeps its hold, see
    // holdFlaggedProgrammeOrder), so InvolveModule registers it and
    // involve.module.spec asserts it is registered.
    @Optional()
    private readonly flaggedProgrammes?: FlaggedProgrammeHoldService,
  ) {}

  /**
   * #1874 used to dispatch an ops alert from HERE, the moment an attributed
   * conversion entered quarantine.
   *
   * It was individually correct and collectively unreadable: a bad afternoon
   * produced twenty separate emails, and a filtered inbox is how the previous
   * backlog sat unseen for months — the exact failure the signal existed to
   * end. `OnHoldConversionDigestService` now sends ONE list every morning,
   * repeated daily until the rows are released.
   *
   * Ingest therefore dispatches nothing. Two specs fence that directly, because
   * re-adding an inline dispatch would not fail anything else: the digest keys
   * its occurrence on the Bangkok DATE and the inline alert keyed on the
   * CONVERSION, so both would send and the operator would be told about the
   * same frozen conversion twice.
   */

  /**
   * #1463 — tolerate a catalogue row that predates the `source` field.
   *
   * This was the only Involve offer lookup in the repo matching `source`
   * strictly. Every sibling already tolerates a missing one — hasIssuedMint
   * below, the catalogue sync ($in: ['involve', null]), the admin conversion
   * aggregation ($ifNull), and the mint. A legacy row was therefore invisible
   * HERE and nowhere else.
   *
   * The cost of that asymmetry is not a failed lookup, it is money: returning 0
   * makes hasIssuedMint fail closed before it ever reads deeplinks, which
   * quarantines a genuine member conversion. And `merchant_id` is an immutable
   * financial-identity field, so the lifecycle fence rejects any later re-pull
   * carrying the real id — the row can never be recovered afterwards. There is
   * a dedicated backfill (scripts/backfill-offer-source.ts) whose production
   * run is unconfirmed, which is exactly why this must not depend on it.
   *
   * Two steps rather than one `$or`, because precedence has to be explicit:
   * the unique index is { source, offer_id }, so a legacy null-source row and
   * an explicit involve row CAN coexist for one offer, and if their
   * merchant_ids differ, picking the wrong one is itself a money bug. The
   * explicit row always wins; the legacy shape is only consulted when there is
   * no explicit row at all. The common case still costs one query.
   *
   * Still returns 0 when NOTHING matches — absence of a catalogue entry must
   * keep failing closed. This widens which rows are found, not what counts as
   * found.
   */
  async resolveMerchantId(offerId: number): Promise<number> {
    const explicit = await this.offerModel
      .findOne({ offer_id: offerId, source: 'involve' })
      .select('merchant_id')
      .lean();
    if (explicit) {
      return explicit.merchant_id ?? 0;
    }

    const relinked = await this.offerModel
      .findOne({
        source: 'involve',
        $or: [
          { provider_offer_id: offerId },
          { provider_merchant_id: offerId },
        ],
      })
      .select('merchant_id')
      .lean();
    if (relinked) {
      return relinked.merchant_id ?? 0;
    }

    const legacy = await this.offerModel
      .findOne({ offer_id: offerId, source: { $exists: false } })
      .select('merchant_id')
      .lean();
    return legacy?.merchant_id ?? 0;
  }

  private async hasManualProviderBinding(
    providerOfferId: number,
    providerMerchantId: number,
  ): Promise<boolean> {
    const binding = await this.offerModel
      .findOne({
        source: 'manual',
        provider_offer_id: providerOfferId,
        ...(providerMerchantId > 0
          ? { provider_merchant_id: providerMerchantId }
          : {}),
      })
      .select('_id')
      .lean();
    return binding !== null;
  }

  /**
   * True only when we minted the exact (source, user, offer, merchant) tuple.
   *
   * `source` must be matched as "'involve' OR absent": rows minted before the
   * `source` field was introduced (commit c6524b0d, 2026-07-13) have no
   * `source` key at all, and a plain equality predicate does not match a
   * missing field. Those legacy rows are still served live (see
   * `InvolveService.findLegacyGeneralDestination`), so excluding them here
   * would quarantine real conversions as forgeries. Same predicate shape as
   * `findLegacyGeneralDestination` (`involve.service.ts`).
   *
   * This is an **unindexed** lookup on the postback ingest path: the only
   * index that touches `(source, user_id, offer_id)` is
   * `affiliate_destination_identity_unique_v1`, but that index carries a
   * `partialFilterExpression` on `destination_hash` and `source` (see
   * `deeplink.schema.ts`) that this query's predicate does not satisfy —
   * Mongo cannot use a partial index unless the query is provably confined to
   * the indexed subset, and the `source: { $exists: false }` branch above
   * falls outside it. So every call here collection-scans `deeplinks`. Adding
   * an index is out of scope for this task (schemas here have
   * `autoIndex: false` and index creation is a separate, controlled
   * migration) — a follow-up should add a dedicated `(user_id, offer_id)`
   * index once this scan is proven to be a hot-path cost in practice.
   *
   * HOW HOT: `POSTBACK_RATE_LIMIT` (involve.controller.ts) permits 600 req/min
   * per edge IP, so until that index lands this method is the reason a leaked
   * postback token is a database-amplification lever, not just a
   * forged-attribution one. The two numbers were sized in separate tasks;
   * change one and check the other.
   */
  async hasIssuedMint(
    userId: string,
    offerId: number,
    source: string = 'involve',
    merchantId?: number,
  ): Promise<boolean> {
    if (!Number.isSafeInteger(merchantId) || Number(merchantId) <= 0) {
      return false;
    }
    const sourceFilter = mintSourceFilter(source);
    if (!sourceFilter) return false;
    const found = await this.deeplinkModel.exists({
      ...sourceFilter,
      user_id: new Types.ObjectId(userId),
      offer_id: offerId,
      merchant_id: merchantId,
    });
    if (found !== null) return true;
    if (source !== 'involve') return false;
    const relinked = await this.relinkedInvolveMintIdentity(
      offerId,
      Number(merchantId),
    );
    if (!relinked) return false;
    const relinkedMint = await this.deeplinkModel.exists({
      ...sourceFilter,
      user_id: new Types.ObjectId(userId),
      ...relinked,
    });
    return relinkedMint !== null;
  }

  /**
   * The catalogue identity an Involve mint was issued under after Involve
   * retargeted tracking, or null when there is no distinct one. Shared by
   * {@link hasIssuedMint} and {@link earliestIssuedMintAt} so both judge the
   * same mint.
   */
  private async relinkedInvolveMintIdentity(
    offerId: number,
    merchantId: number,
  ): Promise<{ offer_id: number; merchant_id: number } | null> {
    const catalog = await this.offerModel
      .findOne({
        source: { $in: ['involve', null] },
        $or: [
          { provider_offer_id: offerId },
          { provider_merchant_id: offerId },
        ],
      })
      .select('offer_id merchant_id')
      .lean<{ offer_id?: number; merchant_id?: number } | null>();
    const catalogOfferId = Number(catalog?.offer_id);
    const catalogMerchantId = Number(catalog?.merchant_id);
    if (
      !Number.isSafeInteger(catalogOfferId) ||
      catalogOfferId <= 0 ||
      !Number.isSafeInteger(catalogMerchantId) ||
      catalogMerchantId <= 0
    ) {
      return null;
    }
    if (catalogOfferId === offerId && catalogMerchantId === merchantId) {
      return null;
    }
    return { offer_id: catalogOfferId, merchant_id: catalogMerchantId };
  }

  /**
   * SEC-9 — when the member was first given a tracking link for this offer:
   * the earliest `createdAt` among the mints {@link hasIssuedMint} accepts.
   * Null when there is no such mint, or it predates `createdAt` (legacy rows),
   * in which case the purchase date cannot be judged against it.
   */
  async earliestIssuedMintAt(
    userId: string,
    offerId: number,
    source: string,
    merchantId: number,
  ): Promise<Date | null> {
    if (!Number.isSafeInteger(merchantId) || merchantId <= 0) return null;
    const sourceFilter = mintSourceFilter(source);
    if (!sourceFilter) return null;
    const firstMint = (identity: { offer_id: number; merchant_id: number }) =>
      this.deeplinkModel
        .findOne({
          ...sourceFilter,
          user_id: new Types.ObjectId(userId),
          ...identity,
        })
        .sort({ createdAt: 1 })
        .select('createdAt')
        .lean<{ createdAt?: unknown } | null>();
    let mint = await firstMint({ offer_id: offerId, merchant_id: merchantId });
    if (!mint && source === 'involve') {
      const relinked = await this.relinkedInvolveMintIdentity(
        offerId,
        merchantId,
      );
      if (relinked) mint = await firstMint(relinked);
    }
    const mintedAt =
      mint?.createdAt instanceof Date
        ? mint.createdAt
        : mint?.createdAt
          ? new Date(String(mint.createdAt))
          : null;
    return mintedAt && Number.isFinite(mintedAt.getTime()) ? mintedAt : null;
  }

  /**
   * #5185: the ids of the member's links that SEC-9 accepts for an order's
   * shop, read with the filter {@link hasIssuedMint} and
   * {@link earliestIssuedMintAt} use (the network's link sources, the member,
   * the order's offer and merchant), plus for an Involve order the relinked
   * card's identity. The Held screen counts the clicks on these links as
   * "this shop", so its count, its first link and the hold judge one shop.
   * Empty when no link can be judged (a non-positive merchant or an unknown
   * network). Read only.
   */
  async issuedMintIds(
    userId: string,
    offerId: number,
    source: string,
    merchantId: number,
  ): Promise<string[]> {
    if (!Number.isSafeInteger(merchantId) || merchantId <= 0) return [];
    const sourceFilter = mintSourceFilter(source);
    if (!sourceFilter) return [];
    const identities = [{ offer_id: offerId, merchant_id: merchantId }];
    if (source === 'involve') {
      const relinked = await this.relinkedInvolveMintIdentity(
        offerId,
        merchantId,
      );
      if (relinked) identities.push(relinked);
    }
    const links = await this.deeplinkModel
      .find({
        ...sourceFilter,
        user_id: new Types.ObjectId(userId),
        $and: [{ $or: identities }],
      })
      .select('_id')
      .lean<Array<{ _id: unknown }>>();
    return links.map((link) => String(link._id));
  }

  /**
   * SEC-9 — postback-trust holds, applied to POSTBACKS only. The authoritative
   * pull reads the network's own API with our credentials and is never held
   * here; it is what releases an Involve first-seen approval (see
   * {@link applyPullTrust}).
   *
   * In order, the first that applies:
   *  1. The row is already held for a postback-trust reason: keep that reason,
   *     even when this postback trips another quarantine. Otherwise a replay
   *     with an absurd amount would overwrite the reason, and the next clean
   *     replay would find a hold it does not recognise and pass.
   *  2. Dated more than a day before the member's first tracking link for the
   *     offer: `predates_mint`. A purchase cannot precede its click, and a
   *     backdated purchase time is how a row escaped Max cap. The day of slack
   *     absorbs Involve's zone-less timestamps and clock skew.
   *  3. Involve only: never seen before and already `approved`:
   *     `unconfirmed_first_approval`. Optimise and Accesstrade have no
   *     authoritative pull wired to confirm one, so holding theirs would freeze
   *     real money with no automatic way out.
   *
   * A row already released, by an operator's release or by the pull's SEC-9
   * confirmation, is not judged again. Its receipt (`hold_release`, #3108) is
   * what counts, never `raw`, which a postback can write. After the #3108 1b
   * skip, a non-rejection never reaches this step for such a row, so the
   * receipt exemption in the predates-mint check serves only rejections of
   * released orders: a rejection pays nobody and must not be held for a
   * backdated date. The release record in `raw` is still carried onto this
   * write as the forensic copy: the writer replaces `raw` wholesale, and a
   * dropped copy would lose the record of the release.
   */
  private async applyPostbackTrust(
    payload: Record<string, unknown>,
    context: {
      source: NetworkSource;
      claimedUserId: string | null;
      matched: boolean;
      merchantId: number;
      /** The stored row if the caller read it; undefined reads it here. */
      predecessor?: StoredTrustState | null;
    },
  ): Promise<Record<string, unknown>> {
    const existing =
      context.predecessor !== undefined
        ? context.predecessor
        : await this.findPostbackPredecessor(payload, context.source);
    const release = rawReleaseCopyOf(existing);

    let reason: string | null = null;
    if (
      existing?.conversion_status === QUARANTINE_STATUS &&
      typeof existing.flag_reason === 'string' &&
      POSTBACK_TRUST_QUARANTINE_REASONS.has(existing.flag_reason)
    ) {
      reason = existing.flag_reason;
    } else if (payload.conversion_status === QUARANTINE_STATUS) {
      // Already held by attribution or integrity; that reason stands.
    } else if (
      holdReleaseOf(existing) === null &&
      context.matched &&
      context.claimedUserId &&
      (await this.postbackPredatesMint(payload, context))
    ) {
      reason = PREDATES_MINT_REASON;
    } else if (
      context.source === 'involve' &&
      !existing &&
      payload.conversion_status === 'approved'
    ) {
      reason = UNCONFIRMED_FIRST_APPROVAL_REASON;
    }

    if (reason) {
      // The line to alert on. No member identity: the conversion id is the
      // network's, and ops looks the row up from it.
      this.logger.warn(
        `postback_trust_quarantine reason=${reason} source=${context.source} conversion_id=${String(payload.conversion_id)}`,
      );
    }
    return withReviewedRelease(
      applyPostbackTrustQuarantine(payload, reason),
      release,
    );
  }

  /**
   * SEC-9 — the authoritative pull's half. The pull is never held, but when it
   * confirms a row a postback-trust hold was keeping back, record that as a
   * release, as the admin Release does: `flagged` returns to false (the quest
   * scorer refuses any flagged row) and the release is stamped on `raw`. The
   * hold's `flag_reason` stays for the forensic record. An earlier reviewed
   * release is carried forward the same way the postback path does. A confirmed
   * hold also gets its receipt (`hold_release`, #3108), returned beside the
   * payload so the writer can store it: the payload itself is stripped of every
   * internal field first.
   *
   * #3095: an order the pull accepted for lack of a click record
   * (`acceptedWithoutClick`, no-click-acceptance.ts) is confirmed the same way.
   * An `unmatched_attribution` hold it lifts gets the flag cleared and the
   * receipt, as a SEC-9 hold does. An order no hold ever stopped (stored
   * first by this pull, or stored without a hold) gets the receipt too, so
   * switching the rule off cannot hold it again or swallow the partner's later
   * rejection of it. An order held for any other reason gets neither: that
   * hold is not this rule's to end.
   */
  private async applyPullTrust(
    payload: Record<string, unknown>,
    source: NetworkSource,
    /** The stored row if the caller read it; undefined reads it here. */
    predecessor?: StoredTrustState | null,
    /** #3095: the pull accepted this order though no click record backs it. */
    acceptedWithoutClick = false,
  ): Promise<{
    payload: Record<string, unknown>;
    holdRelease: HoldReleaseReceipt | null;
  }> {
    const existing =
      predecessor !== undefined
        ? predecessor
        : await this.findPostbackPredecessor(payload, source);
    const release = rawReleaseCopyOf(existing);
    const heldReason = existing?.flag_reason;
    const storedHeld = existing?.conversion_status === QUARANTINE_STATUS;
    // An order the integrity guard just held is not accepted: nothing to confirm.
    const accepted =
      acceptedWithoutClick && payload.conversion_status !== QUARANTINE_STATUS;
    const confirmsHold =
      payload.conversion_status !== QUARANTINE_STATUS &&
      storedHeld &&
      typeof heldReason === 'string' &&
      (POSTBACK_TRUST_QUARANTINE_REASONS.has(heldReason) ||
        (accepted && heldReason === UNMATCHED_ATTRIBUTION_REASON));
    if (!confirmsHold) {
      return {
        payload: withReviewedRelease(payload, release),
        holdRelease:
          accepted && !storedHeld && holdReleaseOf(existing) === null
            ? noClickReceipt(new Date())
            : null,
      };
    }
    const now = new Date();
    return {
      payload: withReviewedRelease(
        { ...payload, flagged: false },
        {
          released_at: now.toISOString(),
          released_by: AUTHORITATIVE_PULL_RELEASER,
          released_from_status: QUARANTINE_STATUS,
        },
      ),
      // A receipt that already stands is never replaced.
      holdRelease:
        holdReleaseOf(existing) === null
          ? {
              at: now,
              by: AUTHORITATIVE_PULL_RELEASER,
              reason: String(heldReason),
            }
          : null,
    };
  }

  /**
   * #3095: whether the pull may accept an order that has no click record,
   * because the partner's own report names a live member (no-click-acceptance.ts
   * has the whole rule). Called only for an order that nothing else attributed,
   * so the member read is paid only by a row that would be held, and never
   * while the switch is off. A failed read throws: the pull skips the run and
   * reads the order again, as every other read in the funnel does, and the
   * order is never accepted on a guess.
   */
  private async acceptsNoClickOrder(input: {
    source: NetworkSource;
    lifecycleOptions: ConversionLifecycleOptions;
    claimedUserId: string | null;
    conversionStatus: unknown;
    /** The stored row, as `findPostbackPredecessor` read it, or null. */
    stored: StoredTrustState | null;
  }): Promise<boolean> {
    if (
      !mayAcceptNoClickOrder({
        enabled: noClickAcceptanceEnabled(),
        source: input.source,
        adapter: input.lifecycleOptions.adapter,
        authoritative: input.lifecycleOptions.authoritative,
        claimedUserId: input.claimedUserId,
        conversionStatus: input.conversionStatus,
        kept: isHoldKept(input.stored),
      })
    ) {
      return false;
    }
    const memberId = storedObjectId(input.claimedUserId);
    if (!memberId) return false;
    const member = await this.userModel
      .findById(memberId, NO_CLICK_MEMBER_PROJECTION)
      .lean()
      .exec();
    return isLiveMember(member);
  }

  private async postbackPredatesMint(
    payload: Record<string, unknown>,
    context: {
      source: NetworkSource;
      claimedUserId: string | null;
      merchantId: number;
    },
  ): Promise<boolean> {
    const raw = payload.datetime_conversion;
    const conversionAt =
      raw instanceof Date
        ? raw.getTime()
        : typeof raw === 'string' || typeof raw === 'number'
          ? new Date(raw).getTime()
          : Number.NaN;
    // Unreadable dates are Max cap's problem (effectiveMaxCap caps them), and
    // the mappers never emit one. A date within the slack of now cannot sit
    // more than the slack before any mint, so skip the lookup.
    if (
      !Number.isFinite(conversionAt) ||
      conversionAt >= Date.now() - POSTBACK_MINT_CLOCK_SLACK_MS
    ) {
      return false;
    }
    const offerId = Number(payload.offer_id);
    if (
      !context.claimedUserId ||
      !Number.isSafeInteger(offerId) ||
      offerId <= 0
    ) {
      return false;
    }
    const mintedAt = await this.earliestIssuedMintAt(
      context.claimedUserId,
      offerId,
      context.source,
      context.merchantId,
    );
    return (
      mintedAt !== null &&
      conversionAt < mintedAt.getTime() - POSTBACK_MINT_CLOCK_SLACK_MS
    );
  }

  /**
   * #3110: the conversion_id an Optimise or AccessTrade order is stored under.
   * A new order gets `networkConversionId`. An order stored before #3110 keeps
   * the 31-bit id it was saved under, so a withdrawal or referral row that
   * names it still matches; a later order whose 31-bit id is the same never
   * takes it, because the network's own id must match too. One read on
   * `conversion_id_1` with two values; no write.
   */
  private async storedNetworkConversionId(
    payload: Record<string, unknown>,
    source: DerivedIdNetwork,
  ): Promise<unknown> {
    const providerConversionId =
      typeof payload.provider_conversion_id === 'string'
        ? payload.provider_conversion_id.trim()
        : '';
    if (!providerConversionId) return payload.conversion_id;
    const derived = networkConversionId(source, providerConversionId);
    const stored = await this.conversionModel
      .findOne({
        conversion_id: {
          $in: isLegacyIdNetwork(source)
            ? [derived, legacyNetworkConversionId(source, providerConversionId)]
            : [derived],
        },
        source,
        provider_conversion_id: providerConversionId,
      } as never)
      .select('conversion_id')
      .lean<{ conversion_id?: unknown } | null>();
    const storedId = stored?.conversion_id;
    return typeof storedId === 'number' && Number.isSafeInteger(storedId)
      ? storedId
      : derived;
  }

  /**
   * The stored row a postback or pull would update, as far as postback trust
   * needs it. Keyed on `conversion_id`, which every writer stores and which
   * carries its own index (the provider-identity index is partial on `$type`,
   * so an exact-address query collection-scans). Optimise and AccessTrade
   * `conversion_id`s are derived from the network's id (a 31-bit hash before
   * #3110, a 52-bit id since; see `storedNetworkConversionId`), so for them
   * the network's own id must match too. Legacy Involve rows may lack `source`.
   * The compensation fields are read too (#3114), so a later write keeps a hold.
   * So are the order fields the key builder reads (ORDER_NUMBER_KEY_FIELDS), so
   * the hold can look up the stored row's order keys too (#3114 round 3).
   * So is the flagged-programme hold time (#3118 item 5), so a later write keeps it.
   */
  private async findPostbackPredecessor(
    payload: Record<string, unknown>,
    source: NetworkSource,
  ): Promise<StoredTrustState | null> {
    if (payload.conversion_id === undefined || payload.conversion_id === null) {
      return null;
    }
    const providerConversionId =
      source !== 'involve' &&
      payload.provider_conversion_id !== undefined &&
      payload.provider_conversion_id !== null
        ? { provider_conversion_id: String(payload.provider_conversion_id) }
        : {};
    return this.conversionModel
      .findOne({
        conversion_id: payload.conversion_id,
        source: source === 'involve' ? { $in: ['involve', null] } : source,
        ...providerConversionId,
      } as never)
      .select(
        `conversion_status flag_reason user_id aff_sub1 ${HOLD_RELEASE_FIELD} ${HOLD_KEEP_FIELD} raw.hold_kept_at ${PROGRAMME_HOLD_FIELD} ${CAP_CURRENCY_HOLD_FIELD} ${RELEASE_RECORD_FIELDS.map((field) => `raw.${field}`).join(' ')} raw.compensation_adjustment_id raw.compensated_at ${ORDER_NUMBER_KEY_FIELDS.join(' ')}`,
      )
      .lean<StoredTrustState | null>();
  }

  /**
   * #3132: sets `order_number_keys` on a write to the keys the stored row will
   * name once the write lands (`orderNumberKeysAfterWrite`): the stored row's
   * order fields, read as the hold reads them, overlaid by the write's own
   * values. `stored` is the write-time read the hold uses, passed in, so this
   * makes no read. An empty list is set too, so a row that carries the field has
   * been keyed. Every insert and update the ingest makes through
   * `storeConversion` passes here. The quarantine release and the claim attach
   * write a copy of the stored row, so they keep its keys and add none; the
   * backfill keys a row stored before this change.
   */
  private stampOrderNumberKeys(
    row: Record<string, unknown>,
    stored: StoredTrustState | null,
  ): void {
    row[CONVERSION_ORDER_NUMBER_KEYS_FIELD] = orderNumberKeysAfterWrite(
      stored as Record<string, unknown> | null,
      row,
    );
  }

  /**
   * #3114: the member's compensation for any of the order keys, or null. One
   * `$in` read on the `user_id` index, scoped to one member. Null without the
   * model, a member or a key: no keys means no read.
   */
  private async findOrderCompensation(
    orderNumberKeys: readonly string[],
    userId: string | null,
  ): Promise<{ adjustmentId: string; compensatedAt: string | null } | null> {
    if (
      !this.walletAdjustmentModel ||
      !userId ||
      !OBJECT_ID_HEX_24.test(userId) ||
      orderNumberKeys.length === 0
    ) {
      return null;
    }
    const found = (await this.walletAdjustmentModel
      .findOne(
        orderCompensationKeysFilter(
          new Types.ObjectId(userId),
          orderNumberKeys,
        ) as never,
      )
      .sort({ createdAt: 1 })
      .select('_id createdAt')
      .lean()) as unknown as { _id?: unknown; createdAt?: unknown } | null;
    if (!found) return null;
    const at =
      found.createdAt instanceof Date
        ? found.createdAt
        : found.createdAt
          ? new Date(String(found.createdAt))
          : null;
    return {
      adjustmentId: String(found._id),
      compensatedAt:
        at && Number.isFinite(at.getTime()) ? at.toISOString() : null,
    };
  }

  /**
   * #3114: hold a partner row for an order its member was compensated for, in
   * every lane (storeConversion is the one write gate). A rejection passes. A row
   * that already pays is never moved: money is never taken back, and an operator
   * write skips the lifecycle's forward-only rule, so the stored status comes
   * from `stored`. A held row stays held: a write that does not name the
   * compensated order keeps the hold the stored row already carries. The keys
   * looked up are the union of the write's own keys and the stored row's keys
   * (#3114 round 3), so a rejection that already landed cannot let a later write
   * release the hold, whichever order-like value that write carries. Logs carry
   * no member id and no amounts.
   *
   * #3132: `stored` is the write-time read of the stored row that storeConversion
   * makes once per write, shared with the order-number keys. The hold makes no
   * read of its own. It is null when the write names no conversion id or the row
   * is not stored yet.
   */
  private async holdCompensatedOrder(
    row: Record<string, unknown>,
    stored: StoredTrustState | null,
  ): Promise<Record<string, unknown>> {
    if (isRejectedConversionStatus(row.conversion_status)) return row;
    const source = (
      typeof row.source === 'string' && row.source ? row.source : 'involve'
    ) as NetworkSource;
    const orderKeys = [
      ...new Set([
        ...orderNumberKeysOf(row),
        ...(stored ? orderNumberKeysOf(stored) : []),
      ]),
    ];
    const compensation = await this.findOrderCompensation(
      orderKeys,
      storedUserIdOf(row),
    );
    if (!compensation) {
      const kept = heldCompensationOf(stored);
      if (!kept) return row;
      this.logger.log(
        `compensated_order_hold_kept source=${source} conversion_id=${String(row.conversion_id)}`,
      );
      return applyCompensatedOrderHold(row, kept);
    }
    if (canonicalConversionStatus(stored?.conversion_status) === 'approved') {
      this.logger.warn(
        `compensated_order_already_paid source=${source} conversion_id=${String(row.conversion_id)}`,
      );
      return row;
    }
    this.logger.log(
      `compensated_order_held source=${source} conversion_id=${String(row.conversion_id)}`,
    );
    return applyCompensatedOrderHold(row, compensation);
  }

  /**
   * #3118 item 5 (founder decision, 30 Oct 2026): an order on a programme
   * marked "Partner allows cashback: No" is held for review, in every lane
   * (storeConversion is the one write gate). storeConversion calls this only
   * while the opt-in PROGRAMME_NO_CASHBACK_HOLD_ENABLED is on
   * (`programmeNoCashbackHoldEnabled`); off, the write is today's. In order:
   * - A row with a reviewed release receipt (`hold_release`) is never held
   *   again: the review stands.
   * - A row that carries the hold time (PROGRAMME_HOLD_FIELD) keeps the hold on
   *   every write, even after the flag is removed, with no read. A rejection
   *   still lands (it pays nobody) and the hold time stays, so a later approval
   *   is held again. With the lifecycle wired, the forward-only rule refuses
   *   that held write on a rejected row, so the order stays Rejected: it is
   *   never credited either way.
   * - A write that keeps the hold never stores a release receipt (#3118, the
   *   #4715 review). The only receipt such a write can carry is the pull's
   *   SEC-9 confirmation of another hold, which an off window can leave on a
   *   held order. Stored beside the kept hold, it would lift the hold at the
   *   next write with no programme review. A reviewed release writes through
   *   the lifecycle, not through here, so its receipt is never dropped; once
   *   it stands, the first rule applies. While the switch is on, that release
   *   and the claim attach refuse an order that carries the hold time
   *   (`programme_hold`), so a reason an off window left on it cannot end
   *   this hold before the next write takes that reason over.
   * - Otherwise only an order stored for the first time (`stored` is null) is
   *   read against the flag. An order stored before the flag, whatever its
   *   status, is left as it is: the decision never reaches back.
   * - A new order on a flagged programme gets the hold time even when it is a
   *   rejection or another guard holds it, so the hold follows the row.
   * Without the reader no new order is held; a row already held still is. Logs
   * carry no member id and no amounts.
   */
  private async holdFlaggedProgrammeOrder(
    row: Record<string, unknown>,
    stored: StoredTrustState | null,
    source: NetworkSource,
  ): Promise<Record<string, unknown>> {
    if (holdReleaseOf(stored) !== null) return row;
    if (programmeHoldOf(stored) !== null) {
      this.logger.log(
        `programme_cashback_hold_kept source=${source} conversion_id=${String(row.conversion_id)}`,
      );
      // Never a release receipt beside a kept hold (see above).
      const kept = { ...row };
      if (HOLD_RELEASE_FIELD in kept) {
        // The takeover overwrites flag_reason, so the dropped receipt's reason
        // is the row's only record of the hold the pull confirmed. It is a
        // quarantine reason, never member data.
        const droppedReason = holdReleaseOf(kept)?.reason ?? 'unknown';
        delete kept[HOLD_RELEASE_FIELD];
        this.logger.warn(
          `programme_cashback_hold_receipt_dropped source=${source} conversion_id=${String(row.conversion_id)} reason=${droppedReason}`,
        );
      }
      return applyFlaggedProgrammeHold(kept);
    }
    if (stored !== null || !this.flaggedProgrammes) return row;
    if (!(await this.flaggedProgrammes.forbidsCashback(source, row.offer_id))) {
      return row;
    }
    this.logger.warn(
      `programme_cashback_hold reason=${PROGRAMME_CASHBACK_NOT_ALLOWED_REASON} source=${source} conversion_id=${String(row.conversion_id)}`,
    );
    return {
      ...applyFlaggedProgrammeHold(row),
      [PROGRAMME_HOLD_FIELD]: new Date(),
    };
  }

  /**
   * #5438 slice 2 (founder decision C, 4 Nov 2026): a new purchase whose
   * currency is not the one its program's caps were typed in is held for
   * review, by the #3118 hold's rules (`holdFlaggedProgrammeOrder`).
   * storeConversion calls this only while PROGRAM_CAP_CURRENCY_GUARD_ENABLED
   * is not off (`capCurrencyGuardMode`). In order:
   * - A row with a reviewed release receipt (`hold_release`) is never held
   *   again: the review stands.
   * - `1` or `dry-run`: a row that carries the hold time
   *   (CAP_CURRENCY_HOLD_FIELD) keeps the hold on every write, with no read,
   *   and never stores a release receipt beside it. A rejection still lands
   *   and keeps the hold time. Only off lifts a hold (review round 1, L1: a
   *   step back from `1` to `dry-run` must not pay a held purchase on the
   *   cap it was held for).
   * - Otherwise only a purchase stored for the first time (`stored` is null)
   *   is read against its program (`capCurrencyMismatch`). One stored before
   *   is left as it is, whatever its program says now.
   * - `1`: a new purchase in another cap currency from a capped program gets
   *   the hold time even when it is a rejection or another guard holds it,
   *   so the hold follows the row. `dry-run`: it is logged and stored as
   *   today, with no hold time.
   * - The program read failing: `dry-run` logs it and stores the purchase as
   *   today (review round 1, L5); `1` fails the write, as the #3118 read
   *   does, so a postback answers 5xx and the partner sends it again.
   * Without the reader no new purchase is held; a row already held still is.
   * Logs carry the network, the conversion id and the two cap currencies:
   * no member id and no amounts.
   */
  private async holdCapCurrencyOrder(
    row: Record<string, unknown>,
    stored: StoredTrustState | null,
    source: NetworkSource,
    mode: Exclude<CapCurrencyGuardMode, 'off'>,
  ): Promise<Record<string, unknown>> {
    if (holdReleaseOf(stored) !== null) return row;
    if (capCurrencyHoldOf(stored) !== null) {
      this.logger.log(
        `cap_currency_purchase_hold_kept source=${source} conversion_id=${String(row.conversion_id)}`,
      );
      const kept = { ...row };
      if (HOLD_RELEASE_FIELD in kept) {
        const droppedReason = holdReleaseOf(kept)?.reason ?? 'unknown';
        delete kept[HOLD_RELEASE_FIELD];
        this.logger.warn(
          `cap_currency_purchase_hold_receipt_dropped source=${source} conversion_id=${String(row.conversion_id)} reason=${droppedReason}`,
        );
      }
      return applyCapCurrencyHold(kept);
    }
    if (stored !== null || !this.flaggedProgrammes) return row;
    let mismatch: Awaited<
      ReturnType<FlaggedProgrammeHoldService['capCurrencyMismatch']>
    >;
    try {
      mismatch = await this.flaggedProgrammes.capCurrencyMismatch(source, row);
    } catch (error) {
      if (mode === 'on') throw error;
      this.logger.warn(
        `cap_currency_purchase_hold_read_failed mode=${mode} source=${source} conversion_id=${String(row.conversion_id)} reason=${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
      return row;
    }
    if (!mismatch) return row;
    this.logger.warn(
      `cap_currency_purchase_hold mode=${mode} reason=${CAP_CURRENCY_MISMATCH_REASON} source=${source} conversion_id=${String(row.conversion_id)} cap_currency=${mismatch.capCurrency} purchase_cap_currency=${mismatch.purchaseCapCurrency}`,
    );
    if (mode === 'dry-run') return row;
    return {
      ...applyCapCurrencyHold(row),
      [CAP_CURRENCY_HOLD_FIELD]: new Date(),
    };
  }

  /**
   * Provider reconciliation is authoritative for status and amounts, but never
   * for ownership. Apply the same user-owned receipt gate as the real-time
   * postback before an approved/pending row can reach the balance pipeline.
   */
  async upsertFromAuthoritativePull(
    conversion: Record<string, unknown>,
    trustedSource: NetworkSource,
  ): Promise<Record<string, unknown> | null> {
    return this.upsertWithAttributionReceipt(
      conversion,
      {
        adapter: 'authoritative_pull',
        authoritative: true,
      },
      trustedSource,
    );
  }

  async upsertFromNetworkPostback(
    conversion: Record<string, unknown>,
    trustedSource: NetworkSource,
  ): Promise<Record<string, unknown> | null> {
    // #3133 F3: each Optimise and AccessTrade notice is noted in the notice
    // log, as Involve's is in `upsertFromPostback`, so a failed save alerts.
    // The note never changes what is saved, returned or thrown: a throw is
    // noted once (save_failed, its phase as the reason) and rethrown as is.
    // The partner's own order id is noted, never the member tag or amounts.
    const trail: NetworkNoticeTrail = { phase: 'lookup' };
    const ids = {
      conversion_id: conversion.provider_conversion_id,
      offer_id: conversion.offer_id,
    };
    let stored: Record<string, unknown> | null;
    try {
      stored = await this.upsertWithAttributionReceipt(
        conversion,
        {
          adapter: 'postback',
          authoritative: false,
        },
        trustedSource,
        trail,
      );
    } catch (error) {
      this.notePartnerNotice(trustedSource, {
        outcome: 'save_failed',
        reason:
          trail.phase === 'save' ? 'ingest_exception' : 'lookup_exception',
        ...ids,
      });
      throw error;
    }
    if (stored === null) {
      // A released order's skip is not a failure. Anything else that stored
      // nothing was refused, and the partner was answered 200.
      this.notePartnerNotice(
        trustedSource,
        trail.dropped
          ? { outcome: 'dropped', reason: trail.dropped, ...ids }
          : { outcome: 'save_failed', reason: 'refused', ...ids },
      );
      return null;
    }
    if (trail.dropped === PARTNER_REVERSAL_REFUSED_REASON) {
      this.notePartnerNotice(trustedSource, {
        outcome: 'dropped',
        reason: trail.dropped,
        ...ids,
      });
      return stored;
    }
    const savedStatus = String(stored.conversion_status ?? '')
      .trim()
      .toLowerCase();
    const held = savedStatus === QUARANTINE_STATUS;
    this.notePartnerNotice(trustedSource, {
      outcome: held ? 'held' : 'saved',
      reason: held
        ? String(stored.flag_reason ?? '') || 'quarantined'
        : savedStatus || 'saved',
      ...ids,
      conversion_status: savedStatus,
    });
    return stored;
  }

  private async upsertWithAttributionReceipt(
    conversion: Record<string, unknown>,
    lifecycleOptions: ConversionLifecycleOptions,
    trustedSource: NetworkSource,
    trail?: NetworkNoticeTrail,
  ): Promise<Record<string, unknown> | null> {
    // #3484: the partner's own word, read before anything folds or rewrites it.
    const partner = partnerReceiptOf(conversion, trustedSource);
    // Provider feeds own commercial facts, never our ownership facts. Strip
    // every internal attribution field before any linkage check so a pull or
    // postback cannot self-assert `gototrack` / `shop_detail_manual` and turn a
    // claimed aff_sub into a payable receipt.
    const providerConversion = { ...conversion };
    stripInternalAttributionFields(providerConversion);
    // The authenticated controller or network-specific pull adapter owns this
    // identity. A provider row may contain a source label for diagnostics, but
    // it must never select another network's attribution receipt.
    delete providerConversion.source;
    const source = trustedSource;
    // #3110: every read below is keyed on conversion_id, so settle it first.
    if (isDerivedIdNetwork(source)) {
      providerConversion.conversion_id = await this.storedNetworkConversionId(
        providerConversion,
        source,
      );
    }
    const affSub =
      typeof providerConversion.aff_sub1 === 'string'
        ? providerConversion.aff_sub1
        : undefined;
    const claimedUserId = parseUserIdFromAffSub1(affSub);
    const offerId = Number(providerConversion.offer_id);
    const linked = (await this.applyActivationLinkage({
      ...providerConversion,
      source,
    } as Record<string, unknown> & {
      aff_sub1?: string;
      aff_sub2?: string;
      raw?: unknown;
    })) as Record<string, unknown>;

    let matched = false;
    if (claimedUserId && Number.isSafeInteger(offerId) && offerId > 0) {
      matched = await this.hasIssuedMint(
        claimedUserId,
        offerId,
        source,
        Number(providerConversion.merchant_id),
      );
      if (!matched) {
        // Manual offers deliberately have no normal mint; their server-created
        // activation receipt is the one allowed substitute. Ordinary
        // GoGoTrack activations still require the exact source/user/offer/
        // merchant mint receipt checked above.
        matched = linked.attribution_source === MANUAL_OFFER_ACTIVATION_SOURCE;
      }
    }
    // #3103 — a reviewed claim-attach is the attribution receipt for an Involve
    // order the partner still sends with no member tag (or with that same
    // member's tag but no mint). Without it every re-read would hold the row
    // again and take the member's money back.
    const claimAttachment =
      !matched && source === 'involve'
        ? await this.findMemberClaimAttachment(
            providerConversion.conversion_id,
            claimedUserId,
          )
        : null;
    if (claimAttachment) {
      matched = true;
    }
    // #3111: an Impact notice must not insert a conversion id without a mint
    // (or manual-offer) receipt. Quarantining still writes on first insert and
    // would fix attribution for good; the nightly pull may still store
    // unmatched rows for forensics. Optimise / AccessTrade / Involve keep
    // today's quarantine-and-store path.
    if (
      source === 'impact' &&
      lifecycleOptions.adapter === 'postback' &&
      !matched
    ) {
      if (trail) trail.dropped = 'impact_notice_without_mint';
      return null;
    }
    // #3108: a reviewed release is a receipt the authoritative pull counts, as
    // the claim-attach is: a held order the operator released stays attributed
    // on the pull's re-reads, so the partner's status lands under the
    // forward-only rules. A postback never counts it, and never changes a
    // released order except to reject it (the skip below): a postback can name
    // the member and the offer, so counting the receipt there could rewrite a
    // released order's amounts and date. The stored row is read for that skip
    // even when the notice matched. The pull reads it only when nothing matched.
    // Read once for the receipt decision; the trust step below judges this same
    // read (#3108). A matched pull reads nothing here (`undefined`), and its
    // trust step reads the row itself.
    const predecessorRead =
      matched && lifecycleOptions.adapter === 'authoritative_pull'
        ? undefined
        : await this.findPostbackPredecessor(providerConversion, source);
    const stored = predecessorRead ?? null;
    const releaseReceipt =
      lifecycleOptions.adapter === 'authoritative_pull'
        ? await releaseReceiptFor(stored, claimedUserId, (claimed, owner) =>
            this.sameMemberAfterMerges(claimed, owner),
          )
        : null;
    if (releaseReceipt) {
      matched = true;
    }
    // #3108 (1b): a postback never changes a released order, except a
    // rejection, which lands below. Approvals, amounts and dates for a released
    // order come from the authoritative pull only (D36). Counting the receipt
    // here would let a postback rewrite them; holding the row again would leave
    // no operator path, since Release and Keep both read the receipt.
    if (
      lifecycleOptions.adapter !== 'authoritative_pull' &&
      holdReleaseOf(stored) !== null &&
      !isRejectedConversionStatus(linked.conversion_status)
    ) {
      this.logger.log(
        `released_row_postback_skipped source=${source} conversion_id=${String(providerConversion.conversion_id)} status=${String(linked.conversion_status)}`,
      );
      if (trail) trail.dropped = 'released_row_postback';
      return null;
    }
    // #3108: a rejection that lands on a released order is not held for
    // attribution, since a rejection pays nobody. A row still held is not moved:
    // `leftReviewableHold` is false for it.
    const rejectionAfterRelease =
      !matched &&
      isRejectedConversionStatus(linked.conversion_status) &&
      leftReviewableHold(stored);
    // #3095, the owner's rule "GGC gets paid = member gets paid": behind
    // PULL_ACCEPTS_NO_CLICK_ORDERS_ENABLED, the Involve pull does not hold an
    // order for a missing click record when its report names a live member and
    // the partner has not turned it down. Asked last, of an order nothing else
    // attributed, so a mint, a claim attach and a release receipt all still
    // decide first. The postback lane never asks.
    const acceptedWithoutClick = matched
      ? false
      : await this.acceptsNoClickOrder({
          source,
          lifecycleOptions,
          claimedUserId,
          conversionStatus: linked.conversion_status,
          stored,
        });
    if (acceptedWithoutClick) {
      // No member, no amount: the conversion id is the partner's.
      this.logger.log(
        `no_click_order_accepted source=${source} conversion_id=${String(providerConversion.conversion_id)} status=${String(linked.conversion_status)} held_before=${stored?.conversion_status === QUARANTINE_STATUS ? 'yes' : 'no'}`,
      );
    }

    const attributed = applyAttributionQuarantine(
      linked,
      matched || rejectionAfterRelease || acceptedWithoutClick,
      claimedUserId === null
        ? isGuestAffSub(affSub)
          ? UNATTRIBUTED_GUEST_REASON
          : UNATTRIBUTED_LINK_REASON
        : UNMATCHED_ATTRIBUTION_REASON,
    );
    // #3108 (1b): when the pull's receipt lifts a quarantined row held for a
    // releasable reason, clear the hold's flag, as the release and the SEC-9
    // confirm do. A hold for any other reason (an out-of-range amount, a forged
    // quest-reward name) keeps its flag after the pull, since the release refuses
    // those reasons too. The flag matters to flag-aware readers (quest provisional
    // scoring, missing-order settlement, and, while the #3108 item 4 switch is on,
    // the withdraw gate and the member words, which leave a flagged order out).
    // The integrity guard below may still flag the payload for its own reasons.
    const liftedRelease =
      releaseReceipt !== null &&
      String(stored?.conversion_status ?? '')
        .trim()
        .toLowerCase() === QUARANTINE_STATUS &&
      isReleasableQuarantineReason(stored?.flag_reason)
        ? { ...attributed, flagged: false }
        : attributed;
    const integrityGuarded = applyPostbackIntegrityQuarantine(liftedRelease);
    // SEC-9 — postbacks only; the authoritative pull is the network's own API.
    const pullTrust =
      lifecycleOptions.adapter === 'authoritative_pull'
        ? await this.applyPullTrust(
            integrityGuarded,
            source,
            predecessorRead,
            acceptedWithoutClick,
          )
        : null;
    const guarded =
      lifecycleOptions.adapter === 'postback'
        ? await this.applyPostbackTrust(integrityGuarded, {
            source,
            claimedUserId,
            matched,
            merchantId: Number(providerConversion.merchant_id),
            predecessor: stored,
          })
        : (pullTrust?.payload ?? integrityGuarded);
    const carried = withMemberClaimRecord(guarded, claimAttachment);
    const rawBase =
      carried.raw &&
      typeof carried.raw === 'object' &&
      !Array.isArray(carried.raw)
        ? (carried.raw as Record<string, unknown>)
        : {};
    const receipted =
      (matched || acceptedWithoutClick) &&
      carried.conversion_status !== QUARANTINE_STATUS
        ? {
            ...carried,
            raw: {
              ...rawBase,
              attribution_receipt_source: claimAttachment
                ? MEMBER_CLAIM_ATTRIBUTION_SOURCE
                : releaseReceipt
                  ? isNoClickReceipt(releaseReceipt)
                    ? NO_CLICK_RECEIPT_SOURCE
                    : HOLD_RELEASE_FIELD
                  : acceptedWithoutClick
                    ? NO_CLICK_RECEIPT_SOURCE
                    : source,
            },
          }
        : carried;

    if (trail) trail.phase = 'save';
    const receipt: ConversionWriteReceipt = {};
    const written = await this.storeConversion(
      receipted,
      lifecycleOptions,
      pullTrust?.holdRelease ?? null,
      partner,
      receipt,
    );
    // #3107 D3-B: a notice the take-back line refused wrote nothing.
    if (trail && receipt.partnerReversalRefused === true) {
      trail.dropped = PARTNER_REVERSAL_REFUSED_REASON;
    }
    return written;
  }

  /**
   * Manual offers use an already-tracked short link, so their synthetic
   * catalogue id cannot match the provider's postback offer id. A fresh,
   * server-created activation id is the durable ownership proof instead.
   */
  private async findOwnedManualOfferActivation(
    userId: string,
    activationId: string | undefined,
    providerOfferId: number,
  ): Promise<ManualOfferActivationIdentity | null> {
    if (
      !this.activationEventModel ||
      !activationId ||
      !OBJECT_ID_HEX_24.test(activationId)
    ) {
      return null;
    }
    const activation = await this.activationEventModel
      .findOne({
        _id: new Types.ObjectId(activationId),
        user_id: userId,
        source: MANUAL_OFFER_ACTIVATION_SOURCE,
        provider_offer_id: providerOfferId,
        expires_at: { $gt: new Date() },
      })
      .lean<ManualOfferActivationIdentity | null>();
    const policy = activation
      ? resolveManualCatalogPolicy(
          activation as unknown as Record<string, unknown>,
        )
      : null;
    if (
      !activation ||
      !Number.isSafeInteger(activation.offer_id) ||
      activation.offer_id <= 0 ||
      !policy ||
      policy.catalog_offer_id !== activation.offer_id ||
      !Number.isInteger(activation.provider_offer_id) ||
      !Number.isInteger(activation.provider_merchant_id) ||
      activation.provider_merchant_id <= 0
    ) {
      return null;
    }
    return activation;
  }

  async upsertFromPostback(
    query: InvolvePostbackQuery | Record<string, unknown>,
  ): Promise<'upserted' | 'skipped'> {
    const sanitized =
      typeof query === 'object' && query !== null && !Array.isArray(query)
        ? sanitizePostbackQuery(query as Record<string, unknown>)
        : {};
    const offerIdRaw = firstQueryValue(sanitized, 'offer_id');
    const providerOfferId = offerIdRaw
      ? Number.parseInt(offerIdRaw, 10)
      : Number.NaN;
    const affSub = firstQueryValue(sanitized, 'aff_sub', 'aff_sub1');
    const affSub2 = firstQueryValue(sanitized, 'aff_sub2');
    const claimedUserId = parseUserIdFromAffSub1(affSub);
    // #3133: each outcome is also noted in the order-notice log. The note never
    // changes what is saved or returned. Lookups are covered too: a throw from
    // any lookup or from the save is noted once (save_failed, with a reason that
    // names the phase) and rethrown unchanged, so the 5xx makes Involve send the
    // notice again.
    let phase: 'lookup' | 'save' = 'lookup';
    let payload: ReturnType<typeof mapPostbackQueryToConversion> = null;
    let finalized: Record<string, unknown> | null;
    // #3107: the lifecycle's verdict on this postback's write, for the tracked
    // notice at the end.
    const writeReceipt: ConversionWriteReceipt = {};
    try {
      const manualActivation =
        claimedUserId !== null && Number.isInteger(providerOfferId)
          ? await this.findOwnedManualOfferActivation(
              claimedUserId,
              affSub2,
              providerOfferId,
            )
          : null;

      const catalogMerchantId = Number.isInteger(providerOfferId)
        ? await this.resolveMerchantId(providerOfferId)
        : 0;
      const manualIdentityMatches =
        manualActivation !== null &&
        (catalogMerchantId === 0 ||
          catalogMerchantId === manualActivation.provider_merchant_id);
      const merchantId = manualIdentityMatches
        ? manualActivation.provider_merchant_id
        : catalogMerchantId;

      payload = mapPostbackQueryToConversion(sanitized, merchantId);
      if (!payload) {
        // #3133 C1 — logged too, so a run of unreadable notices is visible and
        // still counts as Involve being alive for the 24-hour silence check.
        this.noteInvolveNotice({
          outcome: 'dropped',
          reason: 'unmappable_payload',
          conversion_id: firstQueryValue(sanitized, 'conversion_id'),
          offer_id: providerOfferId,
        });
        return 'skipped';
      }

      const manualProviderBound =
        Number.isInteger(providerOfferId) &&
        (await this.hasManualProviderBinding(providerOfferId, merchantId));
      let attributionCandidate = payload;
      let persistedManualIdentityMatches = false;
      if (
        manualActivation === null &&
        !manualIdentityMatches &&
        claimedUserId !== null &&
        affSub2 &&
        OBJECT_ID_HEX_24.test(affSub2)
      ) {
        const recovered = await this.recoverPersistedManualAttribution(
          payload,
          affSub2,
        );
        if (recovered) {
          attributionCandidate = recovered;
          persistedManualIdentityMatches = true;
        }
      }

      let matched = false;
      if (claimedUserId !== null && typeof payload.offer_id === 'number') {
        if (manualProviderBound) {
          // A provider identity bound to a manual catalogue row must never
          // downgrade to an ordinary/Xtra mint and therefore to the provider or
          // global cap. It needs either the live receipt or the exact immutable
          // attribution already stored on this conversion.
          matched = manualIdentityMatches || persistedManualIdentityMatches;
        } else {
          matched = await this.hasIssuedMint(
            claimedUserId,
            payload.offer_id,
            'involve',
            merchantId,
          );
          if (!matched) {
            matched = manualIdentityMatches || persistedManualIdentityMatches;
          }
        }
      }
      // #3103 — same as the pull path: a reviewed claim-attach stands for a
      // postback that still names no other member.
      const claimAttachment = matched
        ? null
        : await this.findMemberClaimAttachment(
            payload.conversion_id,
            claimedUserId,
          );
      if (claimAttachment) {
        matched = true;
      }
      // #3108: the stored row is read for the released-order skip and the
      // rejection rule below, even when this notice matched, so a matched postback
      // cannot reach the lifecycle and rewrite a released order. A release receipt
      // does not make a postback attributed (see the pull path).
      const stored = await this.findPostbackPredecessor(payload, 'involve');
      // #3108 (1b): as in the pull lane, a postback never changes a released
      // order except to reject it. The notice is still logged, as dropped.
      if (
        holdReleaseOf(stored) !== null &&
        !isRejectedConversionStatus(attributionCandidate.conversion_status)
      ) {
        this.logger.log(
          `released_row_postback_skipped source=involve conversion_id=${String(payload.conversion_id)} status=${String(attributionCandidate.conversion_status)}`,
        );
        this.noteInvolveNotice({
          outcome: 'dropped',
          reason: 'released_row_postback',
          conversion_id: payload.conversion_id,
          offer_id: payload.offer_id,
        });
        return 'skipped';
      }
      // #3108: a rejection that lands on a released order is not held for
      // attribution (see the pull path). A row still held is not moved.
      const rejectionAfterRelease =
        !matched &&
        isRejectedConversionStatus(attributionCandidate.conversion_status) &&
        leftReviewableHold(stored);
      // Three distinct triage buckets, all unattributable but not equally
      // interesting: an explicit guest sentinel is expected anonymous traffic; no
      // parsable user is the hand-pasted-link signature; a parsable user with no
      // mint is the forgery/mismatch signature.
      const attributed = applyAttributionQuarantine(
        attributionCandidate,
        matched || rejectionAfterRelease,
        claimedUserId === null
          ? isGuestAffSub(affSub)
            ? UNATTRIBUTED_GUEST_REASON
            : UNATTRIBUTED_LINK_REASON
          : UNMATCHED_ATTRIBUTION_REASON,
      );
      // Soft mapper flags (amount_out_of_range) and forgeable offer_name values
      // must still leave conversion_status != approved: attribution alone keeps
      // a matched mint through with flagged:true, which only the flag-aware
      // readers read (see the receipt-lift comment in
      // upsertWithAttributionReceipt); purchase points and the referral bonus
      // read the status.
      // SEC-9 — then the postback-trust holds (backdated, unconfirmed approval).
      const guarded = withMemberClaimRecord(
        await this.applyPostbackTrust(
          applyPostbackIntegrityQuarantine(attributed),
          {
            source: 'involve',
            claimedUserId,
            matched,
            merchantId,
            predecessor: stored,
          },
        ),
        claimAttachment,
      );

      // #3484: the partner's own word from the query. The mapper folds it into
      // conversion_status, so it is read here, before the write.
      const partnerWord = partnerStatusWord(
        firstQueryValue(sanitized, 'status', 'conversion_status'),
      );
      // #3107 D36: only the daily pull approves. A postback that would approve
      // an order we store, or record the partner's `paid` word for one, writes
      // nothing: it is noted as dropped and answered 200. The order stays as
      // stored, so a pending one stays in the nightly re-read, which applies
      // the partner's own status and word. See `postbackAwaitsPull`.
      if (postbackAwaitsPull(stored, guarded.conversion_status, partnerWord)) {
        this.logger.warn(
          `${POSTBACK_AWAITS_PULL_REASON} source=involve conversion_id=${String(payload.conversion_id)} stored_status=${canonicalConversionStatus(stored.conversion_status) || 'none'} paid_word=${partnerWord === 'paid' ? 'yes' : 'no'}`,
        );
        this.noteInvolveNotice({
          outcome: 'dropped',
          reason: POSTBACK_AWAITS_PULL_REASON,
          conversion_id: payload.conversion_id,
          offer_id: payload.offer_id,
        });
        return 'skipped';
      }

      // #3107 (#4483 follow-up 3): an order we store as approved keeps what it
      // pays. A postback that keeps it approved writes nothing: it is noted as
      // dropped and answered 200, and the nightly re-read applies Involve's own
      // figures. See `postbackKeepsApprovedOrder`.
      if (postbackKeepsApprovedOrder(stored, guarded.conversion_status)) {
        this.logger.warn(
          `${POSTBACK_ON_APPROVED_ORDER_REASON} source=involve conversion_id=${String(payload.conversion_id)}`,
        );
        this.noteInvolveNotice({
          outcome: 'dropped',
          reason: POSTBACK_ON_APPROVED_ORDER_REASON,
          conversion_id: payload.conversion_id,
          offer_id: payload.offer_id,
        });
        return 'skipped';
      }

      // An FX outage no longer refuses here: the row is stored as pending in its
      // original currency (#3097). A null is a refusal: nothing was written, so the
      // old `?? guarded` fallback was telling the member "we tracked your
      // purchase" and emitting conversion_recorded about a row that does not
      // exist. ACK it (retrying a malformed payload is pointless) and stay quiet.
      phase = 'save';
      finalized = await this.upsertConversion(
        guarded,
        { adapter: 'postback', authoritative: false },
        partnerWord === undefined
          ? null
          : { network: 'involve', word: partnerWord },
        writeReceipt,
      );
    } catch (error) {
      this.noteInvolveNotice({
        outcome: 'save_failed',
        reason: phase === 'save' ? 'ingest_exception' : 'lookup_exception',
        conversion_id:
          payload?.conversion_id ?? firstQueryValue(sanitized, 'conversion_id'),
        offer_id:
          payload?.offer_id ??
          (Number.isInteger(providerOfferId) ? providerOfferId : undefined),
      });
      throw error;
    }
    if (finalized === null) {
      this.noteInvolveNotice({
        outcome: 'save_failed',
        reason: 'refused',
        conversion_id: payload.conversion_id,
        offer_id: payload.offer_id,
      });
      return 'skipped';
    }

    if (writeReceipt.partnerReversalRefused === true) {
      // #3107 D3-B: the take-back line refused the notice, so nothing of it
      // was saved.
      this.noteInvolveNotice({
        outcome: 'dropped',
        reason: PARTNER_REVERSAL_REFUSED_REASON,
        conversion_id: payload.conversion_id,
        offer_id: payload.offer_id,
      });
    } else {
      const savedStatus = String(finalized.conversion_status ?? '')
        .trim()
        .toLowerCase();
      const held = savedStatus === QUARANTINE_STATUS;
      this.noteInvolveNotice({
        outcome: held ? 'held' : 'saved',
        reason: held
          ? String(finalized.flag_reason ?? '') || 'quarantined'
          : savedStatus || 'saved',
        conversion_id: finalized.conversion_id,
        offer_id: finalized.offer_id,
        conversion_status: savedStatus,
      });
    }

    this.captureConversionRecorded(sanitized, finalized);
    // Use the post-linkage payload. Manual activation identity checks run
    // during upsertConversion and may quarantine a row that passed the issued
    // mint guard above; side effects must reflect that final durable state.
    // #3107: and the lifecycle's verdict, so a notice the order did not take
    // (a late pending the forward-only guard refused) sends nothing.
    await this.notifyCashbackTracked(finalized, writeReceipt.outcome);

    return 'upserted';
  }

  /**
   * #3133 C1/F3: note one partner order notice in the notice log.
   *
   * Bookkeeping, never a gate. It is started and NOT awaited, so a slow or
   * failing log (or the save-failure email behind it) cannot delay or fail
   * the postback, and it is never consulted for what to save. Only the
   * partner, ids, outcome and a code are passed: never the query string, the
   * postback token, the member tag or an amount.
   */
  private notePartnerNotice(
    partner: NetworkSource,
    input: Omit<RecordPartnerNoticeInput, 'partner' | 'received_at'>,
  ): void {
    const notices = this.partnerNotices;
    if (!notices) return;
    try {
      void Promise.resolve(notices.record({ ...input, partner })).catch(
        (error: unknown) => this.logNoticeHookFailure(error),
      );
    } catch (error) {
      this.logNoticeHookFailure(error);
    }
  }

  /** #3133 C1: an Involve notice, noted by `upsertFromPostback`. */
  private noteInvolveNotice(
    input: Omit<RecordPartnerNoticeInput, 'partner' | 'received_at'>,
  ): void {
    this.notePartnerNotice(INVOLVE_NOTICE_PARTNER, input);
  }

  private logNoticeHookFailure(error: unknown): void {
    this.logger.error(
      `partner_order_notice_hook_failed: ${
        error instanceof Error ? error.name : 'unknown error'
      }`,
    );
  }

  /**
   * "We tracked your purchase" email.
   *
   * Wired to the POSTBACK path only — never to `upsertConversion`, which is also
   * the authoritative-pull/cron reconciliation path. A backfill pass there would
   * email every member with a historical pending row, all at once, about
   * purchases they made months ago. A postback IS the live tracking moment.
   *
   * Gated on `pending` because the approved transition has no member notice
   * until a correct "confirmed" notice is built (#3100 follow-up). Telling a
   * member "it becomes withdrawable once the store confirms" about a row that is
   * already confirmed misstates where their money is, so this tracked notice stays
   * gated on `pending` and must not be reused for approvals. Repeat postbacks for
   * the same pending conversion are harmless: the conversion id is the occurrence
   * identity, so the delivery ledger fences them.
   *
   * #3107 paid-only: while `PAID_ONLY_WITHDRAW_FROM` is set, an Involve purchase
   * becomes withdrawable only once the store has paid GoGoCash
   * (`waitsForPartnerPayment`), so the vars carry `withdrawableWhen:
   * 'partner_paid'` and the copy says so. Unset adds nothing: the vars are
   * exactly what they were.
   *
   * #3107 (review L3 of #4479): only for a notice the stored order took.
   * `writeOutcome` is the lifecycle's verdict on this postback's write. The
   * forward-only guard refuses a late `pending` for an order already approved,
   * paid or rejected (`ignored_regression`, logged `status_regression_ignored`),
   * and a `stale` notice is not written either. The payload still says
   * `pending` but the order does not, so nothing is sent; nor for
   * `excluded_synthetic`, a quest prize row rather than a purchase. A
   * `duplicate` leaves the order as this notice says, so it is sent: an order
   * the pull stored as pending first still gets its one notice, and the
   * delivery ledger fences repeats. No verdict recorded sends nothing.
   */
  private async notifyCashbackTracked(
    payload: Record<string, unknown>,
    writeOutcome: ConversionWriteReceipt['outcome'],
  ): Promise<void> {
    if (!this.notifications) return;
    if (!PARTNER_WORD_WRITTEN_OUTCOMES.has(writeOutcome)) return;
    if (String(payload.conversion_status ?? '').toLowerCase() !== 'pending') {
      return;
    }
    const userId = parseUserIdFromAffSub1(
      typeof payload.aff_sub1 === 'string' ? payload.aff_sub1 : undefined,
    );
    if (!userId) return;

    const payout = Number(payload.payout ?? 0);
    try {
      const waitsForPayment = waitsForPartnerPayment(
        payload,
        resolvePaidOnlyWithdrawFrom(),
      );
      await this.notifications.dispatch({
        userId,
        event: 'cashback.tracked',
        // Namespaced so a future provider's conversion id cannot collide with
        // Involve's in the shared delivery ledger.
        occurrenceId: `involve:conversion:${String(payload.conversion_id ?? '')}`,
        vars: {
          // #3106: cut to 2 decimals, never rounded.
          amount: Number.isFinite(payout) ? cutMoney2(payout).toFixed(2) : '',
          currency: String(payload.currency ?? ''),
          merchant: String(payload.offer_name ?? ''),
          reference: String(payload.conversion_id ?? ''),
          ...(waitsForPayment
            ? { withdrawableWhen: 'partner_paid' as const }
            : {}),
        },
      });
    } catch {
      // Involve retries any non-2xx postback. A mail outage must not push us
      // into a re-ingest loop over a conversion we already stored.
    }
  }

  /**
   * PDPA-safe conversion event. Emitted when a postback is accepted (mapped and
   * upserted). Carries only source/status/offer + a coarse payout band and a
   * has_user boolean — never the raw aff_sub, sale amount, or payout value.
   *
   * When aff_sub is unresolvable, emit `conversion_orphaned` under the shared
   * system distinct id instead — never mint a synthetic per-conversion person.
   *
   * #1944: when the lifecycle service is wired (production), it already emits
   * `conversion_recorded` once on first insert and `conversion_status_changed`
   * on later writes. This helper must not fire `conversion_recorded` again —
   * Involve retries and status pings were multiplying the consent-suppression
   * counter for the same stock. Orphans stay here; lifecycle cannot see them.
   */
  private captureConversionRecorded(
    sanitized: InvolvePostbackQuery,
    payload: Record<string, unknown>,
  ): void {
    if (!this.analytics) return;
    const affSub = firstQueryValue(sanitized, 'aff_sub', 'aff_sub1');
    const userId = parseUserIdFromAffSub1(affSub);
    if (userId === null) {
      const reason =
        typeof payload.flag_reason === 'string' && payload.flag_reason
          ? payload.flag_reason
          : isGuestAffSub(affSub)
            ? UNATTRIBUTED_GUEST_REASON
            : UNATTRIBUTED_LINK_REASON;
      this.analytics
        .capture(
          'conversion_orphaned',
          {
            requestDistinctId: ANALYTICS_SYSTEM_DISTINCT_ID,
            platform: 'api',
          },
          {
            network: 'involve',
            reason,
            // #incident-2026-08 — an orphan with no merchant and no amount is
            // an alert nobody can act on. These are the two questions asked
            // first, and both are already resolved on this path.
            offer_id:
              typeof payload.offer_id === 'string' ||
              typeof payload.offer_id === 'number'
                ? payload.offer_id
                : undefined,
            merchant_id:
              typeof payload.merchant_id === 'string' ||
              typeof payload.merchant_id === 'number'
                ? payload.merchant_id
                : undefined,
            amount_band: amountBand(
              typeof payload.payout === 'number' ? payload.payout : undefined,
            ),
          },
        )
        .catch((error: unknown) =>
          this.logger.error(
            `Analytics emit failed for conversion_orphaned: ${
              error instanceof Error ? error.name : 'unknown error'
            }`,
          ),
        );
      return;
    }
    if (this.lifecycleService) {
      return;
    }
    this.analytics
      .capture(
        'conversion_recorded',
        { userId, platform: 'api' },
        {
          source: 'involve',
          status: String(payload.conversion_status ?? 'unknown'),
          offer_id:
            typeof payload.offer_id === 'string' ||
            typeof payload.offer_id === 'number'
              ? payload.offer_id
              : undefined,
          amount_band: amountBand(
            typeof payload.payout === 'number' ? payload.payout : undefined,
          ),
          has_user: true,
        },
      )
      .catch((error: unknown) =>
        this.logger.error(
          `Analytics emit failed for conversion_recorded: ${
            error instanceof Error ? error.name : 'unknown error'
          }`,
        ),
      );
  }

  /**
   * Authoritative-pull / cron path. Emits `conversion_recorded` only when the
   * lifecycle actually applied a write (not duplicate/stale/quarantine abort)
   * AND the lifecycle service is not already emitting that event itself.
   */
  private captureAuthoritativeConversionRecorded(
    payload: Record<string, unknown>,
    applied: boolean,
  ): void {
    if (!this.analytics || !applied) return;
    const affSub =
      typeof payload.aff_sub1 === 'string' ? payload.aff_sub1 : undefined;
    const userId = parseUserIdFromAffSub1(affSub);
    if (userId === null) {
      const reason =
        typeof payload.flag_reason === 'string' && payload.flag_reason
          ? payload.flag_reason
          : 'unresolvable_aff_sub';
      this.analytics
        .capture(
          'conversion_orphaned',
          {
            requestDistinctId: ANALYTICS_SYSTEM_DISTINCT_ID,
            platform: 'api',
          },
          {
            network: String(payload.source ?? 'involve'),
            reason,
            // Same triage fields as the postback path above. This is the path
            // that produced all 319 `unresolvable_aff_sub` orphans, so it is
            // the one an alert will most often be pointing at.
            offer_id:
              typeof payload.offer_id === 'string' ||
              typeof payload.offer_id === 'number'
                ? payload.offer_id
                : undefined,
            merchant_id:
              typeof payload.merchant_id === 'string' ||
              typeof payload.merchant_id === 'number'
                ? payload.merchant_id
                : undefined,
            amount_band: amountBand(
              typeof payload.payout === 'number' ? payload.payout : undefined,
            ),
          },
        )
        .catch((error: unknown) =>
          this.logger.error(
            `Analytics emit failed for conversion_orphaned: ${
              error instanceof Error ? error.name : 'unknown error'
            }`,
          ),
        );
      return;
    }
    if (this.lifecycleService) {
      return;
    }
    this.analytics
      .capture(
        'conversion_recorded',
        { userId, platform: 'api' },
        {
          source: String(payload.source ?? 'involve'),
          status: String(payload.conversion_status ?? 'unknown'),
          offer_id:
            typeof payload.offer_id === 'string' ||
            typeof payload.offer_id === 'number'
              ? payload.offer_id
              : undefined,
          amount_band: amountBand(
            typeof payload.payout === 'number' ? payload.payout : undefined,
          ),
          has_user: true,
        },
      )
      .catch((error: unknown) =>
        this.logger.error(
          `Analytics emit failed for conversion_recorded: ${
            error instanceof Error ? error.name : 'unknown error'
          }`,
        ),
      );
  }

  async upsertConversion(
    conversion: Record<string, unknown>,
    lifecycleOptions: ConversionLifecycleOptions = {
      adapter: 'authoritative_pull',
      authoritative: true,
    },
    partner: PartnerStatusReceipt | null = null,
    writeReceipt?: ConversionWriteReceipt,
  ): Promise<Record<string, unknown> | null> {
    return this.storeConversion(
      conversion,
      lifecycleOptions,
      null,
      partner,
      writeReceipt,
    );
  }

  /**
   * The write behind {@link upsertConversion}. A release receipt the
   * authoritative pull confirmed is passed beside the payload and never inside
   * it, because the payload is stripped of every internal field first (#3108).
   * The partner's word (#3484) travels the same way, and so does the write
   * receipt (#3107), which this fills with the lifecycle's verdict.
   */
  private async storeConversion(
    conversion: Record<string, unknown>,
    lifecycleOptions: ConversionLifecycleOptions,
    holdRelease: HoldReleaseReceipt | null,
    partner: PartnerStatusReceipt | null,
    writeReceipt?: ConversionWriteReceipt,
  ): Promise<Record<string, unknown> | null> {
    // #5862 W-1: a partner's `raw` never carries the Keep stamp, which still
    // counts as kept (hold-keep-record.ts). Only our own replay of a row we
    // stored keeps it, as the forensic copy a real Keep wrote.
    const providerConversion = INTERNAL_REPLAY_ADAPTERS.has(
      lifecycleOptions.adapter ?? '',
    )
      ? { ...conversion }
      : withoutLegacyKeepStamp({ ...conversion });
    stripInternalAttributionFields(providerConversion);
    if (holdRelease) {
      providerConversion[HOLD_RELEASE_FIELD] = holdRelease;
    }
    const conversionId = providerConversion.conversion_id;
    if (conversionId === undefined || conversionId === null) {
      return null;
    }

    const status =
      typeof providerConversion.conversion_status === 'string'
        ? providerConversion.conversion_status
        : undefined;
    const normalized: Record<string, unknown> = {
      ...providerConversion,
      conversion_status: normalizeConversionStatus(status),
    };

    const payload = normalized as Record<string, unknown> & {
      aff_sub1?: string;
      aff_sub2?: string;
      user_id?: import('mongoose').Types.ObjectId;
    };

    const linked = await this.applyActivationLinkage(payload);
    // #4336 slice C: after the click is linked to the account that made it,
    // a row for a closed (merged) account is re-owned by the kept account,
    // before its market is stamped and before anything is persisted.
    const forwarded = await this.forwardMergedOwnerOrRefuse(
      enrichConversionWithUserId(linked),
      lifecycleOptions.adapter,
    );
    if (forwarded === null) return null;
    const enriched = await this.stampTapSnapshot(
      await this.stampRowMarket(forwarded),
    );

    // M0.2 (SEA expansion): the ledger prices THB/USD only. Local-currency
    // rows are converted to USD here — after activation linkage (which
    // validates the PROVIDER currency against the catalog snapshot) and
    // before any persist or lifecycle write. #3097: a partner order with no
    // usable rate is stored as pending in its original currency
    // (`ingest_fx_pending`) and priced by the next pull/postback that finds a
    // rate; the remaining refusals are delayed money over wrong money, and
    // never the silent zero-valuation this replaces.
    const pricing = await this.priceConversionForLedger(
      enriched,
      conversionId,
      lifecycleOptions.adapter,
    );
    if (pricing.outcome === 'refused') {
      // #1912 — refusing is only ever a DELAY on the pull/admin adapters: they
      // re-read the same conversion next cycle, so returning null there is
      // right. On a postback it is a LOSS, because the handler ACKs 200 and
      // the provider never sends the row again. A retryable refusal therefore
      // has to leave as a non-2xx, which also stops the "we tracked your
      // purchase" side effects downstream from firing for a row we did not
      // store.
      if (
        pricing.refusal === 'retryable' &&
        lifecycleOptions.adapter === 'postback'
      ) {
        // A non-2xx here would make the provider re-send — but the same 5xx
        // also reaches the Accesstrade and Optimise postback handlers, and this
        // codebase deliberately ACKs 200 on those URLs precisely so a provider
        // does not DISABLE them (see involve.controller.ts). An FX outage is
        // exactly the unbounded, minutes-to-hours 5xx run that triggers that,
        // and a disabled postback URL loses every conversion until a human gets
        // the provider to re-enable it — strictly worse than the rows a retry
        // would have saved, and not recoverable by us alone.
        //
        // So: still ACK, but make the loss visible and repayable instead of
        // silent. `conversion_pricing_deferred` is the line to alert on and the
        // handle a re-pricing sweep works from.
        this.logger.error(
          `conversion_pricing_deferred conversion_id=${conversionId} adapter=postback reason=retryable`,
        );
      }
      return null;
    }
    // #3114, #3132: one write-time read of the stored row, shared by the
    // compensation hold and the order-number keys, so a write still reads the
    // stored row twice: the decision read and this one (#3108).
    const writeSource = (
      typeof pricing.priced.source === 'string' && pricing.priced.source
        ? pricing.priced.source
        : 'involve'
    ) as NetworkSource;
    const storedAtWrite = await this.findPostbackPredecessor(
      pricing.priced,
      writeSource,
    );
    // #3114: a partner row for an order the member was compensated for is held
    // here, before any write, so the lifecycle and the direct write see it.
    const compensationChecked = await this.holdCompensatedOrder(
      pricing.priced,
      storedAtWrite,
    );
    // #3118 item 5: then, only while PROGRAMME_NO_CASHBACK_HOLD_ENABLED is the
    // literal 1 or true, a new order on a programme marked "Partner allows
    // cashback: No" is held for review and a row already held stays held.
    // Off, this write is exactly today's.
    const programmeChecked = programmeNoCashbackHoldEnabled()
      ? await this.holdFlaggedProgrammeOrder(
          compensationChecked,
          storedAtWrite,
          writeSource,
        )
      : compensationChecked;
    // #5438 slice 2: then, only while PROGRAM_CAP_CURRENCY_GUARD_ENABLED is
    // the literal 1, a new purchase in another cap currency from the caps
    // that pay it is held for review. dry-run only logs what 1 would hold.
    // In both, a row already held stays held. Off, this write is exactly
    // today's.
    const capCurrencyMode = capCurrencyGuardMode();
    const priced = (
      capCurrencyMode === 'off'
        ? programmeChecked
        : await this.holdCapCurrencyOrder(
            programmeChecked,
            storedAtWrite,
            writeSource,
            capCurrencyMode,
          )
    ) as typeof pricing.priced;
    // #3131 — type a rejected order from the partner's note before it is
    // stored, so the stored row and the member list agree. Bookkeeping only:
    // it adds `rejection_reason_type` and never touches the status, amounts
    // or payout (the lifecycle payload hash does not read it either). A note
    // the rules cannot sort goes on the HQ team list.
    if (this.rejectionReasons) {
      await this.rejectionReasons.stampAndQueue(
        priced as Record<string, unknown>,
        typeof priced.source === 'string' && priced.source
          ? priced.source
          : 'involve',
      );
    }
    // #3132: the order-number keys the admin search reads, from the row as it
    // will be stored: its stored order fields overlaid by this write.
    this.stampOrderNumberKeys(priced as Record<string, unknown>, storedAtWrite);
    // #3097 — a row stored in its original currency is not ledger money: no
    // quest score and no sponsor observation until a later write prices it.
    // The sponsor GMV is set once on first insert, so observing it now would
    // pin an unconverted amount forever.
    const awaitingFx = priced.ingest_fx_pending === true;

    const isAuthoritativePull =
      lifecycleOptions.adapter === 'authoritative_pull';
    // #3106 — a row first stored from here on is a new purchase.
    const firstStoredFrom = new Date();
    // #6358 Part 2 A3: a write made under the scheduler write fence (a pull
    // job's run) hands the first lock and the take-back line to the
    // lifecycle, to commit with the notice (`ingestUnderWriteFence`). With no
    // fence (a postback, an admin write, SCHEDULER_LOCK_ENABLED off), these
    // writes and the lifecycle call are exactly today's.
    const fence = this.lifecycleService ? currentWriteFence() : null;
    let reversal: PartnerReversalVerdict;
    let fencedOutcome: ConversionLifecycleOutcome | undefined;
    if (fence && this.lifecycleService) {
      ({ reversal, outcome: fencedOutcome } = await this.ingestUnderWriteFence(
        this.lifecycleService,
        fence,
        priced as Record<string, unknown>,
        lifecycleOptions,
        partner,
      ));
    } else {
      // #3106: an order already Confirmed is locked at its stored amount
      // before this notice can change it.
      await this.lockCashback(priced, 'before_write');
      // #3107 D3-B: a partner reversal of a Confirmed order becomes a
      // take-back line on the member's balance; the order keeps its status
      // and amounts (statuses only move forward). Off unless
      // PARTNER_REVERSAL_LINE_ENABLED=1.
      reversal = await this.applyPartnerReversalLine(
        priced as Record<string, unknown>,
        lifecycleOptions,
        partner,
      );
    }
    if (reversal.refuseNotice) {
      // Refused like a backwards move: no status, amount, partner word or
      // stamp is written, no notice is sent and no quest score is queued.
      if (writeReceipt) {
        writeReceipt.outcome = 'ignored_regression';
        writeReceipt.partnerReversalRefused = true;
      }
      if (
        reversal.outcome === 'take_back_recorded' &&
        this.sponsorAttribution
      ) {
        // The sponsor ledger still hears the reversal, as it did when the
        // status moved, so a reversed sale is not billed.
        await this.sponsorAttribution.observeConversion(
          priced as Record<string, unknown>,
        );
      }
      return priced;
    }

    if (this.lifecycleService) {
      const outcome =
        fencedOutcome ??
        (await this.lifecycleService.ingest(priced, lifecycleOptions));
      // #3107: the verdict for the caller (see `ConversionWriteReceipt`).
      if (writeReceipt) writeReceipt.outcome = outcome.outcome;
      await this.stampUpsizeSnapshot(priced);
      // Only a write can have stored a new purchase; a duplicate, stale,
      // quarantined or refused notice cannot.
      if (
        outcome.outcome === 'applied' ||
        outcome.outcome === 'legacy_applied'
      ) {
        await this.stampPurchaseTerms(priced, firstStoredFrom);
      }
      await this.recordTapOrderState(priced, outcome);
      await this.stampProviderShopFields(priced);
      const sideEffectPayload =
        outcome.outcome === 'quarantined'
          ? this.quarantineActivationMismatch(priced, 'lifecycle_quarantined', {
              lifecycle_outcome: 'quarantined',
            })
          : priced;
      if (isAuthoritativePull) {
        this.captureAuthoritativeConversionRecorded(
          sideEffectPayload as Record<string, unknown>,
          outcome.outcome === 'applied' || outcome.outcome === 'legacy_applied',
        );
      }
      // #2066 — only a first durable write credits quest score. `duplicate` /
      // `stale` / `excluded_synthetic` leave the conversion row unchanged;
      // enqueueing them let a provider retry double-score the same vendor id.
      // Same predicate as conversion_recorded above.
      //
      // #3097 — the one exception: the write that prices a row which was
      // waiting for a rate. The legacy path reports it `duplicate` when the
      // status did not move (pending -> pending), yet it did rewrite the row
      // in USD, and the skipped side effects are owed exactly once. Both
      // consumers are idempotent per conversion (the score is fingerprinted,
      // the sponsor event is an upsert), so a racing second pricer is safe.
      const firstCreditedWrite =
        outcome.outcome === 'applied' ||
        outcome.outcome === 'legacy_applied' ||
        (outcome.outcome === 'duplicate' &&
          pricing.pricedFromFxPending === true);
      if (firstCreditedWrite && !awaitingFx) {
        await this.enqueueProvisionalScore(priced, {
          authoritative: lifecycleOptions.authoritative === true,
          transitionVersion: outcome.transition_version,
        });
        // #2464 — confirmed-CPA observer. Skip quarantine (not in this branch)
        // and quest_synthetic_reward (checked inside observeConversion).
        if (this.sponsorAttribution) {
          await this.sponsorAttribution.observeConversion(
            priced as Record<string, unknown>,
          );
        }
      }
      // #3484 M1: the partner word goes last, so a failed write cannot skip the
      // stamps and observations above it. It stays fatal: the error reaches the
      // caller, and the provider's re-send comes back `duplicate`, which writes
      // the word.
      if (partner && PARTNER_WORD_WRITTEN_OUTCOMES.has(outcome.outcome)) {
        // #3107 D3: the approval time goes just before the word. The re-send
        // that recovers a failed word write comes back `duplicate`, which never
        // stamps, so a stamp left until after the word would be lost for good.
        // An `applied` write that names no prior status stamps only a row this
        // ingest first stored (see `recordApprovedTime`).
        if (movedIntoApproved(outcome, priced)) {
          await this.recordApprovedTime(
            priced,
            partner,
            outcome.outcome === 'applied' && outcome.from_status === undefined
              ? firstStoredFrom
              : undefined,
          );
        }
        await this.recordPartnerStatus(priced, partner);
      }
      // #3106: last, after the partner word, so an order this write made
      // Confirmed (approved, or paid under the #3107 cut-over) is locked now.
      // #6358 Part 2 A3: under the fence, in its own short transaction.
      if (fence) {
        await this.lockCashbackUnderFence(priced, fence);
      } else {
        await this.lockCashback(priced, 'after_write');
      }
      return sideEffectPayload;
    }

    if (lifecycleOptions.afterApplyInTransaction) {
      throw new ServiceUnavailableException(
        'Transactional conversion auditing is unavailable.',
      );
    }

    await this.conversionModel.findOneAndUpdate(
      { conversion_id: conversionId },
      priced,
      { upsert: true, returnDocument: 'after' },
    );
    // #3107: this branch always writes the notice (`legacy_applied`, as below).
    if (writeReceipt) writeReceipt.outcome = 'legacy_applied';
    await this.stampUpsizeSnapshot(priced);
    await this.stampPurchaseTerms(priced, firstStoredFrom);
    await this.recordTapOrderState(priced, { outcome: 'legacy_applied' });
    await this.stampProviderShopFields(priced);
    if (isAuthoritativePull) {
      this.captureAuthoritativeConversionRecorded(
        priced as Record<string, unknown>,
        true,
      );
    }
    if (!awaitingFx) {
      await this.enqueueProvisionalScore(priced, {
        authoritative: lifecycleOptions.authoritative === true,
        transitionVersion:
          typeof priced.lifecycle_transition_version === 'number'
            ? priced.lifecycle_transition_version
            : undefined,
      });
    }
    // #3484 M1: last, as in the lifecycle branch above.
    if (partner) {
      await this.recordPartnerStatus(priced, partner);
    }
    // #3106: last, as in the lifecycle branch above.
    await this.lockCashback(priced, 'after_write');
    return priced;
  }

  /**
   * #3107 D3-B — `applyPartnerReversal` with this service's stores, and its
   * log line. A store error is logged and rethrown: nothing of this notice is
   * written, and its re-send or the next pull tries again (the line and the
   * marker are written once).
   */
  private async applyPartnerReversalLine(
    priced: Record<string, unknown>,
    lifecycleOptions: ConversionLifecycleOptions,
    partner: PartnerStatusReceipt | null,
  ): Promise<PartnerReversalVerdict> {
    let verdict: PartnerReversalVerdict;
    try {
      verdict = await this.judgePartnerReversal(
        priced,
        lifecycleOptions,
        partner,
      );
    } catch (error) {
      this.logPartnerReversalFailed(priced, error);
      throw error;
    }
    this.reportPartnerReversal(priced, verdict);
    return verdict;
  }

  /**
   * `applyPartnerReversal` with this service's stores, unlogged. With a
   * session (#6358 Part 2 A3) every read and write runs in that transaction
   * and no store error is caught, a duplicate line key included.
   */
  private async judgePartnerReversal(
    priced: Record<string, unknown>,
    lifecycleOptions: ConversionLifecycleOptions,
    partner: PartnerStatusReceipt | null,
    session?: ClientSession,
  ): Promise<PartnerReversalVerdict> {
    return applyPartnerReversal(
      {
        conversionModel: this.conversionModel as never,
        offerModel: this.offerModel as never,
        feeRateModel: (this.feeRateModel ?? null) as never,
        walletAdjustmentModel: (this.walletAdjustmentModel ?? null) as never,
        // #5862 X2: a line follows the order's owner through a merge.
        userModel: this.userModel as never,
        ...(session ? { session } : {}),
      },
      priced,
      {
        adapter: lifecycleOptions.adapter,
        authoritative: lifecycleOptions.authoritative === true,
        partnerWord: partner?.word,
      },
    );
  }

  private partnerReversalTag(priced: Record<string, unknown>): string {
    return `source=${String(priced.source ?? 'involve')} conversion_id=${String(priced.conversion_id)}`;
  }

  private logPartnerReversalFailed(
    priced: Record<string, unknown>,
    error: unknown,
  ): void {
    this.logger.error(
      `partner_reversal_failed ${this.partnerReversalTag(priced)} error=${error instanceof Error ? error.name : 'UnknownError'}`,
    );
  }

  /**
   * The verdict's log line, once the line it describes is written. An
   * operator write refused for an open take-back throws its 409 here.
   */
  private reportPartnerReversal(
    priced: Record<string, unknown>,
    verdict: PartnerReversalVerdict,
  ): void {
    const tag = this.partnerReversalTag(priced);
    if (verdict.outcome === 'operator_refused') {
      // An expected refusal, not a failure: never `partner_reversal_failed`.
      this.logger.warn(
        `partner_reversal_operator_refused ${tag} episode=${verdict.episode} status=${String(priced.conversion_status ?? '').slice(0, 32)}`,
      );
      throw new ConflictException({
        code: PARTNER_REVERSAL_OPEN_CODE,
        message: PARTNER_REVERSAL_OPEN_MESSAGE,
      });
    }
    if (verdict.outcome === 'take_back_recorded') {
      this.logger.warn(
        `partner_reversal_take_back ${tag} episode=${verdict.episode} currency=${verdict.currency}`,
      );
    } else if (verdict.outcome === 'take_back_repeat') {
      this.logger.log(
        `partner_reversal_take_back_repeat ${tag} episode=${verdict.episode}`,
      );
    } else if (verdict.outcome === 'take_back_skipped') {
      this.logger.warn(
        `partner_reversal_take_back_skipped ${tag} reason=${verdict.reason}`,
      );
    } else if (verdict.outcome === 'restored') {
      this.logger.warn(
        `partner_reversal_restored ${tag} episode=${verdict.episode} currency=${verdict.currency}`,
      );
    } else if (verdict.outcome === 'restore_skipped') {
      this.logger.warn(
        `partner_reversal_restore_skipped ${tag} reason=${verdict.reason}`,
      );
    }
  }

  /**
   * #6358 Part 2 A3: the write of a scheduled job's run, made under its
   * write fence. The first cashback lock and the take-back line run in the
   * lifecycle's `beforeWriteInTransaction` hook, in that order:
   * - task-v2 path: inside the lifecycle transaction, on every attempt,
   *   after the fence check, its first write. The lock, the line, its marker
   *   and the status commit together or not at all, and a refused fence
   *   writes none of them. Founder decision Q3 ("Yes, delay it"): any error
   *   the lock throws (a database error, or a fault in the lock itself)
   *   aborts the notice, which waits for the next pull and is never written
   *   without the lock.
   * - legacy path (no transaction): the lifecycle checks `assertHeld()`
   *   before the hook, and the line is checked again right before it
   *   writes. Founder decision "Q3 legacy: A": an error the lock throws
   *   delays the notice here too. The hook runs before the lifecycle reads
   *   or writes the order, so nothing of the notice is written.
   * In a transaction, the lock's lines and the verdict are logged once,
   * after the commit; a failure is logged once, when it ends the write.
   */
  private async ingestUnderWriteFence(
    lifecycle: QuestConversionLifecycleService,
    fence: WriteFence,
    priced: Record<string, unknown>,
    lifecycleOptions: ConversionLifecycleOptions,
    partner: PartnerStatusReceipt | null,
  ): Promise<{
    reversal: PartnerReversalVerdict;
    outcome: ConversionLifecycleOutcome;
  }> {
    const lockLines = heldLogLines();
    // What the last attempt of the hook did; a holder, so the closure's
    // writes are read back below.
    const attempt: {
      reversal: PartnerReversalVerdict;
      inTransaction: boolean;
      failure: {
        step: 'cashback_lock' | 'partner_reversal';
        error: unknown;
      } | null;
    } = {
      reversal: { refuseNotice: false, outcome: 'off' },
      inTransaction: false,
      failure: null,
    };
    const beforeWriteInTransaction = async (
      session: ClientSession | undefined,
    ): Promise<{ refuseNotice: boolean }> => {
      lockLines.clear();
      attempt.reversal = { refuseNotice: false, outcome: 'off' };
      attempt.failure = null;
      attempt.inTransaction = session !== undefined;
      if (session) await fence.assertInSession(session);
      try {
        // Q3 on both paths: a store error escapes, before any write of the
        // notice, and is logged below as `notice=delayed`.
        await this.lockCashback(
          priced,
          'before_write',
          session,
          session ? lockLines : this.logger,
          true,
        );
      } catch (error) {
        attempt.failure = { step: 'cashback_lock', error };
        throw error;
      }
      if (!session) await fence.assertHeld();
      try {
        attempt.reversal = await this.judgePartnerReversal(
          priced,
          lifecycleOptions,
          partner,
          session,
        );
      } catch (error) {
        attempt.failure = { step: 'partner_reversal', error };
        throw error;
      }
      // Legacy: the line is written already, so it is answered as today.
      if (!session) this.reportPartnerReversal(priced, attempt.reversal);
      return { refuseNotice: attempt.reversal.refuseNotice };
    };
    let outcome: ConversionLifecycleOutcome;
    try {
      outcome = await lifecycle.ingest(priced, {
        ...lifecycleOptions,
        writeFence: fence,
        beforeWriteInTransaction,
      });
    } catch (error) {
      const failure = attempt.failure;
      if (failure?.error === error) {
        if (failure.step === 'cashback_lock') {
          this.logger.warn(
            `cashback_lock_failed conversion_id=${String(priced.conversion_id)} stage=before_write reason=${
              error instanceof Error ? error.name : 'UnknownError'
            } notice=delayed`,
          );
        } else {
          this.logPartnerReversalFailed(priced, error);
        }
      }
      throw error;
    }
    // The lifecycle can answer after an abort (a duplicate parked as another
    // order's merchant-order claim): then nothing the hook wrote committed,
    // so its lock and verdict are neither logged nor answered.
    if (outcome.before_write_rolled_back) {
      return { reversal: { refuseNotice: false, outcome: 'off' }, outcome };
    }
    if (attempt.inTransaction) {
      lockLines.flushTo(this.logger);
      this.reportPartnerReversal(priced, attempt.reversal);
    }
    return { reversal: attempt.reversal, outcome };
  }

  /**
   * #3484: record the partner's own word on the stored row, and the paid time
   * the first time an Involve word reads `paid`. Runs only after a write that
   * kept the notice (applied, legacy_applied, duplicate). The conversion_status
   * guard means a held row takes no word until it is released. The paid time is
   * written only while absent or null, so no later read can move it. A bare
   * `null` filter matches a missing or a null field, as Mongo does.
   */
  private async recordPartnerStatus(
    stored: Record<string, unknown>,
    partner: PartnerStatusReceipt,
  ): Promise<void> {
    const involve = partner.network === 'involve';
    const identity = {
      conversion_id: stored.conversion_id,
      source: involve ? { $in: ['involve', null] } : partner.network,
      conversion_status: { $ne: QUARANTINE_STATUS },
    };
    await this.conversionModel.updateOne(
      { ...identity, partner_status: { $ne: partner.word } } as never,
      { $set: { partner_status: partner.word } },
    );
    if (involve && partner.word === 'paid') {
      await this.conversionModel.updateOne(
        { ...identity, partner_paid_at: null } as never,
        { $set: { partner_paid_at: new Date() } },
      );
    }
  }

  /**
   * #3107 D3: the first time a partner ingest moved this row into approved.
   * Guarded on the stored status still being approved and on the stamp being
   * absent or null, so a racing rejection is not stamped and no later write
   * moves the time. Runs only after `movedIntoApproved`.
   *
   * `firstStoredFrom` is passed only for an `applied` write that names no prior
   * status. A pre-v2 row's first v2 re-read is such a write, so the stamp is
   * written only for a row created at or after that instant, that is, a row this
   * ingest first stored (the rule `stampPurchaseTerms` uses).
   * Known limit: a pre-v2 pending row whose very first v2 write is its approval
   * gets no stamp and falls back to the purchase-time rule in
   * `isConfirmedConversion`.
   */
  private async recordApprovedTime(
    stored: Record<string, unknown>,
    partner: PartnerStatusReceipt,
    firstStoredFrom?: Date,
  ): Promise<void> {
    await this.conversionModel.updateOne(
      {
        conversion_id: stored.conversion_id,
        source:
          partner.network === 'involve'
            ? { $in: ['involve', null] }
            : partner.network,
        conversion_status: approvedConversionStatusMongoMatch(),
        partner_approved_at: null,
        ...(firstStoredFrom ? { createdAt: { $gte: firstStoredFrom } } : {}),
      } as never,
      { $set: { partner_approved_at: new Date() } },
    );
  }

  /**
   * #3109 — copy the tap facts onto the order when `aff_sub3` carries a tap ID
   * (`t_<id>`) of the member the order already belongs to.
   *
   * Runs AFTER attribution (activation linkage, member, market) and reads
   * nothing but `aff_sub3` and the resolved `user_id`, so it can never change
   * who the order belongs to, whether it is held, or what it pays: `aff_sub2`
   * stays the only activation receipt. Never throws into ingest; without a
   * match the row is exactly what it would have been.
   */
  private async stampTapSnapshot<T extends Record<string, unknown>>(
    conversion: T,
  ): Promise<T> {
    if (!this.trackingTaps) return conversion;
    const snapshot = await this.trackingTaps.linkConversion(
      conversion.aff_sub3,
      conversion,
    );
    return snapshot ? { ...conversion, ...snapshot } : conversion;
  }

  /**
   * #3109 — tell the tap how its order now stands, so the tap is kept while the
   * order is Pending and expires 30 / 90 days after Confirmed / Rejected.
   *
   * Only an outcome that wrote (or re-confirmed) this status says what is
   * stored. A stale, held or ignored notice passes `null`: the tap keeps what
   * it knew, and a new link counts as Pending. Never throws into ingest.
   */
  private async recordTapOrderState(
    conversion: Record<string, unknown>,
    outcome: { outcome: string; to_status?: string },
  ): Promise<void> {
    if (!this.trackingTaps || !conversion.tap_id) return;
    let key: string;
    try {
      key = canonicalConversionIdentity(conversion);
    } catch {
      return;
    }
    const written =
      outcome.outcome === 'applied' ||
      outcome.outcome === 'legacy_applied' ||
      outcome.outcome === 'duplicate';
    await this.trackingTaps.recordOrderState(
      conversion.tap_id,
      key,
      written
        ? tapOrderStateForStatus(
            outcome.to_status ?? conversion.conversion_status,
          )
        : null,
    );
  }

  /**
   * #3106 — save the brand terms in force on a purchase this ingest stored for
   * the first time (`stampPurchaseTermsSnapshot`). Runs after the upsize stamp,
   * so the saved Max cap includes the saved upsize decision. A failure is
   * logged and swallowed: the purchase then keeps the live terms, as every
   * purchase did before #3106, and is never stamped later by a re-ingest.
   * With BRAND_TERMS_HISTORY_FROM set, the terms are the ones in force at the
   * purchase time (#3106).
   */
  private async stampPurchaseTerms(
    conversion: Record<string, unknown>,
    firstStoredFrom: Date,
  ): Promise<void> {
    try {
      const outcome = await stampPurchaseTermsSnapshot(
        {
          conversionModel: this.conversionModel as never,
          offerModel: this.offerModel as never,
          feeRateModel: (this.feeRateModel ?? null) as never,
          termsVersionModel: (this.brandTermsVersionModel ?? null) as never,
          warn: (message: string) => this.logger.warn(message),
        },
        conversion,
        { firstStoredFrom },
      );
      if (
        outcome === 'fee_missing' ||
        outcome === 'offer_missing' ||
        outcome === 'cap_unresolved'
      ) {
        this.logger.warn(
          `purchase_terms_not_saved conversion_id=${String(conversion.conversion_id)} reason=${outcome}`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `purchase_terms_snapshot_failed conversion_id=${String(conversion.conversion_id)} reason=${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
    }
  }

  /**
   * #3106: lock the member cashback of an order this service reads as
   * Confirmed, once (`lockConfirmedCashback`). The ingest calls it before the
   * write, so a partner change to an order that is already Confirmed is
   * recorded in `payout` but no longer re-prices it, and again as the last
   * write, so an order this write made Confirmed is locked at once. A reviewed
   * hold release and a claim attach call it right after they approve an order
   * (`after_release`, `after_claim_attach`). Off while CASHBACK_LOCK_ENABLED is
   * not `1`.
   *
   * Fail-open: a failure is logged and swallowed, and the write goes ahead. If
   * the before_write lock fails, this ingest still writes the partner's new
   * amount to the Confirmed order, and its after_write lock then saves that
   * amount, not the stored one: `cashback_lock_failed ... stage=before_write`
   * followed by `cashback_locked ... stage=after_write` for the same
   * conversion_id marks such a lock. After any other failure the order keeps
   * today's computation and its next ingest tries again. The one exception
   * (#6358 Q3): the before_write lock of a write made under the scheduler
   * write fence fails closed on both lifecycle paths, and the notice waits
   * for the next pull (`ingestUnderWriteFence`).
   *
   * A stored payout of 0 (`payout_zero`) is expected, because the mappers store
   * 0 for a missing commission, and repeats on every re-read of an order that
   * stays at 0, so it is logged, not warned. `raced`, `payout_unreadable` and
   * `fee_limit_unreadable` are warnings.
   */
  private async lockCashback(
    conversion: Record<string, unknown>,
    stage: CashbackLockStage,
    session?: ClientSession,
    logger: LockLogger = this.logger,
    failClosed = false,
  ): Promise<void> {
    await lockConfirmedCashbackAndLog(
      {
        conversionModel: this.conversionModel as never,
        feeRateModel: (this.feeRateModel ?? null) as never,
        // #6358 Part 2 A3: in the caller's transaction, where a store error
        // escapes instead of being swallowed (A2).
        ...(session ? { session } : {}),
      },
      conversion,
      stage,
      logger,
      // #6358 "Q3 legacy: A": the first lock of a fenced write lets a store
      // error escape with no session too.
      { failClosed },
    );
  }

  /**
   * #6358 Part 2 A3, founder decision Q2 ("B: own short tx"): the last lock
   * of a write made under the write fence runs in its own short transaction
   * whose first write is the fence check. The stamps before it (upsize,
   * saved terms, approval time, partner word) stay outside any transaction
   * and fail as they do today. A refused fence (`WriteFenceLostError`)
   * reaches the caller: the lock changed hands, and the new holder's run
   * locks the order. A store error is logged and the written notice stands,
   * as the unfenced last lock fails open: the order's next ingest locks it
   * before its write.
   */
  private async lockCashbackUnderFence(
    conversion: Record<string, unknown>,
    fence: WriteFence,
  ): Promise<void> {
    if (!isCashbackLockEnabled()) return;
    const lockLines = heldLogLines();
    const session = await this.conversionModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        lockLines.clear();
        await fence.assertInSession(session);
        await this.lockCashback(conversion, 'after_write', session, lockLines);
      });
      lockLines.flushTo(this.logger);
    } catch (error) {
      if (error instanceof WriteFenceLostError) throw error;
      this.logger.warn(
        `cashback_lock_failed conversion_id=${String(conversion.conversion_id)} stage=after_write reason=${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
    } finally {
      await session.endSession();
    }
  }

  /**
   * #2845 — save the upsize Max cap decision on the stored row, once. Off (no
   * reads, no writes) while UPSIZE_MAX_CAP_ENFORCE_FROM is unset. A failure is
   * logged and swallowed: the row then reads the live offer, as every row did
   * before the snapshot existed, and the next ingest of it tries again.
   */
  private async stampUpsizeSnapshot(
    conversion: Record<string, unknown>,
  ): Promise<void> {
    const enforceFrom = upsizeMaxCapEnforceFromEnv();
    if (!enforceFrom) return;
    try {
      await stampUpsizeMaxCapSnapshot(
        {
          conversionModel: this.conversionModel as never,
          offerModel: this.offerModel as never,
          enforceFrom,
        },
        conversion,
      );
    } catch (error) {
      this.logger.warn(
        `upsize_snapshot_failed conversion_id=${String(conversion.conversion_id)} reason=${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
    }
  }

  /**
   * #2835 — keep Shopee's shop on an Involve Shopee TH order, once
   * (`stampProviderShop`). Bookkeeping only. A failure is logged and
   * swallowed, so it can never block the stamps or the partner word after it,
   * and the next ingest of the order tries again.
   */
  private async stampProviderShopFields(
    conversion: Record<string, unknown>,
  ): Promise<void> {
    try {
      await stampProviderShop(this.conversionModel as never, conversion);
    } catch (error) {
      this.logger.warn(
        `provider_shop_stamp_failed conversion_id=${String(conversion.conversion_id)} reason=${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
    }
  }

  /**
   * #4336 slice C (AC 7, 16): a partner order for a click of an account that
   * was merged into another one lands on the kept account. Without this, the
   * nightly pull and every postback would put conversions back on the closed
   * account, and a re-pull of a moved order would conflict with the row the
   * merge re-owned (`user_id` and `aff_sub1` are immutable once stored).
   *
   * Runs on the single funnel, after `user_id` is resolved and before the
   * market stamp and every write, so all four writers are covered. Follows
   * chains (A into B, then B into C lands on C). `mergedConversionAttribution`
   * is the one rule for which fields move, shared with the merge itself.
   *
   * Reads one `users` row by `_id` per attributed row, and one more per merge
   * followed. An owner with no account is left as it is. A merge link that
   * cannot be followed throws (#5165 L4); the store refuses that one row
   * ({@link forwardMergedOwnerOrRefuse}) rather than land money on a closed
   * account or on a guess.
   *
   * A forwarded row is pinned to the account whose tag or click made it
   * (`merged_from_user_id`, review round 1 money M3): the referral bonus is
   * decided by that account, so a merge pays or takes back no bonus.
   */
  private async forwardMergedOwner<
    T extends Record<string, unknown> & { user_id?: Types.ObjectId },
  >(conversion: T): Promise<T> {
    // Not an id: nothing to follow, and the writers' own rules apply.
    const from = storedObjectId(conversion.user_id);
    if (!from) return conversion;
    const kept = await resolveMergedUserId(
      from,
      async (id) =>
        (await this.userModel
          .findById(id, { _id: 1, merged_into_user_id: 1 })
          .lean()
          .exec()) as MergeLinkRow | null,
    );
    if (kept.equals(from)) return conversion;
    this.logger.warn(
      `conversion_owner_forwarded conversion_id=${String(conversion.conversion_id)} from=${from.toHexString()} to=${kept.toHexString()} (#4336)`,
    );
    return {
      ...conversion,
      ...mergedConversionAttribution(conversion, from, kept),
    };
  }

  /**
   * #4336 review round 1 money L2: {@link forwardMergedOwner}, where an owner
   * whose merge link cannot be followed fails THIS row alone, as the pricing
   * refusal does. The pull and admin adapters skip it (the next pull reads it
   * again) and carry on with the rest of the batch; a postback is
   * acknowledged, so a partner is never answered 5xx on every resend and
   * never disables the postback URL. `conversion_owner_unresolved` is the
   * line to alert on. No member id is logged: the conversion id is the
   * network's.
   */
  private async forwardMergedOwnerOrRefuse<
    T extends Record<string, unknown> & { user_id?: Types.ObjectId },
  >(conversion: T, adapter: string): Promise<T | null> {
    try {
      return await this.forwardMergedOwner(conversion);
    } catch (error) {
      if (!(error instanceof MergedAccountUnresolvedError)) throw error;
      this.logger.error(
        `conversion_owner_unresolved conversion_id=${String(conversion.conversion_id)} adapter=${adapter} reason=${error.reason}`,
      );
      return null;
    }
  }

  /**
   * #4336 review round 1 money M1: whether two member ids name the same
   * person after merges. Equal ids answer without a read. Otherwise both are
   * followed to the end of their merge chains (raw reads), so a row the
   * merge moved to the kept account and a partner tag that still names the
   * closed one match, whichever side was moved. A link that cannot be
   * followed is no match (fail closed: the row is held, never released on a
   * guess). Click lookups (mint, activation) keep the raw closed id.
   */
  private async sameMemberAfterMerges(
    claimed: string,
    stored: string,
  ): Promise<boolean> {
    if (claimed.trim().toLowerCase() === stored.trim().toLowerCase()) {
      return true;
    }
    const a = storedObjectId(claimed.trim());
    const b = storedObjectId(stored.trim());
    if (!a || !b) return false;
    const load = async (id: Types.ObjectId) =>
      (await this.userModel
        .findById(id, { _id: 1, merged_into_user_id: 1 })
        .lean()
        .exec()) as MergeLinkRow | null;
    try {
      const [keptA, keptB] = await Promise.all([
        resolveMergedUserId(a, load),
        resolveMergedUserId(b, load),
      ]);
      return keptA.equals(keptB);
    } catch (error) {
      if (error instanceof MergedAccountUnresolvedError) return false;
      throw error;
    }
  }

  /**
   * #1890 — denormalise the owner's launch market onto the row, so the admin
   * ledger can `$match` on it instead of `$lookup`-ing into `users` before it
   * can even filter. Runs on the single funnel, after `user_id` is resolved
   * and before anything is persisted, so all four writers are covered.
   *
   * Three deliberate refusals to guess:
   *
   * - No `user_id` (unattributed or guest row) — nothing to copy from, so no
   *   `market` key is written at all.
   * - The owner cannot be loaded, or is a legacy account with no `market` —
   *   the row is left UNMARKED rather than stamped TH. An unmarked row is
   *   "unknown, read as home market" (`marketListFilterMatch` folds missing
   *   into TH); a stamped TH is an assertion. Same reason the schema field
   *   carries no Mongoose `default`.
   * - The row already carries a market — keep it, and skip the read. The
   *   market is immutable per row (the admin re-approval sweep re-ingests the
   *   stored document, and the withdraw lane hands children their parent's
   *   market for the same reason), so an account that later moves market must
   *   not retro-file its old conversions.
   *
   * No provider can inject this field: the two postback lanes build their
   * payload from a whitelisting mapper, the admin lane builds it server-side,
   * and the re-ingest lane replays a row we wrote ourselves.
   */
  private async stampRowMarket<
    T extends Record<string, unknown> & { user_id?: Types.ObjectId },
  >(conversion: T): Promise<T> {
    const existing = conversion.market;
    if (typeof existing === 'string' && existing.trim()) return conversion;
    const userId = conversion.user_id;
    if (!userId) return conversion;
    // Indexed read by `_id`, projected to the one field — cheap enough to do
    // per conversion, unlike a join on the admin read path.
    const owner = await this.userModel
      .findById(userId, { market: 1 })
      .lean()
      .exec();
    // Same decision function the backfill uses, so a row filed today and the
    // same account's history filed by the script cannot disagree.
    const market = conversionRowMarket(
      (owner as { market?: unknown } | null)?.market,
    );
    return market ? { ...conversion, market } : conversion;
  }

  /**
   * Convert a non-ledger-currency conversion to USD before it can touch the
   * lifecycle machine or the collection. When it cannot be priced it either
   * stores the row as pending in its original currency (#3097, see
   * `canDeferUnpricedIngest`) or refuses it whole, and says WHY: `retryable`
   * (no rate yet) versus `permanent` (malformed money). The caller turns a
   * refusal into either a provider re-send or a final ACK — see
   * `IngestPricingRefusal`.
   */
  private async priceConversionForLedger<T extends Record<string, unknown>>(
    conversion: T,
    conversionId: unknown,
    adapter: ConversionLifecycleOptions['adapter'],
  ): Promise<LedgerPricing<T>> {
    const currency = String(conversion.currency ?? 'THB')
      .trim()
      .toUpperCase();
    // Only non-ledger currencies need the pinned-rate lookup; skip the read
    // entirely on the (overwhelmingly common) THB/USD path.
    const existing = isLedgerCurrency(currency || 'THB')
      ? null
      : ((await this.conversionModel
          .findOne(
            { conversion_id: conversionId },
            {
              ingest_fx_rate: 1,
              original_currency: 1,
              ingest_fx_pending: 1,
              flagged: 1,
              flag_reason: 1,
              // #3106: the stored USD amounts, so a re-pull at the pinned rate
              // keeps what an earlier ingest stored (no re-pricing).
              payout: 1,
              sale_amount: 1,
              base_payout: 1,
              bonus_payout: 1,
            },
          )
          .lean()
          .exec()) as StoredIngestFx | null);
    const normalization = await normalizeConversionCurrency(
      conversion,
      convertToUSDWithSource,
      existing,
    );
    if (normalization.outcome === 'deferred') {
      if (canDeferUnpricedIngest(adapter, existing)) {
        this.logger.error(
          `conversion_fx_pending conversion_id=${String(conversionId)} currency=${normalization.currency}. Saved pending in the original currency until a USD rate returns.`,
        );
        return {
          outcome: 'priced',
          priced: this.stampFxPending(normalization.conversion) as T,
        };
      }
      this.logger.error(
        `Refusing conversion ${String(conversionId)} at ingest: no USD rate for ${normalization.currency}. Row left for retry.`,
      );
      return { outcome: 'refused', refusal: 'retryable' };
    }
    if (normalization.outcome === 'unpriceable') {
      const refusal = classifyPricingRefusal(conversion);
      this.logger.error(
        refusal === 'retryable'
          ? `Refusing conversion ${String(conversionId)} at ingest: no USD rate for ${normalization.currency}. Row left for retry.`
          : `Refusing conversion ${String(conversionId)} at ingest: non-numeric money field in ${normalization.currency} payload. Retrying cannot help.`,
      );
      return { outcome: 'refused', refusal };
    }
    if (
      normalization.outcome === 'converted' &&
      existing?.ingest_fx_pending === true
    ) {
      return {
        outcome: 'priced',
        priced: this.clearFxPending(normalization.conversion, existing) as T,
        pricedFromFxPending: true,
      };
    }
    return { outcome: 'priced', priced: normalization.conversion as T };
  }

  /**
   * #3097 — keep an unpriced partner order durable without inventing USD.
   *
   * - `approved` is held at `pending`: the amounts are not ledger money yet,
   *   and the withdrawable balance is an aggregation over approved rows. Every
   *   other status is kept — `rejected` carries no money, and `quarantined`
   *   was set by a guard this step must never undo.
   * - The row is flagged so the quest scorer and ops treat it as on hold. A
   *   flag reason a guard already set is kept; only an unflagged row gets the
   *   machine reason `ingest_fx_pending`.
   */
  private stampFxPending(
    deferred: Record<string, unknown>,
  ): Record<string, unknown> {
    const rawBase =
      deferred.raw &&
      typeof deferred.raw === 'object' &&
      !Array.isArray(deferred.raw)
        ? (deferred.raw as Record<string, unknown>)
        : {};
    const providerStatus = deferred.conversion_status;
    const heldStatus =
      providerStatus === 'approved' ? 'pending' : providerStatus;
    const guardReason =
      deferred.flagged === true &&
      typeof deferred.flag_reason === 'string' &&
      deferred.flag_reason !== ''
        ? deferred.flag_reason
        : undefined;
    return {
      ...deferred,
      conversion_status: heldStatus,
      ingest_fx_pending: true,
      // #5305: the system's own flag.
      ...systemFlag(guardReason ?? INGEST_FX_PENDING_REASON),
      raw: {
        ...rawBase,
        ...(heldStatus !== providerStatus
          ? { provider_conversion_status: providerStatus }
          : {}),
        fx_pending_at: new Date().toISOString(),
      },
    };
  }

  /**
   * #3097 — the write that prices a waiting row clears the machine flag this
   * step set, and nothing else. A flag the incoming payload carries for its
   * own reason (a guard re-ran on this ingest) always wins. `null` rather than
   * a missing key, so the `$set` actually clears the stored reason.
   */
  private clearFxPending(
    converted: Record<string, unknown>,
    existing: StoredIngestFx,
  ): Record<string, unknown> {
    if (existing.flag_reason !== INGEST_FX_PENDING_REASON) return converted;
    const incomingReason = converted.flag_reason;
    const incomingIsOurs =
      incomingReason === undefined ||
      incomingReason === null ||
      incomingReason === INGEST_FX_PENDING_REASON;
    if (!incomingIsOurs) return converted;
    return {
      ...converted,
      flag_reason: null,
      // An incoming soft flag with no reason of its own stays flagged.
      flagged:
        converted.flagged === true &&
        incomingReason !== INGEST_FX_PENDING_REASON,
    };
  }

  private async enqueueProvisionalScore(
    conversion: Record<string, unknown>,
    context: { authoritative?: boolean; transitionVersion?: number },
  ): Promise<void> {
    if (!this.provisionalScore?.enabledForIngestion()) return;
    try {
      await this.provisionalScore.enqueuePersistedConversion(
        conversion,
        undefined,
        context,
      );
    } catch {
      // The conversion is already durable. The one-minute gap scanner is the
      // recovery path, so a queue outage must not make an affiliate retry the
      // money-path write. Log only a stable code — never the provider payload.
      this.logger.error(
        'quest_provisional_score_enqueue_failed code=post_persist_enqueue',
      );
    }
  }

  /**
   * Phase D — resolve `aff_sub2` back to the GoGoTrack activation event that
   * minted the click. Two outcomes matter:
   *
   * 1. Activation user MATCHES the aff_sub1 user → stamp `attribution_source:
   *    'gototrack'` + `activation_event_id`. This is the receipt Phase D was
   *    built to give: an auditable link from every credited conversion back to
   *    the click that produced it.
   * 2. Activation user DIFFERS from the aff_sub1 user → flag + quarantine.
   *    That shape is a replay (someone else's activation id pinned onto your
   *    click), and the safe posture is to never credit until ops reviews.
   *
   * A non-hex aff_sub2 is legacy/no-receipt traffic and remains a no-op. A
   * valid receipt-shaped id that cannot be resolved is quarantined because TTL
   * deletion must not turn a formerly manual click into global-cap credit.
   */
  private quarantineActivationMismatch<T extends Record<string, unknown>>(
    payload: T,
    reason: string,
    audit: Record<string, unknown>,
  ): T {
    const rawBase =
      payload.raw &&
      typeof payload.raw === 'object' &&
      !Array.isArray(payload.raw)
        ? (payload.raw as Record<string, unknown>)
        : {};
    const hasOriginalFlagReason = typeof payload.flag_reason === 'string';
    return {
      ...payload,
      conversion_status: QUARANTINE_STATUS,
      // #5305: the system's own flag.
      ...systemFlag(reason),
      raw: {
        ...rawBase,
        original_conversion_status: payload.conversion_status,
        ...audit,
        ...(hasOriginalFlagReason
          ? { original_flag_reason: payload.flag_reason }
          : {}),
      },
    };
  }

  private async applyActivationLinkage<
    T extends { aff_sub1?: string; aff_sub2?: string; raw?: unknown } & Record<
      string,
      unknown
    >,
  >(payload: T): Promise<T> {
    if (!this.activationEventModel) return payload;
    const providerSource = String(payload.source ?? 'involve')
      .trim()
      .toLowerCase();
    if (providerSource !== 'involve') return payload;
    const affSub2 =
      typeof payload.aff_sub2 === 'string' ? payload.aff_sub2.trim() : '';
    if (!OBJECT_ID_HEX_24.test(affSub2)) {
      const providerOfferId = Number(payload.offer_id);
      const providerMerchantId = Number(payload.merchant_id);
      const providerIsBoundToManualPolicy =
        Number.isSafeInteger(providerOfferId) &&
        providerOfferId > 0 &&
        (await this.hasManualProviderBinding(
          providerOfferId,
          Number.isSafeInteger(providerMerchantId) && providerMerchantId > 0
            ? providerMerchantId
            : 0,
        ));
      if (!providerIsBoundToManualPolicy) return payload;

      const recovered = await this.recoverPersistedManualAttribution(payload);
      if (recovered) return recovered;
      return this.quarantineActivationMismatch(
        payload,
        MANUAL_ACTIVATION_RECEIPT_REQUIRED_REASON,
        { manual_activation_receipt_required: true },
      );
    }

    const activation = await this.activationEventModel
      .findOne({ _id: new Types.ObjectId(affSub2) })
      .lean();
    if (!activation) {
      const recovered = await this.recoverPersistedManualAttribution(
        payload,
        affSub2,
      );
      if (recovered) return recovered;
      return this.quarantineActivationMismatch(
        payload,
        ACTIVATION_RECEIPT_UNRESOLVED_REASON,
        { activation_unresolved: true },
      );
    }

    const claimedUserId = parseUserIdFromAffSub1(
      typeof payload.aff_sub1 === 'string' ? payload.aff_sub1 : undefined,
    );
    const activationUserId =
      typeof activation.user_id === 'string'
        ? activation.user_id
        : String(activation.user_id ?? '');

    // aff_sub1 didn't parse — the row is already quarantined by the upstream
    // attribution guard (unattributed_manual_link/guest/unmatched). We do not
    // stamp attribution_source in that case because there is no user identity
    // to compare against the activation; the earlier flag stays the primary
    // ops signal.
    if (!claimedUserId) return payload;

    if (claimedUserId === activationUserId) {
      if (activation.source === MANUAL_OFFER_ACTIVATION_SOURCE) {
        if (
          !(activation.expires_at instanceof Date) ||
          activation.expires_at.getTime() <= Date.now()
        ) {
          const recovered = await this.recoverPersistedManualAttribution(
            payload,
            affSub2,
          );
          if (recovered) return recovered;
          return this.quarantineActivationMismatch(
            payload,
            MANUAL_ACTIVATION_EXPIRED_REASON,
            { activation_expired: true },
          );
        }
        const catalogPolicy = resolveManualCatalogPolicy(
          activation as unknown as Record<string, unknown>,
        );
        const catalogOfferId = Number(activation.offer_id);
        const providerOfferId = Number(activation.provider_offer_id);
        const providerMerchantId = Number(activation.provider_merchant_id);
        if (
          !Number.isSafeInteger(catalogOfferId) ||
          catalogOfferId <= 0 ||
          !catalogPolicy ||
          catalogPolicy.catalog_offer_id !== catalogOfferId ||
          String(payload.currency ?? 'THB')
            .trim()
            .toUpperCase() !== catalogPolicy.catalog_currency ||
          !Number.isInteger(providerOfferId) ||
          providerOfferId <= 0 ||
          !Number.isInteger(providerMerchantId) ||
          providerMerchantId <= 0 ||
          payload.offer_id !== providerOfferId ||
          payload.merchant_id !== providerMerchantId
        ) {
          return this.quarantineActivationMismatch(
            payload,
            MANUAL_ACTIVATION_IDENTITY_MISMATCH_REASON,
            {
              activation_provider_offer_id: activation.provider_offer_id,
              activation_provider_merchant_id: activation.provider_merchant_id,
            },
          );
        }
      }
      const attributionSource =
        activation.source === MANUAL_OFFER_ACTIVATION_SOURCE
          ? MANUAL_OFFER_ACTIVATION_SOURCE
          : 'gototrack';
      return {
        ...payload,
        attribution_source: attributionSource,
        activation_event_id: new Types.ObjectId(affSub2),
        ...(activation.source === MANUAL_OFFER_ACTIVATION_SOURCE
          ? {
              ...resolveManualCatalogPolicy(
                activation as unknown as Record<string, unknown>,
              )!,
            }
          : {}),
      };
    }

    return this.quarantineActivationMismatch(
      payload,
      ACTIVATION_USER_MISMATCH_REASON,
      {
        activation_user_id: activationUserId,
      },
    );
  }

  private async recoverPersistedManualAttribution<
    T extends Record<string, unknown>,
  >(payload: T, activationId?: string): Promise<T | null> {
    if (payload.conversion_id === undefined || payload.conversion_id === null) {
      return null;
    }
    const existing = await this.conversionModel
      .findOne({
        conversion_id: payload.conversion_id,
        $or: [{ source: 'involve' }, { source: { $exists: false } }],
      })
      .select(
        'offer_id merchant_id user_id aff_sub1 activation_event_id attribution_source catalog_offer_id catalog_offer_source catalog_max_cap catalog_currency catalog_policy_version',
      )
      .lean<Record<string, unknown> | null>();
    const policy = existing ? resolveManualCatalogPolicy(existing) : null;
    const claimedUserId = parseUserIdFromAffSub1(
      typeof payload.aff_sub1 === 'string' ? payload.aff_sub1 : undefined,
    );
    const storedUserId = existing?.user_id
      ? String(existing.user_id)
      : parseUserIdFromAffSub1(
          typeof existing?.aff_sub1 === 'string'
            ? existing.aff_sub1
            : undefined,
        );
    const storedActivationId = String(existing?.activation_event_id ?? '');
    if (
      !existing ||
      !policy ||
      !claimedUserId ||
      !storedUserId ||
      // #4336 review round 1 money M1: the same member after merges (a
      // moved manual-offer order keeps its receipt).
      !(await this.sameMemberAfterMerges(claimedUserId, storedUserId)) ||
      !OBJECT_ID_HEX_24.test(storedActivationId) ||
      (activationId !== undefined && storedActivationId !== activationId) ||
      existing.attribution_source !== MANUAL_OFFER_ACTIVATION_SOURCE ||
      Number(existing.offer_id) !== Number(payload.offer_id) ||
      Number(existing.merchant_id) !== Number(payload.merchant_id) ||
      policy.catalog_currency !==
        String(payload.currency ?? 'THB')
          .trim()
          .toUpperCase()
    ) {
      return null;
    }
    return {
      ...payload,
      ...policy,
      attribution_source: MANUAL_OFFER_ACTIVATION_SOURCE,
      activation_event_id: new Types.ObjectId(storedActivationId),
    };
  }

  /**
   * Reviewed release of an `unmatched_attribution` quarantine (#1874).
   *
   * WHY THIS IS NOT A REPLAY: re-running the postback cannot work.
   * `applyAttributionQuarantine` quarantines whenever `matched` is false, and
   * the mint still does not exist for these rows — a replay re-quarantines
   * them deterministically. Release is an explicit operator decision that the
   * conversion is legitimate despite the missing mint, so it carries a
   * reviewer rather than re-deriving a verdict.
   *
   * WHY IT ROUTES THROUGH THE LIFECYCLE: `conversion_status` is not a
   * free-standing field. It feeds `QuestConversionLifecycleService`, which
   * keeps quest scoring state and `quest_conversion_quarantine` in step with
   * the conversion. A direct status write leaves quest state describing a
   * conversion that no longer holds that status. `conversion_status` is absent
   * from both IMMUTABLE_ATTRIBUTION_FIELDS and
   * IMMUTABLE_FINANCIAL_IDENTITY_FIELDS, so a payload that changes only the
   * status passes the immutability fences — that is what makes this possible
   * at all.
   *
   * THE RESTORED STATUS IS NOT A CHOICE. `quarantineConversion` preserves the
   * pre-quarantine value at `raw.original_conversion_status`; release restores
   * exactly that. Measured across the 60-row backlog: 44 `pending`,
   * 12 `approved`, and 4 `rejected`.
   *
   * Those 4 are why this uses an ALLOWLIST and not a `!== 'rejected'` check.
   * They were rejected BY THE NETWORK before the attribution guard quarantined
   * them; releasing them resurrects a rejected conversion into a payable
   * state. The lifecycle also treats `reversed`, `cancelled` and `declined` as
   * rejected, so anything outside the allowlist refuses — a denylist would let
   * a status nobody enumerated through.
   *
   * Forensics are preserved: `flag_reason` and `raw.original_conversion_status`
   * are left in place, and the release is recorded additively. The quarantine
   * history must survive the release that acted on it.
   */
  async releaseQuarantinedAttribution(
    conversionId: string,
    release: {
      reviewedBy: string;
      note?: string;
      afterApplyInTransaction?: ConversionLifecycleOptions['afterApplyInTransaction'];
      now?: Date;
      /**
       * #5185 (founder decision, 7 Nov 2026): asked with the row about to be
       * released, after every refusal of the row's own and before the write.
       * False refuses as `click_proof_unread` and writes nothing. Left out,
       * the release does not wait for a click proof (the held decide, whose
       * preview read it).
       */
      clickProofReadable?: (row: Record<string, unknown>) => Promise<boolean>;
    },
  ): Promise<QuarantineReleaseResult> {
    const reviewedBy = release.reviewedBy?.trim();
    if (!reviewedBy) {
      return { released: false, reason: 'reviewer_required' };
    }
    if (!this.lifecycleService) {
      // Without the lifecycle there is no way to keep quest state consistent,
      // and a bare status write is exactly what this method exists to avoid.
      return { released: false, reason: 'lifecycle_unavailable' };
    }

    const existing = await this.conversionModel
      .findOne({ conversion_id: conversionId } as never)
      .lean();
    if (!existing) {
      return { released: false, reason: 'not_found' };
    }

    const stored = existing as unknown as Record<string, unknown>;
    const raw =
      stored.raw && typeof stored.raw === 'object' && !Array.isArray(stored.raw)
        ? (stored.raw as Record<string, unknown>)
        : {};

    // The row's own refusals, in the release's order (`releaseRowCheck`). The
    // two that will answer the same on every retry are recorded on the row.
    const check = this.releaseRowCheck(stored);
    if (check.releasable === false) {
      if (check.stamp) {
        await this.persistReleaseRefusal(conversionId, {
          reason: check.stamp,
          reviewedBy,
          now: release.now ?? new Date(),
        });
      }
      return releaseRefusalResult(check);
    }
    const { originalStatus } = check;
    // #5185 (founder decision, 7 Nov 2026): money never moves on a click
    // proof nobody could read. Asked last, so a row refused for its own
    // reason keeps that answer, as on the held preview; the lifecycle's own
    // refusals need the write, so they still come after it.
    if (
      release.clickProofReadable &&
      !(await release.clickProofReadable(stored))
    ) {
      return { released: false, reason: 'click_proof_unread' };
    }

    const now = release.now ?? new Date();
    const releasedPayload: Record<string, unknown> = {
      ...stored,
      conversion_status: originalStatus,
      // `flagged` returns to false because the machine verdict has been
      // reviewed and overturned; `flag_reason` stays for the forensic record.
      flagged: false,
      // The receipt every later decision reads (#3108). The reason was checked
      // releasable above, so it is one of the reviewed quarantine reasons.
      [HOLD_RELEASE_FIELD]: {
        at: now,
        by: reviewedBy,
        reason: stored.flag_reason,
      },
      raw: {
        ...raw,
        released_at: now.toISOString(),
        released_by: reviewedBy,
        released_from_status: QUARANTINE_STATUS,
        ...(release.note ? { release_note: release.note } : {}),
      },
      // #3107 D3: dated with the status it restores, in the same write.
      ...reviewedApprovalStamp(stored, originalStatus, now),
    };
    // #5218 round 3 delta (L1): only the Keep writers own `hold_keep`. This
    // release takes no held lock, so the copy it read may be older than a note
    // change that landed since; writing it back would undo that change.
    delete releasedPayload[HOLD_KEEP_FIELD];

    const outcome = await this.lifecycleService.ingest(releasedPayload, {
      adapter: 'admin',
      authoritative: true,
      afterApplyInTransaction: release.afterApplyInTransaction,
      // #1874 — production has no durable journal yet, and refusing the release
      // there left real members' money stuck behind a Release button that
      // always 503'd. The row itself records released_at/released_by, so the
      // primary forensic record is atomic with the status change regardless;
      // this only lets the admin_activity_events mirror be written right after
      // the apply instead of inside a transaction. Once the task-v2 fence
      // exists the transactional path is used automatically and this flag stops
      // mattering.
      allowNonTransactionalAudit: true,
      // #5185 (#5740 review L4): the checks above read the row, and the click
      // proof read can be slow, so two Releases at once (two presses, two
      // admins, or page 17 and the conversion table) both passed them. The
      // write lands only while the row is still the open hold they checked,
      // so exactly one writes the receipt and its audit row. Review round 1
      // (M1): also only while it carries the original status this restores
      // and the money it copies back, so a network rejection or an amount
      // change that lands during the read is not overwritten
      // (`releaseWriteGuard`).
      onlyIfStoredMatches: releaseWriteGuard(stored, originalStatus),
    });

    // #5185: the row moved after the checks (almost always another release
    // wrote first). Nothing was written here: no receipt, no audit row, no
    // refusal stamp on the row.
    if (outcome.outcome === 'precondition_failed') {
      return this.releaseLostRaceAnswer(conversionId);
    }
    // #6358 Part 2 (A1b): the update guard's `stale`
    // (CONVERSION_UPDATE_GUARD_ENABLED) means other writes kept landing
    // between the lifecycle's read and its write. Nothing was written and
    // nothing judged the row, so it is a lost race too: answered from the row
    // as it is now and never recorded, so the next press can release. A
    // `stale` without that reason is still the lifecycle's refusal below.
    if (
      outcome.outcome === 'stale' &&
      outcome.stale_reason === CONVERSION_UPDATE_RACED_REASON
    ) {
      return this.releaseLostRaceAnswer(conversionId);
    }
    if (outcome.outcome === 'quarantined') {
      await this.persistReleaseRefusal(conversionId, {
        reason: 'lifecycle_quarantined',
        reviewedBy,
        now,
      });
      return { released: false, reason: 'lifecycle_quarantined' };
    }
    // `ignored_regression` cannot come back for an admin write today (#3107
    // judges partner notices only); refuse it anyway rather than report a
    // release that never applied.
    if (
      outcome.outcome === 'duplicate' ||
      outcome.outcome === 'stale' ||
      outcome.outcome === 'ignored_regression'
    ) {
      await this.persistReleaseRefusal(conversionId, {
        reason: 'lifecycle_rejected',
        reviewedBy,
        now,
      });
      return { released: false, reason: 'lifecycle_rejected' };
    }

    // #3106: a release that restores approved can make the order Confirmed.
    // Lock it now, as the ingest's last write does, instead of at its next
    // partner read. Off while CASHBACK_LOCK_ENABLED is not `1`; never throws.
    await this.lockCashback(releasedPayload, 'after_release');

    await this.enqueueProvisionalScore(releasedPayload, {
      authoritative: true,
      transitionVersion: outcome.transition_version,
    });

    return {
      released: true,
      conversion_id: conversionId,
      restored_status: originalStatus,
      lifecycle_outcome: outcome.outcome,
    };
  }

  /**
   * The reviewed release's checks on the row itself, in its order, with no
   * write: the receipt, the status, the FX wait (#3097), the reason, the
   * original status and its allowlist, the integrity guard (#3484 S1 review
   * L6), and the programme (#3118) and cap-currency (#5438) holds. The release
   * runs it on the row it read before its click proof and its write, and
   * (#5185 review round 1, L1) again on the row as it is now when its write
   * matched nothing (`releaseLostRaceAnswer`), so both give the same answer
   * in the same order. `stamp` names the two answers recorded on the row;
   * only the first run records them.
   */
  private releaseRowCheck(stored: Record<string, unknown>): ReleaseRowCheck {
    const raw =
      stored.raw && typeof stored.raw === 'object' && !Array.isArray(stored.raw)
        ? (stored.raw as Record<string, unknown>)
        : {};

    // Idempotency: a second call is a no-op, not a second transition. Keyed on
    // the release receipt rather than the status, so a row later moved on by
    // normal validation still reports as released rather than as a fresh
    // candidate. The receipt is the decision (#3108): `raw.released_at` is a copy
    // a postback can write, so it never blocks a release. #5185 review round 1
    // (L2): any `hold_release`, readable or not, as the write's guard and the
    // held screens read it (`hasHoldReleaseField`), so a null or malformed one
    // is refused here and the screens never offer it.
    if (hasHoldReleaseField(stored)) {
      return {
        releasable: false,
        reason: 'already_released',
        restored_status:
          typeof stored.conversion_status === 'string'
            ? stored.conversion_status
            : undefined,
      };
    }
    if (stored.conversion_status !== QUARANTINE_STATUS) {
      return { releasable: false, reason: 'not_quarantined' };
    }
    // #3097 — a held row stored while no USD rate was available still carries
    // its original currency amounts. Releasing replays the stored row straight
    // into the lifecycle, past pricing, so it would restore a payable status on
    // money we never valued. Not persisted as a refusal: once a pull prices the
    // row, the release becomes available.
    if (stored.ingest_fx_pending === true) {
      return { releasable: false, reason: 'fx_pending' };
    }
    // Scope fence. `amount_out_of_range` and the forgeable-`offer_name` guard
    // quarantine for different threats and must not be released by this path.
    // SEC-9 postback-trust holds are reviewable the same way.
    if (!isReleasableQuarantineReason(stored.flag_reason)) {
      return { releasable: false, reason: 'wrong_flag_reason' };
    }

    const originalStatus = raw.original_conversion_status;
    if (typeof originalStatus !== 'string' || originalStatus.trim() === '') {
      return { releasable: false, reason: 'original_status_missing' };
    }
    if (!isReleasableOriginalConversionStatus(originalStatus)) {
      return {
        releasable: false,
        reason: 'original_status_not_releasable',
        restored_status: originalStatus,
        stamp: 'original_status_not_releasable',
      };
    }

    /*
     * The integrity guard the claim-attach runs (#3484 S1 review L6). A held row
     * can carry a forged offer name behind a releasable reason, and the release
     * replays it straight into the lifecycle, so the guard runs on the status it
     * would restore. A row the guard would quarantine again is refused.
     */
    const restored = applyPostbackIntegrityQuarantine({
      ...stored,
      conversion_status: originalStatus,
      flag_reason: undefined,
    });
    if (restored.conversion_status === QUARANTINE_STATUS) {
      // The same answer on every retry, so it is recorded on the row. The Held
      // screen then stops offering a Release that this guard would refuse
      // (#3484 S1 review L6).
      return {
        releasable: false,
        reason: 'integrity_hold',
        stamp: 'integrity_hold',
      };
    }
    // #3118: while the flagged-programme hold is on, an order that carries its
    // hold time waits for that hold's own review. Another hold's reason an off
    // window left on it (a backdated postback's predates_mint, say) would
    // otherwise end both holds here: the receipt this writes is never held
    // again. Checked after every refusal before the write, so the two refusals
    // recorded on the row (original_status_not_releasable, integrity_hold)
    // still answer first. The lifecycle's own refusals come after it: a held
    // order the lifecycle would refuse answers programme_hold here, not
    // lifecycle_quarantined or lifecycle_rejected. Not recorded on the row, so
    // it lifts once the switch is off. When this hold becomes releasable
    // (#3118 slice 2), its own Release must pass here. Off, this is today's
    // release.
    if (programmeNoCashbackHoldEnabled() && programmeHoldOf(stored) !== null) {
      return { releasable: false, reason: 'programme_hold' };
    }
    // #5438 slice 2: the same rule for the cap-currency hold, while its
    // switch is not off (`1` or `dry-run`, review round 1, L1). Off, this is
    // today's release.
    if (
      capCurrencyGuardMode() !== 'off' &&
      capCurrencyHoldOf(stored) !== null
    ) {
      return { releasable: false, reason: 'cap_currency_hold' };
    }
    return { releasable: true, originalStatus };
  }

  /**
   * #5185 (#5740 review L4, review round 1 L1): the answer to a release whose
   * write matched nothing because the row moved after its checks
   * (`releaseWriteGuard`), read from the row as it is now. It runs the
   * release's own row checks (`releaseRowCheck`) in the same order, so almost
   * always another release won and the answer is `already_released` with the
   * status it restored, the answer a later press gets; a network rejection
   * that landed during the click-proof read answers
   * `original_status_not_releasable` with the rejected original. None is
   * recorded on the row here: the next press reads the row and records its
   * own. A row that passes every check is still an open, releasable hold
   * whose original status or money changed, or that the lifecycle could not
   * find by its own address: `lifecycle_rejected`, also not recorded, so the
   * table keeps offering Release and a second press releases what the row
   * now says.
   */
  private async releaseLostRaceAnswer(
    conversionId: string,
  ): Promise<QuarantineReleaseResult> {
    const row = (await this.conversionModel
      .findOne({ conversion_id: conversionId } as never)
      .lean()) as unknown as Record<string, unknown> | null;
    if (!row) {
      return { released: false, reason: 'not_found' };
    }
    const check = this.releaseRowCheck(row);
    if (check.releasable === false) {
      return releaseRefusalResult(check);
    }
    return { released: false, reason: 'lifecycle_rejected' };
  }

  /**
   * Record an operator's decision to KEEP a reviewable hold (#2889): a
   * missing click record or a SEC-9 postback-trust hold, the same reasons the
   * reviewed release accepts. Moves no money and no status: the row stays
   * `quarantined`, and a later reviewed release is still possible, so the
   * decision is reversible.
   *
   * Dotted `$set` only, like `persistReleaseRefusal` — never replace `raw`
   * (it holds `original_conversion_status` and the release record) and never
   * touch `conversion_status` / `flag_reason`. Conditional on the row still
   * being an unreleased reviewable hold (no release receipt, #3108), so a keep
   * can never land on a row that was released in the meantime. The condition
   * reads only an absent receipt (`$exists: false`). A null or malformed
   * `hold_release` matches nothing here, and since #5185 review round 1 (L2)
   * the preview reads it as closed too (`hasHoldReleaseField`), so the screen
   * no longer offers a Keep this write would refuse. No writer produces such a
   * value today.
   *
   * #5218: also conditional on the row not being kept yet (no Keep record
   * and no stamp in `raw`, `NOT_KEPT_FILTER`), so a second Keep never
   * overwrites who kept it, when and why. The decide refuses a kept row
   * before it gets here (`already_kept`); this is the write's own fence. The
   * record goes in `hold_keep` (hold-keep-record.ts), which no partner write
   * touches, so a postback replay that replaces `raw` keeps it; the stamp in
   * `raw` is a forensic copy. Returns whether it matched.
   */
  async recordQuarantineKeep(
    conversionId: string,
    keep: { keptBy: string; note: string; now: Date },
    session?: ClientSession,
  ): Promise<boolean> {
    const result = await this.conversionModel.updateOne(
      {
        conversion_id: conversionId,
        conversion_status: QUARANTINE_STATUS,
        flag_reason: { $in: [...RELEASABLE_QUARANTINE_REASONS] },
        [HOLD_RELEASE_FIELD]: { $exists: false },
        ...NOT_KEPT_FILTER,
      } as never,
      {
        $set: {
          [HOLD_KEEP_FIELD]: {
            at: keep.now,
            by: keep.keptBy,
            note: keep.note,
          } satisfies HoldKeepRecord,
          'raw.hold_kept_at': keep.now.toISOString(),
          'raw.hold_kept_by': keep.keptBy,
          'raw.hold_kept_note': keep.note,
        },
      } as never,
      session ? { session } : {},
    );
    return result.matchedCount === 1;
  }

  /**
   * Change the note of a Keep on a row already kept (#5218 round 3, founder
   * option B, 6 Nov 2026). Sets only `hold_keep.note_change` (the new note,
   * who and when) and `hold_keep.version`; the first Keep's `at`, `by` and
   * `note`, the status, the money and `raw` stay as they are. Conditional on
   * the row still being an open reviewable hold (no release receipt), so a
   * note change never lands on a released row, and on the version the caller
   * read (compare and set), so of two changes at once only one matches. A row
   * kept before #5218 has no record: its first Keep (`legacy`, from the stamp)
   * is copied into a new record with the change, on a row that still has no
   * record. Returns whether it matched.
   */
  async recordQuarantineKeepNote(
    conversionId: string,
    change: {
      by: string;
      note: string;
      now: Date;
      /** The `hold_keep.version` read with the row (0 before any change). */
      version: number;
      legacy: LegacyHoldKeep | null;
    },
    session?: ClientSession,
  ): Promise<boolean> {
    const noteChange: HoldKeepNoteChange = {
      note: change.note,
      by: change.by,
      at: change.now,
    };
    const openHold = {
      conversion_id: conversionId,
      conversion_status: QUARANTINE_STATUS,
      flag_reason: { $in: [...RELEASABLE_QUARANTINE_REASONS] },
      [HOLD_RELEASE_FIELD]: { $exists: false },
    };
    const write = change.legacy
      ? {
          filter: {
            ...openHold,
            [HOLD_KEEP_FIELD]: { $exists: false },
            'raw.hold_kept_at': { $exists: true },
          },
          update: {
            $set: {
              [HOLD_KEEP_FIELD]: {
                ...change.legacy,
                note_change: noteChange,
                version: 1,
              },
            },
          },
        }
      : {
          filter: {
            ...openHold,
            [HOLD_KEEP_FIELD]: { $type: 'object' },
            [`${HOLD_KEEP_FIELD}.version`]:
              change.version === 0 ? { $exists: false } : change.version,
          },
          update: {
            $set: {
              [`${HOLD_KEEP_FIELD}.note_change`]: noteChange,
              [`${HOLD_KEEP_FIELD}.version`]: change.version + 1,
            },
          },
        };
    const result = await this.conversionModel.updateOne(
      write.filter as never,
      write.update as never,
      session ? { session } : {},
    );
    return result.matchedCount === 1;
  }

  /**
   * Preview a claim-attach (#3103): every fence the attach applies, and what
   * it would change. Reads only.
   */
  async previewClaimAttach(
    conversionId: string,
    userId: string,
  ): Promise<ClaimAttachPreview> {
    const memberId = String(userId ?? '')
      .trim()
      .toLowerCase();
    if (!OBJECT_ID_HEX_24.test(memberId)) {
      return {
        attachable: false,
        conversion_id: conversionId,
        reason: 'user_id_invalid',
      };
    }
    const stored = await this.loadClaimAttachRow(conversionId);
    if (!stored) {
      return {
        attachable: false,
        conversion_id: conversionId,
        reason: 'not_found',
      };
    }
    const attachedTo = memberClaimUserOf(stored);
    if (attachedTo) {
      return {
        attachable: false,
        conversion_id: conversionId,
        reason:
          attachedTo === memberId
            ? 'already_attached'
            : 'already_attached_other_user',
        user_id: attachedTo,
      };
    }
    if (await this.conversionIdIsAmbiguous(conversionId)) {
      return {
        attachable: false,
        conversion_id: conversionId,
        reason: 'ambiguous_conversion_id',
      };
    }
    const member = await this.loadClaimAttachMember(memberId);
    const evaluation = this.evaluateClaimAttach(
      conversionId,
      stored,
      memberId,
      member,
    );
    // #3114: a member compensated for this order cannot take the held row.
    if (
      evaluation.attachable &&
      (await this.findOrderCompensation(orderNumberKeysOf(stored), memberId))
    ) {
      return {
        attachable: false,
        conversion_id: conversionId,
        reason: 'order_compensated',
      };
    }
    return evaluation;
  }

  /**
   * Attach the member who filed the missing-order claim to one held
   * `unattributed_manual_link` Involve conversion (#3103, owner decision
   * 2 Oct 2026).
   *
   * Distinct from `releaseQuarantinedAttribution`, which releases a hold whose
   * member is already on the row: this one GIVES the row its member, so it
   * refuses anything that already has one, is not held for exactly this
   * reason, was rejected by the network, is still waiting for an FX rate, has
   * already paid out, or would trip the amount guards once restored.
   *
   * The write goes through the lifecycle like the release (quest state and
   * the merchant-order fence stay in step), with `user_id` and
   * `attribution_source: member_claim` set once. Both are write-once there,
   * so a second attach, a concurrent attach for another member, or a later
   * partner row naming someone else cannot move the money.
   *
   * `verifyStateHash` must accept the state the operator previewed, and the
   * audit runs only after the lifecycle applied the change. A repeat with the
   * same idempotency key replays the first answer and writes nothing.
   */
  async attachClaimMemberToUnattributedConversion(
    conversionId: string,
    attach: {
      userId: string;
      reviewedBy: string;
      reason: string;
      orderId?: string;
      idempotencyKey: string;
      verifyStateHash: (stateHash: string) => boolean;
      audit: (
        change: ClaimAttachChange,
        session: ClientSession | undefined,
      ) => Promise<void>;
      now?: Date;
    },
  ): Promise<ClaimAttachResult> {
    const reviewedBy = attach.reviewedBy?.trim();
    if (!reviewedBy) {
      return { attached: false, reason: 'reviewer_required' };
    }
    const reason = attach.reason?.trim();
    if (!reason) {
      return { attached: false, reason: 'reason_required' };
    }
    const idempotencyKey = attach.idempotencyKey?.trim();
    if (!idempotencyKey) {
      return { attached: false, reason: 'idempotency_key_required' };
    }
    const userId = String(attach.userId ?? '')
      .trim()
      .toLowerCase();
    if (!OBJECT_ID_HEX_24.test(userId)) {
      return { attached: false, reason: 'user_id_invalid' };
    }
    if (!this.lifecycleService) {
      // A bare status write would leave quest state and the order fence behind.
      return { attached: false, reason: 'lifecycle_unavailable' };
    }

    const stored = await this.loadClaimAttachRow(conversionId);
    if (!stored) {
      return { attached: false, reason: 'not_found' };
    }
    const attachedAnswer = claimAttachAnswerForAttachedRow(
      stored,
      conversionId,
      userId,
      idempotencyKey,
    );
    if (attachedAnswer) return attachedAnswer;
    if (await this.conversionIdIsAmbiguous(conversionId)) {
      return { attached: false, reason: 'ambiguous_conversion_id' };
    }

    const member = await this.loadClaimAttachMember(userId);
    const evaluation = this.evaluateClaimAttach(
      conversionId,
      stored,
      userId,
      member,
    );
    if (evaluation.attachable === false) {
      return {
        attached: false,
        reason: evaluation.reason,
        ...(evaluation.user_id ? { user_id: evaluation.user_id } : {}),
        ...(evaluation.restored_status
          ? { restored_status: evaluation.restored_status }
          : {}),
      };
    }
    // #3114: a member compensated for this order cannot take the held row.
    if (await this.findOrderCompensation(orderNumberKeysOf(stored), userId)) {
      return { attached: false, reason: 'order_compensated' };
    }
    if (!attach.verifyStateHash(evaluation.state_hash)) {
      return { attached: false, reason: 'preview_stale' };
    }

    const now = attach.now ?? new Date();
    const orderId = attach.orderId?.trim();
    const attachedPayload: Record<string, unknown> = {
      ...stored,
      conversion_status: evaluation.restored_status,
      // The hold is overturned by review; `flag_reason` stays for forensics.
      flagged: false,
      user_id: new Types.ObjectId(userId),
      attribution_source: MEMBER_CLAIM_ATTRIBUTION_SOURCE,
      ...(evaluation.after.market ? { market: evaluation.after.market } : {}),
      // `aff_sub1` is deliberately left as the partner stored it. It is
      // write-once too, so rewriting an empty tag would park the attach as an
      // immutable-identity conflict and freeze every later partner update.
      raw: {
        ...rawOf(stored),
        claim_attached_at: now.toISOString(),
        claim_attached_by: reviewedBy,
        claim_attached_user_id: userId,
        ...(orderId ? { claim_attach_order_id: orderId } : {}),
        claim_attach_reason: reason,
        claim_attach_idempotency_key: idempotencyKey,
      },
      // #3107 D3: dated with the status it restores, in the same write.
      ...reviewedApprovalStamp(stored, evaluation.restored_status, now),
    };
    // #5218 round 3 delta (L1): never write back the Keep record it read.
    delete attachedPayload[HOLD_KEEP_FIELD];
    const change: ClaimAttachChange = {
      before: evaluation.before,
      after: evaluation.after,
    };

    const outcome = await this.lifecycleService.ingest(attachedPayload, {
      adapter: 'admin',
      authoritative: true,
      afterApplyInTransaction: (session) => attach.audit(change, session),
      // Same reason as the release (#1874): production has no durable journal
      // yet. The row carries the claim_attach_* record either way; this only
      // lets the activity mirror be written right after the apply.
      allowNonTransactionalAudit: true,
      // #5185 review round 1 (M1): the checks above read the row, then the
      // member and the order's compensation, before this write of a copy of
      // that row. The write lands only on the row they checked, so a network
      // rejection or an amount change that lands in between is not
      // overwritten and paid to the member (`claimAttachWriteGuard`).
      onlyIfStoredMatches: claimAttachWriteGuard(
        stored,
        evaluation.restored_status,
      ),
    });
    // #5185 review round 1 (M1): the row moved after the checks. Nothing was
    // written and no audit row exists; the answer is read from the row now.
    if (outcome.outcome === 'precondition_failed') {
      return this.claimAttachLostRaceAnswer(
        conversionId,
        userId,
        idempotencyKey,
        member,
      );
    }
    if (outcome.outcome === 'quarantined') {
      return { attached: false, reason: 'lifecycle_quarantined' };
    }
    if (outcome.outcome !== 'applied' && outcome.outcome !== 'legacy_applied') {
      return { attached: false, reason: 'lifecycle_rejected' };
    }

    // #3106: as for the release, an attach that restores approved is locked
    // now, not at the order's next partner read.
    await this.lockCashback(attachedPayload, 'after_claim_attach');

    await this.enqueueProvisionalScore(attachedPayload, {
      authoritative: true,
      transitionVersion: outcome.transition_version,
    });

    return {
      attached: true,
      replayed: false,
      conversion_id: conversionId,
      user_id: userId,
      restored_status: evaluation.restored_status,
    };
  }

  /**
   * #5185 review round 1 (M1): the answer to a claim attach whose write
   * matched nothing because the row moved after its checks
   * (`claimAttachWriteGuard`), read from the row as it is now with the same
   * checks: attached meanwhile (a double press of this request replays its
   * first answer), or the refusal the row now gets (a network rejection that
   * landed in between answers `original_status_not_releasable`). A row that
   * could still be attached changed what the admin previewed (its amount,
   * say), so the answer is `preview_stale` and the admin previews it again.
   * Nothing is written here.
   */
  private async claimAttachLostRaceAnswer(
    conversionId: string,
    userId: string,
    idempotencyKey: string,
    member: ClaimAttachMember | null,
  ): Promise<ClaimAttachResult> {
    const row = await this.loadClaimAttachRow(conversionId);
    if (!row) {
      return { attached: false, reason: 'not_found' };
    }
    const attachedAnswer = claimAttachAnswerForAttachedRow(
      row,
      conversionId,
      userId,
      idempotencyKey,
    );
    if (attachedAnswer) return attachedAnswer;
    const evaluation = this.evaluateClaimAttach(
      conversionId,
      row,
      userId,
      member,
    );
    if (evaluation.attachable === false) {
      return {
        attached: false,
        reason: evaluation.reason,
        ...(evaluation.user_id ? { user_id: evaluation.user_id } : {}),
        ...(evaluation.restored_status
          ? { restored_status: evaluation.restored_status }
          : {}),
      };
    }
    return { attached: false, reason: 'preview_stale' };
  }

  /** The Involve row a claim-attach addresses (legacy rows may lack `source`). */
  private async loadClaimAttachRow(
    conversionId: string,
  ): Promise<Record<string, unknown> | null> {
    return (await this.conversionModel
      .findOne({
        conversion_id: conversionId,
        source: { $in: ['involve', null] },
      } as never)
      .lean()) as unknown as Record<string, unknown> | null;
  }

  /**
   * The legacy lifecycle path addresses an Involve row by `conversion_id`
   * alone, and that id is not unique across networks. Refuse rather than let
   * the write land on another network's row.
   */
  private async conversionIdIsAmbiguous(
    conversionId: string,
  ): Promise<boolean> {
    const count = await this.conversionModel.countDocuments({
      conversion_id: conversionId,
    } as never);
    return Number(count) > 1;
  }

  private async loadClaimAttachMember(
    userId: string,
  ): Promise<ClaimAttachMember | null> {
    return (await this.userModel
      .findById(userId, { market: 1, disabled: 1, deletion_requested_at: 1 })
      .lean()
      .exec()) as ClaimAttachMember | null;
  }

  private evaluateClaimAttach(
    conversionId: string,
    stored: Record<string, unknown>,
    userId: string,
    member: ClaimAttachMember | null,
  ): ClaimAttachPreview {
    const refuse = (
      reason: ClaimAttachRefusal,
      extra: { user_id?: string; restored_status?: string } = {},
    ): ClaimAttachPreview => ({
      attachable: false,
      conversion_id: conversionId,
      reason,
      ...extra,
    });

    if (
      stored.source !== undefined &&
      stored.source !== null &&
      stored.source !== 'involve'
    ) {
      return refuse('not_involve');
    }
    if (stored.conversion_status !== QUARANTINE_STATUS) {
      return refuse('not_quarantined');
    }
    // Scope fence: only "arrived with no member tag". A tag without a mint is
    // the release's job and must never be handed to a different member.
    if (stored.flag_reason !== UNATTRIBUTED_LINK_REASON) {
      return refuse('wrong_flag_reason');
    }
    const existingMember = storedUserIdOf(stored);
    if (existingMember || nullableString(stored.attribution_source)) {
      return refuse(
        'already_has_member',
        existingMember ? { user_id: existingMember } : {},
      );
    }
    if (
      stored.add_point === true ||
      PAID_OUT_MARKERS.some(
        (field) =>
          stored[field] !== undefined &&
          stored[field] !== null &&
          stored[field] !== '',
      )
    ) {
      return refuse('already_paid');
    }
    if (stored.ingest_fx_pending === true) {
      return refuse('fx_pending');
    }
    const raw = rawOf(stored);
    if (raw.original_flag_reason !== undefined) {
      return refuse('other_hold_recorded');
    }
    const originalStatus = raw.original_conversion_status;
    if (typeof originalStatus !== 'string' || originalStatus.trim() === '') {
      return refuse('original_status_missing');
    }
    // Allowlist, as for the release: a network-rejected row must not come back
    // as payable.
    if (!isReleasableOriginalConversionStatus(originalStatus)) {
      return refuse('original_status_not_releasable', {
        restored_status: originalStatus,
      });
    }
    // The hold ran before the amount and forged-name guards, so run them on
    // the status this would restore.
    const restored = applyPostbackIntegrityQuarantine({
      ...stored,
      conversion_status: originalStatus,
      flag_reason: undefined,
    });
    if (restored.conversion_status === QUARANTINE_STATUS) {
      return refuse('integrity_hold');
    }
    // #3118: while the flagged-programme hold is on, an order that carries its
    // hold time waits for that hold's own review. An untagged reason an off
    // window left on it would otherwise restore the order with no programme
    // review: the attach writes no receipt, and an approved order is never
    // moved back. Checked after every row fence and before the member checks.
    // The member checks, the compensated-order and stale-preview checks, and
    // the lifecycle's own refusals all come after it, so a held order answers
    // programme_hold instead of those codes (in the admin preview too, where a
    // missing member would otherwise answer 404). Nothing is written, and the
    // next partner write takes the reason over. Off, this is today's attach.
    if (programmeNoCashbackHoldEnabled() && programmeHoldOf(stored) !== null) {
      return refuse('programme_hold');
    }
    // #5438 slice 2: the same rule for the cap-currency hold, while its
    // switch is not off (review round 1, L1). Off, this is today's attach.
    if (
      capCurrencyGuardMode() !== 'off' &&
      capCurrencyHoldOf(stored) !== null
    ) {
      return refuse('cap_currency_hold');
    }

    if (!member) return refuse('user_not_found');
    if (member.disabled === true) return refuse('user_disabled');
    if (
      member.deletion_requested_at !== undefined &&
      member.deletion_requested_at !== null
    ) {
      return refuse('user_deletion_pending');
    }

    const before = claimAttachSnapshotOf(stored);
    const after: ClaimAttachSnapshot = {
      conversion_status: originalStatus,
      flag_reason: before.flag_reason,
      flagged: false,
      user_id: userId,
      attribution_source: MEMBER_CLAIM_ATTRIBUTION_SOURCE,
      market: before.market ?? conversionRowMarket(member.market) ?? null,
    };
    return {
      attachable: true,
      conversion_id: conversionId,
      user_id: userId,
      restored_status: originalStatus,
      before,
      after,
      evidence: {
        offer_id: stored.offer_id,
        offer_name: stored.offer_name,
        currency: stored.currency,
        sale_amount: stored.sale_amount,
        payout: stored.payout,
        datetime_conversion: stored.datetime_conversion,
        merchant_order_refs: MERCHANT_ORDER_REF_FIELDS.flatMap((field) =>
          typeof stored[field] === 'string' && stored[field] !== ''
            ? [stored[field]]
            : [],
        ),
      },
      state_hash: claimAttachStateHash({
        conversion_id: conversionId,
        user_id: userId,
        row: {
          conversion_status: stored.conversion_status,
          flag_reason: stored.flag_reason,
          flagged: stored.flagged,
          user_id: stored.user_id,
          aff_sub1: stored.aff_sub1,
          attribution_source: stored.attribution_source,
          market: stored.market,
          offer_id: stored.offer_id,
          merchant_id: stored.merchant_id,
          currency: stored.currency,
          sale_amount: stored.sale_amount,
          payout: stored.payout,
          datetime_conversion: stored.datetime_conversion,
          ingest_fx_pending: stored.ingest_fx_pending,
          add_point: stored.add_point,
          original_conversion_status: raw.original_conversion_status,
          lifecycle_transition_version: stored.lifecycle_transition_version,
        },
        member: {
          market: member.market,
          disabled: member.disabled,
          deletion_requested_at: member.deletion_requested_at,
        },
      }),
    };
  }

  /**
   * The stored claim-attach for this Involve conversion, when the partner row
   * names no other member. Only read for a row that would otherwise be held,
   * so the normal ingest path pays nothing for it. Trusts `attribution_source`
   * and `user_id` only; see claim-attach-unattributed.ts for why not `raw`.
   */
  private async findMemberClaimAttachment(
    conversionId: unknown,
    claimedUserId: string | null,
  ): Promise<MemberClaimAttachment | null> {
    if (conversionId === undefined || conversionId === null) return null;
    const stored = await this.conversionModel
      .findOne({
        conversion_id: conversionId,
        source: { $in: ['involve', null] },
      } as never)
      .select(
        `attribution_source user_id ${CLAIM_ATTACH_RAW_FIELDS.map((field) => `raw.${field}`).join(' ')}`,
      )
      .lean<Record<string, unknown> | null>();
    if (!stored) return null;
    const userId = memberClaimUserOf(stored);
    if (!userId) return null;
    // #4336 review round 1 money M1: the same member after merges, so a
    // claim-attached row the merge moved still stands for the closed
    // account's tag.
    if (
      claimedUserId !== null &&
      !(await this.sameMemberAfterMerges(claimedUserId, userId))
    ) {
      return null;
    }
    return { userId, record: claimAttachRecordOf(stored.raw) };
  }

  /**
   * Additive forensic stamp for a reviewed release that must not retry from
   * the admin table (#1874 leftover 10). Dotted `$set` only — never replace
   * `raw` (it holds `original_conversion_status` and the release history)
   * and never touch `conversion_status` / `flag_reason`.
   *
   * Stamp only the refusals that are about THIS row: a network-rejected
   * original, or a lifecycle fence that will fail the same way on retry.
   * Caller-input / not-found / already-released answers are not persisted.
   */
  private async persistReleaseRefusal(
    conversionId: string,
    refusal: {
      reason:
        | 'original_status_not_releasable'
        | 'integrity_hold'
        | 'lifecycle_quarantined'
        | 'lifecycle_rejected';
      reviewedBy: string;
      now: Date;
    },
  ): Promise<void> {
    await this.conversionModel.updateOne(
      { conversion_id: conversionId } as never,
      {
        $set: {
          'raw.release_refused_at': refusal.now.toISOString(),
          'raw.release_refused_reason': refusal.reason,
          'raw.release_refused_by': refusal.reviewedBy,
        },
      } as never,
    );
  }
}
