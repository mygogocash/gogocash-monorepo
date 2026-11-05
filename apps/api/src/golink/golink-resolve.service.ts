import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  findBrandTokenOffer,
  findMerchantDomainOffer,
} from 'src/golink/golink-offer-match';
import type { GoLinkOpenGraphPreview } from 'src/golink/golink-preview.util';
import {
  goLinkHostRequiresResolution,
  goLinkMatchBrandTokenFromHost,
  goLinkXtraShopIdRequiringCoverage,
  isShopeeFoodUrl,
  parseGoLinkResolvableUrl,
  type GoLinkDecisionReason,
  type GoLinkDecisionStatus,
} from 'src/golink/golink-resolve.util';
import {
  ExploreService,
  type XtraShopCoverageRow,
} from 'src/involve-xtra/explore.service';
import {
  PUBLIC_PRODUCT_TYPE_ROW_FIELDS,
  toPublicProductTypeRow,
} from 'src/offer/public-offer-fields';
import { Offer } from 'src/offer/schemas/offer.schema';
import { memberCeiling } from 'src/offer/member-rate-rule';

/** Offer sources the customer app can mint through. */
const GOLINK_OFFER_SOURCES = new Set([
  'involve',
  'optimise',
  'manual',
  'accesstrade',
  'impact',
]);

/**
 * Display + mint identity only. No tracking link for catalog offers.
 * `product_type` is already public on `GET /offer` list rows; only its rate
 * fields leave this service (`GOLINK_PRODUCT_TYPE_FIELDS`).
 */
const GOLINK_OFFER_SELECT =
  '_id offer_id merchant_id source offer_name offer_name_display lookup_value ' +
  'commission_store product_type logo logo_circle logo_mobile logo_desktop banner banner_mobile';

/**
 * #3129 — the product-type fields the app's shop-page rate rule reads
 * (`ProductTypeCashbackRow` in apps/app/src/api/offerCashbackFormat.ts):
 * percent rows and fixed-amount rows. Every other row key stays here. #3130
 * slice A: the shared public row allowlist, so the two cannot drift apart.
 */
const GOLINK_PRODUCT_TYPE_FIELDS = PUBLIC_PRODUCT_TYPE_ROW_FIELDS;

type GoLinkDecisionProductType = Partial<
  Record<(typeof GOLINK_PRODUCT_TYPE_FIELDS)[number], string | number | boolean>
>;

type CatalogOfferRow = {
  _id: { toString(): string };
  offer_id?: unknown;
  merchant_id?: unknown;
  source?: unknown;
  offer_name?: string;
  offer_name_display?: string;
  lookup_value?: string;
  commission_store?: unknown;
  product_type?: unknown;
  logo?: unknown;
  logo_circle?: unknown;
  logo_mobile?: unknown;
  logo_desktop?: unknown;
  banner?: unknown;
  banner_mobile?: unknown;
};

/**
 * The offer the customer app renders and mints from, in the app's own
 * `GoLinkOfferLike` field names so the client can use it unchanged.
 */
export type GoLinkDecisionOffer = {
  _id?: string;
  offer_id?: number;
  merchant_id?: number;
  source?: string;
  offer_name?: string;
  offer_name_display?: string;
  lookup_value?: string;
  commission_store?: number | string;
  /**
   * #3129 — the offer's member rates per product type, so the result shows
   * the shop page's rate. Rate fields only; absent on an Xtra shop.
   */
  product_type?: GoLinkDecisionProductType[];
  logo?: string;
  logo_circle?: string;
  logo_mobile?: string;
  logo_desktop?: string;
  banner?: string;
  banner_mobile?: string;
  /**
   * Xtra only, with `xtraShopId`. #3130: never the shop's raw tracking link —
   * `POST /involve/xtra-click` loads it from the row and stamps the member tag.
   */
  isXtra: boolean;
  xtraShopId?: number;
};

/**
 * #2587 slice 1 — the server's decision for one pasted GoGoLink URL.
 *
 * `offer` is non-null exactly when `status` is `matched`.
 *
 * It carries only what the app needs to start a tracked activation through
 * the existing member-tagged flows (the signed-in mint, or
 * `POST /involve/xtra-click` for an Xtra shop): the offer identity, its
 * display fields and rate, and the Xtra shop id. It carries no link at all:
 * never a partner tracking link (#3130), and not the judged URL either; the
 * walk's `resolvedUrl` already rides on the preview fields beside it.
 */
export type GoLinkDecision = {
  status: GoLinkDecisionStatus;
  reason: GoLinkDecisionReason;
  brand_token: string | null;
  was_short_link: boolean;
  offer: GoLinkDecisionOffer | null;
};

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function optionalFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

