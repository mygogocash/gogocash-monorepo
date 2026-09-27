import { afterEach, describe, expect, it, vi } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

import {
  COMPILED_DEFAULT_APP_CHROME,
  resolveAppChrome,
} from "@gogocash/contracts";
import {
  fetchAppChrome,
  parsePublicAppChrome,
  profileRowShowsBeta,
  resetAppChromeCacheForTests,
  resolveMarketLiveFeature,
} from "@mobile/navigation/appChrome";

const API = "https://api-staging.gogocash.co";

const okResponse = (payload: unknown) =>
  ({
    json: async () => payload,
    ok: true,
    status: 200,
  }) as unknown as Response;

afterEach(() => {
  resetAppChromeCacheForTests();
});

describe("parsePublicAppChrome", () => {
  it("keeps Favorites on the tab while GoGoQuest stays on", () => {
    expect(
      parsePublicAppChrome({
        market: "PH",
        bottom_nav_4: "favorites",
        features: { golink: "live", quest: "live" },
        profile_quest_history: false,
      }),
    ).toEqual({
      bottom_nav_4: "favorites",
      features: {
        golink: "live",
        quest: "live",
        gogopass: "live",
        gototrack: "live",
        referral: "live",
        credit_score: "live",
        missing_order: "live",
        spend: "hidden",
        compare: "hidden",
        onboarding: "hidden",
        welcome_v2: "hidden",
        chat: "hidden",
        support_chat: "hidden",
      },
      feature_badges: {
        golink: "none",
        quest: "none",
        gogopass: "none",
        gototrack: "none",
        referral: "none",
        credit_score: "none",
        missing_order: "none",
        spend: "none",
        compare: "none",
        onboarding: "none",
        welcome_v2: "none",
        chat: "none",
        support_chat: "none",
      },
      desktop: { quest_pill: true },
      profile_quest_history: true,
      mobile: { density: 5 },
      customer: { shell: "legacy" },
    });
  });

  it("keeps a compact density from the public payload", () => {
    expect(
      parsePublicAppChrome({
        market: "TH",
        bottom_nav_4: "quest",
        mobile: { density: 3 },
      }),
    ).toMatchObject({
      bottom_nav_4: "quest",
      mobile: { density: 3 },
    });
  });

  it("drops an unknown destination rather than coercing it", () => {
    expect(parsePublicAppChrome({ bottom_nav_4: "gogopass" })).toBeUndefined();
  });

  it.each([null, undefined, 42, "chrome", true])(
    "rejects a non-object payload (%s)",
    (payload) => {
      expect(parsePublicAppChrome(payload)).toBeUndefined();
    },
  );
});

describe("resolveMarketLiveFeature", () => {
  it("env hide wins over admin live", () => {
    expect(resolveMarketLiveFeature("live", false)).toBe(false);
  });

  it("admin hidden wins over env enable", () => {
    expect(resolveMarketLiveFeature("hidden", true)).toBe(false);
  });

  it("admin live plus env enable is on", () => {
    expect(resolveMarketLiveFeature("live", true)).toBe(true);
  });
});

describe("fetchAppChrome", () => {
  it("returns the parsed chrome on success", async () => {
    const fetchImpl = vi.fn(async () =>
      okResponse({ market: "VN", bottom_nav_4: "favorites" }),
    );

    await expect(
      fetchAppChrome(API, fetchImpl as unknown as typeof fetch, "VN"),
    ).resolves.toMatchObject({
      bottom_nav_4: "favorites",
      features: { golink: "live", quest: "live" },
      profile_quest_history: true,
    });

    const [url] = fetchImpl.mock.calls[0] as unknown as [string];
    expect(url).toBe(`${API}/app-chrome?market=VN`);
  });

  it("keeps last-good on a failed refresh rather than emptying the bar", async () => {
    const good = vi.fn(async () => okResponse({ bottom_nav_4: "favorites" }));
    await fetchAppChrome(API, good as unknown as typeof fetch, "PH");

    const failing = vi.fn(async () => {
      throw new Error("offline");
    });
    await expect(
      fetchAppChrome(API, failing as unknown as typeof fetch, "PH"),
    ).resolves.toMatchObject({
      bottom_nav_4: "favorites",
      profile_quest_history: true,
    });
  });

  it("does not invent chrome when nothing has been seen yet", async () => {
    const failing = vi.fn(async () => {
      throw new Error("offline");
    });
    await expect(
      fetchAppChrome(API, failing as unknown as typeof fetch, "LA"),
    ).resolves.toBeUndefined();
    expect(COMPILED_DEFAULT_APP_CHROME.bottom_nav_4).toBe("quest");
  });
});

describe("feature_badges", () => {
  it("keeps Beta from the public payload when the feature is live", () => {
    const chrome = parsePublicAppChrome({
      market: "TH",
      bottom_nav_4: "quest",
      features: { spend: "live" },
      feature_badges: { spend: "beta" },
    });
    expect(chrome?.feature_badges.spend).toBe("beta");
    expect(profileRowShowsBeta("/spend", chrome!)).toBe(true);
    expect(profileRowShowsBeta("/wallet", chrome!)).toBe(false);
  });

  it("drops Beta when the feature is not live", () => {
    const chrome = parsePublicAppChrome({
      market: "TH",
      bottom_nav_4: "quest",
      features: { spend: "hidden" },
      feature_badges: { spend: "beta" },
    });
    expect(chrome?.feature_badges.spend).toBe("none");
  });
});

describe("featureBetaBadge copy", () => {
  it("resolves Beta in Thai and Vietnamese", () => {
    expect(translateCopy("Beta", "th")).toBe("เบต้า");
    expect(translateCopy("Beta", "vi")).toBe("Beta");
  });
});

