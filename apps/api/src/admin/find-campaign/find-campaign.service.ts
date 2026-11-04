import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
  ADMIN_V2_FIND_CAMPAIGN_NOT_SUPPORTED_MESSAGE,
  type AdminV2FindCampaignOwner,
  type AdminV2FindCampaignPartner,
  type AdminV2FindCampaignResponse,
} from '@gogocash/contracts';
import { Brand } from 'src/brand/schemas/brand.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { OptimiseService } from 'src/optimise/optimise.service';
import {
  offerIsReadable,
  tokensFromOffer,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  optimiseCashbackFromLive,
  presentFoundCampaign,
  presentOwner,
  type OwnerRow,
} from './find-campaign.present';
import { trackingLinkMatches } from './tracking-link-match';

/** What a holder needs: its brand, name and countries (#5486). */
const OWNER_FIELDS =
  'brand_id offer_name offer_name_display countries countries_iso is_global';

const FIND_PROJECTION = [
  'offer_id offer_name partner_display_name commissions countries tracking_days confirm_days validation_terms payment_terms partner_description description source tracking_link',
  // #5486: the partner's tracking model, max cap, currency and category.
  'commission_tracking max_cap currency categories',
  OWNER_FIELDS,
].join(' ');

const MANUAL_OWNER_PROJECTION = `${OWNER_FIELDS} tracking_link`;

type StoredRow = Record<string, unknown>;

function inABrand(row: StoredRow): boolean {
  return row.brand_id !== undefined && row.brand_id !== null;
}

@Injectable()
export class FindCampaignService {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
    private readonly optimiseService: OptimiseService,
  ) {}

  /**
   * #5486: a link is already held when a program that belongs to a brand
   * (`brand_id` set: the rule Attach refuses on and brand grouping moves by)
   * stores a tracking link the paste matches by Find's own rule. That is the
   * partner's synced row Find matched, or a manual program made from the
   * pasted link (paste-attach and Link a program store it as `source:
   * 'manual'`). When several stored rows match, the one in a brand wins, so a
   * held link is never offered as free.
   */
  async find(
    partner: AdminV2FindCampaignPartner,
    link: string,
    access: AdminGeoAccess,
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
      .exec()) as unknown as StoredRow[];

    const matches = rows.filter((row) =>
      trackingLinkMatches(row.tracking_link, pasted),
    );
    const match = matches.find(inABrand) ?? matches[0];
    if (!match) {
      return {
        status: 'not_found',
        message: ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
      };
    }

    const holder = inABrand(match) ? match : await this.manualHolder(pasted);
    const owner = holder ? await this.ownerOf(holder, access) : undefined;

    if (partner !== 'optimise') {
      return presentFoundCampaign(match, { owner });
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
      owner,
    });
  }

  /** A manual program in a brand whose stored link the paste matches. */
  private async manualHolder(pasted: string): Promise<StoredRow | undefined> {
    const manual = (await this.offerModel
      .find({
        source: 'manual',
        brand_id: { $ne: null },
        tracking_link: { $type: 'string', $ne: '' },
      } as Record<string, unknown>)
      .select(MANUAL_OWNER_PROJECTION)
      .lean()
      .exec()) as unknown as StoredRow[];
    return manual.find((row) => trackingLinkMatches(row.tracking_link, pasted));
  }

  /**
   * The admin's markets decide what is said, by the rule every admin program
   * read uses (`offerIsReadable`: one of the program's countries, or a
   * worldwide marker, is in the admin's markets; a program with no country
   * stored is HQ only). Outside them the link is still taken, but neither the
   * program nor its brand is named, and the brand is not read.
   */
  private async ownerOf(
    holder: StoredRow,
    access: AdminGeoAccess,
  ): Promise<AdminV2FindCampaignOwner> {
    const row = holder as OwnerRow;
    if (!offerIsReadable(tokensFromOffer(row), access.countrySet)) {
      return presentOwner(row, { inYourMarkets: false });
    }
    const brand = (await this.brandModel
      .findOne({ _id: holder.brand_id })
      .select('brand_name')
      .lean()
      .exec()) as { _id: unknown; brand_name?: unknown } | null;
    return presentOwner(row, { inYourMarkets: true, brand });
  }
}
