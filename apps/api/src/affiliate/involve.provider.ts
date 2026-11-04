import { Injectable, Optional } from '@nestjs/common';
import { InvolveService } from 'src/involve/involve.service';
import {
  ProgrammeRulesService,
  type PartnerTermsObservation,
} from 'src/programme-rules/programme-rules.service';
import {
  seedOnlyPartnerPreviewUrl,
  seedOnlyPartnerTrackingLink,
} from './affiliate-commercial-sync';
import {
  AffiliateNetworkProvider,
  NetworkSource,
  offerLookupOptions,
  type CatalogueSyncOptions,
  type RefreshOfferOptions,
} from './affiliate-provider.interface';
import { CatalogueAutoReturnService } from './catalogue-auto-return.service';
import { ProgrammeAutoLiveService } from './programme-auto-live.service';
import { isTrustedInvolveTrackingLink } from './tracking-link-authority';

/**
 * Adapts the existing {@link InvolveService} to the {@link AffiliateNetworkProvider}
 * port. This adapter is the ONLY place that knows the Involve service's method
 * shape — `involve.service.ts` itself is untouched by the seam.
 */
@Injectable()
export class InvolveAffiliateProvider implements AffiliateNetworkProvider {
  readonly source: NetworkSource = 'involve';

  constructor(
    private readonly involveService: InvolveService,
    private readonly programmeRules: ProgrammeRulesService,
    // #3112 S2. Optional for hand-built specs; affiliate.module.spec asserts
    // the service is registered.
    @Optional() private readonly autoReturn?: CatalogueAutoReturnService,
    // #3884 slice 2; module spec pins injection.
    @Optional() private readonly autoLive?: ProgrammeAutoLiveService,
  ) {}

  isEnabled(): boolean {
    // Match the whitespace-tolerant check every other INVOLVE_SECRET consumer
    // uses (listAffiliateNetworks connected flag, the original mergePartnerFeed
    // gate) so a blank-but-set env var reads as "not configured", not enabled.
    return Boolean(process.env.INVOLVE_SECRET?.trim());
  }

  async syncOffers(
    options?: CatalogueSyncOptions,
  ): Promise<{ upserted: number }> {
    const result = await this.involveService.findAll(options);
    const rows = Array.isArray(result) ? result : [];
    // #3130 slice D: the offer description is where Involve states a
    // programme's allowed and prohibited promotion methods. Record it when it
    // changes (append-only; never touches the offer rows). Never throws.
    await this.programmeRules.recordPartnerTerms(
      'involve',
      involveTermsObservations(rows),
    );
    // #3112 S2: bring back hidden programmes this list has again whose link
    // opens the shop (report-only until CATALOGUE_AUTO_RETURN_ENABLED=1).
    // After the terms record, so the rules gate reads this run's terms.
    // Never throws.
    if (this.autoReturn) await this.autoReturn.returnRelistedInvolve(rows);
    // #3884 slice 2: after the auto-return. Off / dry-run / apply. Never throws.
    // The Involve list omits application_status and offer_status; the sync
    // already asked for Approved + Active, so stamp that onto a copy for the
    // auto-live check only (never mutates the rows the sync upserted).
    if (this.autoLive) {
      await this.autoLive.goLiveApprovedInvolve(stampInvolveSyncApproval(rows));
    }
    return { upserted: rows.length };
  }

  async mintTrackingLink(req: {
    userId: string;
    offerId: number;
    merchantId: number;
    targetUrl?: string;
    shopNowPage?: boolean;
  }): Promise<{ deeplink: string }> {
    const input = {
      offer_id: req.offerId,
      merchant_id: req.merchantId,
      deeplink: req.targetUrl ?? '',
    };
    // #3054: a page mint is marked, so Involve keeps it out of the brand mint
    // circuit and the tracking relink. Every other mint is called exactly as before.
    const doc = req.shopNowPage
      ? await this.involveService.createAffiliate(input, req.userId, {
          shopNowPage: true,
        })
      : await this.involveService.createAffiliate(input, req.userId);
    return { deeplink: (doc as { deeplink?: string } | null)?.deeplink ?? '' };
  }

  /**
   * #3054 (R2-M1): the observe-only read the Shop now page fallback uses. It reads the
   * exact row and, for the general destination, the legacy general row, so a member
   * whose only default link is legacy still gets it. readCachedTrackingLink, the poll
   * contract, is unchanged.
   */
  async readCachedDestinationLink(req: {
    userId: string;
    offerId: number;
    merchantId: number;
    targetUrl?: string;
  }): Promise<{ deeplink: string; recordTap?: () => void } | null> {
    const cached = await this.involveService.readCachedDestinationForUser(
      {
        offer_id: req.offerId,
        merchant_id: req.merchantId,
        deeplink: req.targetUrl ?? '',
      },
      req.userId,
    );
    return typeof cached?.deeplink === 'string' && cached.deeplink.trim()
      ? { deeplink: cached.deeplink, recordTap: cached.recordTap }
      : null;
  }

