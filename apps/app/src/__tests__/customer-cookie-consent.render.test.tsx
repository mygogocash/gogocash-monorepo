import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { router } from "expo-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CustomerCookieConsentBanner } from "@mobile/components/CustomerCookieConsentBanner";
import { webCookieConsentBanner } from "@mobile/design/webDesignParity";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import {
  CONSENT_POLICY_VERSION,
  _resetConsentCacheForTesting,
} from "@mobile/pdpa/cookieConsentStorage";

// The render harness aliases react-native to react-native-web, so Platform.OS is
// "web" unless a test moves it. The phone cases switch it per test.
const platformState = vi.hoisted(() => ({
  OS: "web" as "web" | "ios" | "android",
}));
const referralSteps = vi.hoisted(() => [] as string[]);

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    get Platform() {
      return { ...actual.Platform, OS: platformState.OS };
    },
  };
});

vi.mock("@mobile/auth/referralStep", () => ({
  reportReferralStep: ({ step }: { step: string }) => {
    referralSteps.push(step);
  },
}));

const cookieBannerSource = fs.readFileSync(
  path.join(__dirname, "../components/CustomerCookieConsentBanner.tsx"),
  "utf8",
);

/**
 * Style assertions must read code, not prose. A `// No paddingTop: ...` comment
 * explaining why a property was removed is not a property, and a regex that
 * cannot tell the two apart is not a receipt.
 */
