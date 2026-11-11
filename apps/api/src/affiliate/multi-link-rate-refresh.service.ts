import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { Offer, OfferDocument } from 'src/offer/schemas/offer.schema';
import {
  flagManualMemberRateAfterPartnerSync,
  manualFeeFlagBefore,
  manualFeeFlagPercent,
} from 'src/offer/program-fee-mode';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { liveInvolveGenerateIds } from 'src/involve/involve-tracking-identity-relink';
import { buildManagedAffiliateRefreshPatch } from './affiliate-commercial-sync';
import { AffiliateProviderRegistry } from './affiliate-provider.registry';
import {
  MULTI_LINK_PARTNER_SOURCES,
  multiLinkBrands,
  type MultiLinkCandidate,
} from './multi-link-brands';

export interface MultiLinkRefreshReport {
  /** Brand-and-country pairs with more than one live partner link. */
  pairs: number;
  /** Distinct links refreshed (a link can serve several countries). */
  links: number;
  succeeded: number;
  failed: Array<{
    offerId: string;
    source: string;
    name: string;
    code: string;
  }>;
}

type RefreshFailure =
  | 'provider_not_configured'
  | 'provider_no_confirmed_commercial_data'
  | 'provider_request_failed'
  | 'save_failed';

/**
 * Minimum gap between this job's own lookups, per partner (#2881).
 *
 * Optimise's gateway caps the whole account at 5 requests a minute, and the
 * cap is shared with customer Shop Now taps on every process (the per-process
 * throttle in OptimiseService cannot see the other service). Taking at most
 * one request a minute leaves four for customers. Partners without such a cap
 * are not paced.
 */
const PARTNER_LOOKUP_MIN_INTERVAL_MS: Partial<Record<string, number>> = {
  optimise: 60_000,
};

/** #4969: who the Manual fee flag names when this refresh raises it. */
const MULTI_LINK_REFRESH_ACTOR = {
  type: 'system' as const,
  id: 'multi-link-rate-refresh',
  label: 'Multi-link rate refresh',
};

/**
 * Daily rate refresh for brands with more than one live partner link in a
 * country: the main-link choices on the brand page, and the inputs a partner
 * auto-pick (#2879) compares. Each link is refreshed through its own partner's
 * single-link lookup and the outcome is saved on the link
 * (`partner_last_sync_state` / `_error`, and `partner_last_synced_at` on
 * success only), so a report can say which links are fresh and which failed,
 * and why. The full monthly catalogue sync is unchanged.
 *
 * Rate metadata only. It never picks or changes a brand's main link, never
 * writes `partner_availability`, and never writes `max_cap`: the withdraw
 * balance reads the offer's `max_cap` live for approved conversions, so a
 * refreshed cap would change what members can withdraw on purchases they
 * already made. Conversions themselves are never read or written.
 */
