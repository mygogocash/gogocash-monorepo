import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { isValidObjectId, Model, Types } from 'mongoose';
import { Offer } from 'src/offer/schemas/offer.schema';
import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
import { fenceAffiliateSyncPatch } from 'src/affiliate/affiliate-commercial-sync';
import {
  flagManualMemberRateAfterPartnerSync,
  manualFeeFlagBefore,
  manualFeeFlagPercent,
} from 'src/offer/program-fee-mode';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  affiliateNetworkIdForSource,
  affiliateNetworkName,
  listAffiliateNetworks,
  sourceForAffiliateNetwork,
} from './affiliate-networks';
import {
  bestRatePercentFromPartnerRates,
  buildSuggestedAppDeeplink,
  formatPartnerRateLabels,
} from './commission-partner.util';
import { FetchBestCommissionDto } from './dto/fetch-best.dto';
import { UpdateCommissionDeeplinkDto } from './dto/update-deeplink.dto';
import {
  HQ_ACCESS,
  assertOfferWritable,
  countrySetInClause,
  isEmptyCountryAssignment,
  tokensFromOffer,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';

export type CommissionBrandRowDto = {
  id: string;
  name: string;
  merchantId: number;
  currency: string;
  partnerRates: string[];
  adminCommission: number | null;
  maxCap: number | null;
  partnerMaxCap: number | null;
  trackingLink: string;
  appDeeplink: string;
  affiliateNetworkId: string;
  affiliateNetworkName: string;
};

/** #4969: who the Manual fee flag names when no admin identity came with Fetch best. */
const FETCH_BEST_ACTOR = {
  type: 'system' as const,
  id: 'commission-management:fetch-best',
  label: 'Fetch best',
};

@Injectable()
export class CommissionManagementService {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    private readonly registry: AffiliateProviderRegistry,
    // #4969: the Manual fee flag's activity log and Fee Structure, both in
    // AdminModule. Optional only for hand-built specs.
    @Optional() private readonly adminActivity?: AdminActivityService,
    @Optional()
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate>,
  ) {}

  getNetworks() {
    return { data: listAffiliateNetworks() };
  }

  async listBrands(
    networkId?: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<{ data: CommissionBrandRowDto[] }> {
    if (isEmptyCountryAssignment(access.countrySet)) {
      return { data: [] };
    }
    const filterNetwork = networkId?.trim() || null;
    const source = filterNetwork
      ? sourceForAffiliateNetwork(filterNetwork)
      : null;
    if (filterNetwork && !source) {
      return { data: [] };
    }

    const query: Record<string, unknown> = {
      disabled: mongoose.trusted({ $ne: true }),
      status: mongoose.trusted({ $ne: 'rejected' }),
    };
    if (source) {
      query.source = source;
    } else {
      query.source = mongoose.trusted({ $in: ['involve', 'optimise'] });
    }
    const countryClause = countrySetInClause(access.countrySet);
    if (countryClause) {
      Object.assign(query, countryClause);
    }

    const offers = await this.offerModel
      .find(query)
      .sort({ offer_name_display: 1, offer_name: 1 })
      .limit(200)
      .lean();

    const seen = new Set<number>();
    const data: CommissionBrandRowDto[] = [];
    for (const offer of offers) {
      if (seen.has(offer.merchant_id)) continue;
      seen.add(offer.merchant_id);
      data.push(this.toBrandRow(offer));
      if (data.length >= 80) break;
    }

    return { data };
  }

  /**
   * Get best rate. It writes as well as reads: the partner's refresh is saved
   * on the program (`mergePartnerFeed`).
   *
   * #5465: limited to the admin's own markets, by the rule every program
   * write takes (`assertOfferWritable` on `tokensFromOffer`). A country team
   * or a region lead may use it only on a program whose countries all sit in
   * its markets; a worldwide program is head office's or a region lead's, and
   * a program with no country is head office's. The 403 "This record is
   * outside your assigned markets." comes before the network check, the
   * partner and any write.
   */
  async fetchBest(
    dto: FetchBestCommissionDto,
    access: AdminGeoAccess,
    /** #4969: the admin who fetched, named by the Manual fee flag. */
    actor?: { id: string; label: string },
  ) {
    const offer = await this.loadOffer(dto.offerId);
    assertOfferWritable(tokensFromOffer(offer), access);
    const expectedNw = affiliateNetworkIdForSource(offer.source ?? 'involve');
    const requestedNw = dto.affiliateNetworkId.trim();
    if (requestedNw && requestedNw !== expectedNw) {
      throw new BadRequestException(
        `This merchant is on ${affiliateNetworkName(expectedNw)}. Select that network above, then fetch again.`,
      );
    }
    const affiliateNetworkId = requestedNw || expectedNw;

    const merged = await this.mergePartnerFeed(
      offer,
      affiliateNetworkId,
      actor,
    );
    const commissions = (merged.commissions ?? []) as Record<string, string>[];
    const partnerRates = formatPartnerRateLabels(commissions);
    const adminCommission =
      merged.commission_store != null ? Number(merged.commission_store) : null;
    // #5125: the partner rate only, 0 when none is on file. Never
    // `commission_store`: that is the member rate, and the admin's Auto mode
    // takes the fee off this number and saves it as the member rate, so a
    // fallback to it cut the member rate again on every Auto + Save.
    // #5491: read as the member-rate limit reads it, with the program's
    // network (an AccessTrade or Impact value without % is no percent), and
    // sent exactly as read, so Auto's one cut lands on the limit.
    const bestRatePercent = bestRatePercentFromPartnerRates(
      commissions,
      merged.source,
    );

    const suggestedDeeplink =
      merged.app_deeplink?.trim() ||
      buildSuggestedAppDeeplink({
        offerId: String(merged._id),
        lookupValue: merged.lookup_value ?? String(merged._id),
        currency: merged.currency ?? 'THB',
        commissions,
        commissionStore: adminCommission,
        affiliateNetworkId,
        deeplinkStoreId: merged.deeplink_store_id,
      });

    return {
      bestRatePercent,
      currency: merged.currency ?? 'THB',
      suggestedDeeplink,
      trackingModel: merged.commission_tracking ?? 'CPS',
      partnerRates,
      offerName: merged.offer_name_display || merged.offer_name,
      affiliateNetworkId,
      affiliateNetworkName: affiliateNetworkName(affiliateNetworkId),
      partnerMaxCap: null,
      adminMaxCap: merged.max_cap ?? null,
    };
  }

  /**
   * Save link: replaces the program's app link. #5465: limited to the admin's
   * own markets by the same rule as Get best rate, before anything is written.
   */
  async updateDeeplink(
    dto: UpdateCommissionDeeplinkDto,
    access: AdminGeoAccess,
  ) {
    const offer = await this.loadOffer(dto.offerId);
    assertOfferWritable(tokensFromOffer(offer), access);
    await this.offerModel.updateOne(
      { _id: offer._id },
      { $set: { app_deeplink: dto.deeplink.trim() } },
    );
    return {
      success: true,
      data: { offerId: dto.offerId, deeplink: dto.deeplink.trim() },
    };
  }

  private async loadOffer(offerId: string) {
    const id = offerId.trim();
    if (!isValidObjectId(id)) {
      throw new NotFoundException('Offer not found');
    }
    const offer = await this.offerModel.findById(new Types.ObjectId(id)).lean();
    if (!offer) {
      throw new NotFoundException('Offer not found');
    }
    return offer;
  }

  private toBrandRow(offer: Record<string, any>): CommissionBrandRowDto {
    const affiliateNetworkId = affiliateNetworkIdForSource(
      offer.source ?? 'involve',
    );
    const commissions = (offer.commissions ?? []) as Record<string, string>[];
    const adminCommission =
      offer.commission_store != null ? Number(offer.commission_store) : null;

    return {
      id: String(offer._id),
      name: offer.offer_name_display || offer.offer_name,
      merchantId: offer.merchant_id,
      currency: offer.currency ?? 'THB',
      partnerRates: formatPartnerRateLabels(commissions),
      adminCommission,
      maxCap: offer.max_cap ?? null,
      partnerMaxCap: null,
      trackingLink: offer.tracking_link ?? '',
      appDeeplink:
        offer.app_deeplink?.trim() ||
        buildSuggestedAppDeeplink({
          offerId: String(offer._id),
          lookupValue: offer.lookup_value ?? String(offer._id),
          currency: offer.currency ?? 'THB',
          commissions,
          commissionStore: adminCommission,
          affiliateNetworkId,
          deeplinkStoreId: offer.deeplink_store_id,
        }),
      affiliateNetworkId,
      affiliateNetworkName: affiliateNetworkName(affiliateNetworkId),
    };
  }

  private async mergePartnerFeed(
    offer: Record<string, any>,
    affiliateNetworkId: string,
    actor?: { id: string; label: string },
  ) {
    // Dispatch through the affiliate seam. The involve patch-building logic now
    // lives in InvolveAffiliateProvider.refreshOffer; behavior for involve is
    // unchanged (enabled + live offer -> same {commissions, tracking_link,
    // commission_tracking} patch persisted). Networks without a registered/
    // enabled provider (optimise today, disabled involve) fall through and
    // return the stored offer untouched — the existing "not connected /
    // unsupported" path.
    const source = sourceForAffiliateNetwork(affiliateNetworkId);
    // providerFor is called defensively (?.) so unit tests that construct this
    // service with a partial registry stub still exercise the fallthrough.
    const provider = source ? this.registry?.providerFor?.(source) : null;
    if (!provider || !provider.isEnabled()) {
      return offer;
    }

    const refreshed = await provider.refreshOffer(offer);
    const patch = refreshed ? fenceAffiliateSyncPatch(refreshed) : refreshed;
    if (!patch || Object.keys(patch).length === 0) {
      return offer;
    }

    // #4969: the Manual fee flag compares with the program as this write
    // finds it, read just before the write, not the copy loaded before the
    // partner call: a scheduled sync or another Fetch best may have saved
    // the same partner rate meanwhile, or an admin set it to Manual. Both
    // reads happen only while the switch is on, and neither throws.
    const manualFeePercent = await manualFeeFlagPercent(this.feeRateModel);
    const manualBefore = await manualFeeFlagBefore(
      this.offerModel,
      { _id: offer._id },
      manualFeePercent,
    );
    await this.offerModel.updateOne({ _id: offer._id }, { $set: patch });
    // #4969: a new partner rate above a Manual program's typed rate is
    // flagged for ops, as a scheduled resync flags it. It never throws.
    await flagManualMemberRateAfterPartnerSync(this.adminActivity, {
      actor: actor
        ? { type: 'admin', id: actor.id, label: actor.label }
        : FETCH_BEST_ACTOR,
      before: manualBefore,
      afterPatch: patch,
      feePercent: manualFeePercent,
      now: new Date(),
    });
    return { ...offer, ...patch };
  }
}
