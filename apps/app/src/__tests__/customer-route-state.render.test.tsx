import { createElement } from "react";
import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  _resetAnalyticsAmbientForTesting,
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import type { CustomerRouteStateVariant } from "@mobile/components/CustomerRouteState";
import {
  writeGranularConsent,
  _resetConsentCacheForTesting,
} from "@mobile/pdpa/cookieConsentStorage";

// Render coverage (audit #2): unlike the source-string *.test.ts suite, this
// actually mounts the component (react-native -> react-native-web, happy-dom) and
// asserts rendered output — catching runtime breaks the string suite cannot.
describe("CustomerRouteState (render)", () => {
  it("renders default copy for each variant without throwing", () => {
    const cases: { variant: CustomerRouteStateVariant; title: string }[] = [
      { variant: "empty", title: "No activity yet" },
      { variant: "error", title: "We could not load this page" },
      { variant: "loading", title: "Loading GoGoCash" },
      { variant: "offline", title: "You are offline" },
      { variant: "success", title: "Done" },
      { variant: "unauthenticated", title: "Sign in required" },
    ];

    for (const testCase of cases) {
      const { unmount } = render(
        createElement(CustomerRouteState, { variant: testCase.variant })
      );
      if (testCase.variant === "loading") {
        expect(
          screen.getByRole("progressbar", { name: new RegExp(testCase.title) }),
        ).toBeTruthy();
      } else {
        expect(screen.getByText(testCase.title)).toBeTruthy();
      }
      unmount();
    }
  });

  it("uses accessibilityRole=alert for error and offline, not for the rest", () => {
    const { unmount: u1 } = render(createElement(CustomerRouteState, { variant: "error" }));
    expect(screen.getByRole("alert")).toBeTruthy();
    u1();

    const { unmount: u2 } = render(createElement(CustomerRouteState, { variant: "offline" }));
    expect(screen.getByRole("alert")).toBeTruthy();
    u2();

    const { unmount: u3 } = render(createElement(CustomerRouteState, { variant: "success" }));
    expect(screen.queryByRole("alert")).toBeNull();
    u3();
  });

  it("renders an explicit title and body over the variant defaults", () => {
    render(
      createElement(CustomerRouteState, {
        variant: "empty",
        title: "Custom heading",
        body: "Custom explanatory body.",
      })
    );

    expect(screen.getByText("Custom heading")).toBeTruthy();
    expect(screen.getByText("Custom explanatory body.")).toBeTruthy();
    // the default empty-state copy is replaced, not appended
    expect(screen.queryByText("No activity yet")).toBeNull();
  });

  it("renders primary and secondary action labels when actions are provided", () => {
    render(
      createElement(CustomerRouteState, {
        variant: "error",
        action: { label: "Try again" },
        secondaryAction: { label: "Go home", href: "/" },
      })
    );

    expect(screen.getByText("Try again")).toBeTruthy();
    expect(screen.getByText("Go home")).toBeTruthy();
  });

  it("renders no action region when no actions are passed", () => {
    render(createElement(CustomerRouteState, { variant: "empty", testID: "state" }));
    const root = screen.getByTestId("state");
    // the bare empty state shows only its title + body, no extra button labels
    expect(within(root).queryByText("Try again")).toBeNull();
  });

  // #1864 — screens with founder-approved artwork (withdraw wallet illustration,
  // favorites heart badge) adopt the shared component without redrawing it.
  it("renders a caller-supplied icon in place of the variant's default icon shell", () => {
    render(
      createElement(CustomerRouteState, {
        variant: "empty",
        icon: createElement("div", { "data-testid": "founder-artwork" }),
        testID: "state",
      }),
    );
    expect(screen.getByTestId("founder-artwork")).toBeTruthy();
  });

  it("loading keeps its spinner even when an icon is supplied", () => {
    render(
      createElement(CustomerRouteState, {
        variant: "loading",
        loadingPresentation: "status",
        icon: createElement("div", { "data-testid": "founder-artwork" }),
      }),
    );
    expect(screen.getByRole("progressbar")).toBeTruthy();
    expect(screen.queryByTestId("founder-artwork")).toBeNull();
  });
});

describe("CustomerRouteState friction telemetry (D9)", () => {
  const capture = vi.fn();

  beforeEach(async () => {
    capture.mockClear();
    _resetConsentCacheForTesting();
    _resetAnalyticsAmbientForTesting();
    unregisterAnalyticsAdapter("PH");
    registerAnalyticsAdapter({
      name: "PH",
      track: (event, props) => {
        capture(event, props);
      },
    });
    await writeGranularConsent({ product_analytics: true });
  });

  afterEach(() => {
    unregisterAnalyticsAdapter("PH");
  });

  it("empty variant > emits empty_state_shown", () => {
    render(createElement(CustomerRouteState, { variant: "empty" }));
    expect(capture).toHaveBeenCalledWith(
      "empty_state_shown",
      expect.objectContaining({ page_type: "home" }),
    );
  });

  // #1864 — trackEmptyStateShown has declared emptyReason since events.ts grew
  // it, but no caller ever supplied one. The component threads it through so
  // adopters can distinguish "member has nothing" from "filters matched nothing".
  it("empty variant > passes reason through as empty_reason", () => {
    render(
      createElement(CustomerRouteState, {
        variant: "empty",
        reason: "no-results",
      }),
    );
    expect(capture).toHaveBeenCalledWith(
      "empty_state_shown",
      expect.objectContaining({ page_type: "home", empty_reason: "no-results" }),
    );
  });

  it("empty variant > omits empty_reason when no reason is given", () => {
    render(createElement(CustomerRouteState, { variant: "empty" }));
    const call = capture.mock.calls.find(
      ([event]) => event === "empty_state_shown",
    );
    expect(call).toBeTruthy();
    expect(call?.[1]).not.toHaveProperty("empty_reason");
  });

  it("error variant > emits error_screen_shown", () => {
    render(
      createElement(CustomerRouteState, {
        variant: "error",
        action: { label: "Try again", onPress: () => undefined },
      }),
    );
    expect(capture).toHaveBeenCalledWith(
      "error_screen_shown",
      expect.objectContaining({
        page_type: "home",
        error_type: "error",
        is_retryable: true,
      }),
    );
  });

  it("loading variant > emits neither empty nor error friction events", () => {
    render(createElement(CustomerRouteState, { variant: "loading" }));
    expect(capture).not.toHaveBeenCalledWith(
      "empty_state_shown",
      expect.anything(),
    );
    expect(capture).not.toHaveBeenCalledWith(
      "error_screen_shown",
      expect.anything(),
    );
  });
});
