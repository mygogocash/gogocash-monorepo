import { createHash } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AffiliateNetworkProvider,
  NetworkSource,
} from 'src/affiliate/affiliate-provider.interface';
import { memberTagUnavailable } from 'src/affiliate/member-tag';
import { isTrustedImpactTrackingLink } from 'src/affiliate/tracking-link-authority';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Offer, OfferDocument } from 'src/offer/schemas/offer.schema';
import {
  flagManualMemberRateAfterPartnerSync,
  manualFeeFlagPercent,
  PROGRAM_FEE_FLAG_FIELDS,
} from 'src/offer/program-fee-mode';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { ImpactService } from './impact.service';
import {
  IMPACT_REFRESH_STORED_FILTER,
  impactCatalogueRefreshMode,
  type ImpactRefreshUpdate,
  planImpactCatalogueRefresh,
  type StoredImpactProgramme,
} from './impact-catalogue-refresh';

/** The member tag is the user's ObjectId hex, as the order mapper reads it back. */
const MEMBER_ID = /^[a-f0-9]{24}$/i;
/** Stored Impact programmes one refresh reads at most (160 seeded on 6 Sep). */
const IMPACT_REFRESH_MAX_STORED = 2_000;
/** Log lines naming programmes, per kind, per run. */
const IMPACT_REFRESH_MAX_LOG_IDS = 200;
/** #4969: who the Manual fee flag names when this refresh raises it. */
const IMPACT_REFRESH_ACTOR = {
  type: 'system' as const,
  id: 'catalogue-sync:impact',
  label: 'Impact catalogue sync',
};

/**
 * Impact.com affiliate network adapter.
 *
 * PRODUCTION GATE (founder lock — Impact full-catalog dual-rail):
 * Do NOT enable production mint or postback until ≥1 Impact contract is
 * Active in the Impact portal for GOGO HOLDING. Credentials alone are not
 * enough. Set `IMPACT_ACTIVE_CONTRACT_GATE=1` only after portal proof of an
 * Active contract. The catalogue sync refreshes stored programmes
 * only (#3111 slice 3, IMPACT_CATALOGUE_REFRESH_ENABLED): the partner's terms,
 * never the member rate, never a new row. The Event Notification notice route is `impact.controller.ts` (#3111
 * slice 2). Order reads from the
 * Partner API are the nightly re-read (#3111, through ImpactService), and run
 * only with ENABLE_IMPACT_CONVERSION_INGESTION=true and this gate open. This
 * adapter never invents commission rates and never calls unauthorized Impact
 * APIs.
 *
 * Until that gate opens, `isEnabled()` is false so the shared affiliate sync
 * cron logs `skipped (disabled)` and other networks keep running.
 *
 * Callers: AffiliateModule AFFILIATE_PROVIDERS factory → AffiliateProviderRegistry
 * → syncEnabledAffiliateProviders / AffiliateTrackingService.
 *
 * #3111: order intake is the nightly re-read (ImpactService, read by
 * JobService), and the Event Notification notice route is
 * `impact.controller.ts` (#3111 slice 2).
 *
 * @see knowledge/cashback/impact-source.md
 */

/** Account SID + auth token present (Impact Partner API Basic auth pair). */
export function isImpactCredentialsPresent(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(
    env.IMPACT_ACCOUNT_SID?.trim() && env.IMPACT_AUTH_TOKEN?.trim(),
  );
}

/**
 * Explicit founder/ops gate after ≥1 Active Impact contract exists in portal.
 * Value must be exactly `1` — unset / any other value keeps production paths
 * closed.
 */
export function isImpactActiveContractGateOpen(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.IMPACT_ACTIVE_CONTRACT_GATE?.trim() === '1';
}

/**
 * Sync/mint dispatch gate: credentials AND Active-contract gate.
 * Without both, the registry reports the provider as disabled.
 */
export function isImpactEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isImpactCredentialsPresent(env) && isImpactActiveContractGateOpen(env);
}

function assertImpactProductionReady(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!isImpactCredentialsPresent(env)) {
    throw new ServiceUnavailableException(
      'Impact is not configured (IMPACT_ACCOUNT_SID / IMPACT_AUTH_TOKEN).',
    );
  }
  if (!isImpactActiveContractGateOpen(env)) {
    throw new ServiceUnavailableException(
      'Impact production mint/sync/postback is gated until ≥1 Active Impact contract (set IMPACT_ACTIVE_CONTRACT_GATE=1 after portal proof).',
    );
  }
}

@Injectable()
export class ImpactAffiliateProvider implements AffiliateNetworkProvider {
  readonly source: NetworkSource = 'impact';
  private readonly logger = new Logger(ImpactAffiliateProvider.name);

