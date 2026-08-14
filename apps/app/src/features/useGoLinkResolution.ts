import { useEffect, useState } from "react";

import {
  trackAffiliateLinkFailed,
  trackAffiliateLinkOpened,
} from "@mobile/analytics/events";
// #1464 — the one navigation primitive on the click-out money path. On web it
// navigates the CURRENT TAB, because Linking.openURL is a window.open whose
// null return (blocked popup) is discarded, so a member who never reached the
// merchant was recorded as an attributed open. Shop Detail moved to this in
// #1405; these three paths were left behind.
import { openTrackedDestination } from "@mobile/lib/openTrackedDestination";
import {
  activateManualTrackingLink,
  mintUserTrackingLink,
  registerXtraClick,
} from "@mobile/api/affiliateDeeplink";
import {
  fetchGoLinkPreview,
  type GoLinkProductPreview,
} from "@mobile/api/golinkPreview";
import { safeHttpUrl } from "../api/safeHttpUrl";
import {
  goLinkTargetRequiresResolution,
  resolveGoLinkMintTarget,
} from "@mobile/features/goLinkMintTarget";
import { getMobileEnv } from "@mobile/config/env";
import {
  buildGoLinkCatalogQuery,
  buildGoLinkTrackingUrl,
  buildGoLinkXtraShopQuery,
  goLinkBrandTokenFromUrl,
  mapXtraShopToGoLinkOffer,
  matchGoLinkOffer,
  goLinkProductRequiresXtraCoverage,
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
  /**
   * `product_not_covered` is distinct from `unmatched` on purpose (#1410).
   *
   * `unmatched` renders "This store isn't supported by GoGoLink yet", which is
   * false for a Shopee product: Shopee IS supported, and the member can see it
   * promoted elsewhere in the app. Only this shop's products cannot be tracked.
   * Reusing `unmatched` would answer a true problem with a false explanation.
   */
  status: "loading" | "matched" | "unmatched" | "product_not_covered";
};