/** Product-type rows with only their rate fields, as plain values; none → undefined. */
function toDecisionProductTypes(
  value: unknown,
): GoLinkDecisionProductType[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const rows: GoLinkDecisionProductType[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const row = toPublicProductTypeRow(entry as Record<string, unknown>, {
      keepNull: false,
    });
    if (Object.keys(row).length > 0) rows.push(row);
  }
  return rows.length > 0 ? rows : undefined;
}

function toDecisionOffer(row: CatalogOfferRow): GoLinkDecisionOffer {
  const source =
    typeof row.source === 'string' ? row.source.trim().toLowerCase() : '';
  const commissionStore =
    typeof row.commission_store === 'number' &&
    Number.isFinite(row.commission_store)
      ? row.commission_store
      : optionalString(row.commission_store);
  const productType = toDecisionProductTypes(row.product_type);
  return {
    _id: row._id.toString(),
    offer_id: optionalFiniteNumber(row.offer_id),
    merchant_id: optionalFiniteNumber(row.merchant_id),
    source: GOLINK_OFFER_SOURCES.has(source) ? source : undefined,
    offer_name: optionalString(row.offer_name),
    offer_name_display: optionalString(row.offer_name_display),
    lookup_value: optionalString(row.lookup_value),
    commission_store: commissionStore,
    ...(productType ? { product_type: productType } : {}),
    logo: optionalString(row.logo),
    logo_circle: optionalString(row.logo_circle),
    logo_mobile: optionalString(row.logo_mobile),
    logo_desktop: optionalString(row.logo_desktop),
    banner: optionalString(row.banner),
    banner_mobile: optionalString(row.banner_mobile),
    isXtra: false,
  };
}

/**
 * Xtra row → offer, mirroring the client's `mapXtraShopToGoLinkOffer`.
 * `cashbackRate` is the stored partner fraction (0.7147 → 71.47% before the
 * fee). The decision shows that percent after the system fee, cut to 2
 * decimals. A row without a tracking link, a shop name or a positive rate is
 * not coverage. The link is only checked for presence and never copied into
 * the (public) decision (#3130).
 */
function toXtraDecisionOffer(
  row: XtraShopCoverageRow,
  parent: GoLinkDecisionOffer | null,
  feePercent: number,
): GoLinkDecisionOffer | null {
  const trackingLink = optionalString(row.trackingLink)?.trim();
  const shopName = optionalString(row.shopName)?.trim();
  const rate = optionalFiniteNumber(row.cashbackRate);
  if (!trackingLink || !shopName || rate == null || rate <= 0) {
    return null;
  }
  const rowOfferId =
    row.offerId != null && String(row.offerId).trim()
      ? String(row.offerId).trim()
      : undefined;
  return {
    _id: rowOfferId ?? parent?._id,
    offer_id: parent?.offer_id,
    merchant_id: parent?.merchant_id,
    source: parent?.source,
    offer_name: parent?.offer_name ?? optionalString(row.parentOfferName),
    offer_name_display: shopName,
    lookup_value: parent?.lookup_value,
    // #3129 item 4: partner percent × (1 - fee), cut to 2 decimals (#3106).
    // `cashbackRate` stays the stored partner fraction; this is the member percent.
    commission_store: memberCeiling(rate * 100, feePercent),
    logo: parent?.logo,
    logo_circle: parent?.logo_circle,
    logo_mobile: parent?.logo_mobile,
    logo_desktop: parent?.logo_desktop,
    isXtra: true,
    xtraShopId: optionalFiniteNumber(row.shopId),
  };
}

