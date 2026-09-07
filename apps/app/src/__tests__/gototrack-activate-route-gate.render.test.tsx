import { createElement } from "react";
import { render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The gototrack/activate deeplink route is the ONLY gototrack route that does
// not render CustomerGoGoTrackScreen, so it never inherited that screen's
// rollout guard. A stale native notification (or a hand-crafted
// gogocash://gototrack/activate link) could therefore reach the activation path
// on a platform where the surface is hidden — which, on iOS, is every platform
// state until Apple approves DeviceActivity.

let goGoTrackModeValue: "hidden" | "catalog" | "automatic" = "automatic";
vi.mock("@mobile/config/featureFlags", () => ({
  getGoGoTrackMode: () => goGoTrackModeValue,
}));

const activate = vi.hoisted(() =>
  vi.fn(async () => ({ deeplink: "https://x" })),
);
vi.mock("@mobile/gototrack/useGoGoTrackApi", () => ({
  useGoGoTrackApi: () => ({ activate }),
}));

const showNativePrompt = vi.hoisted(() => vi.fn());
const activateFromNative = vi.hoisted(() => vi.fn(async () => undefined));
const ensureGoGoTrackPromptCoordinator = vi.hoisted(() =>
  vi.fn(() => ({ showNativePrompt, activateFromNative })),
);
vi.mock("@mobile/gototrack/promptBridge", async () => {
  const actual = await vi.importActual<
    typeof import("@mobile/gototrack/promptBridge")
  >("@mobile/gototrack/promptBridge");
  return { ...actual, ensureGoGoTrackPromptCoordinator };
});

const routerReplace = vi.hoisted(() => vi.fn());
const redirectSpy = vi.hoisted(() => vi.fn());
// #2379 — the route clears the served native prompt on arrival.
const dismissPromptNotification = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@mobile/gototrack/detectorInstance", () => ({
  gototrackDetector: { dismissPromptNotification },
}));
vi.mock("expo-router", () => ({
  router: { replace: routerReplace },
  Redirect: (props: { href: string }) => {
    redirectSpy(props.href);
    return null;
  },
  useLocalSearchParams: () => ({
    merchantId: "shopee-th",
    offerId: "42",
    networkMerchantId: "7",
    packageName: "com.shopee.th",
  }),
}));

const { default: GoGoTrackActivateRoute } =
  await import("../../app/gototrack/activate");

afterEach(() => {
  goGoTrackModeValue = "automatic";
  vi.clearAllMocks();
});

describe("gototrack/activate deeplink route > rollout gate", () => {
  it("given the surface is hidden > then it redirects out and never activates", async () => {
    goGoTrackModeValue = "hidden";

    render(createElement(GoGoTrackActivateRoute));

    expect(redirectSpy).toHaveBeenCalledWith("/profile");
    // The money path: a hidden surface must not mint a cashback activation.
    expect(ensureGoGoTrackPromptCoordinator).not.toHaveBeenCalled();
    expect(showNativePrompt).not.toHaveBeenCalled();
    expect(activateFromNative).not.toHaveBeenCalled();
    expect(activate).not.toHaveBeenCalled();
    // …but the stale prompt that deeplinked here is still cleared.
    await waitFor(() => expect(dismissPromptNotification).toHaveBeenCalled());
  });

  it("given catalog-only mode > redirects to the catalog and never activates", () => {
    goGoTrackModeValue = "catalog";

    render(createElement(GoGoTrackActivateRoute));

    expect(redirectSpy).toHaveBeenCalledWith("/gototrack");
    expect(ensureGoGoTrackPromptCoordinator).not.toHaveBeenCalled();
    expect(activateFromNative).not.toHaveBeenCalled();
  });

  it("given automatic mode > then the activation path still runs", async () => {
    goGoTrackModeValue = "automatic";

    render(createElement(GoGoTrackActivateRoute));

    expect(redirectSpy).not.toHaveBeenCalled();
    expect(ensureGoGoTrackPromptCoordinator).toHaveBeenCalledOnce();
    await waitFor(() => expect(dismissPromptNotification).toHaveBeenCalled());
  });
});
