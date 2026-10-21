import { randomBytes } from 'node:crypto';

import {
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { actorKeyForUserId } from 'src/analytics/actor-key';
import { AffiliateTrackingService } from 'src/affiliate/affiliate-tracking.service';
import {
  TrackingTapContext,
  TrackingTapService,
} from 'src/tracking-tap/tracking-tap.service';
import type { TapClient } from 'src/tracking-tap/tap-client';

import {
  AttributionEvent,
  type AttributionEventDocument,
} from './schemas/attribution-event.schema';
import {
  SponsorCampaign,
  type SponsorCampaignDocument,
} from './schemas/sponsor-campaign.schema';
import {
  SponsorLink,
  type SponsorLinkDocument,
} from './schemas/sponsor-link.schema';
import {
  SponsoredMission,
  type SponsoredMissionDocument,
} from './schemas/sponsored-mission.schema';
import {
  overlayClickId,
  resolveSubidMap,
  SubidOverlayError,
  type SponsorSubidMap,
} from './sponsor-subid-map';
import { isSponsorKillAllEnabled } from './sponsor-flags';

function newClickId(): string {
  return `clk_${randomBytes(12).toString('base64url')}`;
}

export type SponsorGoRedirectResult = {
  location: string;
  click_id: string;
};

/**
 * Session-gated `/go/{code}` redirect (#2464).
 * Callers: sponsor-go.controller.ts. Module: sponsor.module.ts.
 *
 * Money-path: mint + overlay **before** AttributionEvent(click). Failed mint
 * must not leave a joinable click for CPA.
 */
@Injectable()
export class SponsorGoService {
  private readonly logger = new Logger(SponsorGoService.name);

  constructor(
    @InjectModel(SponsorLink.name)
    private readonly linkModel: Model<SponsorLinkDocument>,
    @InjectModel(SponsoredMission.name)
    private readonly missionModel: Model<SponsoredMissionDocument>,
    @InjectModel(SponsorCampaign.name)
    private readonly campaignModel: Model<SponsorCampaignDocument>,
    @InjectModel(AttributionEvent.name)
    private readonly eventModel: Model<AttributionEventDocument>,
    private readonly tracking: AffiliateTrackingService,
    // #2873 — optional: unwired means "not recorded", never a failed redirect.
    @Optional() private readonly trackingTaps?: TrackingTapService,
  ) {}

  /** Best-effort: the recorder can never throw into the redirect. */
  private recordTap(tap: TrackingTapContext, error?: unknown): void {
    try {
      if (error === undefined) this.trackingTaps?.recordSuccess(tap);
      else this.trackingTaps?.recordFailure(tap, error);
    } catch {
      // Telemetry only; the member's redirect is unaffected.
    }
  }

  /** #3109 — the tap ID on the redirect when the slot is on (tap-id.ts). */
  private stampTapId(tap: TrackingTapContext, location: string): string {
    try {
      return this.trackingTaps
        ? this.trackingTaps.stampLink(tap, location)
        : location;
    } catch {
      return location;
    }
  }

  /**
   * Authed path only. Caller must refuse guests before invoking (no event write).
   */
  async redirectAuthenticated(
    code: string,
    userId: string,
    /** #3096 — the app build from `readTapClient(req)`; tap row only. */
    client?: TapClient,
  ): Promise<SponsorGoRedirectResult> {
    if (isSponsorKillAllEnabled()) {
      throw new GoneException({
        code: 'SPONSOR_KILL_ALL',
        message: 'Sponsor inventory is globally paused',
      });
    }
    const link = await this.linkModel.findOne({ code, is_active: true }).exec();
    if (!link) {
      throw new NotFoundException('Sponsor link not found or revoked');
    }

    const mission = await this.missionModel.findById(link.mission_id).exec();
    if (!mission) {
      throw new NotFoundException('Sponsored mission not found');
    }
    if (mission.status !== 'live') {
      throw new GoneException({
        code: 'MISSION_NOT_LIVE',
        message: 'Sponsored mission is not live',
      });
    }

    const campaign = await this.campaignModel
      .findById(mission.campaign_id)
      .exec();
    if (!campaign) {
      throw new NotFoundException('Sponsor campaign not found');
    }

    const clickId = newClickId();
    let location: string;

    if (link.destination_kind === 'saas_redirect') {
      const dest = new URL(mission.destination_url);
      dest.searchParams.set('click_id', clickId);
      dest.searchParams.set('quest_id', campaign.quest_id);
      dest.searchParams.set('mission_id', String(mission._id));
      dest.searchParams.set('sponsor_campaign_id', String(campaign._id));
      location = dest.toString();
    } else {
      // #2873 — one tap row per mint attempt, success or failure.
      const tap: TrackingTapContext = {
        flow: 'sponsor_go',
        partner: String(link.affiliate_network || campaign.source || 'unknown'),
        userId,
        offerId: campaign.offer_id ?? null,
        merchantId: campaign.merchant_id ?? null,
        startedAtMs: Date.now(),
        client,
        // #3109 — the row's id, chosen now so the redirect can carry it.
        tapId: new Types.ObjectId(),
      };
      try {
        location = await this.mintAndOverlay(
          link,
          campaign,
          mission,
          userId,
          clickId,
          code,
        );
      } catch (error) {
        this.recordTap(tap, error);
        throw error;
      }
      this.recordTap(tap);
      // #3109 — after the mint and the click_id overlay, so neither sees it.
      location = this.stampTapId(tap, location);
    }

    // Persist click only after a successful redirect target exists.
    const now = new Date();
    await this.eventModel.create({
      link_id: link._id,
      type: 'click',
      quest_id: campaign.quest_id,
      mission_id: mission._id,
      sponsor_campaign_id: campaign._id,
      click_id: clickId,
      user_id_internal: userId,
      user_ref: actorKeyForUserId(userId),
      billable: false,
      billable_reason: 'click',
      occurred_at: now,
      received_at: now,
      sandbox: false,
    });

    return { location, click_id: clickId };
  }

  private async mintAndOverlay(
    link: SponsorLinkDocument,
    campaign: SponsorCampaignDocument,
    mission: SponsoredMissionDocument,
    userId: string,
    clickId: string,
    code: string,
  ): Promise<string> {
    const source = link.affiliate_network || campaign.source;
    const offerId = campaign.offer_id;
    const merchantId = campaign.merchant_id;
    const deeplink = campaign.deeplink || mission.destination_url;
    if (
      !source ||
      !Number.isSafeInteger(offerId) ||
      !Number.isSafeInteger(merchantId) ||
      !deeplink
    ) {
      throw new ServiceUnavailableException({
        code: 'SPONSOR_MINT_UNAVAILABLE',
        message: 'Affiliate mint configuration incomplete for this campaign',
      });
    }

    let minted: { deeplink: string };
    try {
      minted = await this.tracking.mintForUser(
        {
          source: source as 'involve' | 'optimise' | 'accesstrade' | 'impact',
          offer_id: offerId as number,
          merchant_id: merchantId as number,
          deeplink,
        },
        userId,
      );
    } catch (error) {
      this.logger.warn(
        `Sponsor /go mint failed code=${code}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw new ServiceUnavailableException({
        code: 'SPONSOR_MINT_FAILED',
        message: 'Cashback tracking could not be activated',
      });
    }

    const map = this.resolveMapFromLink(link);
    if (!map) {
      throw new ServiceUnavailableException({
        code: 'SPONSOR_SUBID_MAP_MISSING',
        message: 'No subid map snapshot for this link',
      });
    }

    try {
      return overlayClickId(minted.deeplink, map, clickId);
    } catch (error) {
      if (error instanceof SubidOverlayError) {
        throw new ServiceUnavailableException({
          code: error.code,
          message: error.message,
        });
      }
      throw error;
    }
  }

  private resolveMapFromLink(
    link: SponsorLinkDocument,
  ): SponsorSubidMap | null {
    const snap = link.subid_map_json;
    if (
      snap &&
      typeof snap.click_id_param === 'string' &&
      typeof snap.network === 'string'
    ) {
      return {
        network: snap.network as SponsorSubidMap['network'],
        click_id_param: snap.click_id_param,
        protected_params: Array.isArray(snap.protected_params)
          ? (snap.protected_params as string[])
          : [],
        notes: typeof snap.notes === 'string' ? snap.notes : '',
      };
    }
    return resolveSubidMap(link.affiliate_network);
  }
}
