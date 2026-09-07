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