  constructor(
    @InjectModel(Offer.name)
    private readonly offerModel?: Model<OfferDocument>,
    // #3111: the issued-link receipt the order re-read checks.
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel?: Model<Deeplink>,
    // #3111 slice 3: the Partner API contracts read the catalogue refresh uses.
    private readonly impactService?: ImpactService,
    // #4969: the Manual fee flag's activity log and Fee Structure. Optional
    // only for hand-built specs; affiliate.module.spec asserts both resolve.
    @Optional() private readonly adminActivity?: AdminActivityService,
    @Optional()
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate>,
  ) {}

  isEnabled(): boolean {
    return isImpactEnabled();
  }

  /**
   * #3111 slice 3: the refresh-only catalogue sync (founder decision, 28 Oct
   * 2026). Off unless IMPACT_CATALOGUE_REFRESH_ENABLED is `1` (writes) or
   * `dry-run` (reads, plans and logs, writes nothing). It rewrites only the
   * partner's terms and the sync stamps of Impact programmes already stored,
   * never inserts one and never writes the member rate: see
   * impact-catalogue-refresh.ts for every field it may and may not change.
   * Returns the programmes it wrote (0 when off and in dry-run).
   */
  async syncOffers(): Promise<{ upserted: number }> {
    assertImpactProductionReady();
    const mode = impactCatalogueRefreshMode();
    if (mode === 'off') {
      this.logger.warn(
        'affiliate sync: impact catalogue refresh is off (IMPACT_CATALOGUE_REFRESH_ENABLED is not 1 or dry-run); returning upserted 0',
      );
      return { upserted: 0 };
    }
    if (!this.offerModel || !this.impactService) {
      throw new ServiceUnavailableException(
        'Impact catalogue refresh is not available',
      );
    }
    // #4969: with PROGRAM_MANUAL_FEE_ENABLED=1 (and only then) the read also
    // carries what the Manual fee flag checks: the mode and the typed rates.
    const manualFeePercent =
      mode === 'apply'
        ? await manualFeeFlagPercent(this.feeRateModel)
        : undefined;
    const select =
      manualFeePercent === undefined
        ? 'offer_id commissions'
        : [
            ...new Set([
              '_id',
              'brand_id',
              'source',
              'offer_id',
              'commissions',
              ...PROGRAM_FEE_FLAG_FIELDS,
            ]),
          ].join(' ');
    // An admin-set manual row keeps the terms its admin entered.
    const stored = (await this.offerModel
      .find(IMPACT_REFRESH_STORED_FILTER)
      .select(select)
      .limit(IMPACT_REFRESH_MAX_STORED + 1)
      .lean()
      .exec()) as unknown as StoredImpactProgramme[];
    if (stored.length > IMPACT_REFRESH_MAX_STORED) {
      throw new Error('IMPACT_CATALOGUE_TOO_MANY_PROGRAMMES');
    }
    const contracts = await this.impactService.getActiveContracts();
    const plan = planImpactCatalogueRefresh({
      stored,
      contracts,
      now: new Date(),
    });

    let written = 0;
    let saveFailed = 0;
    let unmatched = 0;
    // #4969: the stored row each write replaces, for the Manual fee flag.
    const storedById = new Map(
      manualFeePercent === undefined
        ? []
        : stored.map(
            (row) =>
              [
                Number(row.offer_id),
                row as unknown as Record<string, unknown>,
              ] as const,
          ),
    );
    if (mode === 'apply') {
      for (const update of plan.updates) {
        try {
          // No upsert: only a row the store already holds is matched. The
          // refresh's own clock is partner_last_synced_at, so updatedAt stays
          // the row's edit clock (the ops daily report and the merchant-domain
          // backfill read it).
          const result = await this.offerModel.updateOne(
            {
              source: 'impact',
              offer_id: update.offer_id,
              sync_mode: { $ne: 'manual' },
            },
            { $set: update.$set },
            { timestamps: false },
          );
          // Counted only when the write modified a row. A row set to manual or
          // removed since the read matches nothing: it is not written, gets no
          // undo line, and is counted as unmatched.
          if (result.modifiedCount === 1) {
            written += 1;
            if (update.changed) this.logTermsChange(mode, update);
            // #4969: new terms above a Manual program's typed rate are
            // flagged for ops. Never throws, so the run goes on.
            await flagManualMemberRateAfterPartnerSync(this.adminActivity, {
              actor: IMPACT_REFRESH_ACTOR,
              before: storedById.get(update.offer_id),
              afterPatch: update.$set as unknown as Record<string, unknown>,
              feePercent: manualFeePercent,
              now: update.$set.partner_last_synced_at,
            });
          } else if (result.matchedCount === 0) {
            unmatched += 1;
          }
        } catch (error) {
          saveFailed += 1;
          this.logger.warn(
            `impact_catalogue_refresh_save_failed offer_id=${update.offer_id} (${
              error instanceof Error ? error.name : 'unknown'
            })`,
          );
        }
      }
    } else {
      // A dry run writes nothing: the same lines show what a write would change.
      for (const update of plan.updates) {
        if (update.changed) this.logTermsChange(mode, update);
      }
    }

    if (plan.noActiveContract.length > 0) {
      this.logger.log(
        `impact_catalogue_refresh_no_active_contract offer_ids=${plan.noActiveContract
          .slice(0, IMPACT_REFRESH_MAX_LOG_IDS)
          .join(',')}`,
      );
    }
    const counts = plan.counts;
    this.logger.log(
      `impact_catalogue_refresh mode=${mode} stored=${counts.stored} contracts=${counts.contracts} refreshable=${counts.refreshed} changed=${counts.changed} unchanged=${counts.unchanged} written=${written} save_failed=${saveFailed} unmatched=${unmatched} no_active_contract=${counts.no_active_contract} ambiguous_contracts=${counts.ambiguous_contracts} campaign_terms=${counts.campaign_terms} terms_conditional=${counts.terms_conditional} terms_unreadable=${counts.terms_unreadable} rate_under_one=${counts.rate_under_one} payout_groups_field_seen=${counts.payout_groups_field_seen} not_stored=${counts.not_stored} contract_unreadable=${counts.contract_unreadable}`,
    );
    return { upserted: written };
  }

