import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  configureGtagMeasurement,
  ensureGtagLoaded,
  isGtagLoaded,
  _resetGtagLoaderForTesting,
  updateGtagAnalyticsConsent,
} from "@mobile/analytics/destinations/gtagLoader";

type FakeScript = {
  async: boolean;
  src: string;
  setAttribute: (name: string, value: string) => void;
  getAttribute: (name: string) => string | null;
};

describe("ensureGtagLoaded", () => {
  const appended: FakeScript[] = [];
  let windowStub: {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  };

  beforeEach(() => {
    _resetGtagLoaderForTesting();
    appended.length = 0;
    windowStub = { dataLayer: undefined, gtag: undefined };

    const createElement = vi.fn((_tag: string) => {
      const attrs: Record<string, string> = {};
      const script: FakeScript = {
        async: false,
        src: "",
        setAttribute: (name, value) => {
          attrs[name] = value;
          if (name === "src") script.src = value;
        },
        getAttribute: (name) => attrs[name] ?? null,
      };
      return script;
    });

    vi.stubGlobal("window", windowStub);
    vi.stubGlobal("document", {
      createElement,
      querySelector: () => null,
      head: {
        appendChild: (node: FakeScript) => {
          appended.push(node);
          return node;
        },
      },
    });
  });

  afterEach(() => {
    _resetGtagLoaderForTesting();
    vi.unstubAllGlobals();
  });

  it("given empty measurement id > then does not inject a script", () => {
    expect(ensureGtagLoaded("")).toBe(false);
    expect(ensureGtagLoaded("   ")).toBe(false);
    expect(appended).toHaveLength(0);
    expect(isGtagLoaded()).toBe(false);
  });

  it("given a measurement id > then injects gtag.js once with consent denied by default", () => {
    const ok = ensureGtagLoaded("G-TESTPROP");
    expect(ok).toBe(true);
    expect(isGtagLoaded()).toBe(true);
    expect(appended).toHaveLength(1);
    expect(appended[0]?.src).toBe(
      "https://www.googletagmanager.com/gtag/js?id=G-TESTPROP",
    );
    expect(appended[0]?.async).toBe(true);
    expect(typeof windowStub.gtag).toBe("function");
    expect(Array.isArray(windowStub.dataLayer)).toBe(true);

    const [consentCommand, jsCommand] = windowStub.dataLayer ?? [];
    expect(Object.prototype.toString.call(consentCommand)).toBe(
      "[object Arguments]",
    );
    expect(Object.prototype.toString.call(jsCommand)).toBe(
      "[object Arguments]",
    );
    expect(Array.from(consentCommand as ArrayLike<unknown>)).toEqual([
      "consent",
      "default",
      {
        ad_personalization: "denied",
        ad_storage: "denied",
        ad_user_data: "denied",
        analytics_storage: "denied",
      },
    ]);
    expect(Array.from(jsCommand as ArrayLike<unknown>)).toEqual([
      "js",
      expect.any(Date),
    ]);

    expect(ensureGtagLoaded("G-TESTPROP")).toBe(true);
    expect(appended).toHaveLength(1);
  });

  it("given grant, revoke, and regrant > then updates consent and the hard collection brake", () => {
    ensureGtagLoaded("G-TESTPROP");

    expect(updateGtagAnalyticsConsent("G-TESTPROP", true)).toBe(true);
    expect(
      (windowStub as Record<string, unknown>)["ga-disable-G-TESTPROP"],
    ).toBe(false);

    expect(updateGtagAnalyticsConsent("G-TESTPROP", false)).toBe(true);
    expect(
      (windowStub as Record<string, unknown>)["ga-disable-G-TESTPROP"],
    ).toBe(true);

    expect(updateGtagAnalyticsConsent("G-TESTPROP", true)).toBe(true);
    expect(
      (windowStub as Record<string, unknown>)["ga-disable-G-TESTPROP"],
    ).toBe(false);

    const commands = (windowStub.dataLayer ?? []).map((command) =>
      Array.from(command as ArrayLike<unknown>),
    );
    const privacyConfig = {
      allow_ad_personalization_signals: false,
      allow_google_signals: false,
      send_page_view: false,
      user_id: null,
    };
    expect(commands.slice(2)).toEqual([
      ["config", "G-TESTPROP", privacyConfig],
      [
        "consent",
        "update",
        expect.objectContaining({ analytics_storage: "granted" }),
      ],
      ["config", "G-TESTPROP", privacyConfig],
      [
        "consent",
        "update",
        expect.objectContaining({ analytics_storage: "denied" }),
      ],
      ["config", "G-TESTPROP", privacyConfig],
      [
        "consent",
        "update",
        expect.objectContaining({ analytics_storage: "granted" }),
      ],
    ]);

    expect(configureGtagMeasurement("G-TESTPROP")).toBe(true);
    expect(
      Array.from(windowStub.dataLayer?.at(-2) as ArrayLike<unknown>),
    ).toEqual([
      "config",
      "G-TESTPROP",
      {
        allow_ad_personalization_signals: false,
        allow_google_signals: false,
        send_page_view: false,
      },
    ]);
    expect(
      Array.from(
        windowStub.dataLayer?.at(-1) as ArrayLike<unknown>,
      ),
    ).toEqual(["event", "page_view"]);
  });

  it("names the landing page_view's page without a chat link's record id or raw src", () => {
    const id = "6512a1b2c3d4e5f6a7b8c9d0";
    const gtag = vi.fn();
    vi.stubGlobal("window", {
      gtag,
      location: { href: `https://app.gogocash.co/wallet/support?src=%3Cx%3E&context=missing_order:${id}` },
    });
    vi.stubGlobal("document", { referrer: "" });

    expect(configureGtagMeasurement("G-TESTPROP")).toBe(true);
    expect(gtag).toHaveBeenLastCalledWith("event", "page_view", {
      page_location: "https://app.gogocash.co/wallet/support",
    });
    expect(JSON.stringify(gtag.mock.calls)).not.toContain(id);
  });

  it("sets the scrubbed page_location before the landing page_view, so gtag.js's own hits name the same page (#5031)", () => {
    const gtag = vi.fn();
    vi.stubGlobal("window", {
      gtag,
      location: {
        href: "https://app.gogocash.co/auth/callback?code=GA4CODE&keep=1#tgWebAppData=GA4TG",
      },
    });
    vi.stubGlobal("document", { referrer: "" });

    expect(configureGtagMeasurement("G-TESTPROP")).toBe(true);
    expect(gtag.mock.calls).toEqual([
      [
        "config",
        "G-TESTPROP",
        {
          allow_ad_personalization_signals: false,
          allow_google_signals: false,
          send_page_view: false,
        },
      ],
      ["set", { page_location: "https://app.gogocash.co/auth/callback?keep=1" }],
      [
        "event",
        "page_view",
        { page_location: "https://app.gogocash.co/auth/callback?keep=1" },
      ],
    ]);
    expect(JSON.stringify(gtag.mock.calls)).not.toMatch(/GA4CODE|GA4TG|#/);
  });
});
