import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  SponsorGoPort,
  type SponsorGoClick,
  type SponsorGoCampaign,
  type SponsorGoLink,
  type SponsorGoMission,
} from './sponsor-go.port';
import { AttributionEvent } from './schemas/attribution-event.schema';
import { SponsorCampaign } from './schemas/sponsor-campaign.schema';
import { SponsorLink } from './schemas/sponsor-link.schema';
import { SponsoredMission } from './schemas/sponsored-mission.schema';

/**
 * `SponsorGoPort` on MongoDB (#6397 Part 4). Each call is the one
 * SponsorGoService sent before the move: the active link, the mission, the
 * campaign, and the click insert. A store error is rethrown.
 */
@Injectable()
export class MongoSponsorGoAdapter extends SponsorGoPort {
  constructor(
    @InjectModel(SponsorLink.name)
    private readonly linkModel: Model<SponsorLink>,
    @InjectModel(SponsoredMission.name)
    private readonly missionModel: Model<SponsoredMission>,
    @InjectModel(SponsorCampaign.name)
    private readonly campaignModel: Model<SponsorCampaign>,
    @InjectModel(AttributionEvent.name)
    private readonly eventModel: Model<AttributionEvent>,
  ) {
    super();
  }

  async findActiveLink(code: string): Promise<SponsorGoLink | null> {
    const link = await this.linkModel.findOne({ code, is_active: true }).exec();
    if (!link) return null;
    return {
      id: String(link._id),
      missionId: String(link.mission_id),
      destinationKind: link.destination_kind,
      affiliateNetwork:
        typeof link.affiliate_network === 'string'
          ? link.affiliate_network
          : null,
      subidMap: plainRecord(link.subid_map_json),
    };
  }

  async findMission(id: string): Promise<SponsorGoMission | null> {
    const mission = await this.missionModel.findById(id).exec();
    if (!mission) return null;
    return {
      id: String(mission._id),
      campaignId: String(mission.campaign_id),
      status: mission.status,
      destinationUrl: mission.destination_url,
    };
  }

  async findCampaign(id: string): Promise<SponsorGoCampaign | null> {
    const campaign = await this.campaignModel.findById(id).exec();
    if (!campaign) return null;
    return {
      id: String(campaign._id),
      questId: campaign.quest_id,
      source: typeof campaign.source === 'string' ? campaign.source : null,
      offerId: typeof campaign.offer_id === 'number' ? campaign.offer_id : null,
      merchantId:
        typeof campaign.merchant_id === 'number' ? campaign.merchant_id : null,
      deeplink:
        typeof campaign.deeplink === 'string' ? campaign.deeplink : null,
    };
  }

  async insertClick(click: SponsorGoClick): Promise<void> {
    await this.eventModel.create({
      link_id: new Types.ObjectId(click.linkId),
      type: 'click',
      quest_id: click.questId,
      mission_id: new Types.ObjectId(click.missionId),
      sponsor_campaign_id: new Types.ObjectId(click.sponsorCampaignId),
      click_id: click.clickId,
      user_id_internal: click.userId,
      user_ref: click.userRef,
      billable: false,
      billable_reason: 'click',
      occurred_at: click.occurredAt,
      received_at: click.receivedAt,
      sandbox: false,
    });
  }
}

function plainRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || value === undefined || typeof value !== 'object') {
    return null;
  }
  if (Array.isArray(value)) return null;
  return plainCopy(value) as Record<string, unknown>;
}

function plainCopy(value: unknown): unknown {
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map((item) => plainCopy(item));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] = plainCopy(inner);
    }
    return out;
  }
  return value;
}

/** The go port, on MongoDB, for the sponsor module's providers. */
export const SPONSOR_GO_PORT_PROVIDER: Provider = {
  provide: SponsorGoPort,
  useClass: MongoSponsorGoAdapter,
};
