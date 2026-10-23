import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const useGoGoTrackApiMock = vi.fn<() => GoGoTrackHookApi | null>(() => null);

vi.mock("@mobile/gototrack/useGoGoTrackApi", () => ({
  useGoGoTrackApi: () => useGoGoTrackApiMock(),
}));

/**
 * #973 — the banner now feeds the detection runner an allowlist of enabled
 * merchant packages, and the runner uploads nothing outside it. These cases are
 * about the activation nudge rather than catalogue plumbing, so the catalogue is
 * stubbed here; the filter itself is covered behaviourally in
 * gototrack-detection-runner.test.ts, and the banner-level fail-closed case is
 * pinned at the bottom of this file.
 *
 * Stubbed rather than served for real because these cases call `render()`
 * directly and therefore skip the render harness's QueryClientProvider that the
 * real hook's `useQuery` depends on.
 */
const merchantPackagesMock = vi.fn<() => string[]>(() => ["com.shopee.th"]);

vi.mock("@mobile/gototrack/useGoGoTrackMerchants", () => ({
  useGoGoTrackMerchants: () => ({
    loading: false,
    merchant: null,
    merchants: merchantPackagesMock().map((androidPackage) => ({
      id: androidPackage,
      name: androidPackage,
      enabled: true,
      androidPackages: [androidPackage],
      domains: [],
    })),
  }),
}));

import { ApiError } from "@mobile/api/client";
import { toastErrorMessages } from "@mobile/i18n/toastMessages";
import type { GoGoTrackDetector } from "@mobile/gototrack/detector";
import { GoGoTrackDetectionBanner } from "@mobile/gototrack/GoGoTrackDetectionBanner";
import { haptics } from "@mobile/lib/haptics";
import {
  configureGoGoTrackPromptCoordinator,
  resetGoGoTrackPromptCoordinatorForTests,
} from "@mobile/gototrack/promptCoordinatorInstance";
import type { GoGoTrackHookApi } from "@mobile/gototrack/useGoGoTrack";

function detector(pkg: string | null): GoGoTrackDetector {
  return {
    isAndroidSupported: () => true,
    hasUsageAccessPermission: vi.fn(async () => true),
    openUsageAccessSettings: vi.fn(async () => undefined),
    hasNotificationListenerPermission: vi.fn(async () => false),
    openNotificationListenerSettings: vi.fn(async () => undefined),
    getCurrentForegroundPackage: vi.fn(async () => pkg),
    startDetection: vi.fn(async () => undefined),
    stopDetection: vi.fn(async () => undefined),
  };
}

describe("GoGoTrackDetectionBanner (render)", () => {
  it("authed api > given useGoGoTrackApi resolves after mount > then polls with the live api", async () => {
    const detect = vi.fn(async () => ({
      matched: true,
      merchantId: "shopee",
      merchantName: "Shopee",
      offerId: 101,
      networkMerchantId: 201,
      recommendedAction: "activate" as const,
    }));
    useGoGoTrackApiMock.mockReturnValueOnce(null).mockReturnValue({
      detect,
      activate: vi.fn(async () => ({
        activationEventId: "e1",
        deeplink: "https://track.gogocash.co/shopee",
      })),
    });

    const { rerender } = render(
      createElement(GoGoTrackDetectionBanner, {
        detector: detector("com.shopee.th"),
        openUrl: vi.fn(),
      }),
    );

    expect(screen.queryByText("Activate cashback")).toBeNull();

    rerender(
      createElement(GoGoTrackDetectionBanner, {
        detector: detector("com.shopee.th"),
        openUrl: vi.fn(),
      }),
    );

    expect(await screen.findByText("Activate cashback")).toBeTruthy();
    expect(detect).toHaveBeenCalled();
  });

  it("matched detection > shows the activate nudge and opens the deeplink", async () => {
    const api: GoGoTrackHookApi = {
      detect: vi.fn(async () => ({
        matched: true,
        merchantId: "shopee",
        merchantName: "Shopee",
        offerId: 101,
        networkMerchantId: 201,
        recommendedAction: "activate" as const,
      })),
      activate: vi.fn(async () => ({
        activationEventId: "e1",
        deeplink: "https://track.gogocash.co/shopee",
      })),
    };
    const openUrl = vi.fn();

    await act(async () => {
      render(
        createElement(GoGoTrackDetectionBanner, {
          detector: detector("com.shopee.th"),
          api,
          openUrl,
        }),
      );
    });

    const button = await screen.findByText("Activate cashback");
    const activationButton = screen.getByTestId("gototrack-activate-cashback-button");
    expect(screen.getByLabelText("Activate cashback for Shopee")).toBe(activationButton);
    expect(activationButton.getAttribute("role")).toBe("button");

    await act(async () => {
      fireEvent.click(button);
    });

    await waitFor(() => expect(api.activate).toHaveBeenCalled());
    expect(openUrl).toHaveBeenCalledWith("https://track.gogocash.co/shopee");
    await waitFor(() => expect(screen.queryByText("Activate cashback")).toBeNull());
  });

  it("no match > renders nothing", async () => {
    const api: GoGoTrackHookApi = { detect: vi.fn(async () => ({ matched: false })) };

    await act(async () => {
      render(
        createElement(GoGoTrackDetectionBanner, {
          detector: detector("com.unknown.app"),
          api,
          openUrl: vi.fn(),
        }),
      );
    });

    expect(screen.queryByText("Activate cashback")).toBeNull();
  });
});