const EMPTY_PRODUCT_PREVIEW: GoLinkProductPreview = {
  title: null,
  imageUrl: null,
  description: null,
  price: null,
  // #1410 — no walk, no destination. The mint falls back to the pasted URL.
  resolvedUrl: null,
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
export function useGoLinkResolution(
  open: boolean,
  href: string,
): {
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
  const [productPreview, setProductPreview] = useState<GoLinkProductPreview>(
    EMPTY_PRODUCT_PREVIEW,
  );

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
          const payload = (await response.json()) as {
            data?: GoLinkOfferLike[];
          };
          return payload?.data ?? [];
        });

        let xtraPromise: Promise<GoLinkXtraShopRow | null> =
          Promise.resolve(null);
        const shopId = parseShopeeShopIdFromUrl(href);
        if (shopId && shouldLookupGoLinkXtraShop({ brandToken, region })) {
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

        const [offers, xtraRow] = await Promise.all([
          catalogPromise,
          xtraPromise,
        ]);
        const parentOffer = matchGoLinkOffer(href, offers);
        const xtraOffer = xtraRow
          ? mapXtraShopToGoLinkOffer(xtraRow, parentOffer)
          : null;

        /*
         * #1410 — fail closed instead of selling the parent campaign.
         *
         * For a Shopee PRODUCT url with no Xtra shop row, `xtraOffer` is null and
         * this used to fall back to `parentOffer`. That parent campaign deeplink
         * does not preserve the product: the member was shown a cashback rate,
         * sent to the Shopee home feed, and shopped believing they were tracked.
         * Proven on build 0.7.0 (73) — which already contains #1803's
         * re-resolution — so it is not a client bug left to fix.
         *
         * Refusing costs real earnings on uncovered products, which is why it is
         * scoped to product urls only: a Shopee shop or home link has nothing to
         * preserve and still mints through the parent.
         */
        const requiresCoverage = goLinkProductRequiresXtraCoverage({
          brandToken,
          pastedUrl: href,
          region,
        });
        const offer = xtraOffer ?? (requiresCoverage ? null : parentOffer);

        if (active) {
          setMatch({
            offer,
            status: offer
              ? "matched"
              : requiresCoverage
                ? "product_not_covered"
                : "unmatched",
          });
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
 * Catalog path: resolve redirect-only share links, mint aff_sub against the
 * product, then carry that same product URL in the provider destination param.
 *
 * Xtra path (#711): reuse the pre-minted shop trackingLink after the server
 * appends the authenticated member's aff_sub and records the matching receipt
 * (no /deeplink/generate), durably register the click for postback attribution,
 * then append the product URL. Every path is fail-closed: no receipt, no exit,
 * and no unresolved marketplace short link.
 */
/**
 * Whether a verified tracked link was opened. A false outcome now means the
 * merchant was not opened, so callers can surface a retry without implying an
 * unattributed purchase occurred.
 */
export type GoLinkOpenOutcome = {
  /** False when the click-out carries no member identity — no cashback. */
  attributed: boolean;
  /** Why attribution was lost, when it was. */
  reason?: string;
};

/**
 * Resolve at the click boundary, not only while the result sheet renders.
 * `match` becomes ready before the preview request settles, so a fast tap can
 * legitimately arrive here with a null `resolvedUrl`. Joining correctness to
 * React render timing was the remaining #1410 race.
 */
async function resolveGoLinkClickTarget(options: {
  apiUrl: string;
  pastedUrl: string;
  resolvedUrl?: string | null;
}): Promise<string | null> {
  let target = resolveGoLinkMintTarget(
    options.pastedUrl,
    options.resolvedUrl,
  );
  if (!goLinkTargetRequiresResolution(target)) {
    return target;
  }

  const refreshed = await fetchGoLinkPreview({
    apiUrl: options.apiUrl,
    url: options.pastedUrl,
  });
  target = resolveGoLinkMintTarget(options.pastedUrl, refreshed.resolvedUrl);

  return goLinkTargetRequiresResolution(target) ? null : target;
}

export async function openGoLinkTracked(
  offer: GoLinkOfferLike,
  pastedUrl: string,
  {
    apiUrl,
    requestIdentity,
    resolvedUrl,
  }: {
    apiUrl: string;
    requestIdentity: MobileSessionIdentity;
    userId?: string | null;
    /**
     * #1410 — where the pasted link actually lands, from the preview's redirect
     * walk. A short link (`s.shopee.co.th/3LPkLZg1iP`) has no product identity
     * in its path, so minting against it hands the provider a bare host and the
     * member arrives at the store root instead of the product they pasted.
     *
     * Optional and untrusted: it arrives as JSON from the preview endpoint, so
     * it is re-checked with `safeHttpUrl` below rather than taken on faith, and
     * anything missing or unsafe falls back to what the member pasted — which
     * is exactly today's behaviour, so this can only add product identity, never
     * remove it.
     */
    resolvedUrl?: string | null;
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
      throw new Error(
        "The signed-in account changed during cashback activation.",
      );
    }
  };

  const clickTarget = await resolveGoLinkClickTarget({
    apiUrl,
    pastedUrl,
    resolvedUrl,
  });
  if (!clickTarget) {
    trackAffiliateLinkFailed(null, {
      brandId,
      failureStage: "mint",
      failureReason: "destination_resolution_failed",
    });
    return {
      attributed: false,
      reason: "destination_resolution_failed",
    };
  }

  if (offer.source === "manual") {
    let fallbackReason: string | undefined;
    const attributed = await activateManualTrackingLink({
      apiUrl,
      offerId: offer.offer_id,
      requestIdentity,
      onFallback: (reason) => {
        fallbackReason = reason;
        trackAffiliateLinkFailed(null, {
          brandId,
          failureStage: "mint",
          failureReason: reason,
        });
      },
    });
    if (!attributed) {
      return {
        attributed: false,
        reason: fallbackReason ?? "manual_activation_failed",
      };
    }
    const safeTarget = safeHttpUrl(
      buildGoLinkTrackingUrl(attributed, clickTarget),
    );
    if (!safeTarget) {
      return { attributed: false, reason: "invalid_url" };
    }
    try {
      await assertOwnerActive();
    } catch {
      // A mid-flight account switch, not a navigation failure. It was reported
      // as open_failed because it shared the try below.
      return { attributed: false, reason: "owner_changed" };
    }

    const outcome = await openTrackedDestination(safeTarget);
    if (!outcome.ok) {
      // This path previously emitted NOTHING on failure, unlike the two below.
      trackAffiliateLinkFailed(null, {
        brandId,
        failureStage: "open",
        failureReason: outcome.reason,
      });
      return { attributed: false, reason: outcome.reason };
    }
    trackAffiliateLinkOpened(null, {
      brandId,
      openMethod: outcome.method,
      timeToOpenMs: Date.now() - openStartedAt,
    });
    return { attributed: true };
  }

  if (offer.isXtra && offer.tracking_link) {
    const attributed = await registerXtraClick({
      apiUrl,
      offerId: offer.offer_id,
      requestIdentity,
      xtraShopId: offer.xtraShopId,
    });
    if (!attributed) {
      trackAffiliateLinkFailed(null, {
        brandId,
        failureStage: "register",
        failureReason: "xtra_click_registration_failed",
      });
      return {
        attributed: false,
        reason: "xtra_click_registration_failed",
      };
    }
    const target = buildGoLinkTrackingUrl(attributed, clickTarget);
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
    } catch {
      trackAffiliateLinkFailed(null, {
        brandId,
        failureStage: "open",
        failureReason: "owner_changed",
      });
      return { attributed: false, reason: "owner_changed" };
    }

    const outcome = await openTrackedDestination(safeTarget);
    if (!outcome.ok) {
      trackAffiliateLinkFailed(null, {
        brandId,
        failureStage: "open",
        failureReason: outcome.reason,
      });
      return { attributed: false, reason: outcome.reason };
    }
    trackAffiliateLinkOpened(null, {
      brandId,
      openMethod: outcome.method,
      timeToOpenMs: Date.now() - openStartedAt,
    });
    // Both the aff_sub URL and its durable server receipt exist before opening.
    return { attributed: true };
  }

  let fallbackReason: string | undefined;
  // #1410 — use one canonical product destination for both the provider mint
  // and the final URL parameter. The latter may be consumed after the first
  // redirect, so allowing it to carry the original short link reintroduces the
  // homepage defect even when the mint input is correct.
  const minted = await mintUserTrackingLink({
    apiUrl,
    deeplink: clickTarget,
    merchantId: offer.merchant_id,
    offerId: offer.offer_id,
    requestIdentity,
    source:
      offer.source === "optimise" || offer.source === "accesstrade"
        ? offer.source
        : "involve",
    onFallback: (reason) => {
      // The catalog tracking_link is publisher-shared. Any mint failure keeps
      // the member inside GoGoCash; only a returned, validated user link opens.
      fallbackReason = reason;
      trackAffiliateLinkFailed(null, {
        brandId,
        failureStage: "mint",
        failureReason: reason,
      });
    },
  });
  if (!minted) {
    return { attributed: false, reason: fallbackReason ?? "unknown" };
  }
  const target = buildGoLinkTrackingUrl(minted, clickTarget);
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
  } catch {
    trackAffiliateLinkFailed(null, {
      brandId,
      failureStage: "open",
      failureReason: "owner_changed",
    });
    return { attributed: false, reason: "owner_changed" };
  }

  const outcome = await openTrackedDestination(safeTarget);
  if (!outcome.ok) {
    trackAffiliateLinkFailed(null, {
      brandId,
      failureStage: "open",
      failureReason: outcome.reason,
    });
    return { attributed: false, reason: outcome.reason };
  }
  trackAffiliateLinkOpened(null, {
    brandId,
    openMethod: outcome.method,
    timeToOpenMs: Date.now() - openStartedAt,
  });
  return { attributed: true };
}
