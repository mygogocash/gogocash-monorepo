import type { GoLinkServerDecisionReason } from "@mobile/api/golinkPreview";

/**
 * What a GoGoLink click-out owes the member when the merchant did not open.
 *
 * #1390 — the two GoGoLink call sites used to read
 *
 *     if (!outcome?.attributed && outcome?.reason !== "terms_required") showToast(...)
 *
 * whose comment justified the exclusion with "the re-acceptance notice is
 * already on screen saying the actionable thing". That premise holds only until
 * the member taps "Not now": `LegalReacceptanceGate` short-circuits on
 * `dismissedRevision === revisionKey`, so the notice is gone. From then on a 428
 * opened nothing (#1369 made this path fail-closed, correctly), said nothing
 * (the toast was suppressed), and offered nothing — the member tapped Shop Now
 * and the screen went quiet. That is the same dead end #1398 removed from Shop
 * Detail, on the sibling path #1402 did not cover.
 *
 * Splitting the verdict out of the screens is the point, not a tidy-up. Both
 * call sites carried a byte-identical copy of that condition, which is exactly
 * how the two drifted from Shop Detail in the first place; a shared function
 * gives the contract test below one symbol to enforce at every site.
 *
 * `notice` keeps the existing toast for every other unattributed outcome. A 428
 * is the only failure here the member can clear themselves, so it is the only
 * one promoted to a wall — widening this to "every failure gets a wall" would
 * block click-outs that the member can do nothing about.
 */
export type GoLinkFailureRemedy =
  /** The merchant opened with attribution — say nothing. */
  | "none"
  /**
   * A 428 consent gate. Not retryable (#1359's verdict stands), but entirely
   * member-fixable, so the member gets the same failed-link screen Shop Detail
   * shows. Its one control, Go back, also asks the legal gate for the Terms
   * prompt (review of #6300, M1): nothing else on these screens can bring the
   * notice back for a member who tapped "Not now".
   */
  | "consent"
  /**
   * #1410 — the click target expanded to a Shopee product on an offer that
   * cannot preserve it. Not retryable and not member-fixable, so the generic
   * "Please try again" toast would be false; the member is owed the same
   * coverage explanation the result dialog shows for `product_not_covered`.
   */
  | "coverage"
  /** Anything else that lost attribution — the pre-existing toast. */
  | "notice";

/**
 * Structural on purpose: `GoLinkOpenOutcome` lives in `useGoLinkResolution`,
 * which the screens already import for `openGoLinkTracked`. Taking the shape
 * rather than the named type keeps this module free of that dependency, so the
 * hook is free to import the verdict later without a cycle.
 */
export function goLinkFailureRemedy(
  outcome: { attributed: boolean; reason?: string } | null | undefined,
): GoLinkFailureRemedy {
  // Attribution wins outright: a click-out that opened with the member's
  // identity owes them nothing, whatever diagnostic `reason` rides along.
  if (outcome?.attributed) return "none";
  if (outcome?.reason === "terms_required") return "consent";
  if (outcome?.reason === "product_not_covered") return "coverage";
  // #2254 — the server backstop for the same fact (`destination_mismatch` from
  // AFFILIATE_DESTINATION_UNVERIFIED on UNVERIFIED_PRODUCT_DEEPLINK_CAMPAIGNS).
  // #2269 carved it out of `offer_unavailable` so it could be counted
  // separately and gave it the same `mintFailureKind` / frozen-shop treatment,
  // but this third switch was missed: it fell through to the generic "Please
  // try again" notice, which is false for a static allowlist — retrying
  // reproduces it exactly. Same coverage explanation, no new copy.
  if (outcome?.reason === "destination_mismatch") return "coverage";
  // Includes `outcome == null` — a thrown or aborted click-out. The member was
  // never shown a consent gate, so naming one would invent a cause.
  return "notice";
}

/**
 * The name the consent wall puts in front of the member.
 *
 * `ShopRedirectOverlay` renders `brand` inside translated sentences ("…to shop
 * {brand}"), so this must be the display name, never `goLinkBrandId`'s opaque
 * `_id`/`offer_id`. Shared with the brand-name fallback the GoGoLink result
 * dialog already uses, so the wall names the same merchant the member just
 * confirmed in the dialog.
 *
 * Falls back to the generic noun rather than an empty string: an overlay
 * reading "Accept the updated Terms to shop " is worse than one that does not
 * name the merchant at all.
 */