describe("GoGoTrackDetectionBanner incomplete activation matches", () => {
  it("matched detection > given activation fields are missing > shows activation failure instead of a dead button", async () => {
    const api: GoGoTrackHookApi = {
      detect: vi.fn(async () => ({
        matched: true,
        merchantId: "shopee",
        merchantName: "Shopee",
        recommendedAction: "activate" as const,
      })),
      activate: vi.fn(),
    };
    const openUrl = vi.fn();

    render(
      createElement(GoGoTrackDetectionBanner, {
        api,
        detector: detector("com.shopee.th"),
        openUrl,
      })
    );

    await act(async () => {});
    const button = await screen.findByText("Activate cashback");
    await act(async () => {
      fireEvent.click(button);
    });

    expect(api.activate).not.toHaveBeenCalled();
    expect(openUrl).not.toHaveBeenCalled();
    expect(await screen.findByText(toastErrorMessages.cashbackActivationFailed)).toBeTruthy();
  });
});

describe("GoGoTrackDetectionBanner prompt coordinator subscription", () => {
  beforeEach(() => {
    resetGoGoTrackPromptCoordinatorForTests();
  });

  it("matched detection > given native prompt becomes active > then hides banner without repolling", async () => {
    const api: GoGoTrackHookApi = {
      detect: vi.fn(async () => ({
        matched: true,
        merchantId: "shopee",
        merchantName: "Shopee",
        offerId: 101,
        networkMerchantId: 201,
        detectionEventId: "det-1",
        recommendedAction: "activate" as const,
      })),
      activate: vi.fn(),
    };
    const coordinator = configureGoGoTrackPromptCoordinator({ activate: vi.fn() });

    await act(async () => {
      render(
        createElement(GoGoTrackDetectionBanner, {
          detector: detector("com.shopee.th"),
          api,
          openUrl: vi.fn(),
        }),
      );
    });

    expect(await screen.findByText("Activate cashback")).toBeTruthy();

    act(() => {
      coordinator.showNativePrompt({
        packageName: "com.shopee.th",
        detectionEventId: "det-1",
        merchantId: "shopee",
        merchantName: "Shopee",
        offerId: 101,
        networkMerchantId: 201,
      });
    });

    expect(screen.queryByText("Activate cashback")).toBeNull();
  });

  it("matched detection > given native prompt dismissed > then shows banner again", async () => {
    const api: GoGoTrackHookApi = {
      detect: vi.fn(async () => ({
        matched: true,
        merchantId: "shopee",
        merchantName: "Shopee",
        offerId: 101,
        networkMerchantId: 201,
        detectionEventId: "det-1",
        recommendedAction: "activate" as const,
      })),
      activate: vi.fn(),
    };
    const coordinator = configureGoGoTrackPromptCoordinator({ activate: vi.fn() });
    const payload = {
      packageName: "com.shopee.th",
      detectionEventId: "det-1",
      merchantId: "shopee",
      merchantName: "Shopee",
      offerId: 101,
      networkMerchantId: 201,
    };

    await act(async () => {
      render(
        createElement(GoGoTrackDetectionBanner, {
          detector: detector("com.shopee.th"),
          api,
          openUrl: vi.fn(),
        }),
      );
    });

    expect(await screen.findByText("Activate cashback")).toBeTruthy();

    act(() => {
      coordinator.showNativePrompt(payload);
    });
    expect(screen.queryByText("Activate cashback")).toBeNull();

    act(() => {
      coordinator.dismissFromNative(payload);
    });
    expect(await screen.findByText("Activate cashback")).toBeTruthy();
  });
});