describe("first-launch onboarding slot", () => {
  /*
   * The intro is the one chrome feature that must fail CLOSED. Every other
   * key defaults live so a missing answer never makes the bottom bar worse
   * than an offline build; an intro has nothing to introduce offline, and
   * showing it anyway burns the one-shot (it marks itself seen on dismiss).
   */
  it("given no recorded row > then the market is Off, not live", () => {
    expect(resolveAppChrome([], "TH").features.onboarding).toBe("hidden");
    expect(COMPILED_DEFAULT_APP_CHROME.features.onboarding).toBe("hidden");
  });

  it("given the admin turned it on > then the parsed payload carries it through", async () => {
    const chrome = await fetchAppChrome(
      API,
      vi.fn(async () =>
        okResponse({ market: "TH", features: { onboarding: "live" } }),
      ) as unknown as typeof fetch,
      "TH",
    );
    expect(chrome?.features.onboarding).toBe("live");
  });

  it("given an unreachable API > then the market stays Off", async () => {
    const chrome = await fetchAppChrome(
      API,
      (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch,
      "TH",
    );
    // No last-good for this market: the caller falls back to the compiled
    // default. (A fresh NATIVE install in a launched market is the one
    // exception — treated as enabled before any GET, owner decision 7; see
    // app-chrome-first-run.test.ts.)
    expect(chrome?.features.onboarding ?? "hidden").toBe("hidden");
  });
});

describe("Welcome 2.0 and customer shell cells (admin toggles)", () => {
  /*
   * The public GET returns ResolvedAppChrome plus `market`, so an admin who
   * turns Welcome 2.0 on or moves a market to the v2 shell sends
   * `features.welcome_v2` and `customer.shell`. The parser must carry both
   * through, or those toggles change nothing on any device.
   */
  it("given feature.welcome_v2 live > then the parsed chrome carries it", () => {
    const chrome = parsePublicAppChrome({
      market: "TH",
      features: { onboarding: "live", welcome_v2: "live" },
    });
    expect(chrome?.features.welcome_v2).toBe("live");
  });

  it("given customer.shell v2 > then the parsed chrome opens the v2 shell", () => {
    const chrome = parsePublicAppChrome({
      market: "TH",
      bottom_nav_4: "quest",
      customer: { shell: "v2" },
    });
    expect(chrome?.customer.shell).toBe("v2");
  });

  it("given a payload with only these two cells > then it is an opinion, not 'no opinion'", () => {
    const chrome = parsePublicAppChrome({
      market: "TH",
      features: { welcome_v2: "live" },
      customer: { shell: "v2" },
    });
    expect(chrome).toBeDefined();
    expect(chrome?.features.welcome_v2).toBe("live");
    expect(chrome?.customer.shell).toBe("v2");
  });

  it.each([
    [{ features: { welcome_v2: "enabled" } }],
    [{ features: { welcome_v2: true } }],
    [{ customer: { shell: "V2" } }],
    [{ customer: { shell: "gojek" } }],
    [{ customer: "v2" }],
  ])("drops an unknown value rather than coercing it (%j)", (payload) => {
    const chrome = parsePublicAppChrome({
      market: "TH",
      bottom_nav_4: "quest",
      ...payload,
    });
    expect(chrome?.features.welcome_v2).toBe("hidden");
    expect(chrome?.customer.shell).toBe("legacy");
  });

  it("keeps the welcome_v2 Beta badge only while Welcome 2.0 is live", () => {
    expect(
      parsePublicAppChrome({
        market: "TH",
        features: { welcome_v2: "live" },
        feature_badges: { welcome_v2: "beta" },
      })?.feature_badges.welcome_v2,
    ).toBe("beta");
    expect(
      parsePublicAppChrome({
        market: "TH",
        features: { welcome_v2: "hidden" },
        feature_badges: { welcome_v2: "beta" },
      })?.feature_badges.welcome_v2,
    ).toBe("none");
  });

  it("given the admin moved the market to v2 > then fetchAppChrome answers v2", async () => {
    const chrome = await fetchAppChrome(
      API,
      vi.fn(async () =>
        okResponse({
          market: "TH",
          features: { welcome_v2: "live" },
          customer: { shell: "v2" },
        }),
      ) as unknown as typeof fetch,
      "TH",
    );
    expect(chrome?.customer.shell).toBe("v2");
    expect(chrome?.features.welcome_v2).toBe("live");
  });
});

describe("in-app chat slots (feature.chat / feature.support_chat)", () => {
  it("given no recorded row > then both chat surfaces are Off", () => {
    expect(COMPILED_DEFAULT_APP_CHROME.features.chat).toBe("hidden");
    expect(COMPILED_DEFAULT_APP_CHROME.features.support_chat).toBe("hidden");
    expect(parsePublicAppChrome({ market: "TH", bottom_nav_4: "quest" })?.features.chat).toBe(
      "hidden",
    );
  });

  it("given the market turned updates on > then the parsed payload carries chat but not support", () => {
    const chrome = parsePublicAppChrome({
      market: "TH",
      features: { chat: "live", support_chat: "hidden" },
    });
    expect(chrome?.features.chat).toBe("live");
    expect(chrome?.features.support_chat).toBe("hidden");
  });

  it("given an unknown chat value > then it is dropped, not coerced to live", () => {
    const chrome = parsePublicAppChrome({
      market: "TH",
      bottom_nav_4: "quest",
      features: { chat: "coming_soon", support_chat: true },
    });
    expect(chrome?.features.chat).toBe("hidden");
    expect(chrome?.features.support_chat).toBe("hidden");
  });
});