@Injectable()
export class MultiLinkRateRefreshService {
  private readonly logger = new Logger(MultiLinkRateRefreshService.name);

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<OfferDocument>,
    private readonly providers: AffiliateProviderRegistry,
    // #4969: the Manual fee flag's activity log and Fee Structure. Optional
    // only for hand-built specs; affiliate.module.spec asserts both resolve.
    @Optional() private readonly adminActivity?: AdminActivityService,
    @Optional()
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate>,
  ) {}

  async refreshAll(now = new Date()): Promise<MultiLinkRefreshReport> {
    const candidates = (await this.offerModel
      .find({
        // Live includes `cashback_allowed` (#2874): a link the partner does
        // not allow cashback on is never loaded, refreshed or counted.
        ...ACTIVE_OFFER_FILTER,
        source: mongoose.trusted({ $in: [...MULTI_LINK_PARTNER_SOURCES] }),
        brand_id: mongoose.trusted({ $ne: null }),
      })
      .lean()
      .exec()) as unknown as MultiLinkCandidate[];
    const pairs = multiLinkBrands(candidates);
    const links = [
      ...new Map(
        pairs.flatMap((pair) => pair.offers).map((o) => [String(o._id), o]),
      ).values(),
    ];

    // Per run: when this job last called each paced partner.
    const lastLookupAt = new Map<string, number>();
    // #4969: once per run, and only while PROGRAM_MANUAL_FEE_ENABLED=1.
    const manualFeePercent = await manualFeeFlagPercent(this.feeRateModel);
    const failed: MultiLinkRefreshReport['failed'] = [];
    for (const link of links) {
      const code = await this.refreshLink(
        link,
        now,
        lastLookupAt,
        manualFeePercent,
      );
      if (code) {
        failed.push({
          offerId: String(link._id),
          source: String(link.source),
          name: String(link.offer_name_display || link.offer_name || ''),
          code,
        });
      }
    }

    const report = {
      pairs: pairs.length,
      links: links.length,
      succeeded: links.length - failed.length,
      failed,
    };
    this.logger.log(
      `Multi-link rate refresh: pairs=${report.pairs} links=${report.links} ` +
        `succeeded=${report.succeeded} failed=${failed.length}` +
        failed.map((f) => ` ${f.source}:${f.offerId}=${f.code}`).join(''),
    );
    return report;
  }

  /** Refreshes and saves one link; returns the failure code, or null. */
  private async refreshLink(
    link: MultiLinkCandidate,
    now: Date,
    lastLookupAt: Map<string, number>,
    manualFeePercent: number | undefined,
  ): Promise<RefreshFailure | null> {
    const outcome = await this.fetchRates(link, now, lastLookupAt);
    // `partner_last_synced_at` is the last SUCCESS (#2881). A failure records
    // only its state and code, so a link that fails every day does not look
    // freshly synced, and its stored rates keep their real age.
    const patch =
      'patch' in outcome
        ? outcome.patch
        : {
            partner_last_sync_state: 'failed',
            partner_last_sync_error: outcome.failure,
          };
    // #4969: the Manual fee flag compares with the link as this write finds
    // it, read just before the write, not the copy loaded when the run began:
    // the 05:00 catalogue run may have saved and flagged the same partner
    // rate since, or an admin set the link to Manual. Read only while the
    // switch is on, and only for a write that brings a partner rate.
    const manualBefore =
      'patch' in outcome
        ? await manualFeeFlagBefore(
            this.offerModel,
            { _id: link._id },
            manualFeePercent,
          )
        : null;
    try {
      await this.offerModel
        .updateOne({ _id: link._id }, { $set: patch })
        .exec();
    } catch (error) {
      this.logger.error(
        `Rate refresh ${String(link.source)}:${String(link._id)} not saved: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return 'save_failed';
    }
    // #4969: a new partner rate above a Manual link's typed rate is flagged
    // for ops; the catalogue sync later sees no change, so it is now or
    // never. Never throws.
    if ('patch' in outcome) {
      await flagManualMemberRateAfterPartnerSync(this.adminActivity, {
        actor: MULTI_LINK_REFRESH_ACTOR,
        before: manualBefore,
        afterPatch: outcome.patch,
        feePercent: manualFeePercent,
        now,
      });
    }
    return 'failure' in outcome ? outcome.failure : null;
  }

  /** Asks the link's own partner for its current rates. */
  private async fetchRates(
    link: MultiLinkCandidate,
    now: Date,
    lastLookupAt: Map<string, number>,
  ): Promise<{ patch: Record<string, unknown> } | { failure: RefreshFailure }> {
    const source = String(link.source);
    const provider = this.providers.providerFor(source);
    if (!provider || !provider.isEnabled()) {
      return { failure: 'provider_not_configured' };
    }
    await this.paceLookup(source, lastLookupAt);
    try {
      const refreshed = await provider.refreshOffer(lookupOffer(link), {
        // #2881: an outage must not be saved as "partner has no rates".
        surfaceRequestErrors: true,
      });
      if (!refreshed)
        return { failure: 'provider_no_confirmed_commercial_data' };
      // Rates only. Whether a link is shown is owned by the catalogue sync,
      // tracking liveness and the mint circuit; like the monthly sync, a rate
      // refresh never revives a link they hid. `max_cap` is payout policy, not
      // a rate: see the class comment.
      const { max_cap: _payoutCap, ...patch } =
        buildManagedAffiliateRefreshPatch(refreshed, now);
      return { patch };
    } catch (error) {
      // Provider adapters keep credentials out of their errors; keep only the
      // message in the log, and only the code on the link.
      this.logger.warn(
        `Rate refresh ${source}:${String(link._id)} failed: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return { failure: 'provider_request_failed' };
    }
  }

  /** Waits until this job may call `source` again (see the interval table). */
  private async paceLookup(
    source: string,
    lastLookupAt: Map<string, number>,
  ): Promise<void> {
    const interval = PARTNER_LOOKUP_MIN_INTERVAL_MS[source];
    if (!interval) return;
    const last = lastLookupAt.get(source);
    if (last !== undefined) {
      const remaining = interval - (Date.now() - last);
      if (remaining > 0) await this.wait(remaining);
    }
    lastLookupAt.set(source, Date.now());
  }

  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

/**
 * The offer as the partner lookup should see it. A relinked Involve card keeps
 * its catalogue `offer_id` (so in-flight Shop Now links still resolve) while
 * its live campaign moves to `provider_offer_id`; rates must come from the live
 * campaign, the same pair Shop Now mints against (#2881). The result is saved
 * on the card by `_id`, never on another row.
 */
function lookupOffer(link: MultiLinkCandidate): Record<string, unknown> {
  const offer = link as unknown as Record<string, unknown>;
  if (link.source !== 'involve') return offer;
  const live = liveInvolveGenerateIds(link);
  return live && live.offer_id !== Number(link.offer_id)
    ? { ...offer, offer_id: live.offer_id }
    : offer;
}
