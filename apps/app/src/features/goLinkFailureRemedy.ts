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
   * member-fixable, so the member gets the same wall Shop Detail shows: the
   * cause named, and a control that re-opens the Terms prompt.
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
