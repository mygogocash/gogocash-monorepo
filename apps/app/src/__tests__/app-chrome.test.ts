import { afterEach, describe, expect, it, vi } from "vitest";

import { COMPILED_DEFAULT_APP_CHROME } from "@gogocash/contracts";
import {
  fetchAppChrome,
  parsePublicAppChrome,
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
      },
      desktop: { quest_pill: true },
      profile_quest_history: true,
      mobile: { density: 5 },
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