  isTrustedTrackingLink(deeplink: string, offerTrackingLink: unknown): boolean {
    return isTrustedInvolveTrackingLink(deeplink, offerTrackingLink);
  }

  /**
   * #1331 — cache-only read backing the non-blocking mint poll. Delegates to the
   * service's observe-only destination read (no provider call, no reservation
   * transition, no click record), and normalizes "not minted yet" to null.
   */
  async readCachedTrackingLink(req: {
    userId: string;
    offerId: number;
    merchantId: number;
    targetUrl?: string;
  }): Promise<{ deeplink: string } | null> {
    const cached = await this.involveService.readCachedAffiliateForUser(
      {
        offer_id: req.offerId,
        merchant_id: req.merchantId,
        deeplink: req.targetUrl ?? '',
      },
      req.userId,
    );
    const deeplink = cached?.deeplink;
    return typeof deeplink === 'string' && deeplink.trim()
      ? { deeplink }
      : null;
  }

  /**
   * Involve-Asia offer refresh. This is the patch-building logic moved verbatim
   * out of commission-management's mergePartnerFeed: live-lookup the offer, then
   * assemble the persistable patch. Returns `null` when the lookup misses or no
   * field is patchable, so the caller leaves the stored offer untouched.
   */
  async refreshOffer(
    offer: Record<string, unknown>,
    options?: RefreshOfferOptions,
  ): Promise<Record<string, unknown> | null> {
    const requestedOfferId = Number(offer.offer_id);
    const refreshed = await this.involveService.findOfferByOfferId(
      requestedOfferId,
      ...offerLookupOptions(options),
    );
    if (!refreshed) {
      return null;
    }
    // Identity re-check at the seam where the write happens: the caller
    // (commission-management mergePartnerFeed) PERSISTS this patch onto the
    // stored offer, so a row for a different merchant would overwrite one
    // brand's commissions AND tracking_link with another's. Involve has no
    // per-offer endpoint — findOfferByOfferId reads a LIST endpoint — so this
    // stays belt-and-braces even though that method now guards identity too.
    // `refreshed.offer_id` is absent on some historical payload shapes; only
    // reject a row that positively identifies as a DIFFERENT offer.
    if (
      refreshed.offer_id !== undefined &&
      Number(refreshed.offer_id) !== requestedOfferId
    ) {
      return null;
    }

    const patch: Record<string, unknown> = {};
    if (Array.isArray(refreshed.commissions)) {
      patch.commissions = refreshed.commissions;
    }
    // #1331 — seed-once: only fill tracking_link when the stored offer has none.
    // An operator's manual affiliate URL must survive a commission "fetch best".
    Object.assign(
      patch,
      seedOnlyPartnerTrackingLink(offer, refreshed.tracking_link),
    );
    // #1516 — preview_url is a routing authority and is seeded on the same
    // terms: it fills a row that has none and never overwrites one.
    Object.assign(
      patch,
      seedOnlyPartnerPreviewUrl(offer, refreshed.preview_url),
    );
    if (typeof refreshed.commission_tracking === 'string') {
      patch.commission_tracking = refreshed.commission_tracking;
    }
    return Object.keys(patch).length === 0 ? null : patch;
  }
}

/**
 * #3130 slice D: the terms text of each Involve feed row, keyed by the
 * partner's offer id. Rows without a usable id are skipped, as the sync
 * itself skips them.
 */
export function involveTermsObservations(
  rows: readonly unknown[],
): PartnerTermsObservation[] {
  const out: PartnerTermsObservation[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const record = row as Record<string, unknown>;
    const offerId = Number(record.offer_id);
    if (!Number.isSafeInteger(offerId) || offerId <= 0) continue;
    out.push({
      programme_id: String(offerId),
      programme_name:
        typeof record.offer_name === 'string' ? record.offer_name : null,
      text: typeof record.description === 'string' ? record.description : '',
    });
  }
  return out;
}

/**
 * #3884 slice 2b: Involve's `/offers/all` list rows omit `application_status`
 * and `offer_status`, but the catalogue sync requests Approved + Active. Stamp
 * those filter values onto a shallow copy when the row left them out, so the
 * auto-live approval check can fire. A status the provider already sent is
 * left alone (and may still fail the check). Never mutates `rows`.
 */
export function stampInvolveSyncApproval(rows: readonly unknown[]): unknown[] {
  return rows.map((row) => {
    if (!row || typeof row !== 'object') return row;
    const record = row as Record<string, unknown>;
    const stamped: Record<string, unknown> = { ...record };
    if (typeof stamped.application_status !== 'string') {
      stamped.application_status = 'Approved';
    }
    if (typeof stamped.offer_status !== 'string') {
      stamped.offer_status = 'Active';
    }
    return stamped;
  });
}