export function goLinkConsentWallBrand(
  offer: { offer_name_display?: string; offer_name?: string } | null | undefined,
): string {
  return (
    offer?.offer_name_display?.trim() ||
    offer?.offer_name?.trim() ||
    "this shop"
  );
}

/** Every paste outcome that is neither loading nor a match. */
export type GoLinkResolutionFailureStatus =
  | "unmatched"
  | "product_not_covered"
  | "coverage_check_failed"
  | "link_unresolved";

/**
 * The words a failed paste shows, in English. Callers pass `title` and `body`
 * through `tc()`, so every string here needs an en/th/vi overlay entry.
 *
 * `retryable` says whether trying the same link again could work. The v2 sheet
 * uses it to pick the GoGoLink plate (retryable) or the neutral plate (a
 * verdict).
 */
export type GoLinkResolutionFailureCopy = {
  readonly title: string;
  readonly body: string | null;
  readonly retryable: boolean;
};

/**
 * #2587 slice 2 — the true reason, and the next step, for a paste that did not
 * match.
 *
 * `reason` is the server's `decision.reason`. It is present when the server
 * resolver flag is on and the server decided the paste. On the client path it
 * is absent except for a ShopeeFood link (#4951), and every other status keeps
 * the copy it has always had, so turning the flag off changes nothing else a
 * member sees.
 *
 * The client path puts three different facts under `unmatched`, and its one
 * sentence ("This store isn't supported by GoGoLink yet.") is true for only
 * one of them. The server tells them apart:
 *
 * - `no_catalog_match`: we know the store and it has no live offer. The
 *   verdict stands, and the next step is to pick a store that does earn.
 * - `no_brand_token`: we could not tell which store the link belongs to. The
 *   store may well be supported, so saying it is not would be false. The next
 *   step is a product or store page link.
 * - `invalid_url`: the paste is not a shop link at all (for example an IP
 *   host). The next step is to copy the full link again.
 * - `shopee_food_not_supported` (#4951): a ShopeeFood link. Its host reads as
 *   Shopee, but ShopeeFood is a separate programme a Shopee marketplace link
 *   cannot track, so nothing is minted. The client path sets this reason too,
 *   so both resolvers show the same words.
 *
 * The other three statuses already name their reason on either path, so the
 * server's reason does not change their copy:
 *
 * - `product_not_covered` (#1410): Shopee is supported, but this shop's
 *   products cannot be tracked. Not retryable.
 * - `coverage_check_failed` (#1410): the Xtra lookup failed. Coverage is
 *   unknown, not absent, so the copy is retryable.
 * - `link_unresolved` (#1410): a short link whose destination could not be
 *   found. It cannot be judged, so no rate is shown. Retryable.
 */
export function goLinkResolutionFailureCopy(
  status: GoLinkResolutionFailureStatus,
  reason?: GoLinkServerDecisionReason | null,
): GoLinkResolutionFailureCopy {
  switch (status) {
    case "unmatched":
      if (reason === "shopee_food_not_supported") {
        return {
          title: "ShopeeFood links aren't supported by GoGoLink yet.",
          body: "GoGoLink can't track cashback on ShopeeFood orders.",
          retryable: false,
        };
      }
      if (reason === "invalid_url") {
        return {
          title: "This doesn't look like a shop link.",
          body: "Copy the full link from the shop's app or website, then paste it again.",
          retryable: false,
        };
      }
      if (reason === "no_brand_token") {
        return {
          title: "We couldn't tell which store this link is from.",
          body: "Paste a link to a product or store page from the shop's app or website.",
          retryable: false,
        };
      }
      return {
        title: "This store isn't supported by GoGoLink yet.",
        body:
          reason === "no_catalog_match"
            ? "Browse shops in GoGoCash to find stores where you can earn cashback."
            : null,
        retryable: false,
      };
    case "product_not_covered":
      return {
        title: "Cashback isn't available for this shop's products yet.",
        body: "You can still buy it — you just won't earn cashback on this link.",
        retryable: false,
      };
    case "coverage_check_failed":
      return {
        title: "We couldn't check cashback for this link.",
        body: "Please close this and try again in a moment.",
        retryable: true,
      };
    case "link_unresolved":
      return {
        title: "We couldn't check where this link leads.",
        body: "Copy the link again and retry. Cashback can't be tracked without the destination.",
        retryable: true,
      };
    default: {
      const unreachable: never = status;
      return unreachable;
    }
  }
}
