import { createHash } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  AffiliateNetworkProvider,
  NetworkSource,
} from 'src/affiliate/affiliate-provider.interface';
import { memberTagUnavailable } from 'src/affiliate/member-tag';
import { isTrustedImpactTrackingLink } from 'src/affiliate/tracking-link-authority';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Offer, OfferDocument } from 'src/offer/schemas/offer.schema';

/** The member tag is the user's ObjectId hex, as the order mapper reads it back. */
const MEMBER_ID = /^[a-f0-9]{24}$/i;

/**
 * Impact.com affiliate network adapter.
 *
 * PRODUCTION GATE (founder lock — Impact full-catalog dual-rail):
 * Do NOT enable production mint or postback until ≥1 Impact contract is
 * Active in the Impact portal for GOGO HOLDING. Credentials alone are not
 * enough. Set `IMPACT_ACTIVE_CONTRACT_GATE=1` only after portal proof of an
 * Active contract. Catalogue sync that writes real rates ships in a later
 * phase. The Event Notification notice route is `impact.controller.ts` (#3111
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
  ) {}

  isEnabled(): boolean {
    return isImpactEnabled();
  }

  /**
   * Never invents rates and never calls the Impact Partner API.
   * When somehow invoked while gated closed, throws a clear skip reason.
   * When the Active-contract gate is open, still no-ops with upserted 0 until
   * Phase 2 catalogue sync is implemented.
   */
  async syncOffers(): Promise<{ upserted: number }> {
    assertImpactProductionReady();
    this.logger.warn(
      'affiliate sync: impact skeleton — catalogue sync not implemented; returning upserted 0 (no live API, no invented rates)',
    );
    return { upserted: 0 };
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