describe("GoGoTrackDetectionBanner activation failures", () => {
  it("matched detection > given activation rejects > does not open a stale deeplink", async () => {
    const activate = vi
      .fn()
      .mockRejectedValueOnce(new Error("Unauthorized"))
      .mockResolvedValueOnce({
        activationEventId: "e2",
        deeplink: "https://track.gogocash.co/retry",
      });
    const api: GoGoTrackHookApi = {
      detect: vi.fn(async () => ({
        matched: true,
        merchantId: "shopee",
        merchantName: "Shopee",
        offerId: 101,
        networkMerchantId: 201,
        recommendedAction: "activate" as const,
      })),
      activate,
    };
    const openUrl = vi.fn();

    render(
      createElement(GoGoTrackDetectionBanner, {
        api,
        detector: detector("com.shopee.th"),
        openUrl,
      })
    );

    await act(async () => {});
    const button = await screen.findByText("Activate cashback");
    await act(async () => {
      fireEvent.click(button);
    });

    expect(api.activate).toHaveBeenCalledTimes(1);
    expect(openUrl).not.toHaveBeenCalled();
    expect(await screen.findByText(toastErrorMessages.cashbackActivationFailed)).toBeTruthy();

    await act(async () => {
      fireEvent.click(button);
    });

    expect(api.activate).toHaveBeenCalledTimes(2);
    expect(openUrl).toHaveBeenCalledWith("https://track.gogocash.co/retry");
    expect(screen.queryByText(toastErrorMessages.cashbackActivationFailed)).toBeNull();
  });

  it("matched detection > given activation rejects with an ApiError > shows the localized copy, never the raw upstream text", async () => {
    // Regression: the catch block rendered `error.message` verbatim, so an upstream failure like
    // "Request failed with status 500" leaked into the on-screen banner. It must show the already-
    // localized activation-failure copy instead — never the raw status string.
    const rawUpstream = "Request failed with status 500";
    const activate = vi.fn().mockRejectedValue(new ApiError(rawUpstream, 500));
    const api: GoGoTrackHookApi = {
      detect: vi.fn(async () => ({
        matched: true,
        merchantId: "shopee",
        merchantName: "Shopee",
        offerId: 101,
        networkMerchantId: 201,
        recommendedAction: "activate" as const,
      })),
      activate,
    };

    render(
      createElement(GoGoTrackDetectionBanner, {
        api,
        detector: detector("com.shopee.th"),
        openUrl: vi.fn(),
      })
    );

    await act(async () => {});
    const button = await screen.findByText("Activate cashback");
    await act(async () => {
      fireEvent.click(button);
    });

    expect(await screen.findByText(toastErrorMessages.cashbackActivationFailed)).toBeTruthy();
    expect(screen.queryByText(rawUpstream)).toBeNull();
  });

  it("activation in flight > ignores rapid duplicate taps until the request settles", async () => {
    type ActivateFn = NonNullable<GoGoTrackHookApi["activate"]>;
    let resolveActivation!: (value: Awaited<ReturnType<ActivateFn>>) => void;
    const activationPromise = new Promise<Awaited<ReturnType<ActivateFn>>>((resolve) => {
      resolveActivation = resolve;
    });
    const activate = vi.fn(() => activationPromise);
    const api: GoGoTrackHookApi = {
      detect: vi.fn(async () => ({
        matched: true,
        merchantId: "shopee",
        merchantName: "Shopee",
        offerId: 101,
        networkMerchantId: 201,
        detectionEventId: "e3",
        recommendedAction: "activate" as const,
      })),
      activate,
    };
    const openUrl = vi.fn();

    await act(async () => {
      render(
        createElement(GoGoTrackDetectionBanner, {
          detector: detector("com.shopee.th"),
          api,
          openUrl,
        }),
      );
    });

    await screen.findByText("Cashback available");

    const button = screen.getByText("Activate cashback");
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
    });

    expect(activate).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Activating cashback")).toBeTruthy();

    await act(async () => {
      resolveActivation({
        activationEventId: "activation-3",
        deeplink: "https://track.gogocash.co/shopee",
      });
      await activationPromise;
    });

    await waitFor(() => expect(openUrl).toHaveBeenCalledWith("https://track.gogocash.co/shopee"));
  });
});

