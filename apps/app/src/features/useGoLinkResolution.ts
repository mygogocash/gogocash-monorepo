import { useEffect, useState } from "react";
import { Linking } from "react-native";

import {
  trackAffiliateDeeplinkGenerated,
  trackAffiliateLinkFailed,
  trackAffiliateLinkOpened,
} from "@mobile/analytics/events";
import { mintUserTrackingLink } from "@mobile/api/affiliateDeeplink";
import {
  fetchGoLinkPreview,
  type GoLinkProductPreview,
} from "@mobile/api/golinkPreview";
import { safeHttpUrl } from "../api/safeHttpUrl";
import { getMobileEnv } from "@mobile/config/env";
import {
  buildGoLinkCatalogQuery,
  buildGoLinkTrackingUrl,
  goLinkBrandTokenFromUrl,
  matchGoLinkOffer,
  type GoLinkOfferLike,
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
        const params = buildGoLinkCatalogQuery({ brandToken, region });
        const response = await fetch(`${env.apiUrl}/offer?${params.toString()}`, {
          headers: { Accept: "application/json" },
        });
        const payload = (await response.json()) as { data?: GoLinkOfferLike[] };
        const offer = matchGoLinkOffer(href, payload?.data ?? []);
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
 * Per-user, product-targeted Shop Now: mints an aff_sub=user_id:<id> tracking
 * link (same endpoint production web uses) and appends the pasted product URL
 * as the Involve `url` deeplink param. Any failure falls back to the offer's
 * raw tracking link — the shopper is never dead-ended; only attribution
 * degrades.
 */
export async function openGoLinkTracked(
  offer: GoLinkOfferLike,
  pastedUrl: string,
  { accessToken, apiUrl }: { accessToken: string | undefined; apiUrl: string },
): Promise<void> {
  const brandId = goLinkBrandId(offer);
  const openStartedAt = Date.now();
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
