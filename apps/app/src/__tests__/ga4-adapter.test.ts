import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createGA4Adapter } from "@mobile/analytics/destinations/ga4";

describe("createGA4Adapter", () => {
  const gtag = vi.fn();

  beforeEach(() => {
    gtag.mockReset();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { gtag, dataLayer: [] },
      writable: true,
    });
  });

  afterEach(() => {
    // jsdom / node: drop the stub so later suites do not see a fake gtag.
    // @ts-expect-error — test teardown
    delete globalThis.window;
  });

  it("track > given window.gtag > then forwards event + properties", () => {
    const adapter = createGA4Adapter("G-TESTPROP");
    adapter.track("page_view", { page_path: "/shops" });
    expect(gtag).toHaveBeenCalledWith("event", "page_view", {
      page_path: "/shops",
    });
  });

  it("track > on a chat link > then names the page without the record id or a raw src", () => {
    const id = "6512a1b2c3d4e5f6a7b8c9d0";
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        gtag,
        dataLayer: [],
        location: {
          href: `https://app.gogocash.co/wallet/support?src=Partner%20X&context=missing_order:${id}`,
        },
      },
      writable: true,
    });
    vi.stubGlobal("document", {
      referrer: `https://app.gogocash.co/wallet?src=line_ack&context=withdrawal:${id}`,
    });
    try {
      const adapter = createGA4Adapter("G-TESTPROP");
      adapter.track("page_view", { page_path: "/wallet/support" });
      expect(gtag).toHaveBeenCalledWith("event", "page_view", {
        page_path: "/wallet/support",
        page_location: "https://app.gogocash.co/wallet/support",
        page_referrer: "https://app.gogocash.co/wallet?src=line_ack",
      });
      expect(JSON.stringify(gtag.mock.calls)).not.toContain(id);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("track > on any other page > then names the page as the browser has it, referrer untouched", () => {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { gtag, dataLayer: [], location: { href: "https://app.gogocash.co/shops?src=home" } },
      writable: true,
    });
    vi.stubGlobal("document", { referrer: "https://line.me/" });
    try {
      createGA4Adapter("G-TESTPROP").track("page_view", { page_path: "/shops" });
      expect(gtag).toHaveBeenCalledWith("event", "page_view", {
        page_path: "/shops",
        page_location: "https://app.gogocash.co/shops?src=home",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("track > given a sign-in landing > then sets the scrubbed page_location before the event, so gtag.js's own hits name the same page (#5031)", () => {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        gtag,
        dataLayer: [],
        location: {
          href: "https://app.gogocash.co/auth/callback?code=GA4CODE&keep=1#tgWebAppData=GA4TG",
        },
      },
      writable: true,
    });
    vi.stubGlobal("document", { referrer: "" });
    try {
      createGA4Adapter("G-TESTPROP").track("page_view", {
        page_path: "/auth/callback",
      });
      expect(gtag.mock.calls).toEqual([
        ["set", { page_location: "https://app.gogocash.co/auth/callback?keep=1" }],
        [
          "event",
          "page_view",
          {
            page_path: "/auth/callback",
            page_location: "https://app.gogocash.co/auth/callback?keep=1",
          },
        ],
      ]);
      expect(JSON.stringify(gtag.mock.calls)).not.toMatch(/GA4CODE|GA4TG|#/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("identify > given measurement id > then configs user_id with privacy flags", () => {
    const adapter = createGA4Adapter("G-TESTPROP");
    adapter.identify?.("user_abc");
    expect(gtag).toHaveBeenCalledWith("config", "G-TESTPROP", {
      allow_ad_personalization_signals: false,
      allow_google_signals: false,
      send_page_view: false,
      user_id: "user_abc",
    });
  });

  it("reset > given measurement id > then clears user_id with privacy flags", () => {
    const adapter = createGA4Adapter("G-TESTPROP");
    adapter.reset?.();
    expect(gtag).toHaveBeenCalledWith("config", "G-TESTPROP", {
      allow_ad_personalization_signals: false,
      allow_google_signals: false,
      send_page_view: false,
      user_id: null,
    });
  });

  it("track > given gtag missing > then no-ops", () => {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {},
      writable: true,
    });
    const adapter = createGA4Adapter("G-TESTPROP");
    expect(() => adapter.track("page_view", {})).not.toThrow();
  });
});
