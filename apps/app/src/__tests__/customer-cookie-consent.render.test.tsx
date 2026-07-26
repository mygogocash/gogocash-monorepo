import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CustomerCookieConsentBanner } from "@mobile/components/CustomerCookieConsentBanner";
import { webCookieConsentBanner } from "@mobile/design/webDesignParity";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";
import { recordCookieConsent } from "@mobile/pdpa/api";

// prod-readiness F13: consent must be persisted server-side and the banner may
// only be dismissed once the write succeeds. Mock the network call so the tests
// control success/failure deterministically.
vi.mock("@mobile/pdpa/api", () => ({
  recordCookieConsent: vi.fn(),
}));

import { LocaleProvider } from "@mobile/i18n/LocaleProvider";

function renderCookieBanner() {
  return render(
    createElement(
      LocaleProvider,
      {},
      createElement(
        ThemeProvider,
        {},
        createElement(CustomerCookieConsentBanner, { isDesktop: false })
      )
    )
  );
}

import { _resetConsentCacheForTesting } from "@mobile/pdpa/cookieConsentStorage";

describe("CustomerCookieConsentBanner", () => {
  const originalCustomEvent = globalThis.CustomEvent;

  beforeEach(() => {
    _resetConsentCacheForTesting();
    window.localStorage.clear();
  });

  afterEach(() => {
    _resetConsentCacheForTesting();
    window.localStorage.clear();
    vi.mocked(recordCookieConsent).mockReset();
    Object.defineProperty(globalThis, "CustomEvent", {
      configurable: true,
      value: originalCustomEvent,
      writable: true,
    });
  });

  it("web accept > given the consent write succeeds > then records consent and persists dismissal", async () => {
    vi.mocked(recordCookieConsent).mockResolvedValue(true);
    renderCookieBanner();

    fireEvent.click(screen.getByRole("button", { name: "Accept all cookies" }));

    await waitFor(() => {
      expect(
        window.localStorage.getItem(webCookieConsentBanner.dismissedStorageKey),
      ).toBe("1");
    });
    // Consent was actually sent (not the old swallowed 404).
    expect(recordCookieConsent).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        method: "IN_APP_ONBOARDING",
        consentId: expect.any(String),
      }),
    );
    expect(
      screen.queryByText("We use cookies in the delivery of our services."),
    ).toBeNull();
  });

  it("web accept > given the consent write fails > then does NOT dismiss (consent not silently lost)", async () => {
    vi.mocked(recordCookieConsent).mockResolvedValue(false);
    renderCookieBanner();

    fireEvent.click(screen.getByRole("button", { name: "Accept all cookies" }));

    await waitFor(() => {
      expect(recordCookieConsent).toHaveBeenCalledTimes(1);
    });
    // Banner stays; dismissal not persisted, so consent is re-prompted.
    expect(
      window.localStorage.getItem(webCookieConsentBanner.dismissedStorageKey),
    ).toBeNull();
    expect(
      screen.getByText("We use cookies in the delivery of our services."),
    ).toBeTruthy();
  });

  it("native runtime > given CustomEvent is unavailable > accepts cookies without crashing", async () => {
    vi.mocked(recordCookieConsent).mockResolvedValue(true);
    Object.defineProperty(globalThis, "CustomEvent", {
      configurable: true,
      value: undefined,
      writable: true,
    });

    renderCookieBanner();

    expect(
      screen.getByText("We use cookies in the delivery of our services."),
    ).toBeTruthy();
    expect(() => {
      fireEvent.click(
        screen.getByRole("button", { name: "Accept all cookies" }),
      );
    }).not.toThrow();
    await waitFor(() => {
      expect(
        screen.queryByText("We use cookies in the delivery of our services."),
      ).toBeNull();
    });
  });
});
