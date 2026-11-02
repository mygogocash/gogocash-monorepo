import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
  ADMIN_V2_FIND_CAMPAIGN_NOT_SUPPORTED_MESSAGE,
  type AdminV2FindCampaignPartner,
  type AdminV2FindCampaignResponse,
} from '@gogocash/contracts';
import { Offer } from 'src/offer/schemas/offer.schema';
import { OptimiseService } from 'src/optimise/optimise.service';
import {
  optimiseCashbackFromLive,
  presentFoundCampaign,
} from './find-campaign.present';
import { trackingLinkMatches } from './tracking-link-match';

const FIND_PROJECTION =
  'offer_id offer_name partner_display_name commissions countries tracking_days confirm_days validation_terms payment_terms partner_description description source tracking_link';

@Injectable()
export class FindCampaignService {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    private readonly optimiseService: OptimiseService,
  ) {}

  async find(
    partner: AdminV2FindCampaignPartner,
    link: string,
  ): Promise<AdminV2FindCampaignResponse> {
    const pasted = link.trim();
    if (partner === 'impact') {
      return {
        status: 'not_supported',
        message: ADMIN_V2_FIND_CAMPAIGN_NOT_SUPPORTED_MESSAGE,
      };
    }

    const sourceFilter =
      partner === 'involve'
        ? { source: { $in: ['involve', null] } }
        : { source: partner };

    const rows = (await this.offerModel
      .find({
        ...sourceFilter,
        tracking_link: { $type: 'string', $ne: '' },
      } as Record<string, unknown>)
      .select(FIND_PROJECTION)
      .lean()
      .exec()) as unknown as Array<Record<string, unknown>>;

    const match = rows.find((row) =>
      trackingLinkMatches(row.tracking_link, pasted),
    );
    if (!match) {
      return {
        status: 'not_found',
        message: ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
      };
    }

    if (partner !== 'optimise') {
      return presentFoundCampaign(match);
    }

    const offerId = Number(match.offer_id);
    let live: Record<string, unknown> | null = null;
    try {
      live = await this.optimiseService.findOfferByOfferId(offerId);
    } catch {
      live = null;
    }
    const { cashbackRule, cashbackRuleNote } = optimiseCashbackFromLive(live);
    return presentFoundCampaign(match, {
      cashbackFromOptimiseLive: true,
      cashbackRule,
      cashbackRuleNote,
    });
  }
}