/**
 * #973 — the banner-level proof that the guardrail fails CLOSED. If the merchant
 * catalogue is empty, whether because it is still loading or because its fetch
 * failed, the runner must upload nothing: detecting no merchant is a recoverable
 * product gap, while uploading an unbounded log of which apps a member opens is
 * not, and it would make the store privacy contract and the Play
 * restricted-permission declaration untrue.
 */
describe("GoGoTrackDetectionBanner merchant allowlist (#973)", () => {
  it("given an empty merchant catalogue > then no foreground package is uploaded", async () => {
    merchantPackagesMock.mockReturnValueOnce([]).mockReturnValue([]);
    const detect = vi.fn(async () => ({ matched: false }));
    useGoGoTrackApiMock.mockReturnValue({ detect });

    render(
      createElement(GoGoTrackDetectionBanner, {
        detector: detector("com.shopee.th"),
        openUrl: vi.fn(),
      }),
    );

    // Give the mount effect's start + poll a chance to run before asserting the
    // negative, so this cannot pass merely by racing the poll.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(detect).not.toHaveBeenCalled();
    expect(screen.queryByText("Activate cashback")).toBeNull();

    merchantPackagesMock.mockReturnValue(["com.shopee.th"]);
  });

  it("given the catalogue arrives after the page's first check > then the shop just opened is checked once it loads", async () => {
    // Page-open race: the first check ran while the catalogue was loading, so
    // the allowlist was empty and the shop the member just left was dropped;
    // nothing checked again until the app next came to the foreground.
    merchantPackagesMock.mockReturnValue([]);
    const detect = vi.fn(async () => ({
      matched: true,
      merchantId: "shopee",
      merchantName: "Shopee",
      offerId: 101,
      networkMerchantId: 201,
      recommendedAction: "activate" as const,
    }));
    useGoGoTrackApiMock.mockReturnValue({ detect, activate: vi.fn() });
    const phone = detector("com.shopee.th");

    const { rerender } = render(createElement(GoGoTrackDetectionBanner, { detector: phone, openUrl: vi.fn() }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(detect).not.toHaveBeenCalled();

    merchantPackagesMock.mockReturnValue(["com.shopee.th"]);
    rerender(createElement(GoGoTrackDetectionBanner, { detector: phone, openUrl: vi.fn() }));

    expect(await screen.findByText("Activate cashback")).toBeTruthy();
    expect(detect).toHaveBeenCalledTimes(1);
  });
});

describe("GoGoTrackDetectionBanner haptics (haptic language, 2026-10-24)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function shopeeApi(activate: GoGoTrackHookApi["activate"]): GoGoTrackHookApi {
    return {
      detect: vi.fn(async () => ({
        matched: true,
        merchantId: "shopee",
        merchantName: "Shopee",
        offerId: 101,
        networkMerchantId: 201,
        recommendedAction: "activate" as const,
      })),
      activate,
    };
  }

  async function tapActivate(api: GoGoTrackHookApi, openUrl = vi.fn()) {
    render(createElement(GoGoTrackDetectionBanner, { api, detector: detector("com.shopee.th"), openUrl }));
    await act(async () => {});
    const button = await screen.findByText("Activate cashback");
    await act(async () => {
      fireEvent.click(button);
    });
    return openUrl;
  }

  it("activation fails > the tap is a press, and the failure answers back (it used to appear silently)", async () => {
    const moment = vi.spyOn(haptics, "moment").mockResolvedValue();

    await tapActivate(shopeeApi(vi.fn().mockRejectedValueOnce(new Error("Unauthorized"))));

    expect(await screen.findByText(toastErrorMessages.cashbackActivationFailed)).toBeTruthy();
    expect(moment.mock.calls).toEqual([["press"], ["failure"]]);
  });

  it("activation succeeds > only the press: the app leaves for the shop, so nothing lands after it", async () => {
    const moment = vi.spyOn(haptics, "moment").mockResolvedValue();

    const openUrl = await tapActivate(
      shopeeApi(vi.fn(async () => ({ activationEventId: "e1", deeplink: "https://track.gogocash.co/shopee" }))),
    );

    await waitFor(() => expect(openUrl).toHaveBeenCalledWith("https://track.gogocash.co/shopee"));
    expect(moment.mock.calls).toEqual([["press"]]);
  });
});
