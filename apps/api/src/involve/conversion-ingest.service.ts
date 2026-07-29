import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  enrichConversionWithUserId,
  isGuestAffSub,
  parseUserIdFromAffSub1,
} from 'src/withdraw/conversion-user-id.util';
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
} from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { ANALYTICS_SYSTEM_DISTINCT_ID } from 'src/withdraw/withdraw-analytics';
import { QuestProvisionalScoreCoordinator } from 'src/quest-provisional-score/quest-provisional-score.coordinator';

/**
 * Phase D — Involve echoes back the aff_sub2 we stamp on the click as the
 * activation event's ObjectId. Anything else is either legacy click data or a
 * garbage claim; only the 24-hex shape is worth a lookup.
 */
const OBJECT_ID_HEX_24 = /^[0-9a-fA-F]{24}$/;

/** aff_sub1 resolved a user, aff_sub2 resolved an activation, and they
 * belong to DIFFERENT users. That is a replay (someone else's activation id
 * on your click) — never credit. Kept apart from UNMATCHED_ATTRIBUTION_REASON
 * because that reason is "we never minted for this user", which is a
 * different ops follow-up. */
const ACTIVATION_USER_MISMATCH_REASON = 'activation_user_mismatch';

@Injectable()
export class ConversionIngestService {
  private readonly logger = new Logger(ConversionIngestService.name);

  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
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
  ) {}

  async resolveMerchantId(offerId: number): Promise<number> {
    const offer = await this.offerModel
      .findOne({ offer_id: offerId, source: 'involve' })
      .select('merchant_id')
      .lean();
    return offer?.merchant_id ?? 0;
  }

  /**
   * True when we actually minted a tracking link for this (user, offer).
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
  async hasIssuedMint(userId: string, offerId: number): Promise<boolean> {
    const found = await this.deeplinkModel.exists({
      $or: [
        { source: 'involve' },
        { source: { $exists: false } },
        { source: XTRA_CLICK_SOURCE },
      ],
      user_id: new Types.ObjectId(userId),
      offer_id: offerId,
    });
    return found !== null;
  }

  async upsertFromPostback(
    query: InvolvePostbackQuery | Record<string, unknown>,
  ): Promise<'upserted' | 'skipped'> {
    const sanitized =
      typeof query === 'object' && query !== null && !Array.isArray(query)
        ? sanitizePostbackQuery(query as Record<string, unknown>)
        : {};
    const offerIdRaw = firstQueryValue(sanitized, 'offer_id');
    let merchantId = 0;
    if (offerIdRaw) {
      const offerId = Number.parseInt(offerIdRaw, 10);
      if (!Number.isNaN(offerId)) {
        merchantId = await this.resolveMerchantId(offerId);
      }
    }

    const payload = mapPostbackQueryToConversion(sanitized, merchantId);
    if (!payload) {
      return 'skipped';
    }

    const affSub = firstQueryValue(sanitized, 'aff_sub', 'aff_sub1');
    const claimedUserId = parseUserIdFromAffSub1(affSub);
    const matched =
      claimedUserId !== null &&
      typeof payload.offer_id === 'number' &&
      (await this.hasIssuedMint(claimedUserId, payload.offer_id));
    // Three distinct triage buckets, all unattributable but not equally
    // interesting: an explicit guest sentinel is expected anonymous traffic; no
    // parsable user is the hand-pasted-link signature; a parsable user with no
    // mint is the forgery/mismatch signature.
    const attributed = applyAttributionQuarantine(
      payload,
      matched,
      claimedUserId === null
        ? isGuestAffSub(affSub)
          ? UNATTRIBUTED_GUEST_REASON
          : UNATTRIBUTED_LINK_REASON
        : UNMATCHED_ATTRIBUTION_REASON,
    );
    // Soft mapper flags (amount_out_of_range) and forgeable offer_name values
    // must still leave conversion_status != approved — attribution alone keeps
    // a matched mint through with flagged:true, which balance queries ignore.
    const guarded = applyPostbackIntegrityQuarantine(attributed);

    await this.upsertConversion(guarded, {
      adapter: 'postback',
      authoritative: false,
    });

    this.captureConversionRecorded(sanitized, guarded);
    // `guarded`, NEVER `payload` — load-bearing, do not "simplify" back. When
    // attribution fails, `guarded.conversion_status` is 'quarantined', which
    // fails notifyCashbackTracked's `pending` gate and suppresses the email.
    // Passing the pre-quarantine `payload` would let anyone holding the
    // postback token mail an arbitrary user a fake "we tracked your purchase"
    // for a purchase that never happened. When attribution succeeds,
    // applyAttributionQuarantine returns `payload` unchanged, so the accepted
    // path is identical either way.
    await this.notifyCashbackTracked(guarded);

    return 'upserted';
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
   * lifecycle actually applied a write (not duplicate/stale/quarantine abort).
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
  ): Promise<void> {
    const conversionId = conversion.conversion_id;
    if (conversionId === undefined || conversionId === null) {
      return;
    }

    const status =
      typeof conversion.conversion_status === 'string'
        ? conversion.conversion_status
        : undefined;
    const normalized: Record<string, unknown> = {
      ...conversion,
      conversion_status: normalizeConversionStatus(status),
    };

    const payload = normalized as Record<string, unknown> & {
      aff_sub1?: string;
      aff_sub2?: string;
      user_id?: import('mongoose').Types.ObjectId;
    };

    const linked = await this.applyActivationLinkage(payload);
    const enriched = enrichConversionWithUserId(linked);
    const isAuthoritativePull =
      lifecycleOptions.adapter === 'authoritative_pull';

    if (this.lifecycleService) {
      const outcome = await this.lifecycleService.ingest(
        enriched,
        lifecycleOptions,
      );
      if (isAuthoritativePull) {
        this.captureAuthoritativeConversionRecorded(
          enriched as Record<string, unknown>,
          outcome.outcome === 'applied' || outcome.outcome === 'legacy_applied',
        );
      }
      await this.enqueueProvisionalScore(enriched, {
        authoritative: lifecycleOptions.authoritative === true,
        transitionVersion: outcome.transition_version,
      });
      return;
    }

    await this.conversionModel.findOneAndUpdate(
      { conversion_id: conversionId },
      enriched,
      { upsert: true, new: true },
    );
    if (isAuthoritativePull) {
      this.captureAuthoritativeConversionRecorded(
        enriched as Record<string, unknown>,
        true,
      );
    }
    await this.enqueueProvisionalScore(enriched, {
      authoritative: lifecycleOptions.authoritative === true,
      transitionVersion:
        typeof enriched.lifecycle_transition_version === 'number'
          ? enriched.lifecycle_transition_version
          : undefined,
    });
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
   * No activation found and non-hex aff_sub2 are both no-ops — the row still
   * credits on aff_sub1 alone, which is how legacy traffic without Phase D
   * decoration continues to work.
   */
  private async applyActivationLinkage<
    T extends { aff_sub1?: string; aff_sub2?: string; raw?: unknown } & Record<
      string,
      unknown
    >,
  >(payload: T): Promise<T> {
    if (!this.activationEventModel) return payload;
    const affSub2 =
      typeof payload.aff_sub2 === 'string' ? payload.aff_sub2.trim() : '';
    if (!OBJECT_ID_HEX_24.test(affSub2)) return payload;

    const activation = await this.activationEventModel
      .findOne({ _id: new Types.ObjectId(affSub2) })
      .lean();
    if (!activation) return payload;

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
      return {
        ...payload,
        attribution_source: 'gototrack',
        activation_event_id: new Types.ObjectId(affSub2),
      };
    }

    // Mismatch — treat like the attribution quarantine: preserve the prior
    // status/flag in `raw` for ops review so the machine verdict is auditable.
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
      flag_reason: ACTIVATION_USER_MISMATCH_REASON,
      raw: {
        ...rawBase,
        original_conversion_status: payload.conversion_status,
        activation_user_id: activationUserId,
        ...(hasOriginalFlagReason
          ? { original_flag_reason: payload.flag_reason }
          : {}),
      },
    };
  }
}