  /** The old and new labels of one changed programme: the undo reference for a run. */
  private logTermsChange(mode: string, update: ImpactRefreshUpdate): void {
    this.logger.log(
      `impact_catalogue_refresh_terms mode=${mode} offer_id=${update.offer_id} from=${JSON.stringify(update.from)} to=${JSON.stringify(update.to)}`,
    );
  }

  /**
   * Mint a user-scoped tracking link for an Impact offer.
   * Impact campaign links support appending subId1={userId} for affiliate tracking,
   * and u={targetUrl} for deep linking.
   */
  async mintTrackingLink(req: {
    userId: string;
    offerId: number;
    merchantId: number;
    targetUrl?: string;
  }): Promise<{ deeplink: string }> {
    assertImpactProductionReady();

    // #3111: the member tag (subId1) must be the member's user id, the only
    // value the order re-read can credit. Anything else gets no link.
    if (!MEMBER_ID.test(String(req.userId ?? ''))) {
      throw memberTagUnavailable();
    }

    if (!this.offerModel) {
      throw new ServiceUnavailableException(
        'Impact offerModel is not available for minting',
      );
    }
    if (!this.deeplinkModel) {
      throw new ServiceUnavailableException(
        'Impact deeplinkModel is not available for minting',
      );
    }

    const offer = await this.offerModel
      .findOne({
        source: 'impact',
        offer_id: req.offerId,
      })
      .lean()
      .exec();

    const baseLink = offer?.tracking_link;
    if (!baseLink || typeof baseLink !== 'string') {
      throw new BadRequestException(
        `Impact offer ${req.offerId} does not have a valid tracking link`,
      );
    }

    const url = new URL(baseLink);
    url.searchParams.set('subId1', req.userId);
    const deepLinked =
      Boolean(req.targetUrl) && offer.allows_deep_linking !== false;
    if (deepLinked) {
      url.searchParams.set('u', req.targetUrl as string);
    }
    const deeplink = url.toString();
    await this.recordMintReceipt(
      req,
      deeplink,
      deepLinked ? (req.targetUrl as string) : baseLink,
    );
    return { deeplink };
  }

  /**
   * #3111: the issued-link receipt the order re-read checks
   * (`ConversionIngestService.hasIssuedMint`: source, member, offer and
   * merchant). Without it every Impact order is held as unattributed. One row
   * per member, programme and destination; each tap adds its time, as the
   * other networks do. A failed write fails the mint: a link we cannot prove
   * we issued is not handed out.
   */
  private async recordMintReceipt(
    req: { userId: string; offerId: number; merchantId: number },
    deeplink: string,
    destination: string,
  ): Promise<void> {
    const destinationHash = createHash('sha256')
      .update(destination, 'utf8')
      .digest('hex');
    await this.deeplinkModel!.updateOne(
      {
        source: 'impact',
        user_id: new Types.ObjectId(req.userId),
        offer_id: req.offerId,
        merchant_id: req.merchantId,
        destination_hash: destinationHash,
      },
      {
        $set: { deeplink, destination_url: destination },
        $push: { click_date: new Date() },
      },
      { upsert: true },
    );
  }

  isTrustedTrackingLink(deeplink: string, offerTrackingLink: unknown): boolean {
    return isTrustedImpactTrackingLink(deeplink, offerTrackingLink);
  }

  async refreshOffer(
    offer: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    assertImpactProductionReady();

    const offerId = Number(offer.offer_id);
    if (!offerId || !this.offerModel) return null;

    const refreshed = await this.offerModel
      .findOne({ source: 'impact', offer_id: offerId })
      .lean()
      .exec();

    if (!refreshed) return null;

    const patch: Record<string, unknown> = {};
    if (refreshed.tracking_link && !offer.tracking_link) {
      patch.tracking_link = refreshed.tracking_link;
    }
    if (Array.isArray(refreshed.commissions)) {
      patch.commissions = refreshed.commissions;
    }
    return Object.keys(patch).length > 0 ? patch : null;
  }
}
