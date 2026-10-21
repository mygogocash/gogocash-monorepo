import {
  hasGoLinkProductPreview,
  type GoLinkProductPreview,
  type GoLinkServerDecisionReason,
} from "@mobile/api/golinkPreview";
import { resolveOfferMediaUrl } from "@mobile/api/mediaUrl";
import { resolvePublicOfferLogo } from "@mobile/api/offerLogo";
import { BRAND_LOGO_IMAGE_WIDTH } from "@mobile/api/optimizedImageUrl";
import { getGoLinkSourceHost } from "@mobile/features/golink";
import type { GoLinkOfferLike } from "@mobile/features/golinkResolve";
import type { GoLinkResolutionState } from "@mobile/features/useGoLinkResolution";

/*
 * What the v2 GoGoLink link-preview sheet shows, derived from the same inputs
 * and the same pure helpers as the legacy GoLinkResultDialog in
 * CustomerGoLinkScreen. The derivations below mirror that dialog line by line
 * (source host, matched offer, merchant logo, product preview, title, image,
 * price), so the two presentations cannot disagree about what was matched.
 *
 * The cashback rate is never computed here: it is whatever the screen's own
 * formatter returns for the matched offer, passed through untouched. The
 * model carries no copy; the view maps each kind and status to its words.
 */

/** Everything the derivation reads. The result sheet's props satisfy it. */
export type GoLinkResultV2Input = {
  readonly href: string;
  /** False only in fixtures mode, which shows the illustrative demo. */
  readonly live: boolean;
  readonly match: GoLinkResolutionState;
  readonly productPreview: GoLinkProductPreview;
  readonly apiUrl: string;
  /** The screen's rate formatter; its output is shown verbatim, null shows no figure. */
  readonly formatCashbackLabel: (offer: GoLinkOfferLike) => string | null;
};

/**
 * Every resolution outcome that is neither loading nor a match. Each gets its
 * own honest copy (#1410); none advertises a rate. A status added to the
 * resolution state lands here, and the view's exhaustive switch then refuses
 * to compile until it has words for it.
 */
export type GoLinkResultV2NoticeStatus = Exclude<
  GoLinkResolutionState["status"],
  "loading" | "matched"
>;

export type GoLinkResultV2 =
  | { readonly kind: "loading" }
  | {
      readonly kind: "notice";
      readonly status: GoLinkResultV2NoticeStatus;
      /** #2587 slice 2 — the server's reason; absent on the client path. */
      readonly reason?: GoLinkServerDecisionReason;
      readonly sourceHost: string;
    }
  | {
      readonly kind: "matched";
      readonly sourceHost: string;
      readonly href: string;
      readonly productTitle: string;
      readonly productImageUri: string | undefined;
      readonly merchantLogoUri: string | undefined;
      readonly merchantName: string;
      readonly productPriceLabel: string | null;
      /**
       * The screen formatter's output for the matched offer, untouched. Null
       * when the offer has no member rate (#3129): the card shows no figure.
       */
      readonly cashbackLabel: string | null;
    }
  | { readonly kind: "demo"; readonly sourceHost: string }
  /** Live and "matched" with no offer: legacy shows only its close button. */
  | { readonly kind: "empty" };

/** The kinds that show the rate card, the disclaimer and Shop Now (legacy showShopActions). */
export function goLinkResultV2ShowsShopActions(result: GoLinkResultV2): boolean {
  return result.kind === "matched" || result.kind === "demo";
}

export function deriveGoLinkResultV2(input: GoLinkResultV2Input): GoLinkResultV2 {
  const { apiUrl, formatCashbackLabel, href, live, match, productPreview } = input;
  const sourceHost = getGoLinkSourceHost(productPreview.resolvedUrl || href);
  const matchedOffer = live && match.status === "matched" ? match.offer : null;

  if (!live) {
    return { kind: "demo", sourceHost };
  }
  if (match.status === "loading") {
    return { kind: "loading" };
  }
  if (match.status !== "matched") {
    return match.reason
      ? { kind: "notice", reason: match.reason, sourceHost, status: match.status }
      : { kind: "notice", sourceHost, status: match.status };
  }
  if (!matchedOffer) {
    return { kind: "empty" };
  }

  const merchantLogoUri = resolveOfferMediaUrl(resolvePublicOfferLogo(matchedOffer), apiUrl, {
    width: BRAND_LOGO_IMAGE_WIDTH,
  });
  const showProductPreview = Boolean(matchedOffer && hasGoLinkProductPreview(productPreview));
  const productTitle =
    (showProductPreview && productPreview.title?.trim()) ||
    matchedOffer.offer_name_display?.trim() ||
    matchedOffer.offer_name ||
    "";
  const productImageUri =
    showProductPreview && productPreview.imageUrl?.trim()
      ? productPreview.imageUrl.trim()
      : undefined;
  const productPriceLabel =
    showProductPreview && productPreview.price?.trim() ? productPreview.price.trim() : null;

  return {
    cashbackLabel: formatCashbackLabel(matchedOffer),
    href,
    kind: "matched",
    merchantLogoUri,
    merchantName: matchedOffer.offer_name_display ?? matchedOffer.offer_name ?? "",
    productImageUri,
    productPriceLabel,
    productTitle,
    sourceHost,
  };
}
