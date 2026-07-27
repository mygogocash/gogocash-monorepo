import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { router } from "expo-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CustomerCookieConsentBanner } from "@mobile/components/CustomerCookieConsentBanner";
import { webCookieConsentBanner } from "@mobile/design/webDesignParity";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { _resetConsentCacheForTesting } from "@mobile/pdpa/cookieConsentStorage";

const cookieBannerSource = fs.readFileSync(
  path.join(__dirname, "../components/CustomerCookieConsentBanner.tsx"),
  "utf8",
);

function renderCookieBanner() {
  return render(
    createElement(
      LocaleProvider,
      {},
      createElement(
        ThemeProvider,
        {},
        createElement(CustomerCookieConsentBanner, { isDesktop: false }),
      ),
    ),
  );
}

function consentFetchCalls() {
  return vi
    .mocked(globalThis.fetch)
    .mock.calls.filter(([url]) => String(url).includes("/pdpa/consent"));
}

describe("CustomerCookieConsentBanner", () => {
  const originalCustomEvent = globalThis.CustomEvent;

  beforeEach(() => {
    _resetConsentCacheForTesting();
    window.localStorage.clear();
    vi.mocked(globalThis.fetch).mockReset();
    vi.mocked(globalThis.fetch).mockResolvedValue(
      new Response(JSON.stringify({ recorded: true }), { status: 200 }),
    );
  });

  it("mobile layout > given narrow viewport actions > then stacks buttons full-width so Accept is never clipped", () => {
    // Seeker/web ~360px: three horizontal chips + Accept minWidth:168 clips "Accept all cookies".
    expect(cookieBannerSource).toMatch(
      /cookieActionsMobile:\s*\{[^}]*flexDirection:\s*"column"/s,
    );
    expect(cookieBannerSource).toMatch(
      /cookieAcceptButtonMobile:\s*\{[^}]*width:\s*"100%"/s,
    );
    expect(cookieBannerSource).toContain(
      "isDesktop ? null : styles.cookieAcceptButtonMobile",
    );
    expect(cookieBannerSource).toContain(
      "isDesktop ? null : styles.cookieSettingsButtonMobile",
    );
  });

  afterEach(() => {
    _resetConsentCacheForTesting();
    window.localStorage.clear();
    Object.defineProperty(globalThis, "CustomEvent", {
      configurable: true,
      value: originalCustomEvent,
      writable: true,
    });
  });

  it("web accept > given the consent write succeeds > then records consent and persists dismissal", async () => {
    renderCookieBanner();

    fireEvent.click(screen.getByRole("button", { name: "Accept all cookies" }));

    await waitFor(() => {
      expect(
        window.localStorage.getItem(webCookieConsentBanner.dismissedStorageKey),
      ).toBe("1");
    });
    const calls = consentFetchCalls();
    expect(calls).toHaveLength(1);
    const body = JSON.parse(String((calls[0]?.[1] as RequestInit | undefined)?.body));
    expect(body.method).toBe("IN_APP_ONBOARDING");
    expect(body.consentId).toEqual(expect.any(String));
    expect(body.purposes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          purposeCode: "ANALYTICS_TRACKING",
          granted: true,
        }),
        expect.objectContaining({
          purposeCode: "marketing_analytics",
          granted: true,
        }),
      ]),
    );
    expect(
      screen.queryByText("We use cookies in the delivery of our services."),
    ).toBeNull();
  });

  it("web accept > given the consent write fails > then does NOT dismiss (consent not silently lost)", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(
      new Response(null, { status: 500 }),
    );
    renderCookieBanner();

    fireEvent.click(screen.getByRole("button", { name: "Accept all cookies" }));

    await waitFor(() => {
      expect(consentFetchCalls()).toHaveLength(1);
    });
    expect(
      window.localStorage.getItem(webCookieConsentBanner.dismissedStorageKey),
    ).toBeNull();
    expect(
      screen.getByText("We use cookies in the delivery of our services."),
    ).toBeTruthy();
  });

  it("web cookie settings > navigates to privacy-center without posting a decline", async () => {
    const push = vi.spyOn(router, "push");
    renderCookieBanner();

    fireEvent.click(screen.getByRole("button", { name: "Cookie settings" }));

    expect(consentFetchCalls()).toHaveLength(0);
    expect(push).toHaveBeenCalledWith("/privacy-center");
    expect(
      window.localStorage.getItem(webCookieConsentBanner.dismissedStorageKey),
    ).toBeNull();
    push.mockRestore();
  });

  it("web reject non-essential > given the consent write succeeds > then POSTs deny and dismisses without requiring navigation", async () => {
    const push = vi.spyOn(router, "push");
    renderCookieBanner();

    fireEvent.click(screen.getByRole("button", { name: "Reject non-essential" }));

    await waitFor(() => {
      expect(consentFetchCalls()).toHaveLength(1);
    });
    const body = JSON.parse(
      String((consentFetchCalls()[0]?.[1] as RequestInit | undefined)?.body),
    );
    expect(body.purposes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          purposeCode: "ANALYTICS_TRACKING",
          granted: false,
        }),
        expect.objectContaining({
          purposeCode: "marketing_analytics",
          granted: false,
        }),
      ]),
    );
    expect(
      window.localStorage.getItem(webCookieConsentBanner.dismissedStorageKey),
    ).toBe("1");
    expect(window.localStorage.getItem("pdpa_analytics_consent_v1")).toBe(
      "denied",
    );
    push.mockRestore();
  });

  it("web reject non-essential > given the consent write fails > then does NOT dismiss", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(
      new Response(null, { status: 500 }),
    );
    renderCookieBanner();

    fireEvent.click(screen.getByRole("button", { name: "Reject non-essential" }));

    await waitFor(() => {
      expect(consentFetchCalls()).toHaveLength(1);
    });
    expect(
      window.localStorage.getItem(webCookieConsentBanner.dismissedStorageKey),
    ).toBeNull();
    expect(
      screen.getByText("We use cookies in the delivery of our services."),
    ).toBeTruthy();
  });

  it("native runtime > given CustomEvent is unavailable > accepts cookies without crashing", async () => {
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
