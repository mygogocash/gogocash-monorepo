import { useEffect, useState } from "react";

import {
  trackAffiliateLinkFailed,
  trackAffiliateLinkOpened,
  trackCashbackActivationStarted,
  trackGoLinkPasteResolved,
  type CashbackActivationDetailArgs,
} from "@mobile/analytics/events";
// #1464 — the one navigation primitive on the click-out money path. On web it
// navigates the CURRENT TAB, because Linking.openURL is a window.open whose
// null return (blocked popup) is discarded, so a member who never reached the
// merchant was recorded as an attributed open. Shop Detail moved to this in
// #1405; these three paths were left behind.
import { openTrackedDestination } from "@mobile/lib/openTrackedDestination";
import {
  activateManualTrackingLink,
  affiliateMintSource,
  mintUserTrackingLink,
  registerXtraClick,
} from "@mobile/api/affiliateDeeplink";
import {
  fetchGoLinkPreview,
  fetchGoLinkServerResolution,
  type GoLinkProductPreview,
  type GoLinkServerDecision,
  type GoLinkServerDecisionReason,
} from "@mobile/api/golinkPreview";
import { safeHttpUrl } from "../api/safeHttpUrl";
import {
  goLinkTargetRequiresResolution,
  resolveGoLinkMintTarget,
} from "@mobile/features/goLinkMintTarget";
import { getMobileEnv } from "@mobile/config/env";
import {
  isGoLinkServerResolverEnabled,
  isInvolveXtraShopsEnabled,
} from "@mobile/config/featureFlags";
import { normalizeGoLinkUrl } from "@mobile/features/golink";
import {
  buildGoLinkCatalogQuery,
  buildGoLinkTrackingUrl,
  buildGoLinkXtraShopQuery,
  goLinkBrandTokenFromUrl,
  isShopeeFoodGoLinkUrl,
  mapXtraShopToGoLinkOffer,
  matchGoLinkOffer,
  allowsGoLinkParentProductMintDogfood,
  goLinkProductRequiresXtraCoverage,
  parseShopeeShopIdFromUrl,
  shouldLookupGoLinkXtraShop,
  type GoLinkOfferLike,
  type GoLinkXtraShopRow,
} from "@mobile/features/golinkResolve";
import {
  mobileSessionMatchesIdentity,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import { useMobileSessionHydrated } from "@mobile/auth/useMobileSessionHydrated";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";

function goLinkBrandId(offer: GoLinkOfferLike): string {
  if (typeof offer._id === "string" && offer._id) return offer._id;
  if (offer.offer_id != null) return String(offer.offer_id);
  if (offer.merchant_id != null) return String(offer.merchant_id);
  return "unknown";
}

/**
 * Catalog `isXtra` is only live while the Involve Xtra rollout flag is on.
 * Explore already hides the rail when the flag is off; GoLink paste and a
 * bookmarked `?xtra=1` must not keep registering clicks against a dark surface.
 */
function isLiveXtraOffer(offer: Pick<GoLinkOfferLike, "isXtra">): boolean {
  return Boolean(offer.isXtra) && isInvolveXtraShopsEnabled();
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
   *
   * `link_unresolved` (#1410) is a redirect-only share link whose destination
   * the preview walk could not resolve. It cannot be judged — it may be a
   * product needing Xtra coverage — so advertising a rate would be the same
   * mis-sell the coverage gate exists to stop, and `unmatched`'s copy would be
   * false for a Shopee link. No offer, no rate, honest copy.
   *
   * `coverage_check_failed` (#1410) is a product url whose Xtra lookup FAILED,
   * which is not the same fact as "no coverage": the shop may well be covered
   * and the request hit a blip. `product_not_covered`'s copy is a non-retryable
   * verdict, so rendering it here would refuse a covered shop with a false
   * explanation. Coverage unknown gets retryable copy instead.
   */
  status:
    | "loading"
    | "matched"
    | "unmatched"
    | "product_not_covered"
    | "coverage_check_failed"
    | "link_unresolved";
  /**
   * #2587 slice 2 — the server's `decision.reason`, set when the server
   * resolver decided this paste. `goLinkResolutionFailureCopy` reads it to name
   * the true reason. The client path sets it only for a ShopeeFood link
   * (#4951, `shopee_food_not_supported`), so both resolvers show the same
   * words for it; every other client outcome keeps its copy unchanged.
   */
  reason?: GoLinkServerDecisionReason;
};

type GoLinkSettledStatus = Exclude<GoLinkResolutionState["status"], "loading">;

/**
 * #2587 slice 1 — map the server's decision onto the states this hook already
 * renders, plus the `golink_paste_resolved` properties the client path would
 * have reported for the same outcome.
 *
 * Two client-only facts still apply on top of the server's answer:
 * - The Involve Xtra rollout flag is a client build flag. With it off, the
 *   client path never looks up Xtra, so a Shopee TH product settles as
 *   `product_not_covered`; an Xtra match or a failed Xtra lookup from the
 *   server is downgraded to that same verdict.
 * - `invalid_url` is not a state this hook renders: the paste validator
 *   rejects those before resolution, and a URL that slips through (an IP host)
 *   settled as `unmatched` / `no_brand_token` on the client path. The
 *   analytics stay the same, but `reason` keeps `invalid_url` so the copy can
 *   say what is actually wrong (#2587 slice 2).
 *
 * `reason` is null when a client rule overrode the server, because the
 * server's reason then no longer describes the status shown.
 *
 * `shopeeFoodLink` (#4951): the pasted link or the walk's destination is a
 * ShopeeFood link. A server match on it is turned into the ShopeeFood
 * refusal, so an API from before that rule (a rollback) cannot make this app
 * mint one.
 */
export function settleGoLinkServerDecision(
  decision: GoLinkServerDecision,
  {
    xtraShopsEnabled,
    shopeeFoodLink = false,
  }: { xtraShopsEnabled: boolean; shopeeFoodLink?: boolean },
): {
  status: GoLinkSettledStatus;
  offer: GoLinkOfferLike | null;
  reason: GoLinkServerDecisionReason | null;
  analytics: {
    unmatchedReason?: "no_brand_token" | "no_catalog_match";
    isXtra?: boolean;
  };
} {
  if (shopeeFoodLink && decision.status === "matched") {
    return { status: "unmatched", offer: null, reason: "shopee_food_not_supported", analytics: {} };
  }
  if (
    !xtraShopsEnabled &&
    ((decision.status === "matched" && decision.offer?.isXtra === true) ||
      decision.status === "coverage_check_failed")
  ) {
    return { status: "product_not_covered", offer: null, reason: null, analytics: {} };
  }
  switch (decision.status) {
    case "matched":
      return {
        status: "matched",
        offer: decision.offer,
        reason: decision.reason,
        analytics: { isXtra: decision.offer?.isXtra === true },
      };
    case "unmatched":
    case "invalid_url":
      return {
        status: "unmatched",
        offer: null,
        reason: decision.status === "invalid_url" ? "invalid_url" : decision.reason,
        // #4951: none of the schema's `unmatched_reason` values is true for a
        // ShopeeFood link (it has a brand token and was never matched), so it
        // reports none, as the client path does.
        analytics:
          decision.reason === "shopee_food_not_supported"
            ? {}
            : {
                unmatchedReason:
                  decision.reason === "no_catalog_match" ? "no_catalog_match" : "no_brand_token",
              },
      };
    default:
      return { status: decision.status, offer: null, reason: decision.reason, analytics: {} };
  }
}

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
 * Commission Xtra shop (boosted rate; the API loads its shop link and adds the
 * member tag on click, #3130) over the parent Shopee catalog offer.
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
  const catalogCountry = useCatalogCountry();
  const sessionHydrated = useMobileSessionHydrated();
  const [match, setMatch] = useState<GoLinkResolutionState>({
    offer: null,
    status: "loading",
  });
  const [productPreview, setProductPreview] = useState<GoLinkProductPreview>(
    EMPTY_PRODUCT_PREVIEW,
  );

  useEffect(() => {
    if (!open || !href || !live || !sessionHydrated) {
      return;
    }
    let active = true;
    setMatch({ offer: null, status: "loading" });
    setProductPreview(EMPTY_PRODUCT_PREVIEW);
    // #2587 slice 0 — measured once per settled paste, never per render. Only
    // the live run reports: a run superseded by a newer href stays silent.
    let brandToken: string | null = null;
    let wasShortLink = false;
    const reportSettled = (
      status: Exclude<GoLinkResolutionState["status"], "loading">,
      extra: {
        unmatchedReason?: "no_brand_token" | "no_catalog_match" | "resolution_error";
        isXtra?: boolean;
      } = {},
    ) => {
      if (!active) return;
      try {
        trackGoLinkPasteResolved({ status, brandToken, wasShortLink, ...extra });
      } catch {
        // Best-effort: a telemetry failure must never reach the resolver's
        // catch and turn an earning paste into "not supported".
      }
    };
    // #4951: ShopeeFood is a separate programme a Shopee marketplace link
    // cannot track: settle with the server's reason and mint nothing.
    const settleShopeeFood = () => {
      if (active) {
        setMatch({ offer: null, status: "unmatched", reason: "shopee_food_not_supported" });
      }
      reportSettled("unmatched");
    };
    (async () => {
      try {
        // #1410 — the paste validator accepts scheme-less values, but every
        // gate below (`goLinkTargetRequiresResolution`, `safeHttpUrl`, the
        // server walk) requires an explicit scheme. Normalize once here so a
        // scheme-less short link cannot walk past the gates.
        const targetHref = normalizeGoLinkUrl(href) ?? href;

        // #2587 slice 1 — the server decides (behind a default-off flag). Any
        // failure resolves to null and falls through to the client resolver
        // below, which stays the flag-off path and the fallback.
        if (isGoLinkServerResolverEnabled()) {
          const server = await fetchGoLinkServerResolution({
            apiUrl: env.apiUrl,
            country: catalogCountry,
            url: targetHref,
          });
          if (!active) {
            return;
          }
          if (server) {
            const settled = settleGoLinkServerDecision(server.decision, {
              xtraShopsEnabled: isInvolveXtraShopsEnabled(),
              shopeeFoodLink:
                isShopeeFoodGoLinkUrl(targetHref) ||
                isShopeeFoodGoLinkUrl(server.preview.resolvedUrl ?? ""),
            });
            brandToken = server.decision.brandToken;
            wasShortLink = server.decision.wasShortLink;
            setMatch(
              settled.reason
                ? { offer: settled.offer, status: settled.status, reason: settled.reason }
                : { offer: settled.offer, status: settled.status },
            );
            // Same preview rules as the client path: a matched offer shows the
            // product card, and a short link keeps the walk it paid for so the
            // footer and the click target name the real destination (GGC-331).
            if (settled.status === "matched" || server.decision.wasShortLink) {
              setProductPreview(server.preview);
            }
            reportSettled(settled.status, settled.analytics);
            return;
          }
        }

        // Brand token first — without one there is nothing to match, and we
        // must not scrape an unscoped page-1 catalog (Shopee TH is on page 2).
        brandToken = goLinkBrandTokenFromUrl(targetHref);
        if (isShopeeFoodGoLinkUrl(targetHref)) {
          settleShopeeFood();
          return;
        }
        if (!brandToken) {
          if (active) {
            setMatch({ offer: null, status: "unmatched" });
          }
          reportSettled("unmatched", { unmatchedReason: "no_brand_token" });
          return;
        }

        const catalogParams = buildGoLinkCatalogQuery({ brandToken, region: catalogCountry });
        const token = brandToken;
        const catalogPromise = fetch(
          `${env.apiUrl}/offer?${catalogParams.toString()}`,
          { headers: { Accept: "application/json" } },
        ).then(async (response) => {
          const payload = (await response.json()) as {
            data?: GoLinkOfferLike[];
          };
          return payload?.data ?? [];
        });

        /*
         * #1410 — a redirect-only share link hides the identity everything
         * below keys on: the Xtra lookup and the coverage gate both read the
         * product's shopId out of the URL path, and `s.shopee.co.th/3LPkLZg1iP`
         * has none. Matching on the pasted form let the reported repro skip
         * both and mint through the parent campaign — the homepage outcome —
         * while the SAME product pasted in full was upgraded to Xtra or
         * honestly refused. So for these hosts the preview's redirect walk runs
         * BEFORE matching and the expanded destination is what gets judged.
         *
         * A walk that cannot resolve the link fails closed as
         * `link_unresolved`: the destination is unknown, so a rate cannot
         * honestly be advertised for it.
         */
        let preResolvedPreview: GoLinkProductPreview | null = null;
        let matchUrl = targetHref;
        if (goLinkTargetRequiresResolution(targetHref)) {
          wasShortLink = true;
          preResolvedPreview = await fetchGoLinkPreview({
            apiUrl: env.apiUrl,
            url: targetHref,
          });
          const expanded = safeHttpUrl(preResolvedPreview.resolvedUrl ?? "");
          // A walk that answered with ANOTHER redirect-only URL (the server
          // returns the current url on any 2xx, so an interstitial page echoes
          // the short link back) has not resolved anything: the click boundary
          // defines that exact value as unresolvable, so matching on it would
          // advertise a rate for a click that can only fail.
          if (!expanded || goLinkTargetRequiresResolution(expanded)) {
            if (active) {
              setMatch({ offer: null, status: "link_unresolved" });
              // GGC-331 — keep the walk on the fail-closed path so the dialog
              // footer can name what was actually fetched, even when that is
              // still the short host.
              setProductPreview(preResolvedPreview);
            }
            reportSettled("link_unresolved");
            // The catalog fetch raced ahead of this walk and nothing below
            // will await it now — detach it so its rejection (offline, API
            // outage) is consumed instead of surfacing as unhandled.
            void catalogPromise.catch(() => undefined);
            return;
          }
          // A share link that lands on ShopeeFood is refused like a pasted one.
          if (isShopeeFoodGoLinkUrl(expanded)) {
            if (active) {
              setProductPreview(preResolvedPreview);
            }
            settleShopeeFood();
            void catalogPromise.catch(() => undefined);
            return;
          }
          matchUrl = expanded;
        }

        // A FAILED lookup is tracked apart from an empty rows result: mapping
        // both to null made a transient /explore/shops blip indistinguishable
        // from "shop has no coverage", refusing covered shops with the
        // non-retryable verdict copy.
        let xtraPromise: Promise<{
          row: GoLinkXtraShopRow | null;
          failed: boolean;
        }> = Promise.resolve({ row: null, failed: false });
        const shopId = parseShopeeShopIdFromUrl(matchUrl);
        if (
          shopId &&
          shouldLookupGoLinkXtraShop({ brandToken: token, region: catalogCountry }) &&
          isInvolveXtraShopsEnabled()
        ) {
          const xtraParams = buildGoLinkXtraShopQuery({ shopId });
          xtraPromise = fetch(
            `${env.apiUrl}/explore/shops?${xtraParams.toString()}`,
            { headers: { Accept: "application/json" } },
          )
            .then(async (response) => {
              if (!response.ok) return { row: null, failed: true };
              const payload = (await response.json()) as {
                data?: GoLinkXtraShopRow[];
              };
              return { row: payload?.data?.[0] ?? null, failed: false };
            })
            .catch(() => ({ row: null, failed: true }));
        }

        const [offers, xtraLookup] = await Promise.all([
          catalogPromise,
          xtraPromise,
        ]);
        const parentOffer = matchGoLinkOffer(targetHref, offers);
        const xtraOffer = xtraLookup.row
          ? mapXtraShopToGoLinkOffer(xtraLookup.row, parentOffer)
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
         *
         * Temporary #2254 / GGC-332: allowlisted shops may use parentOffer when
         * Xtra rows are empty. That exception is explicit and shop-scoped.
         */
        const requiresCoverage = goLinkProductRequiresXtraCoverage({
          brandToken: token,
          // The expanded destination, never the pasted short form — judging
          // the pasted form is how the reported short link bypassed the gate.
          url: matchUrl,
          region: catalogCountry,
        });
        // Temporary #2254 / GGC-332: allowlisted empty-Xtra shops may mint the
        // parent Involve 5031/103877 campaign. Lookup FAILURE still fail-closes
        // as coverage_check_failed — empty rows is not the same fact.
        const allowParentProductMint =
          requiresCoverage &&
          !xtraLookup.failed &&
          allowsGoLinkParentProductMintDogfood({
            shopId,
            offer: parentOffer,
          });
        const offer =
          xtraOffer ??
          (requiresCoverage && !allowParentProductMint ? null : parentOffer);

        const status = offer
          ? "matched"
          : requiresCoverage
            ? xtraLookup.failed
              ? "coverage_check_failed"
              : "product_not_covered"
            : "unmatched";
        reportSettled(
          status,
          status === "matched"
            ? { isXtra: offer?.isXtra === true }
            : status === "unmatched"
              ? { unmatchedReason: "no_catalog_match" }
              : {},
        );
        if (active) {
          setMatch({ offer, status });
          // GGC-331 — a fail-closed coverage verdict used to drop the walk, so
          // the modal footer cited the pasted short host after a successful
          // expand and read as a host-mismatch bug. Keep the destination that
          // was judged on every path that already paid for the walk.
          if (preResolvedPreview) {
            setProductPreview(preResolvedPreview);
          }
        }
        if (offer && active && !preResolvedPreview) {
          const preview = await fetchGoLinkPreview({
            apiUrl: env.apiUrl,
            url: targetHref,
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
        reportSettled("unmatched", { unmatchedReason: "resolution_error" });
      }
    })();
    return () => {
      active = false;
    };
  }, [catalogCountry, env.apiUrl, href, live, open, sessionHydrated]);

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

function goLinkActivationDetail(
  offer: GoLinkOfferLike,
  destinationUrl: string,
  productTitle?: string | null,
): CashbackActivationDetailArgs {
  const parentName = offer.offer_name?.trim();
  const displayName = offer.offer_name_display?.trim();
  const isXtra = offer.isXtra === true;
  return {
    brandName: isXtra ? parentName || displayName : displayName || parentName,
    inventoryKind: isXtra ? "xtra_shop" : "golink",
    ...(isXtra && offer.xtraShopId != null
      ? { shopId: offer.xtraShopId, shopName: displayName }
      : {}),
    destinationUrl,
    productTitle: productTitle ?? undefined,
  };
}

export async function openGoLinkTracked(
  offer: GoLinkOfferLike,
  pastedUrl: string,
  {
    apiUrl,
    region,
    requestIdentity,
    resolvedUrl,
    productTitle,
  }: {
    apiUrl: string;
    /**
     * #1410 — feeds the click-boundary coverage guard. The Xtra requirement is
     * Shopee Thailand only; omitting it defaults to TH (matching
     * `shouldLookupGoLinkXtraShop`), so callers outside Thailand must pass
     * their region or the guard over-blocks them.
     */
    region?: string | null;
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
    /** OG title from the GoGoLink preview card — never a destination URL. */
    productTitle?: string | null;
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

  // #1410 — same normalization as the hook: the redirect-only gate inside the
  // click-target resolution keys on safeHttpUrl, so a scheme-less short link
  // would otherwise skip the gate and mint against the opaque token.
  const normalizedPastedUrl = normalizeGoLinkUrl(pastedUrl) ?? pastedUrl;
  const clickTarget = await resolveGoLinkClickTarget({
    apiUrl,
    pastedUrl: normalizedPastedUrl,
    resolvedUrl,
  });
  const detail = goLinkActivationDetail(
    offer,
    clickTarget || resolvedUrl?.trim() || pastedUrl,
    productTitle,
  );
  trackCashbackActivationStarted(null, {
    brandId,
    offerId: offer.offer_id,
    source: "golink",
    ...detail,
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

  /*
   * #1410 — the coverage gate must hold at the click boundary too. Resolution
   * can only judge what it saw; a pasted link can expand HERE, after a
   * parent-campaign offer already matched (fast tap on a short link, or a
   * non-short marketing redirect the walk unwrapped). The parent Shopee
   * campaign is proven on build 0.7.0 (73) to destroy the product inside the
   * affiliate hop, so minting it — or a manual link — against a product target
   * advertises tracking that will not happen. Only an Xtra offer may carry a
   * Shopee TH product click-out.
   *
   * Known limitation, accepted: this refuses even when the expanded product's
   * shop IS Xtra-covered, because upgrading the offer here would put a network
   * lookup and an offer swap inside the click path. The refusal is safe (no
   * mis-mint, no navigation) and re-pasting the product URL surfaces the Xtra
   * offer through resolution, which now expands short links itself — so this
   * branch is reachable only by a non-short marketing redirect or a fast tap.
   *
   * Temporary #2254 / GGC-332 exception: allowlisted shops on the parent
   * Involve 5031/103877 offer may proceed to parent mint. Other empty-Xtra
   * Shopee products stay fail-closed.
   */
  if (
    !isLiveXtraOffer(offer) &&
    goLinkProductRequiresXtraCoverage({
      brandToken: goLinkBrandTokenFromUrl(clickTarget),
      url: clickTarget,
      region: region ?? null,
    }) &&
    !allowsGoLinkParentProductMintDogfood({
      shopId: parseShopeeShopIdFromUrl(clickTarget),
      offer,
    })
  ) {
    trackAffiliateLinkFailed(null, {
      brandId,
      failureStage: "mint",
      failureReason: "product_not_covered",
    });
    return { attributed: false, reason: "product_not_covered" };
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
      ...detail,
    });
    return { attributed: true };
  }

  // #3130 — keyed on the Xtra row identity, not a client-held link: the API
  // loads the shop link and stamps the member tag (registerXtraClick).
  if (isLiveXtraOffer(offer) && offer.xtraShopId) {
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
      ...detail,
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
    source: affiliateMintSource(offer.source),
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
    ...detail,
  });
  return { attributed: true };
}
