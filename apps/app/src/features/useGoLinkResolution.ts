import { useEffect, useState } from "react";
import { Linking } from "react-native";

import {
  trackAffiliateDeeplinkGenerated,
  trackAffiliateLinkFailed,
  trackAffiliateLinkOpened,
} from "@mobile/analytics/events";
import {
  appendUserAffSub,
  mintUserTrackingLink,
  registerXtraClick,
} from "@mobile/api/affiliateDeeplink";
import {
  fetchGoLinkPreview,
  type GoLinkProductPreview,
} from "@mobile/api/golinkPreview";
import { safeHttpUrl } from "../api/safeHttpUrl";
import { getMobileEnv } from "@mobile/config/env";
import {
  buildGoLinkCatalogQuery,
  buildGoLinkTrackingUrl,
  buildGoLinkXtraShopQuery,
  goLinkBrandTokenFromUrl,
  mapXtraShopToGoLinkOffer,
  matchGoLinkOffer,
  parseShopeeShopIdFromUrl,
  shouldLookupGoLinkXtraShop,
  type GoLinkOfferLike,
  type GoLinkXtraShopRow,
} from "@mobile/features/golinkResolve";
import { useRegion } from "@mobile/i18n/LocaleProvider";

function goLinkBrandId(offer: GoLinkOfferLike): string {
  if (typeof offer._id === "string" && offer._id) return offer._id;
  if (offer.offer_id != null) return String(offer.offer_id);
  if (offer.merchant_id != null) return String(offer.merchant_id);
  return "unknown";
}

export type GoLinkResolutionState = {
  offer: GoLinkOfferLike | null;
  status: "loading" | "matched" | "unmatched";
};

const EMPTY_PRODUCT_PREVIEW: GoLinkProductPreview = {
  title: null,
  imageUrl: null,
  description: null,
  price: null,
};

/**
 * Live merchant resolution for a pasted GoGoLink URL — shared by EVERY
 * GoLinkResultDialog caller (the /golink screen, its home-sheet presentation,
 * and the home hero card). Regression note: the home hero originally rendered
 * the dialog without this wiring and silently fell back to the demo product
 * in backend mode.
 *
 * Product OG preview (#255/#258) loads in parallel after a merchant match and
 * degrades silently to merchant-only when the preview endpoint fails.
 *
 * For Shopee TH product URLs with an embedded shopId, prefer an Involve
 * Commission Xtra shop (boosted rate + pre-minted trackingLink) over the
 * parent Shopee catalog offer.
 */
