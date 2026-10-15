import {
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { conversionRowMarket } from './conversion-row-market';
import { stampUpsizeMaxCapSnapshot } from 'src/withdraw/upsize-max-cap-snapshot';
import { upsizeMaxCapEnforceFromEnv } from 'src/withdraw/upsize-max-cap';
import { stampPurchaseTermsSnapshot } from 'src/withdraw/purchase-terms-snapshot';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { convertToUSD } from 'src/utils/helper';
import {
  INGEST_FX_PENDING_REASON,
  isLedgerCurrency,
  normalizeConversionCurrency,
  type PinnedIngestFx,
} from './conversion-currency-normalization';
import {
  affSub1ForUserId,
  enrichConversionWithUserId,
  isGuestAffSub,
  parseUserIdFromAffSub1,
} from 'src/withdraw/conversion-user-id.util';
import {
  CLAIM_ATTACH_NOTE,
  CLAIM_ATTACH_ORDER_ID,
  CLAIM_ATTACHED_AT,
  CLAIM_ATTACHED_BY,
  CLAIM_ATTACHED_USER_ID,
  readClaimAttachedUserId,
} from './claim-attach-unattributed';
import {
  preserveTeamDecisionStamps,
  readTeamAttributionDecision,
  type TeamAttributionDecision,
} from './team-attribution-decision';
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
  ConversionLifecycleOptions,
  QuestConversionLifecycleService,
} from 'src/quest-task-engine/conversion-lifecycle.service';
import { Deeplink, XTRA_CLICK_SOURCE } from './schemas/deeplink.schema';
import { TrackingTapService } from 'src/tracking-tap/tracking-tap.service';
import {
  applyAttributionQuarantine,
  applyPostbackIntegrityQuarantine,
  QUARANTINE_STATUS,
  UNATTRIBUTED_GUEST_REASON,
  UNATTRIBUTED_LINK_REASON,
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
import { isReleasableOriginalConversionStatus } from 'src/common/conversion-status';
import { PartnerOrderNoticeService } from 'src/ops-alert/partner-order-notice.service';
import { INVOLVE_NOTICE_PARTNER } from 'src/ops-alert/partner-order-notice';
import { RejectionReasonService } from './rejection-reason.service';

/**
 * Phase D — Involve echoes back the aff_sub2 we stamp on the click as the
 * activation event's ObjectId. Anything else is either legacy click data or a
 * garbage claim; only the 24-hex shape is worth a lookup.
 */
const OBJECT_ID_HEX_24 = /^[0-9a-fA-F]{24}$/;

/**
 * #1912 / #3097 — why an ingest-time pricing refusal happened.
 *
 * - `retryable` — reserved for a future recoverable pricing gap. #3097 no
 *   longer refuses on a missing FX rate; those rows save as Pending in the
 *   original currency (`ingest_fx_pending`) instead.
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
  | { outcome: 'priced'; priced: T }
  | { outcome: 'refused'; refusal: IngestPricingRefusal };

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
  // #2845: the upsize Max cap decision is ours, written once after ingest by
  // `stampUpsizeMaxCapSnapshot`. No feed or replay may set or overwrite it.
  'upsize_window_matched',
  'upsize_max_cap_snapshot',
  'upsize_snapshot_at',
  // #3109 — tap snapshot is ours, written by applyTapLinkage from aff_sub3.
  'tap_id',
  'tap_occurred_at',
  'tap_partner',
  'tap_flow',
  'tap_client_platform',
  'tap_client_version',
  // #3106: purchase-time fee % / Max cap / member rate — write-once stamp.
  'terms_fee_percent',
  'terms_max_cap',
  'terms_member_rate',
  'terms_snapshot_at',
  // #3131 — reason type is ours. Partner notes stay in affiliate_remarks; a
  // feed must never choose the member-facing type.
  'rejection_reason_type',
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
 * Fields only GoGoCash's own payout writers set (admin rewards, quest prizes,
 * referral bonuses). `quest_synthetic_reward` settles a reward into the
 * withdrawable balance, so a provider feed must never carry any of them in.
 * Stripped on the provider-feed path only: `upsertConversion` is also the
 * admin re-approval replay (tasks.service.ts), which re-saves rows we wrote.
 */
const GOGOCASH_PAYOUT_FIELDS = [
  'quest_synthetic_reward',
  'quest_payout_key',
  'reward_idempotency_key',
  'reward_idempotency_effect_hash',
  'reward_idempotency_actor_id',
  'referral_bonus_payout_key',
  'referral_bonus_source_conversion_id',
] as const;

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
  | 'wrong_flag_reason'
  | 'original_status_missing'
  | 'original_status_not_releasable'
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

export type ClaimAttachRefusal =
  | 'reviewer_required'
  | 'user_id_required'
  | 'user_id_invalid'
  | 'user_not_found'
  | 'lifecycle_unavailable'
  | 'not_found'
  | 'already_attached'
  | 'already_attached_other_user'
  | 'not_quarantined'
  | 'wrong_flag_reason'
  | 'already_has_member'
  | 'original_status_missing'
  | 'original_status_not_releasable'
  | 'lifecycle_quarantined'
  | 'lifecycle_rejected';

export type ClaimAttachResult =
  | {
      attached: true;
      conversion_id: string;
      user_id: string;
      restored_status: string;
      lifecycle_outcome: string;
    }
  | {
      attached: false;
      reason: ClaimAttachRefusal;
      restored_status?: string;
      user_id?: string;
    };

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
    // #3106 — optional FeeRate for purchase-terms stamp. Missing = stamp with
    // the 30% default (same as FeeRate schema default).
    @Optional()
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate>,
    // #3133 C1 — append-only notice log + save-failure alert. Optional so a
    // missing OpsAlertModule import fails soft (same shape as notifications),
    // and involve.module.spec asserts the module is wired.
    @Optional()
    private readonly partnerNotices?: PartnerOrderNoticeService,
    // #3109 — optional: copy tap_* from aff_sub3 and set tap retention.
    @Optional()
    private readonly trackingTaps?: TrackingTapService,
    // #3131 — optional so older test wirings keep compiling; missing = skip
    // stamp/queue (member list still classifies on read).
    @Optional()
    private readonly rejectionReasons?: RejectionReasonService,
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
    const sourceFilter =
      source === 'involve'
        ? {
            $or: [
              { source: 'involve' },
              { source: { $exists: false } },
              { source: XTRA_CLICK_SOURCE },
            ],
          }
        : source === 'optimise' || source === 'accesstrade'
          ? { source }
          : null;
    if (!sourceFilter) return false;
    const found = await this.deeplinkModel.exists({
      ...sourceFilter,
      user_id: new Types.ObjectId(userId),
      offer_id: offerId,
      merchant_id: merchantId,
    });
    if (found !== null) return true;
    if (source !== 'involve') return false;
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
      return false;
    }
    if (catalogOfferId === offerId && catalogMerchantId === merchantId) {
      return false;
    }
    const relinkedMint = await this.deeplinkModel.exists({
      ...sourceFilter,
      user_id: new Types.ObjectId(userId),
      offer_id: catalogOfferId,
      merchant_id: catalogMerchantId,
    });
    return relinkedMint !== null;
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
    return this.upsertWithAttributionReceipt(
      conversion,
      {
        adapter: 'postback',
        authoritative: false,
      },
      trustedSource,
    );
  }

  private async upsertWithAttributionReceipt(
    conversion: Record<string, unknown>,
    lifecycleOptions: ConversionLifecycleOptions,
    trustedSource: NetworkSource,
  ): Promise<Record<string, unknown> | null> {
    // Provider feeds own commercial facts, never our ownership facts. Strip
    // every internal attribution field before any linkage check so a pull or
    // postback cannot self-assert `gototrack` / `shop_detail_manual` and turn a
    // claimed aff_sub into a payable receipt.
    const providerConversion = { ...conversion };
    for (const field of INTERNAL_ATTRIBUTION_FIELDS) {
      delete providerConversion[field];
    }
    for (const field of GOGOCASH_PAYOUT_FIELDS) {
      delete providerConversion[field];
    }
    // The authenticated controller or network-specific pull adapter owns this
    // identity. A provider row may contain a source label for diagnostics, but
    // it must never select another network's attribution receipt.
    delete providerConversion.source;
    const source = trustedSource;
    // #3103 / #3108 — durable release / claim-attach decisions survive partner
    // re-reads that would otherwise re-quarantine within the ~12h sync window.
    const { decision: teamDecision, existingRaw } =
      await this.loadPersistedTeamAttributionDecision(
        providerConversion.conversion_id,
      );
    const providerAffSub =
      typeof providerConversion.aff_sub1 === 'string'
        ? providerConversion.aff_sub1
        : undefined;
    const claimAttachedUserId =
      teamDecision?.kind === 'claim_attached' ? teamDecision.userId : null;
    const affSub = claimAttachedUserId
      ? affSub1ForUserId(claimAttachedUserId)
      : providerAffSub;
    if (claimAttachedUserId) {
      providerConversion.aff_sub1 = affSub;
    }
    const claimedUserId = claimAttachedUserId ?? parseUserIdFromAffSub1(affSub);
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
    if (teamDecision) {
      // Reviewed release or claim-attach is the attribution receipt for this
      // row — re-running the mint check would undo the team's decision.
      matched = true;
    } else if (claimedUserId && Number.isSafeInteger(offerId) && offerId > 0) {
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

    const attributed = applyAttributionQuarantine(
      linked,
      matched,
      claimedUserId === null
        ? isGuestAffSub(affSub)
          ? UNATTRIBUTED_GUEST_REASON
          : UNATTRIBUTED_LINK_REASON
        : UNMATCHED_ATTRIBUTION_REASON,
    );
    const guarded = applyPostbackIntegrityQuarantine(attributed);
    const withDecisions = preserveTeamDecisionStamps(guarded, existingRaw);
    const rawBase =
      withDecisions.raw &&
      typeof withDecisions.raw === 'object' &&
      !Array.isArray(withDecisions.raw)
        ? (withDecisions.raw as Record<string, unknown>)
        : {};
    const receipted =
      matched && withDecisions.conversion_status !== QUARANTINE_STATUS
        ? {
            ...withDecisions,
            raw: { ...rawBase, attribution_receipt_source: source },
          }
        : withDecisions;

    return this.upsertConversion(receipted, lifecycleOptions);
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

    const payload = mapPostbackQueryToConversion(sanitized, merchantId);
    if (!payload) {
      // #3133 C1 — still record the notice so a flood of unmappable payloads
      // is visible and the 24h silence clock keeps ticking.
      await this.recordInvolveNotice({
        outcome: 'dropped',
        reason: 'unmappable_payload',
        conversion_id: firstQueryValue(sanitized, 'conversion_id'),
        offer_id: Number.isInteger(providerOfferId)
          ? providerOfferId
          : undefined,
      });
      return 'skipped';
    }

    // #3108 — honor durable release / claim-attach before the mint gate so a
    // partner re-postback cannot undo a reviewed decision.
    const { decision: teamDecision, existingRaw } =
      await this.loadPersistedTeamAttributionDecision(payload.conversion_id);
    const claimAttachedUserId =
      teamDecision?.kind === 'claim_attached' ? teamDecision.userId : null;
    const effectiveAffSub = claimAttachedUserId
      ? affSub1ForUserId(claimAttachedUserId)
      : affSub;
    const effectiveClaimedUserId =
      claimAttachedUserId ?? parseUserIdFromAffSub1(effectiveAffSub);
    if (claimAttachedUserId) {
      payload.aff_sub1 = effectiveAffSub;
    }

    const manualProviderBound =
      Number.isInteger(providerOfferId) &&
      (await this.hasManualProviderBinding(providerOfferId, merchantId));
    let attributionCandidate = payload;
    let persistedManualIdentityMatches = false;
    if (
      manualActivation === null &&
      !manualIdentityMatches &&
      effectiveClaimedUserId !== null &&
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
    if (teamDecision) {
      matched = true;
    } else if (
      effectiveClaimedUserId !== null &&
      typeof payload.offer_id === 'number'
    ) {
      if (manualProviderBound) {
        // A provider identity bound to a manual catalogue row must never
        // downgrade to an ordinary/Xtra mint and therefore to the provider or
        // global cap. It needs either the live receipt or the exact immutable
        // attribution already stored on this conversion.
        matched = manualIdentityMatches || persistedManualIdentityMatches;
      } else {
        matched = await this.hasIssuedMint(
          effectiveClaimedUserId,
          payload.offer_id,
          'involve',
          merchantId,
        );
        if (!matched) {
          matched = manualIdentityMatches || persistedManualIdentityMatches;
        }
      }
    }
    // Three distinct triage buckets, all unattributable but not equally
    // interesting: an explicit guest sentinel is expected anonymous traffic; no
    // parsable user is the hand-pasted-link signature; a parsable user with no
    // mint is the forgery/mismatch signature.
    const attributed = applyAttributionQuarantine(
      attributionCandidate,
      matched,
      effectiveClaimedUserId === null
        ? isGuestAffSub(effectiveAffSub)
          ? UNATTRIBUTED_GUEST_REASON
          : UNATTRIBUTED_LINK_REASON
        : UNMATCHED_ATTRIBUTION_REASON,
    );
    // Soft mapper flags (amount_out_of_range) and forgeable offer_name values
    // must still leave conversion_status != approved — attribution alone keeps
    // a matched mint through with flagged:true, which balance queries ignore.
    const guarded = preserveTeamDecisionStamps(
      applyPostbackIntegrityQuarantine(attributed),
      existingRaw,
    );

    // Null from upsertConversion is a pricing refusal. Record save_failed
    // (reason pricing_refused) and return 'skipped' so the postback controller
    // ACKs 200. A thrown error is recorded as ingest_exception and rethrown so
    // Involve retries — do not catch it into an ACK.
    let finalized: Record<string, unknown> | null;
    try {
      finalized = await this.upsertConversion(guarded, {
        adapter: 'postback',
        authoritative: false,
      });
    } catch (error) {
      await this.recordInvolveNotice({
        outcome: 'save_failed',
        reason: 'ingest_exception',
        conversion_id:
          typeof payload.conversion_id === 'string' ||
          typeof payload.conversion_id === 'number'
            ? String(payload.conversion_id)
            : undefined,
        offer_id:
          typeof payload.offer_id === 'number' ? payload.offer_id : undefined,
      });
      throw error;
    }
    if (finalized === null) {
      await this.recordInvolveNotice({
        outcome: 'save_failed',
        reason: 'pricing_refused',
        conversion_id:
          typeof payload.conversion_id === 'string' ||
          typeof payload.conversion_id === 'number'
            ? String(payload.conversion_id)
            : undefined,
        offer_id:
          typeof payload.offer_id === 'number' ? payload.offer_id : undefined,
      });
      return 'skipped';
    }

    const status = String(finalized.conversion_status ?? '').toLowerCase();
    const held = status === QUARANTINE_STATUS;
    await this.recordInvolveNotice({
      outcome: held ? 'held' : 'saved',
      reason: held
        ? String(finalized.flag_reason ?? 'quarantined')
        : status || 'saved',
      conversion_id:
        typeof finalized.conversion_id === 'string' ||
        typeof finalized.conversion_id === 'number'
          ? String(finalized.conversion_id)
          : undefined,
      offer_id:
        typeof finalized.offer_id === 'number' ? finalized.offer_id : undefined,
      conversion_status: status || undefined,
    });

    this.captureConversionRecorded(sanitized, finalized);
    // Use the post-linkage payload. Manual activation identity checks run
    // during upsertConversion and may quarantine a row that passed the issued
    // mint guard above; side effects must reflect that final durable state.
    await this.notifyCashbackTracked(finalized);

    return 'upserted';
  }

  /**
   * #3133 C1 — notice log write. Never throws: a log outage must not turn a
   * successful conversion into a provider retry loop.
   */
  private async recordInvolveNotice(input: {
    outcome: 'saved' | 'held' | 'dropped' | 'save_failed';
    reason: string;
    conversion_id?: string;
    offer_id?: number;
    conversion_status?: string;
  }): Promise<void> {
    if (!this.partnerNotices) return;
    try {
      await this.partnerNotices.record({
        partner: INVOLVE_NOTICE_PARTNER,
        ...input,
      });
    } catch (error) {
      this.logger.error(
        `partner_order_notice_hook_failed: ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
    }
  }

  /**
   * "We tracked your purchase" email.
   *
   * Wired to the POSTBACK path only — never to `upsertConversion`, which is also
   * the authoritative-pull/cron reconciliation path. A backfill pass there would
   * email every member with a historical pending row, all at once, about
   * purchases they made months ago. A postback IS the live tracking moment.
   *
   * Gated on `pending` because `cashback.confirmed` owns the approved
   * transition: telling a member "it becomes withdrawable once the store
   * confirms" about a row that is already confirmed misstates where their money
   * is. Repeat postbacks for the same pending conversion are harmless — the
   * conversion id is the occurrence identity, so the delivery ledger fences them.
   */
  private async notifyCashbackTracked(
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (!this.notifications) return;
    if (String(payload.conversion_status ?? '').toLowerCase() !== 'pending') {
      return;
    }
    const userId = parseUserIdFromAffSub1(
      typeof payload.aff_sub1 === 'string' ? payload.aff_sub1 : undefined,
    );
    if (!userId) return;

    const payout = Number(payload.payout ?? 0);
    try {
      await this.notifications.dispatch({
        userId,
        event: 'cashback.tracked',
        // Namespaced so a future provider's conversion id cannot collide with
        // Involve's in the shared delivery ledger.
        occurrenceId: `involve:conversion:${String(payload.conversion_id ?? '')}`,
        vars: {
          amount: Number.isFinite(payout) ? payout.toFixed(2) : '',
          currency: String(payload.currency ?? ''),
          merchant: String(payload.offer_name ?? ''),
          reference: String(payload.conversion_id ?? ''),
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
  ): Promise<Record<string, unknown> | null> {
    const providerConversion = { ...conversion };
    for (const field of INTERNAL_ATTRIBUTION_FIELDS) {
      delete providerConversion[field];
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
    const enriched = await this.stampRowMarket(
      enrichConversionWithUserId(linked),
    );
    const withTap = await this.stampTapSnapshot(enriched);

    // M0.2 (SEA expansion) / #3097: the ledger prices THB/USD only.
    // Local-currency rows convert to USD here — after activation linkage and
    // before any persist or lifecycle write. A missing FX rate no longer
    // drops the row: it saves as Pending in the original currency with
    // `ingest_fx_pending` until a later pull/postback fills USD. Only
    // permanently unpriceable (non-numeric money) rows are refused.
    const pricing = await this.priceConversionForLedger(withTap, conversionId);
    if (pricing.outcome === 'refused') {
      if (
        pricing.refusal === 'retryable' &&
        lifecycleOptions.adapter === 'postback'
      ) {
        // Legacy retryable path: ACK 200 so partner postback URLs are not
        // disabled by a sustained 5xx, but make the gap visible in logs.
        this.logger.error(
          `conversion_pricing_deferred conversion_id=${conversionId} adapter=postback reason=retryable`,
        );
      }
      return null;
    }
    const priced = pricing.priced;

    // #3131 — classify the partner note into a reason type before persist so
    // the stored row and the member list agree. Queue unknowns for the team.
    if (this.rejectionReasons) {
      await this.rejectionReasons.stampAndQueue(
        priced as Record<string, unknown>,
        String(priced.source ?? 'involve'),
      );
    }

    const isAuthoritativePull =
      lifecycleOptions.adapter === 'authoritative_pull';

    if (this.lifecycleService) {
      const outcome = await this.lifecycleService.ingest(
        priced,
        lifecycleOptions,
      );
      await this.stampUpsizeSnapshot(priced);
      await this.stampPurchaseTerms(priced);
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
      if (
        (outcome.outcome === 'applied' ||
          outcome.outcome === 'legacy_applied') &&
        priced.ingest_fx_pending !== true
      ) {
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
    await this.stampUpsizeSnapshot(priced);
    await this.stampPurchaseTerms(priced);
    if (isAuthoritativePull) {
      this.captureAuthoritativeConversionRecorded(
        priced as Record<string, unknown>,
        true,
      );
    }
    if (priced.ingest_fx_pending !== true) {
      await this.enqueueProvisionalScore(priced, {
        authoritative: lifecycleOptions.authoritative === true,
        transitionVersion:
          typeof priced.lifecycle_transition_version === 'number'
            ? priced.lifecycle_transition_version
            : undefined,
      });
    }
    return priced;
  }

  /**
   * #3109 — copy tap_* onto the conversion from secured `aff_sub3=t_<id>` and
   * set tap retention from the conversion status. Never throws into ingest.
   */
  private async stampTapSnapshot(
    conversion: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!this.trackingTaps) return conversion;
    try {
      const snapshot = await this.trackingTaps.applyTapLinkage(
        conversion.aff_sub3,
        {
          conversion_status: String(conversion.conversion_status ?? 'pending'),
        },
      );
      if (!snapshot) return conversion;
      return { ...conversion, ...snapshot };
    } catch (error) {
      this.logger.warn(
        `tap_snapshot_failed conversion_id=${String(conversion.conversion_id)} reason=${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
      return conversion;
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
   * #3106 — lock fee % / Max cap / member rate at first ingest. Failure is
   * logged and swallowed: the row then reads live FeeRate + offer (legacy),
   * and the next ingest retries the stamp.
   */
  private async stampPurchaseTerms(
    conversion: Record<string, unknown>,
  ): Promise<void> {
    try {
      await stampPurchaseTermsSnapshot(
        {
          conversionModel: this.conversionModel as never,
          offerModel: this.offerModel as never,
          feeRateModel: this.feeRateModel as never,
        },
        conversion,
      );
    } catch (error) {
      this.logger.warn(
        `purchase_terms_snapshot_failed conversion_id=${String(conversion.conversion_id)} reason=${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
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
   * lifecycle machine or the collection. #3097: a missing USD rate no longer
   * refuses the row — it returns a Pending original-currency payload with
   * `ingest_fx_pending`. Only permanently unpriceable (non-numeric money)
   * payloads are refused — see `IngestPricingRefusal`.
   */
  private async priceConversionForLedger<T extends Record<string, unknown>>(
    conversion: T,
    conversionId: unknown,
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
            },
          )
          .lean()
          .exec()) as
          | (PinnedIngestFx & {
              flagged?: unknown;
              flag_reason?: unknown;
            })
          | null);
    const normalization = await normalizeConversionCurrency(
      conversion,
      convertToUSD,
      existing,
    );
    if (normalization.outcome === 'unpriceable') {
      const refusal = classifyPricingRefusal(conversion);
      this.logger.error(
        refusal === 'retryable'
          ? `Refusing conversion ${String(conversionId)} at ingest: no USD rate for ${normalization.currency}. Row left for retry.`
          : `Refusing conversion ${String(conversionId)} at ingest: non-numeric money field in ${normalization.currency} payload. Retrying cannot help.`,
      );
      return { outcome: 'refused', refusal };
    }
    if (normalization.outcome === 'deferred') {
      this.logger.error(
        `conversion_fx_pending conversion_id=${String(conversionId)} currency=${normalization.currency}. Saved Pending in original currency until a USD rate returns.`,
      );
      return {
        outcome: 'priced',
        priced: this.stampFxPending(normalization.conversion, conversion) as T,
      };
    }
    if (
      normalization.outcome === 'converted' &&
      existing?.ingest_fx_pending === true
    ) {
      return {
        outcome: 'priced',
        priced: this.clearFxPending(normalization.conversion, existing) as T,
      };
    }
    return { outcome: 'priced', priced: normalization.conversion as T };
  }

  /**
   * #3097 — keep an unpriced SEA row durable without inventing USD. Force
   * Pending so approved-balance queries never treat original-currency amounts
   * as ledger money, and stamp a machine flag for ops visibility.
   */
  private stampFxPending<T extends Record<string, unknown>>(
    deferred: T,
    providerPayload: Record<string, unknown>,
  ): T {
    const rawBase =
      deferred.raw &&
      typeof deferred.raw === 'object' &&
      !Array.isArray(deferred.raw)
        ? (deferred.raw as Record<string, unknown>)
        : {};
    const providerStatus = providerPayload.conversion_status;
    return {
      ...deferred,
      conversion_status: 'pending',
      ingest_fx_pending: true,
      flagged: true,
      flag_reason: INGEST_FX_PENDING_REASON,
      raw: {
        ...rawBase,
        ...(providerStatus !== undefined
          ? { provider_conversion_status: providerStatus }
          : {}),
        fx_pending_at: new Date().toISOString(),
      },
    };
  }

  /** #3097 — first successful USD pin clears the FX-pending machine flag. */
  private clearFxPending<T extends Record<string, unknown>>(
    converted: T,
    existing: { flagged?: unknown; flag_reason?: unknown },
  ): T {
    const cleared: Record<string, unknown> = {
      ...converted,
      ingest_fx_pending: false,
    };
    if (existing.flag_reason === INGEST_FX_PENDING_REASON) {
      cleared.flagged = false;
      // null so a plain $set clears the prior machine reason (undefined is
      // dropped by the driver and would leave `ingest_fx_pending` sticky).
      cleared.flag_reason = null;
    }
    return cleared as T;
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
      flagged: true,
      flag_reason: reason,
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
      claimedUserId !== storedUserId ||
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
  /**
   * #3108 — load durable team decision stamps for a conversion_id before the
   * attribution mint gate. Incomplete test doubles that only stub
   * findOneAndUpdate must not 500 every postback/pull — treat as "no stamp".
   */
  private async loadPersistedTeamAttributionDecision(
    conversionId: unknown,
  ): Promise<{
    decision: TeamAttributionDecision | null;
    existingRaw: Record<string, unknown>;
  }> {
    const empty = {
      decision: null as TeamAttributionDecision | null,
      existingRaw: {} as Record<string, unknown>,
    };
    if (
      conversionId === undefined ||
      conversionId === null ||
      conversionId === ''
    ) {
      return empty;
    }
    if (typeof this.conversionModel.findOne !== 'function') {
      return empty;
    }
    // Projection via findOne's second arg (not `.select()`) so stubs that only
    // implement `.lean()` / `.lean().exec()` keep working.
    const query = this.conversionModel.findOne(
      { conversion_id: conversionId } as never,
      { raw: 1 } as never,
    ) as {
      lean?: () => unknown;
    };
    if (typeof query?.lean !== 'function') {
      return empty;
    }
    let result: unknown = query.lean();
    if (
      result &&
      typeof result === 'object' &&
      typeof (result as { exec?: unknown }).exec === 'function'
    ) {
      result = await (result as { exec: () => Promise<unknown> }).exec();
    } else {
      result = await result;
    }
    if (!result || typeof result !== 'object') return empty;
    const existingRaw =
      (result as { raw?: unknown }).raw &&
      typeof (result as { raw?: unknown }).raw === 'object' &&
      !Array.isArray((result as { raw?: unknown }).raw)
        ? ((result as { raw: Record<string, unknown> }).raw as Record<
            string,
            unknown
          >)
        : {};
    return {
      decision: readTeamAttributionDecision(existingRaw),
      existingRaw,
    };
  }

  async releaseQuarantinedAttribution(
    conversionId: string,
    release: {
      reviewedBy: string;
      note?: string;
      afterApplyInTransaction?: ConversionLifecycleOptions['afterApplyInTransaction'];
      now?: Date;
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

    // Idempotency: a second call is a no-op, not a second transition. Keyed on
    // the release stamp rather than the status, so a row later moved on by
    // normal validation still reports as released rather than as a fresh
    // candidate.
    if (raw.released_at !== undefined) {
      return {
        released: false,
        reason: 'already_released',
        restored_status:
          typeof stored.conversion_status === 'string'
            ? stored.conversion_status
            : undefined,
      };
    }
    if (stored.conversion_status !== QUARANTINE_STATUS) {
      return { released: false, reason: 'not_quarantined' };
    }
    // Scope fence. `amount_out_of_range` and the forgeable-`offer_name` guard
    // quarantine for different threats and must not be released by this path.
    if (stored.flag_reason !== UNMATCHED_ATTRIBUTION_REASON) {
      return { released: false, reason: 'wrong_flag_reason' };
    }

    const originalStatus = raw.original_conversion_status;
    if (typeof originalStatus !== 'string' || originalStatus.trim() === '') {
      return { released: false, reason: 'original_status_missing' };
    }
    if (!isReleasableOriginalConversionStatus(originalStatus)) {
      await this.persistReleaseRefusal(conversionId, {
        reason: 'original_status_not_releasable',
        reviewedBy,
        now: release.now ?? new Date(),
      });
      return {
        released: false,
        reason: 'original_status_not_releasable',
        restored_status: originalStatus,
      };
    }

    const now = release.now ?? new Date();
    const releasedPayload: Record<string, unknown> = {
      ...stored,
      conversion_status: originalStatus,
      // `flagged` returns to false because the machine verdict has been
      // reviewed and overturned; `flag_reason` stays for the forensic record.
      flagged: false,
      raw: {
        ...raw,
        released_at: now.toISOString(),
        released_by: reviewedBy,
        released_from_status: QUARANTINE_STATUS,
        ...(release.note ? { release_note: release.note } : {}),
      },
    };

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
    });

    if (outcome.outcome === 'quarantined') {
      await this.persistReleaseRefusal(conversionId, {
        reason: 'lifecycle_quarantined',
        reviewedBy,
        now,
      });
      return { released: false, reason: 'lifecycle_quarantined' };
    }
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
   * Look up a durable claim-attach stamp for this Involve conversion_id.
   * Used on every authoritative pull / postback so an untagged partner re-read
   * cannot undo #3103-style member recovery (#3108).
   */
  private async resolveClaimAttachedUserId(
    conversionId: unknown,
  ): Promise<string | null> {
    if (
      conversionId === undefined ||
      conversionId === null ||
      conversionId === ''
    ) {
      return null;
    }
    // Production always has findOne. Incomplete test doubles that only stub
    // findOneAndUpdate must not 500 every postback/pull — treat as "no stamp".
    if (typeof this.conversionModel.findOne !== 'function') {
      return null;
    }
    // Projection via findOne's second arg (not `.select()`) so stubs that only
    // implement `.lean()` / `.lean().exec()` keep working.
    const query = this.conversionModel.findOne(
      { conversion_id: conversionId } as never,
      { raw: 1 } as never,
    ) as {
      lean?: () => unknown;
    };
    if (typeof query?.lean !== 'function') {
      return null;
    }
    let result: unknown = query.lean();
    if (
      result &&
      typeof result === 'object' &&
      typeof (result as { exec?: unknown }).exec === 'function'
    ) {
      result = await (result as { exec: () => Promise<unknown> }).exec();
    } else {
      result = await result;
    }
    if (!result || typeof result !== 'object') return null;
    return readClaimAttachedUserId((result as { raw?: unknown }).raw);
  }

  /**
   * Attach a member to a held `unattributed_manual_link` conversion via the
   * missing-order claim path (#3103 / #3108).
   *
   * Scope fence: only `unattributed_manual_link` (no member tag). The existing
   * `releaseQuarantinedAttribution` path stays for `unmatched_attribution`
   * (tag present, mint missing) and must not attach a different member.
   *
   * Idempotent: a second call with the same user is `already_attached`; a
   * different user is refused. Re-reads honor `raw.claim_attached_user_id`.
   */
  async attachClaimMemberToUnattributedConversion(
    conversionId: string,
    attach: {
      userId: string;
      reviewedBy: string;
      note?: string;
      orderId?: string;
      afterApplyInTransaction?: ConversionLifecycleOptions['afterApplyInTransaction'];
      now?: Date;
    },
  ): Promise<ClaimAttachResult> {
    const reviewedBy = attach.reviewedBy?.trim();
    if (!reviewedBy) {
      return { attached: false, reason: 'reviewer_required' };
    }
    const userId = String(attach.userId ?? '').trim();
    if (!userId) {
      return { attached: false, reason: 'user_id_required' };
    }
    if (!OBJECT_ID_HEX_24.test(userId)) {
      return { attached: false, reason: 'user_id_invalid' };
    }
    if (!this.lifecycleService) {
      return { attached: false, reason: 'lifecycle_unavailable' };
    }

    const user = await this.userModel.findById(userId).select('_id').lean();
    if (!user) {
      return { attached: false, reason: 'user_not_found' };
    }

    const existing = await this.conversionModel
      .findOne({ conversion_id: conversionId } as never)
      .lean();
    if (!existing) {
      return { attached: false, reason: 'not_found' };
    }

    const stored = existing as unknown as Record<string, unknown>;
    const raw =
      stored.raw && typeof stored.raw === 'object' && !Array.isArray(stored.raw)
        ? (stored.raw as Record<string, unknown>)
        : {};

    const priorAttach = readClaimAttachedUserId(raw);
    if (priorAttach) {
      if (priorAttach === userId) {
        return {
          attached: false,
          reason: 'already_attached',
          user_id: userId,
          restored_status:
            typeof stored.conversion_status === 'string'
              ? stored.conversion_status
              : undefined,
        };
      }
      return {
        attached: false,
        reason: 'already_attached_other_user',
        user_id: priorAttach,
      };
    }

    if (stored.conversion_status !== QUARANTINE_STATUS) {
      return { attached: false, reason: 'not_quarantined' };
    }
    if (stored.flag_reason !== UNATTRIBUTED_LINK_REASON) {
      return { attached: false, reason: 'wrong_flag_reason' };
    }

    // A row that somehow already carries a member must not be reassigned.
    const existingUserId =
      stored.user_id instanceof Types.ObjectId
        ? stored.user_id.toHexString()
        : typeof stored.user_id === 'string'
          ? stored.user_id.trim()
          : parseUserIdFromAffSub1(
              typeof stored.aff_sub1 === 'string' ? stored.aff_sub1 : undefined,
            );
    if (existingUserId && existingUserId !== userId) {
      return {
        attached: false,
        reason: 'already_has_member',
        user_id: existingUserId,
      };
    }

    const originalStatus = raw.original_conversion_status;
    if (typeof originalStatus !== 'string' || originalStatus.trim() === '') {
      return { attached: false, reason: 'original_status_missing' };
    }
    if (!isReleasableOriginalConversionStatus(originalStatus)) {
      return {
        attached: false,
        reason: 'original_status_not_releasable',
        restored_status: originalStatus,
      };
    }

    const now = attach.now ?? new Date();
    const note = attach.note?.trim();
    const orderId = attach.orderId?.trim();
    const attachedPayload: Record<string, unknown> = {
      ...stored,
      conversion_status: originalStatus,
      flagged: false,
      aff_sub1: affSub1ForUserId(userId),
      user_id: new Types.ObjectId(userId),
      raw: {
        ...raw,
        [CLAIM_ATTACHED_AT]: now.toISOString(),
        [CLAIM_ATTACHED_BY]: reviewedBy,
        [CLAIM_ATTACHED_USER_ID]: userId,
        ...(note ? { [CLAIM_ATTACH_NOTE]: note } : {}),
        ...(orderId ? { [CLAIM_ATTACH_ORDER_ID]: orderId } : {}),
      },
    };

    const outcome = await this.lifecycleService.ingest(attachedPayload, {
      adapter: 'admin',
      authoritative: true,
      afterApplyInTransaction: attach.afterApplyInTransaction,
      allowNonTransactionalAudit: true,
    });

    if (outcome.outcome === 'quarantined') {
      return { attached: false, reason: 'lifecycle_quarantined' };
    }
    if (outcome.outcome === 'duplicate' || outcome.outcome === 'stale') {
      return { attached: false, reason: 'lifecycle_rejected' };
    }

    await this.enqueueProvisionalScore(attachedPayload, {
      authoritative: true,
      transitionVersion: outcome.transition_version,
    });

    return {
      attached: true,
      conversion_id: conversionId,
      user_id: userId,
      restored_status: originalStatus,
      lifecycle_outcome: outcome.outcome,
    };
  }

  /**
   * Record an operator's decision to KEEP an `unmatched_attribution` hold
   * (#2889). Moves no money and no status: the row stays `quarantined`, and a
   * later reviewed release is still possible, so the decision is reversible.
   *
   * Dotted `$set` only, like `persistReleaseRefusal` — never replace `raw`
   * (it holds `original_conversion_status` and the release record) and never
   * touch `conversion_status` / `flag_reason`. Conditional on the row still
   * being an unreleased attribution hold, so a keep can never land on a row
   * that was released in the meantime. Returns whether it matched.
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
        flag_reason: UNMATCHED_ATTRIBUTION_REASON,
        'raw.released_at': { $exists: false },
      } as never,
      {
        $set: {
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
