import { Linking, Platform } from "react-native";

import { safeHttpUrl } from "@mobile/api/safeHttpUrl";

/**
 * The one navigation primitive on the affiliate click-out money path (#1405).
 *
 * WHY THIS EXISTS
 * ---------------
 * `Linking.openURL` is a `window.open` on web (react-native-web's
 * `exports/Linking/index.js` — `window.open(urlToOpen, target, 'noopener')`),
 * and its return value is discarded. `window.open` returns `null` when the
 * browser blocks the popup; it does NOT throw. So `openURL` RESOLVES for a
 * blocked popup, and the caller's `catch` never runs — a member who never
 * reached the merchant was recorded as a successful `affiliate_link_opened`.
 *
 * WebKit only grants `window.open` inside the synchronous gesture handler.
 * Every click-out here opens *after* an awaited server mint, so transient
 * activation is always gone by then: on iOS Safari the popup is blocked ~100%
 * of the time. Telemetry matched — 30 days with zero `open_url_failed`, 17
 * rapid-tap bursts, all Mobile Safari, and no `$pageleave` after any "open".
 *
 * WHY SAME-TAB, NOT A PRE-OPENED PLACEHOLDER
 * ------------------------------------------
 * Two reasons, either one sufficient:
 *
 * 1. Security. Per the HTML spec `window.open` returns `null` when `noopener`
 *    is set — *including on success*. To get a usable handle back you must drop
 *    `noopener`, which hands the merchant document a live `window.opener`
 *    back-reference into our origin on a money path (reverse tabnabbing).
 *    Clearing `handle.opener` from the opener side is not a reliable
 *    cross-origin mitigation. That trades an attribution bug for a security
 *    regression.
 * 2. Top-level same-tab navigation needs no transient activation at all, so it
 *    removes the failure class instead of detecting it — and it works from a
 *    non-gesture context, which the post-login resume effect depends on.
 *
 * Same reasoning the repo already applied at `auth/firebaseSocialAuth.ts`
 * (`shouldPreferFirebaseRedirect`, #990): when WebKit will not let us open a
 * window from an async continuation, navigate the current tab instead.
 *
 * FAIL-CLOSED
 * -----------
 * This helper never mints and never decides. It is called only with a
 * destination the caller has already proven is a minted, attributable link. It
 * opens nothing on the failure paths, so there is no tab, window, or pending
 * navigation to clean up when a mint fails.
 */

/**
 * Why a navigation attempt did not happen.
 *
 * A missing navigable window is a build/environment fault affecting every web
 * member, not a one-off browser refusal. Keep it out of the open failure bucket
 * so observability does not collapse two different incident classes.
 */
export type OpenTrackedDestinationFailure =
  | "invalid_url"
  | "no_window"
  | "open_url_failed";

/** Outcome of one navigation attempt. Never throws; the caller must report. */
export type OpenTrackedDestinationOutcome =
  | { ok: true; method: "external" | "web_same_tab" }
  | {
      ok: false;
      reason: OpenTrackedDestinationFailure;
      /** Original failure retained for error tracking while fingerprints stay stable. */
      cause?: unknown;
    };

/**
 * Minimal shape of `window` this helper needs. Injected so unit tests exercise
 * the real branch without stubbing globals, mirroring the argument-default
 * style of `shouldPreferFirebaseRedirect`.
 */
export type NavigableWindow = { location: Pick<Location, "assign"> };

function resolveWindow(): NavigableWindow | null {
  const candidate: unknown = globalThis.window;
  if (!candidate || typeof candidate !== "object") return null;
  const { location } = candidate as { location?: unknown };
  if (!location || typeof location !== "object") return null;
  if (typeof (location as { assign?: unknown }).assign !== "function") {
    return null;
  }
  return candidate as NavigableWindow;
}

/**
 * Navigate the member to an already-minted affiliate destination.
 *
 * - Web: same-tab `location.assign`. Never `window.open`.
 * - Native: `Linking.openURL` — unchanged semantics; RN native has no popup
 *   blocker, so only the web path was broken.
 */
export async function openTrackedDestination(
  destination: string,
  deps: { win?: NavigableWindow | null } = {},
): Promise<OpenTrackedDestinationOutcome> {
  const safe = safeHttpUrl(destination);
  if (!safe) return { ok: false, reason: "invalid_url" };

  if (Platform.OS !== "web") {
    try {
      await Linking.openURL(safe);
      return { ok: true, method: "external" };
    } catch (error) {
      // Not swallowed: the typed outcome obliges the caller to emit
      // affiliate_link_failed + a handled exception.
      return { ok: false, reason: "open_url_failed", cause: error };
    }
  }

  const win = deps.win === undefined ? resolveWindow() : deps.win;
  if (!win) return { ok: false, reason: "no_window" };
  try {
    // Returns synchronously; the unload it schedules is asynchronous, so the
    // caller's telemetry capture still runs.
    win.location.assign(safe);
    return { ok: true, method: "web_same_tab" };
  } catch (error) {
    // e.g. SecurityError from a sandboxed/framed top-level navigation.
    return { ok: false, reason: "open_url_failed", cause: error };
  }
}
