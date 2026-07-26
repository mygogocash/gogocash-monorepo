import type { AppOpenPopup, AppOpenPopupDuration } from "@gogocash/contracts";

import {
  APP_OPEN_POPUP_IMAGE_WIDTH,
  optimizedImageUrl,
} from "@mobile/api/optimizedImageUrl";
import { mobileShellLayout } from "@mobile/design/webDesignParity";

/**
 * Popup artwork is R2-hosted on the gogocash media zone, where admin uploads
 * are multi-megabyte originals. Routing through the Cloudflare transform is
 * mandatory here: this image loads on cold start, so an unoptimised original
 * would be the single heaviest byte cost of app launch.
 *
 * Desktop vs mobile artwork is picked by viewport against the SAME breakpoint
 * the home screen already switches its own layout on
 * (`mobileShellLayout.desktopBreakpoint`), so the artwork and the chrome around
 * it never disagree about which tier the user is on.
 *
 * `""` means "no artwork of this kind" per the contract, so each side falls
 * back to the other. A popup with neither resolves to `""` and is not rendered.
 */
export function resolveAppOpenPopupImageUri(
  popup: AppOpenPopup,
  viewportWidth: number,
): string {
  const isDesktop = viewportWidth >= mobileShellLayout.desktopBreakpoint;
  const preferred = isDesktop ? popup.imageDesktop : popup.imageMobile;
  const fallback = isDesktop ? popup.imageMobile : popup.imageDesktop;

  const source = preferred.trim() || fallback.trim();
  if (!source) {
    return "";
  }

  return (
    optimizedImageUrl(source, { width: APP_OPEN_POPUP_IMAGE_WIDTH }) ?? source
  );
}

const AUTO_DISMISS_MS: Record<AppOpenPopupDuration, number | null> = {
  "3": 3_000,
  "5": 5_000,
  until_close: null,
};

/** Milliseconds until auto-dismiss, or `null` when the user must close it. */
export function appOpenPopupAutoDismissMs(
  duration: AppOpenPopupDuration,
): number | null {
  return AUTO_DISMISS_MS[duration];
}