export function useGoLinkResolution(open: boolean, href: string): {
  live: boolean;
  match: GoLinkResolutionState;
  productPreview: GoLinkProductPreview;
} {
  const env = getMobileEnv();
  const live = env.accountDataSource === "backend";
  const { region } = useRegion();
  const [match, setMatch] = useState<GoLinkResolutionState>({
    offer: null,
    status: "loading",
  });
  const [productPreview, setProductPreview] =
    useState<GoLinkProductPreview>(EMPTY_PRODUCT_PREVIEW);

  useEffect(() => {
    if (!open || !href || !live) {
      return;
    }
    let active = true;
    setMatch({ offer: null, status: "loading" });
    setProductPreview(EMPTY_PRODUCT_PREVIEW);
    (async () => {
      try {
        // Brand token first — without one there is nothing to match, and we
        // must not scrape an unscoped page-1 catalog (Shopee TH is on page 2).
        const brandToken = goLinkBrandTokenFromUrl(href);
        if (!brandToken) {
          if (active) {
            setMatch({ offer: null, status: "unmatched" });
          }
          return;
        }

        const catalogParams = buildGoLinkCatalogQuery({ brandToken, region });
        const catalogPromise = fetch(
          `${env.apiUrl}/offer?${catalogParams.toString()}`,
          { headers: { Accept: "application/json" } },
        ).then(async (response) => {
          const payload = (await response.json()) as { data?: GoLinkOfferLike[] };
          return payload?.data ?? [];
        });

        let xtraPromise: Promise<GoLinkXtraShopRow | null> = Promise.resolve(null);
        const shopId = parseShopeeShopIdFromUrl(href);
        if (
          shopId &&
          shouldLookupGoLinkXtraShop({ brandToken, region })
        ) {
          const xtraParams = buildGoLinkXtraShopQuery({ shopId });
          xtraPromise = fetch(
            `${env.apiUrl}/explore/shops?${xtraParams.toString()}`,
            { headers: { Accept: "application/json" } },
          )
            .then(async (response) => {
              if (!response.ok) return null;
              const payload = (await response.json()) as {
                data?: GoLinkXtraShopRow[];
              };
              return payload?.data?.[0] ?? null;
            })
            .catch(() => null);
        }

        const [offers, xtraRow] = await Promise.all([catalogPromise, xtraPromise]);
        const parentOffer = matchGoLinkOffer(href, offers);
        const xtraOffer = xtraRow
          ? mapXtraShopToGoLinkOffer(xtraRow, parentOffer)
          : null;
        const offer = xtraOffer ?? parentOffer;

        if (active) {
          setMatch({ offer, status: offer ? "matched" : "unmatched" });
        }
        if (offer && active) {
          const preview = await fetchGoLinkPreview({
            apiUrl: env.apiUrl,
            url: href,
          });
          if (active) {
            setProductPreview(preview);
          }
        }
      } catch {
        // Resolution failure degrades to the honest "not supported" state —
        // never a fake product.
        if (active) {
          setMatch({ offer: null, status: "unmatched" });
          setProductPreview(EMPTY_PRODUCT_PREVIEW);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [env.apiUrl, href, live, open, region]);

  return { live, match, productPreview };
}

/**
 * Per-user, product-targeted Shop Now.
 *
 * Catalog path: mint aff_sub via create-affiliate, then append the pasted
 * product URL as Involve's `url` param.
 *
 * Xtra path (#711): reuse the pre-minted shop trackingLink + appendUserAffSub
 * (no /deeplink/generate), register the click for postback attribution, then
 * append the product URL. Mint failures fall back to the raw tracking link —
 * losing attribution is bad, but losing the sale is worse.
 */
export async function openGoLinkTracked(
  offer: GoLinkOfferLike,
  pastedUrl: string,
  {
    accessToken,
    apiUrl,
    userId,
  }: {
    accessToken: string | undefined;
    apiUrl: string;
    userId?: string | null;
  },
): Promise<void> {
  const brandId = goLinkBrandId(offer);
  const openStartedAt = Date.now();

  if (offer.isXtra && offer.tracking_link) {
    const mintStartedAt = Date.now();
    const attributed = appendUserAffSub(offer.tracking_link, userId);
    trackAffiliateDeeplinkGenerated(null, {
      brandId,
      offerId: offer.offer_id,
      merchantId: offer.merchant_id,
      linkType: "xtra_aff_sub",
      generationMs: Date.now() - mintStartedAt,
      sourceFlow: "golink",
    });
    // Fire-and-forget: never block the merchant redirect on bookkeeping.
    void registerXtraClick({
      accessToken,
      apiUrl,
      offerId: offer.offer_id,
    }).then((recorded) => {
      if (!recorded) {
        void import("@mobile/observability/client")
          .then(({ captureHandledException }) =>
            captureHandledException(new Error("xtra_click_register_failed"), {
              offerId: offer.offer_id,
              sourceFlow: "golink",
            }),
          )
          .catch(() => undefined);
      }
    });
    const target = buildGoLinkTrackingUrl(attributed, pastedUrl);
    const safeTarget = safeHttpUrl(target);
    if (!safeTarget) {
      trackAffiliateLinkFailed(null, {
        brandId,
        failureStage: "open",
        failureReason: "invalid_url",
      });
      return;
    }
    try {
      await Linking.openURL(safeTarget);
      trackAffiliateLinkOpened(null, {
        brandId,
        openMethod: "external",
        timeToOpenMs: Date.now() - openStartedAt,
      });
    } catch {
      trackAffiliateLinkFailed(null, {
        brandId,
        failureStage: "open",
        failureReason: "open_url_failed",
      });
    }
    return;
  }

  const fallback = buildGoLinkTrackingUrl(offer.tracking_link ?? "", pastedUrl);
  const mintStartedAt = Date.now();
  const minted = await mintUserTrackingLink({
    accessToken,
    apiUrl,
    deeplink: pastedUrl,
    merchantId: offer.merchant_id,
    offerId: offer.offer_id,
    // Dynamic import (matches CustomerAuthScreen.tsx's established pattern):
    // this module is executed by the plain (non-render) vitest suite via
    // golink-tracked-open.test.ts, whose config does not stub
    // @sentry/react-native the way vitest.render.config.ts does. A static
    // import here would crash that test outside a render harness.
    onFallback: (reason) => {
      trackAffiliateLinkFailed(null, {
        brandId,
        failureStage: "mint",
        failureReason: reason,
      });
      void import("@mobile/observability/client")
        .then(({ captureHandledException }) =>
          captureHandledException(
            new Error(`affiliate_mint_fallback:${reason}`),
            {
              merchantId: offer.merchant_id,
              offerId: offer.offer_id,
            },
          ),
        )
        .catch(() => undefined);
    },
  });
  if (minted) {
    trackAffiliateDeeplinkGenerated(null, {
      brandId,
      offerId: offer.offer_id,
      merchantId: offer.merchant_id,
      linkType: "minted",
      generationMs: Date.now() - mintStartedAt,
      sourceFlow: "golink",
    });
  }
  const target = minted ? buildGoLinkTrackingUrl(minted, pastedUrl) : fallback;
  const safeTarget = safeHttpUrl(target);
  if (!safeTarget) {
    trackAffiliateLinkFailed(null, {
      brandId,
      failureStage: "open",
      failureReason: "invalid_url",
    });
    return;
  }
  try {
    await Linking.openURL(safeTarget);
    trackAffiliateLinkOpened(null, {
      brandId,
      openMethod: "external",
      timeToOpenMs: Date.now() - openStartedAt,
    });
  } catch {
    trackAffiliateLinkFailed(null, {
      brandId,
      failureStage: "open",
      failureReason: "open_url_failed",
    });
  }
}
