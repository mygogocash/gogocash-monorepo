import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  goLinkBrandTokenFromHost,
  parseGoLinkPreviewUrl,
} from 'src/golink/golink-preview.util';
import { findBrandTokenOffer } from 'src/golink/golink-offer-match';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import type { CompetitorRate } from 'src/offer/competitor-rates';
import { Offer } from 'src/offer/schemas/offer.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { cutMoneyToMinor } from 'src/withdraw/cut-money';

import {
  compareBrandTokenFromCatalog,
  compareCanonicalMerchantOrigin,
  parseCompareCompetitorHost,
  type CompareCompetitorHost,
} from './compare-competitor-host';
import {
  applyWinner,
  buildCompetitorEstimates,
  COMPARE_KIT_PASTE,
  estimateCashbackMinor,
  parseCustomerNetRatePercent,
  resolveOfferMaxCapMajor,
  type CompareItemStatus,
  type CompareRankedItem,
  type CompareRateSource,
} from './compare-rank';
import type { CompareRankItemDto } from './dto/compare-rank.dto';

const COMPARE_OFFER_SOURCES = new Set([
  'involve',
  'optimise',
  'manual',
  'accesstrade',
  'impact',
]);

// #3129: the rate is the member rate (`commission_store`, `product_type`);
// the partner's `commissions` are never read, so they are not selected.
const COMPARE_OFFER_SELECT =
  '_id offer_id merchant_id source offer_name offer_name_display lookup_value commission_store product_type max_cap upsize_max_cap upsize_start_date upsize_end_date upsize_start_time upsize_end_time competitor_rates';

const CATALOG_OFFER_ID = /^[a-fA-F0-9]{24}$/;

function catalogOfferObjectId(value: unknown): string | null {
  return typeof value === 'string' && CATALOG_OFFER_ID.test(value)
    ? value
    : null;
}

function compareOfferSource(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return COMPARE_OFFER_SOURCES.has(normalized) ? normalized : null;
}

type OfferMatch = {
  _id: { toString(): string };
  offer_id?: number;
  merchant_id?: number;
  source?: string;
  offer_name?: string;
  offer_name_display?: string;
  lookup_value?: string;
  commission_store?: unknown;
  product_type?: unknown;
  max_cap?: unknown;
  upsize_max_cap?: unknown;
  upsize_start_date?: unknown;
  upsize_end_date?: unknown;
  upsize_start_time?: unknown;
  upsize_end_time?: unknown;
  disabled?: boolean;
  status?: string;
  competitor_rates?: CompetitorRate[];
};

