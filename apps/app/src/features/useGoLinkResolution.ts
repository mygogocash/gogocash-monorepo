import { useEffect, useState } from "react";
import { Linking } from "react-native";

import {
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
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import {
  mobileSessionMatchesIdentity,
  type MobileSessionIdentity,
} from "@mobile/auth/session";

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
/**
 * What the member actually got, so a caller can disclose it.
 *
 * #1359 — this returned void, so nothing downstream could tell an attributed
 * click-out from an unattributed one, and the untracked fallback was therefore
 * silent: the member reaches the merchant, earns nothing, and is never told.
 * Shop Detail discloses the same outcome ("Continue without cashback"); this is
 * the seam that lets GoGoLink do the same. It does not change what gets opened.
 */
export type GoLinkOpenOutcome = {
  /** False when the click-out carries no member identity — no cashback. */
  attributed: boolean;
  /** Why attribution was lost, when it was. */
  reason?: string;
};

export async function openGoLinkTracked(
  offer: GoLinkOfferLike,
  pastedUrl: string,
  {
    apiUrl,
    requestIdentity,
    userId,
  }: {
    apiUrl: string;
    requestIdentity: MobileSessionIdentity;
    userId?: string | null;
  },
): Promise<GoLinkOpenOutcome> {
  const brandId = goLinkBrandId(offer);
  const openStartedAt = Date.now();
  const assertOwnerActive = async () => {
    const sessionStore = await getSharedSessionStore();
    if (
      !sessionStore ||
      !mobileSessionMatchesIdentity(
        await sessionStore.getSession(),
        requestIdentity,
      )
    ) {
      throw new Error("The signed-in account changed during cashback activation.");
    }
  };

  if (offer.isXtra && offer.tracking_link) {
    const attributed = appendUserAffSub(offer.tracking_link, userId);
    // Fire-and-forget: never block the merchant redirect on bookkeeping.
    // No accessToken snapshot: registerXtraClick re-reads auth via the shared
    // client so an expired backend JWT cannot silently skip the evidence write.
    void registerXtraClick({
      apiUrl,
      offerId: offer.offer_id,
      requestIdentity,
    }).then((recorded) => {
      if (!recorded) {
        trackAffiliateLinkFailed(null, {
          brandId,
          failureStage: "register",
          failureReason: "xtra_click_registration_failed",
        });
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
      return { attributed: false, reason: "invalid_url" };
    }
    try {
      await assertOwnerActive();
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
      return { attributed: false, reason: "open_url_failed" };
    }
    // The Xtra link carries aff_sub, so the click-out is attributed even though
    // the click registration above is fire-and-forget.
    return { attributed: true };
  }

  const fallback = buildGoLinkTrackingUrl(offer.tracking_link ?? "", pastedUrl);
  let blockedOnTerms = false;
  let fallbackReason: string | undefined;
  const minted = await mintUserTrackingLink({
    apiUrl,
    deeplink: pastedUrl,
    merchantId: offer.merchant_id,
    offerId: offer.offer_id,
    requestIdentity,
    onFallback: (reason) => {
      // #1359 — `fallback` is the SHARED partner link: `appendUserAffSub` only
      // runs on the Xtra path above, so this URL carries no member identity and
      // opening it credits GoGoCash as publisher and the member nothing.
      //
      // A 428 must not take that path. The shared client fires the gate
      // re-check on this same status, but that re-render is async React state
      // while this navigation is immediate, so stopping here is what actually
      // keeps the member in the app to accept.
      //
      // Every other reason still opens the fallback. That is pre-existing
      // behaviour, reported through the typed `affiliate_link_failed` event
      // below rather than error tracking (the D9 telemetry design — see
      // affiliate-clickout-analytics.test.ts, which asserts this path raises no
      // handled exception). It is NOT disclosed to the member the way Shop
      // Detail discloses it ("Continue without cashback"), because
      // `openGoLinkTracked` returns void and has no failure surface to
      // disclose through. Tracked separately; needs a UI decision, not a
      // silent behaviour change here.
      fallbackReason = reason;
      if (reason === "terms_required") {
        blockedOnTerms = true;
      }
      trackAffiliateLinkFailed(null, {
        brandId,
        failureStage: "mint",
        failureReason: reason,
      });
    },
  });
  if (!minted && blockedOnTerms) {
    return { attributed: false, reason: "terms_required" };
  }
  const target = minted ? buildGoLinkTrackingUrl(minted, pastedUrl) : fallback;
  const safeTarget = safeHttpUrl(target);
  if (!safeTarget) {
    trackAffiliateLinkFailed(null, {
      brandId,
      failureStage: "open",
      failureReason: "invalid_url",
    });
    return { attributed: false, reason: fallbackReason ?? "invalid_url" };
  }
  try {
    await assertOwnerActive();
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
    return { attributed: false, reason: "open_url_failed" };
  }
  // `minted` is the only path carrying this member's aff_sub. Without it the
  // opened URL is the SHARED partner link: the sale happens, the cashback does
  // not, and the caller needs to be able to say so.
  return minted
    ? { attributed: true }
    : { attributed: false, reason: fallbackReason ?? "unknown" };
}