const cookieBannerCode = cookieBannerSource.replace(/\/\/.*$/gm, "");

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
    platformState.OS = "web";
    referralSteps.length = 0;
    vi.mocked(globalThis.fetch).mockReset();
    vi.mocked(globalThis.fetch).mockResolvedValue(
      new Response(JSON.stringify({ recorded: true }), { status: 200 }),
    );
  });

  it("web > given no saved choice > then it shows once and reports consent_shown once", () => {
    renderCookieBanner();

    expect(
      screen.getByText("We use cookies in the delivery of our services."),
    ).toBeTruthy();
    expect(referralSteps).toEqual(["consent_shown"]);
  });

  it("mobile layout > given narrow viewport actions > then Accept is never clipped", () => {
    // Seeker/web ~360px: three horizontal chips + Accept minWidth:168 clipped
    // "Accept all cookies". The action stack is still a column, but the two
    // decisions now share one row — so the anti-clipping guarantee moved from
    // "each button is 100% wide" to "each half is an equal flex share with its
    // own minWidth:0", which is what actually stops a long label overflowing.
    expect(cookieBannerSource).toMatch(
      /cookieActionsMobile:\s*\{[^}]*flexDirection:\s*"column"/s,
    );
    expect(cookieBannerSource).toContain(
      "isDesktop ? null : styles.cookieAcceptButtonMobile",
    );
    expect(cookieBannerSource).toMatch(
      /cookieAcceptButtonMobile:\s*\{[^}]*minWidth:\s*0/s,
    );
    expect(cookieBannerSource).toMatch(
      /cookieDecisionButton:\s*\{[^}]*minWidth:\s*0/s,
    );
    // Single-line labels: without this a squeezed half wraps and the row grows.
    expect(cookieBannerSource).toContain("numberOfLines={1}");
  });

  // Settings navigates away to /privacy-center rather than resolving consent
  // here, so it reads as a quiet link on its own row instead of competing with
  // the two decisions. Reject and Accept then share one row at equal width —
  // symmetry is the part consent regulators actually look at.
  it("mobile decision row > given the two consent choices > then they share one row at equal width", () => {
    expect(cookieBannerSource).toMatch(
      /cookieDecisionRow:\s*\{[^}]*flexDirection:\s*"row"/s,
    );
    // flexBasis 0 + equal grow is what makes the halves truly equal regardless
    // of label length, so "Reject non-essential" cannot out-size "Accept all
    // cookies" and reintroduce the clipping this file already guards against.
    expect(cookieBannerSource).toMatch(
      /cookieDecisionButton:\s*\{[^}]*flexBasis:\s*0[^}]*flexGrow:\s*1/s,
    );
    expect(cookieBannerSource).toContain("styles.cookieDecisionRow");
  });

  it("mobile settings > given it leaves the banner > then it is a standalone link row above the decisions", () => {
    // Own row: not inside the decision row, and carrying the outbound arrow that
    // tells people this takes them somewhere else.
    expect(cookieBannerSource).toMatch(
      /cookieSettingsLinkMobile:\s*\{[^}]*alignSelf:\s*"flex-start"/s,
    );
    // It must read as a link, not a fourth button: the chip's border and fill
    // are both cleared, otherwise it visually competes with Reject/Accept.
    expect(cookieBannerSource).toMatch(
      /cookieSettingsLinkMobile:\s*\{[^}]*borderWidth:\s*0/s,
    );
    expect(cookieBannerSource).toMatch(
      /cookieSettingsLinkMobile:\s*\{[^}]*backgroundColor:\s*"transparent"/s,
    );
    expect(cookieBannerSource).toContain("CookieSettingsArrow");
    // Ordering: settings link is rendered before the decision row.
    const settingsAt = cookieBannerSource.indexOf(
      "styles.cookieSettingsLinkMobile",
    );
    const decisionsAt = cookieBannerSource.indexOf("styles.cookieDecisionRow");
    expect(settingsAt).toBeGreaterThan(-1);
    expect(decisionsAt).toBeGreaterThan(-1);
    expect(settingsAt).toBeLessThan(decisionsAt);
  });

  // #1331 — iOS TestFlight: the sheet grew unbounded with the copy (measured at
  // 806pt of an 844pt screen with long copy / large Dynamic Type), and its
  // bottom padding was a flat 24pt that knew nothing about the home indicator.
  // An overlay whose CTAs you cannot reach is undismissable, and the same banner
  // mounts on CustomerAuthScreen — which is how a cookie bug blocked login.
  it("native sheet > given long copy or large text > then height is capped and only the copy scrolls", () => {
    // Capped as a fraction of the viewport, so the sheet can never take the screen.
    expect(cookieBannerSource).toContain("MOBILE_MAX_HEIGHT_RATIO");
    expect(cookieBannerSource).toMatch(
      /maxHeight:\s*Math\.round\(windowHeight\s*\*\s*MOBILE_MAX_HEIGHT_RATIO\)/,
    );
    // The copy scrolls; the CTA stack is a SIBLING of the ScrollView, never a
    // child, so it cannot be pushed below the fold.
    expect(cookieBannerSource).toMatch(
      /<ScrollView[\s\S]*?\{textCluster\}[\s\S]*?<\/ScrollView>/,
    );
    expect(cookieBannerCode).toMatch(
      /cookieActionsMobile:\s*\{[^}]*flexShrink:\s*0/s,
    );
    expect(cookieBannerCode).toMatch(
      /cookieCopyScroll:\s*\{[^}]*flexShrink:\s*1/s,
    );
  });

  it("native sheet > bottom padding > tracks the real safe-area inset, not a flat 24pt", () => {
    expect(cookieBannerSource).toContain(
      'import { useSafeAreaInsets } from "react-native-safe-area-context"',
    );
    expect(cookieBannerSource).toMatch(
      /paddingBottom:\s*Math\.max\(insets\.bottom,\s*isDesktop\s*\?\s*24\s*:\s*MIN_BOTTOM_INSET\)/,
    );
    // The old flat value must be gone from both content paddings, or the inline
    // override is racing a static style that already reserved the wrong space.
    expect(cookieBannerCode).not.toMatch(
      /cookieBannerContent(Mobile|Desktop):\s*\{[^}]*paddingBottom:/s,
    );
    // Dead 24pt above the cookie icon in a flex-start cluster: pure height, no
    // alignment value. It made the sheet taller for nothing.
    expect(cookieBannerCode).not.toMatch(
      /cookieIconWrapMobile:\s*\{[^}]*paddingTop:/s,
    );
  });

  it("web accept > given the consent write fails > then surfaces the failure instead of a dead button", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(
      new Response(null, { status: 500 }),
    );
    renderCookieBanner();

    fireEvent.click(screen.getByRole("button", { name: "Accept all cookies" }));

    // The banner deliberately stays (consent must not be silently lost), but the
    // user now learns why the tap did nothing and can retry.
    await waitFor(() => {
      expect(
        screen.getByText(
          "We could not save your choice. Check your connection and try again.",
        ),
      ).toBeTruthy();
    });
    expect(
      window.localStorage.getItem(webCookieConsentBanner.dismissedStorageKey),
    ).toBeNull();
  });

  it("web reject > given the consent write fails > then surfaces the failure too", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(
      new Response(null, { status: 500 }),
    );
    renderCookieBanner();

    fireEvent.click(
      screen.getByRole("button", { name: "Reject non-essential" }),
    );

    await waitFor(() => {
      expect(
        screen.getByText(
          "We could not save your choice. Check your connection and try again.",
        ),
      ).toBeTruthy();
    });
  });

  it("web accept > given a successful write > then no failure message is shown", async () => {
    renderCookieBanner();

    fireEvent.click(screen.getByRole("button", { name: "Accept all cookies" }));

    await waitFor(() => {
      expect(
        window.localStorage.getItem(webCookieConsentBanner.dismissedStorageKey),
      ).toBe("1");
    });
    expect(
      screen.queryByText(
        "We could not save your choice. Check your connection and try again.",
      ),
    ).toBeNull();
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
    const body = JSON.parse(
      String((calls[0]?.[1] as RequestInit | undefined)?.body),
    );
    expect(body.method).toBe("IN_APP_ONBOARDING");
    expect(body.consentId).toEqual(expect.any(String));
    // #2230 — the server row must know WHICH notice version was agreed to,
    // not only its wording.
    expect(body.policyVersion).toBe(CONSENT_POLICY_VERSION);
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

  // #1877 — the inline link's sentence promises "the cookies we use", so on web
  // it must land on the in-app Cookies Notice, not the Privacy Notice. This is
  // the render-level receipt for resolveConsentPolicyHref("web") and pairs with
  // the resolver unit test in consent-banner-copy.test.ts.
  it("web policy link > given the inline Cookies Notice link > then it navigates to /legal/cookie-notice without recording consent", () => {
    const push = vi.spyOn(router, "push");
    renderCookieBanner();

    fireEvent.click(screen.getByText("Cookies Notice"));

    expect(push).toHaveBeenCalledWith("/legal/cookie-notice");
    // Reading the notice is not a consent decision — nothing is recorded and
    // the banner stays up awaiting an actual choice.
    expect(consentFetchCalls()).toHaveLength(0);
    expect(
      window.localStorage.getItem(webCookieConsentBanner.dismissedStorageKey),
    ).toBeNull();
    expect(
      screen.getByText("We use cookies in the delivery of our services."),
    ).toBeTruthy();
    push.mockRestore();
  });

  it("web reject non-essential > given the consent write succeeds > then POSTs deny and dismisses without requiring navigation", async () => {
    const push = vi.spyOn(router, "push");
    renderCookieBanner();

    fireEvent.click(
      screen.getByRole("button", { name: "Reject non-essential" }),
    );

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
    await waitFor(() => {
      expect(
        screen.queryByText("We use cookies in the delivery of our services."),
      ).toBeNull();
    });
    push.mockRestore();
  });

  it("web reject non-essential > given the consent write fails > then does NOT dismiss", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(
      new Response(null, { status: 500 }),
    );
    renderCookieBanner();

    fireEvent.click(
      screen.getByRole("button", { name: "Reject non-essential" }),
    );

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

  // The phone apps ask with the system alert (NativeConsentAlertPrompt), so the
  // banner must not mount there at all: no sheet, no storage read, no consent_shown.
  describe("on the phone apps", () => {
    for (const platform of ["ios", "android"] as const) {
      it(`${platform} > given no saved choice > then the banner renders nothing, because the phone asks with the system alert`, async () => {
        platformState.OS = platform;
        const { container } = renderCookieBanner();
        // The banner used to read its dismissal flag asynchronously on native and
        // then appear. Let that read finish, so the check sees the settled state.
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
        });

        expect(container.querySelector('[role="alert"]')).toBeNull();
        expect(
          screen.queryByText("We use in-app analytics to improve GoGoCash."),
        ).toBeNull();
        expect(screen.queryByText("Allow analytics")).toBeNull();
        expect(screen.queryByText("Essential only")).toBeNull();
        expect(consentFetchCalls()).toHaveLength(0);
        expect(referralSteps).toEqual([]);
        expect(
          window.localStorage.getItem(webCookieConsentBanner.dismissedStorageKey),
        ).toBeNull();
      });
    }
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