@Injectable()
export class CompareService {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(FeeRate.name) private readonly feeRateModel: Model<FeeRate>,
  ) {}

  async rank(args: {
    items: CompareRankItemDto[];
    authenticated: boolean;
    country?: string;
  }): Promise<{
    kit_id: string;
    estimates_visible: boolean;
    items: CompareRankedItem[];
  }> {
    this.assertUniqueSlots(args.items);
    const country = (args.country ?? 'TH').trim() || 'TH';
    const fee = await this.feeRateModel.findOne().lean();
    const feeSystemPercent =
      fee && Number.isFinite(Number(fee.system)) ? Number(fee.system) : null;
    const feeMaxCap =
      fee && Number.isFinite(Number(fee.max_cap)) && Number(fee.max_cap) > 0
        ? Number(fee.max_cap)
        : null;

    const ranked = await Promise.all(
      args.items.map((item, slot) =>
        this.rankItem({
          slot,
          item,
          country,
          feeSystemPercent,
          feeMaxCap,
        }),
      ),
    );

    return {
      kit_id: COMPARE_KIT_PASTE,
      estimates_visible: feeSystemPercent != null,
      items: applyWinner(ranked),
    };
  }

  private assertUniqueSlots(items: CompareRankItemDto[]): void {
    const slots = items.map((item, index) =>
      typeof item.slot === 'number' &&
      Number.isInteger(item.slot) &&
      item.slot >= 0 &&
      item.slot <= 2
        ? item.slot
        : index,
    );
    if (new Set(slots).size !== slots.length) {
      throw new BadRequestException({
        code: 'COMPARE_DUPLICATE_SLOT',
        message: 'Each compare slot can only be used once.',
      });
    }
  }

  private async rankItem(args: {
    slot: number;
    item: CompareRankItemDto;
    country: string;
    feeSystemPercent: number | null;
    feeMaxCap: number | null;
  }): Promise<CompareRankedItem> {
    const stickerMinor =
      typeof args.item.sticker_minor === 'number' && args.item.sticker_minor > 0
        ? args.item.sticker_minor
        : null;
    const url = typeof args.item.url === 'string' ? args.item.url.trim() : '';
    const shopId = catalogOfferObjectId(args.item.shop_id);
    const slot =
      typeof args.item.slot === 'number' &&
      Number.isInteger(args.item.slot) &&
      args.item.slot >= 0 &&
      args.item.slot <= 2
        ? args.item.slot
        : args.slot;

    const blank = (
      status: CompareItemStatus,
      extras: Partial<CompareRankedItem> = {},
    ): CompareRankedItem => ({
      slot,
      status,
      brand_token: null,
      shop_id: null,
      catalog_offer_id: null,
      merchant_id: null,
      source: null,
      brand_name: null,
      mintable: false,
      expected_cb_minor: null,
      sticker_minor: stickerMinor,
      net_pay_minor: null,
      max_cap_minor: null,
      is_winner: false,
      rate_source: 'gogocash',
      competitor_estimates: [],
      canonical_merchant_url: null,
      ...extras,
    });

    const parsed = url ? parseGoLinkPreviewUrl(url) : null;
    const competitor: CompareCompetitorHost | null =
      parsed || !url ? null : parseCompareCompetitorHost(url);
    const rateSource: CompareRateSource = competitor ? 'shopback' : 'gogocash';

    let offer: OfferMatch | null = shopId
      ? await this.matchOfferById(shopId)
      : null;
    let brandToken: string | null = null;

    if (!offer) {
      if (!url) {
        return blank(stickerMinor ? 'unmatched' : 'needs_price');
      }
      if (!parsed && !competitor) {
        return blank('invalid_url');
      }
      brandToken = parsed
        ? goLinkBrandTokenFromHost(parsed.hostname)
        : (competitor?.brandToken ?? null);
      if (!brandToken) {
        return blank('invalid_url');
      }
      offer = await this.matchOffer(brandToken, args.country);
      if (!offer) {
        return blank('unmatched', {
          brand_token: brandToken,
          rate_source: rateSource,
          canonical_merchant_url: competitor?.canonicalMerchantUrl ?? null,
        });
      }
    }

    brandToken =
      compareBrandTokenFromCatalog(offer) ??
      (parsed ? goLinkBrandTokenFromHost(parsed.hostname) : null) ??
      competitor?.brandToken;
    const canonicalMerchantUrl =
      competitor?.canonicalMerchantUrl ??
      (brandToken ? compareCanonicalMerchantOrigin(brandToken) : null);

    const catalogOfferId =
      typeof offer.offer_id === 'number' && Number.isFinite(offer.offer_id)
        ? offer.offer_id
        : null;
    const merchantId =
      typeof offer.merchant_id === 'number' &&
      Number.isFinite(offer.merchant_id)
        ? offer.merchant_id
        : null;
    const source = compareOfferSource(offer.source);
    const gogocashMintable =
      catalogOfferId != null && merchantId != null && source != null;
    const mintable = rateSource === 'gogocash' && gogocashMintable;
    const brandName =
      String(offer.offer_name_display ?? offer.offer_name ?? '').trim() ||
      brandToken;
    const estimatesVisible = args.feeSystemPercent != null;
    const offerCap = resolveOfferMaxCapMajor(offer);
    // #3106: the cap shown is cut to whole satang, never rounded up.
    const maxCapMinor =
      estimatesVisible && offerCap != null ? cutMoneyToMinor(offerCap) : null;
    const conversionCap = offerCap ?? args.feeMaxCap;
    const competitorRates = Array.isArray(offer.competitor_rates)
      ? offer.competitor_rates
      : [];
    const identity = {
      brand_token: brandToken,
      shop_id: offer._id.toString(),
      catalog_offer_id: catalogOfferId,
      merchant_id: merchantId,
      source,
      brand_name: brandName,
      mintable,
      max_cap_minor: maxCapMinor,
      rate_source: rateSource,
      canonical_merchant_url: canonicalMerchantUrl,
    };

    const netRate = parseCustomerNetRatePercent(offer);
    const competitorEstimates = buildCompetitorEstimates({
      rates: competitorRates,
      stickerMinor,
      feeSystemPercent: args.feeSystemPercent,
      maxCapMajor: conversionCap,
      estimatesVisible,
    });

    if (netRate == null) {
      return blank('zero_commission', {
        ...identity,
        competitor_estimates: competitorEstimates,
      });
    }

    if (stickerMinor == null) {
      return blank('needs_price', {
        ...identity,
        competitor_estimates: competitorEstimates,
      });
    }

    const expectedCbMinor =
      estimatesVisible && args.feeSystemPercent != null
        ? estimateCashbackMinor({
            stickerMinor,
            netRatePercent: netRate,
            feeSystemPercent: args.feeSystemPercent,
            maxCapMajor: conversionCap,
          })
        : null;
    const netPayMinor =
      expectedCbMinor != null
        ? Math.max(0, stickerMinor - expectedCbMinor)
        : null;

    return blank('matched', {
      ...identity,
      expected_cb_minor: expectedCbMinor,
      net_pay_minor: netPayMinor,
      competitor_estimates: competitorEstimates,
    });
  }

  private matchOffer(
    brandToken: string,
    country: string,
  ): Promise<OfferMatch | null> {
    return findBrandTokenOffer<OfferMatch>(this.offerModel, {
      brandToken,
      country,
      select: COMPARE_OFFER_SELECT,
    });
  }

  private async matchOfferById(shopId: string): Promise<OfferMatch | null> {
    const row = await this.offerModel
      .findOne({
        _id: shopId,
        ...ACTIVE_OFFER_FILTER,
      } as never)
      .select(COMPARE_OFFER_SELECT)
      .lean();
    return (row as OfferMatch | null) ?? null;
  }
}