@Injectable()
export class GolinkResolveService {
  private readonly logger = new Logger(GolinkResolveService.name);

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    private readonly explore: ExploreService,
  ) {}

  /**
   * Decide one paste. Resolves to null when the decision itself failed (a
   * catalog outage), so the caller can omit it and the app falls back to its
   * own resolver instead of showing a false "not supported".
   *
   * `preview` is the in-flight SSRF-bounded walk for the same URL; it is only
   * awaited for a redirect-only short link, so the catalog lookup never waits
   * on the network for an ordinary paste.
   */
  async resolve(
    url: string,
    options: {
      country?: string | null;
      preview: Promise<GoLinkOpenGraphPreview>;
    },
  ): Promise<GoLinkDecision | null> {
    try {
      return await this.decide(url, options);
    } catch (error) {
      const hostname = parseGoLinkResolvableUrl(url)?.hostname ?? 'invalid-url';
      const errorName =
        error instanceof Error && /^[A-Za-z][A-Za-z0-9]*$/.test(error.name)
          ? error.name
          : 'UnknownError';
      this.logger.warn(`GoLink resolve failed for ${hostname}: ${errorName}`);
      return null;
    }
  }

  private async decide(
    url: string,
    options: {
      country?: string | null;
      preview: Promise<GoLinkOpenGraphPreview>;
    },
  ): Promise<GoLinkDecision> {
    const country = options.country?.trim().toUpperCase() || null;
    const settle = (
      status: GoLinkDecisionStatus,
      reason: GoLinkDecisionReason,
      extras: Partial<GoLinkDecision> = {},
    ): GoLinkDecision => ({
      status,
      reason,
      brand_token: null,
      was_short_link: false,
      offer: null,
      ...extras,
    });

    const pasted = parseGoLinkResolvableUrl(url);
    if (!pasted) {
      return settle('invalid_url', 'invalid_url');
    }
    const brandToken = goLinkMatchBrandTokenFromHost(pasted.hostname);
    const wasShortLink = goLinkHostRequiresResolution(pasted.hostname);
    // #4951: a ShopeeFood link is refused before any catalog read: a Shopee
    // marketplace link cannot track a food order, so there is nothing to mint.
    const refuseShopeeFood = () =>
      settle('unmatched', 'shopee_food_not_supported', {
        brand_token: brandToken,
        was_short_link: wasShortLink,
      });
    if (isShopeeFoodUrl(pasted)) {
      return refuseShopeeFood();
    }

    // Start the brand-token lookup before any walk: an ordinary paste never
    // waits on the network, and a short link pays for one round trip only.
    const tokenPromise: Promise<CatalogOfferRow | null> = brandToken
      ? findBrandTokenOffer<CatalogOfferRow>(this.offerModel, {
          brandToken,
          country,
          select: GOLINK_OFFER_SELECT,
        })
      : Promise.resolve(null);
    // Mark the rejection handled now: the walk below may take seconds, and an
    // outage rejecting meanwhile must not surface as an unhandled rejection.
    // Awaiting `tokenPromise` later still throws into `resolve`'s catch.
    void tokenPromise.catch(() => undefined);

    let judged = pasted;
    if (wasShortLink) {
      const preview = await options.preview;
      const expanded = preview.resolvedUrl
        ? parseGoLinkResolvableUrl(preview.resolvedUrl)
        : null;
      // An interstitial answers 2xx with the short link itself; that has not
      // resolved anything, so it cannot be judged (#1410).
      if (!expanded || goLinkHostRequiresResolution(expanded.hostname)) {
        return settle('link_unresolved', 'short_link_unresolved', {
          brand_token: brandToken,
          was_short_link: true,
        });
      }
      // A share link that lands on ShopeeFood is refused like a pasted one.
      if (isShopeeFoodUrl(expanded)) {
        return refuseShopeeFood();
      }
      judged = expanded;
    }

    // Reviewed merchant identity is keyed on the judged host: a short link's
    // own host is never a merchant, its destination is. It also rescues a host
    // with no usable brand token (`jd.co.th`) once ops has reviewed it.
    const domainPromise = findMerchantDomainOffer<CatalogOfferRow>(
      this.offerModel,
      { hostname: judged.hostname, country, select: GOLINK_OFFER_SELECT },
    );

    const shopId = goLinkXtraShopIdRequiringCoverage({
      brandToken,
      url: judged,
      country,
    });
    // #3130 — the internal coverage read: the public `/explore/shops`
    // projection no longer carries `trackingLink`.
    const xtraPromise: Promise<{
      row: XtraShopCoverageRow | null;
      failed: boolean;
    }> =
      shopId == null
        ? Promise.resolve({ row: null, failed: false })
        : this.explore
            .findShopCoverage(shopId)
            .then((row) => ({ row, failed: false }))
            .catch(() => ({ row: null, failed: true }));

    const [domainRow, tokenRow, xtra] = await Promise.all([
      domainPromise,
      tokenPromise,
      xtraPromise,
    ]);
    const catalogRow = domainRow ?? tokenRow;
    const parent = catalogRow ? toDecisionOffer(catalogRow) : null;
    const base = {
      brand_token: brandToken,
      was_short_link: wasShortLink,
    };

    if (shopId != null) {
      // A Shopee TH product never falls back to the parent campaign: that
      // link lands on the home feed and the cashback never pays (#1410).
      const xtraOffer = xtra.row
        ? toXtraDecisionOffer(
            xtra.row,
            parent,
            await this.explore.memberRateFeePercent(),
          )
        : null;
      if (xtraOffer) {
        return settle('matched', 'xtra_shop_match', {
          ...base,
          offer: xtraOffer,
        });
      }
      return xtra.failed
        ? settle('coverage_check_failed', 'xtra_lookup_failed', base)
        : settle('product_not_covered', 'no_xtra_coverage', base);
    }

    if (!parent) {
      return settle(
        'unmatched',
        brandToken ? 'no_catalog_match' : 'no_brand_token',
        base,
      );
    }
    return settle(
      'matched',
      domainRow ? 'merchant_domain_match' : 'catalog_match',
      { ...base, offer: parent },
    );
  }
}
