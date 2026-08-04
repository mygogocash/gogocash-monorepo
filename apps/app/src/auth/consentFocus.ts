import { Platform } from "react-native";

/**
 * Bringing the blocking legal-consent row into view after a refused social tap
 * (#1477).
 *
 * The social grid sits at the BOTTOM of the sign-in screen while the consent
 * rows sit above the primary action, so on a short viewport — or with the
 * keyboard up — the red highlight can land entirely off-screen. A highlight the
 * user cannot see is the same dead end we set out to remove.
 *
 * Mirrors `walletListFocus` / `homeSectionFocus`: web has a real anchor to
 * scroll to, native measures against the screen's ScrollView.
 */

/** Matches the privacy row's testID (RN Web → data-testid). */
export const LEGAL_CONSENT_ROW_TEST_ID = "legal-consent-row";
/** Matches the age attestation row's testID (RN Web → data-testid). */
export const AGE_ATTESTATION_ROW_TEST_ID = "age-attestation-row";

/**
 * Which consent row is actually blocking sign-in.
 *
 * Privacy wins when both are outstanding: it renders first, so scrolling to it
 * puts the age row and the prompt below it on screen too. Returns null when
 * nothing is blocking — callers must not scroll the user for no reason.
 */
export function resolveBlockingConsentTestId({
  ageAttested,
  privacyAccepted,
}: {
  ageAttested: boolean;
  privacyAccepted: boolean;
}): string | null {
  if (!privacyAccepted) {
    return LEGAL_CONSENT_ROW_TEST_ID;
  }
  if (!ageAttested) {
    return AGE_ATTESTATION_ROW_TEST_ID;
  }
  return null;
}

/**
 * Scroll the blocking consent row into view.
 *
 * Native callers pass a ScrollView.scrollTo fallback via `onNativeScroll` — same
 * signature as the two sibling helpers. Native anchors the consent BLOCK rather
 * than the individual row: the two rows are adjacent and ~64px each, so putting
 * the first one on screen necessarily brings the other and the prompt with it,
 * and it avoids needing a ref on a component that does not forward one.
 */
export function scrollBlockingConsentRowIntoView({
  ageAttested,
  onNativeScroll,
  privacyAccepted,
  reducedMotion = false,
}: {
  ageAttested: boolean;
  onNativeScroll?: () => void;
  privacyAccepted: boolean;
  reducedMotion?: boolean;
}): void {
  const testId = resolveBlockingConsentTestId({ ageAttested, privacyAccepted });
  if (!testId) {
    return;
  }

  if (Platform.OS === "web" && typeof document !== "undefined") {
    // The caller sets the error state and calls us in the same handler, so React
    // has not flushed yet. On the email sign-in phase the age row is only mounted
    // BY that render, so querying it here can miss. Fall back to the privacy row,
    // which is always mounted and sits directly above it — never fall through to
    // the native measure path, which does not belong on web.
    const node =
      document.querySelector(`[data-testid="${testId}"]`) ??
      document.querySelector(`[data-testid="${LEGAL_CONSENT_ROW_TEST_ID}"]`);
    if (node && "scrollIntoView" in node) {
      (node as HTMLElement).scrollIntoView({
        // A1 — reduce-motion users get the jump, not the glide. The two existing
        // focus helpers predate that rule and still hardcode "smooth".
        behavior: reducedMotion ? "auto" : "smooth",
        // `center` keeps the row AND the prompt underneath it on screen; `start`
        // would park the row against the top edge with the prompt below the fold.
        block: "center",
      });
      return;
    }
    return;
  }
  onNativeScroll?.();
}
