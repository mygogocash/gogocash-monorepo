import { getAnalyticsLocale } from "@mobile/analytics/analyticsAmbient";
import { isIosLiveActivityEnabled } from "@mobile/config/featureFlags";
import { Platform } from "react-native";

import {
  bindDefaultClickoutLiveActivityLoader,
  startClickoutLiveActivity,
} from "./clickoutLiveActivityBridge";
import {
  buildClickoutLiveActivityProps,
  clickoutDeepLinkUrl,
  DEFAULT_TRACKING_DAYS,
  type ClickoutOpenMethod,
} from "./clickoutSession";
import {
  trackLiveActivityBlocked,
  trackLiveActivityStarted,
  type LiveActivityBlockedReason,
} from "./clickoutLiveActivityTelemetry";

/**
 * The one entry point that turns a successful affiliate click-out into a Live
 * Activity.
 *
 * WHY IT HANGS OFF `trackAffiliateLinkOpened`
 * -------------------------------------------
 * That helper has exactly four non-test call sites, every one of them inside
 * the `outcome.ok` branch of `openTrackedDestination` — "the one navigation
 * primitive on the affiliate click-out money path". Hooking there covers Shop
 * Detail, GoLink, manual activation and Xtra clicks at once, with no call-site
 * edits, and it is structurally impossible to show a card over a click-out
 * that failed. Hooking the individual screens instead would mean four places
 * to keep in sync and four chances to show a card over a failed mint.
 *
 * `brandName` is already in scope at all four sites via `shopActivationDetail`
 * / `goLinkActivationDetail`, so nothing new has to be threaded through.
 *
 * Locale comes from `getAnalyticsLocale()` rather than `useCopy()` because this
 * runs outside React. That module is deliberately free of React and Expo
 * imports and is written by LocaleProvider, so it is readable from here.
 *
 * NEVER THROWS. See the bridge for why: this is the money path.
 */
export function notifyClickoutForLiveActivity(args: {
  brandId: string;
  brandName?: string;
  openMethod: ClickoutOpenMethod;
  cashbackRate?: string;
  trackingDays?: number;
  confirmDays?: number;
}): void {
  try {
    // Why the card did not appear is the useful signal: it separates "the
    // gates are working" from "the feature is silently broken". Resolved
    // before building props so each gate reports itself.
    const blockedReason: LiveActivityBlockedReason | null =
      Platform.OS !== "ios"
        ? "not_ios"
        : !isIosLiveActivityEnabled()
          ? "feature_disabled"
          : args.openMethod !== "external"
            ? "unsupported_surface"
            : !args.brandName?.trim()
              ? "missing_brand"
              : null;

    if (blockedReason) {
      // Off-iOS is the overwhelmingly common case (every Android and web
      // click-out); emitting it would swamp the project for no insight.
      if (blockedReason !== "not_ios") {
        trackLiveActivityBlocked({
          brandId: args.brandId,
          blockedReason,
        });
      }
      return;
    }

    const props = buildClickoutLiveActivityProps({
      brandId: args.brandId,
      brandName: args.brandName ?? "",
      openMethod: args.openMethod,
      locale: getAnalyticsLocale(),
      platformOS: Platform.OS,
      enabled: isIosLiveActivityEnabled(),
      trackingDays: args.trackingDays,
      confirmDays: args.confirmDays,
      cashbackRate: args.cashbackRate,
    });

    if (!props) {
      // The gates above already covered every known refusal, so reaching here
      // means the pure builder disagreed with them — worth seeing.
      trackLiveActivityBlocked({
        brandId: args.brandId,
        blockedReason: "start_failed",
      });
      return;
    }

    bindDefaultClickoutLiveActivityLoader();
    startClickoutLiveActivity(props, clickoutDeepLinkUrl(args.brandId));
    trackLiveActivityStarted({
      brandId: args.brandId,
      openMethod: args.openMethod,
      trackingDays: args.trackingDays ?? DEFAULT_TRACKING_DAYS,
      locale: getAnalyticsLocale(),
    });
  } catch {
    // A Lock Screen card is cosmetic; the click-out it decorates is not.
  }
}
