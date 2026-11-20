import { Injectable } from '@nestjs/common';
import {
  ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
  ADMIN_V2_FIND_CAMPAIGN_NOT_SUPPORTED_MESSAGE,
  type AdminV2FindCampaignOwner,
  type AdminV2FindCampaignPartner,
  type AdminV2FindCampaignResponse,
} from '@gogocash/contracts';
import { OptimiseService } from 'src/optimise/optimise.service';
import {
  offerIsReadable,
  tokensFromOffer,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  FindCampaignPort,
  type FindCampaignBrandRow,
} from './find-campaign.port';
import {
  optimiseCashbackFromLive,
  presentFoundCampaign,
  presentOwnerInYourMarkets,
  type OwnerRow,
} from './find-campaign.present';
import { trackingLinkMatches } from './tracking-link-match';

type StoredRow = Record<string, unknown>;

type BrandRead = FindCampaignBrandRow;

function inABrand(row: StoredRow): boolean {
  return row.brand_id !== undefined && row.brand_id !== null;
}

/** Oldest first by `_id`, so the same rows always give the same answer. */
function byId(a: StoredRow, b: StoredRow): number {
  const left = String(a._id ?? '');
  const right = String(b._id ?? '');
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * #3981: DELETE /brand/:id switches the brand off and keeps no switch-off
 * record; a brand that is only switched off keeps one and can be switched on
 * again, so it is still named.
 */
function isDeletedBrand(brand: BrandRead): boolean {
  return brand.disabled === true && !brand.switched_off;
}

/** #6402 Part 41: every store read goes through `FindCampaignPort`. */
@Injectable()
export class FindCampaignService {
  constructor(
    private readonly port: FindCampaignPort,
    private readonly optimiseService: OptimiseService,
  ) {}

  /**
   * #5486: a link is already held when a program that belongs to a brand
   * (`brand_id` set) stores a tracking link the paste matches by Find's own
   * rule, an exact-link match: the partner's synced row Find matched, or a
   * manual program made from the pasted link (paste-attach and Link a program
   * store it as `source: 'manual'`). Brand membership is the rule brand
   * grouping moves by, and managed Attach refuses a synced row already in
   * another brand; manual paste-attach never refuses a duplicate, so for a
   * manual holder "held" is information for the admin only.
   *
   * Holders are tried oldest first, synced rows before manual ones, and the
   * first the admin's markets include is named. When none is, the link is
   * still taken and nothing is named (#5486 review): the campaign comes from
   * a matching row no brand holds if there is one, else only the partner's
   * own fields of the held row are presented (`partnerOnly`).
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

    const rows = await this.port.findPartnerRows(partner);

    const matches = rows
      .filter((row) => trackingLinkMatches(row.tracking_link, pasted))
      .sort(byId);
    if (matches.length === 0) {
      return {
        status: 'not_found',
        message: ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
      };
    }

    const readable = (row: StoredRow) =>
      offerIsReadable(tokensFromOffer(row as OwnerRow), access.countrySet);
    const syncedHolders = matches.filter(inABrand);
    let holder = syncedHolders.find(readable);
    let taken = syncedHolders.length > 0;
    if (!holder) {
      const manualHolders = await this.manualHolders(pasted);
      holder = manualHolders.find(readable);
      taken = taken || manualHolders.length > 0;
    }

    let owner: AdminV2FindCampaignOwner | undefined;
    if (holder) owner = await this.ownerInYourMarkets(holder);
    else if (taken) owner = { in_your_markets: false };

    // The campaign row: a synced holder the admin may see, else a row no
    // brand holds, else (every match held outside the admin's markets) the
    // first held row with only the partner's own fields.
    const free = matches.find((row) => !inABrand(row));
    const campaign =
      holder && syncedHolders.includes(holder) ? holder : (free ?? matches[0]);
    const partnerOnly = inABrand(campaign) && !readable(campaign);

    if (partner !== 'optimise') {
      return presentFoundCampaign(campaign, { owner, partnerOnly });
    }

    const offerId = Number(campaign.offer_id);
    let live: Record<string, unknown> | null = null;
    try {
      live = await this.optimiseService.findOfferByOfferId(offerId);
    } catch {
      live = null;
    }
    const { cashbackRule, cashbackRuleNote } = optimiseCashbackFromLive(live);
    return presentFoundCampaign(campaign, {
      cashbackFromOptimiseLive: true,
      cashbackRule,
      cashbackRuleNote,
      owner,
      partnerOnly,
    });
  }

  /**
   * Manual programs in a brand whose stored link the paste matches, oldest
   * first. The read keeps only links on the pasted host
   * (`trackingLinkHostPattern`, anchored, in the port), so it does not grow
   * with every manual program; the full rule then decides as before.
   */
  private async manualHolders(pasted: string): Promise<StoredRow[]> {
    const manual = await this.port.findManualHolders(pasted);
    return manual
      .filter((row) => trackingLinkMatches(row.tracking_link, pasted))
      .sort(byId);
  }

  /**
   * A holder the admin's markets include, by the rule every admin program
   * read uses (`offerIsReadable`: one of the program's countries, or a
   * worldwide marker, is in the admin's markets; a program with no country
   * stored is HQ only), named with its brand. A deleted brand is not named;
   * the link still counts as taken.
   */
  private async ownerInYourMarkets(
    holder: StoredRow,
  ): Promise<AdminV2FindCampaignOwner> {
    const brand = await this.port.findBrand(holder.brand_id);
    return presentOwnerInYourMarkets(
      holder as OwnerRow,
      brand && !isDeletedBrand(brand) ? brand : null,
    );
  }
}
