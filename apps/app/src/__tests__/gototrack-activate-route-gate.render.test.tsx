import { createElement } from "react";
import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The gototrack/activate deeplink route is the ONLY gototrack route that does
// not render CustomerGoGoTrackScreen, so it never inherited that screen's
// rollout guard. A stale native notification (or a hand-crafted
// gogocash://gototrack/activate link) could therefore reach the activation path
// on a platform where the surface is hidden — which, on iOS, is every platform
// state until Apple approves DeviceActivity.

let isGoGoTrackEnabledValue = true;
vi.mock("@mobile/config/featureFlags", () => ({
  isGoGoTrackEnabled: () => isGoGoTrackEnabledValue,
}));

const activate = vi.hoisted(() => vi.fn(async () => ({ deeplink: "https://x" })));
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

const { default: GoGoTrackActivateRoute } = await import(
  "../../app/gototrack/activate"
);

afterEach(() => {
  isGoGoTrackEnabledValue = true;
  vi.clearAllMocks();
});

describe("gototrack/activate deeplink route > rollout gate", () => {
  it("given the surface is hidden > then it redirects out and never activates", () => {
    isGoGoTrackEnabledValue = false;

    render(createElement(GoGoTrackActivateRoute));

    expect(redirectSpy).toHaveBeenCalledWith("/profile");
    // The money path: a hidden surface must not mint a cashback activation.
    expect(ensureGoGoTrackPromptCoordinator).not.toHaveBeenCalled();
    expect(showNativePrompt).not.toHaveBeenCalled();
    expect(activateFromNative).not.toHaveBeenCalled();
    expect(activate).not.toHaveBeenCalled();
  });

  it("given the surface is enabled > then the activation path still runs", () => {
    isGoGoTrackEnabledValue = true;

    render(createElement(GoGoTrackActivateRoute));

    expect(redirectSpy).not.toHaveBeenCalled();
    expect(ensureGoGoTrackPromptCoordinator).toHaveBeenCalledOnce();
  });
});
