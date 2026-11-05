import { describe, expect, it, vi } from "vitest";

import {
  appOpenPopupPlatformFor,
  fetchActiveAppOpenPopups,
  normalizeAppOpenPopups,
} from "@mobile/features/appOpenPopup/appOpenPopupApi";

const BASE_URL = "https://api.example.test";

function jsonResponse(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: async () => body,
  } as unknown as Response;
}

const POPUP = {
  id: "p1",
  order: 1,
  imageDesktop: "https://media.gogocash.co/popup-desktop.png",
  imageMobile: "https://media.gogocash.co/popup-mobile.png",
  link: "https://gogocash.co/promo",
  duration: "3",
  startDate: "",
  endForever: true,
  endDate: "",
  enabled: true,
  platforms: ["web", "ios", "android"],
};

describe("fetchActiveAppOpenPopups", () => {
  it("given a 200 payload > then GETs the public endpoint and returns the popups", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ popups: [POPUP] }));

    const popups = await fetchActiveAppOpenPopups(`${BASE_URL}/`, fetchImpl as unknown as typeof fetch);

    expect(fetchImpl).toHaveBeenCalledWith(
      `${BASE_URL}/app-open-popups`,
      expect.objectContaining({ method: "GET" }),
    );
    expect(popups).toEqual([POPUP]);
  });

  it("given region VN > then appends country=VN", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ popups: [] }));
    await fetchActiveAppOpenPopups(BASE_URL, fetchImpl as unknown as typeof fetch, "VN");
    expect(fetchImpl).toHaveBeenCalledWith(
      `${BASE_URL}/app-open-popups?country=VN`,
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("given region TW > then omits country", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ popups: [] }));
    await fetchActiveAppOpenPopups(BASE_URL, fetchImpl as unknown as typeof fetch, "TW");
    expect(fetchImpl).toHaveBeenCalledWith(
      `${BASE_URL}/app-open-popups`,
      expect.objectContaining({ method: "GET" }),
    );
  });

  // #5117: a web-only popup reached the iOS app and App Review rejected it.
  // The app names its platform so the API returns only popups marked for it.
  it("given platform ios > then asks the API for ios popups only", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ popups: [] }));
    await fetchActiveAppOpenPopups(BASE_URL, fetchImpl as unknown as typeof fetch, null, "ios");
    expect(fetchImpl).toHaveBeenCalledWith(
      `${BASE_URL}/app-open-popups?platform=ios`,
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("given region VN and platform android > then sends both", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ popups: [] }));
    await fetchActiveAppOpenPopups(BASE_URL, fetchImpl as unknown as typeof fetch, "VN", "android");
    expect(fetchImpl).toHaveBeenCalledWith(
      `${BASE_URL}/app-open-popups?country=VN&platform=android`,
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("given platform web > then asks for web popups", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ popups: [] }));
    await fetchActiveAppOpenPopups(BASE_URL, fetchImpl as unknown as typeof fetch, null, "web");
    expect(fetchImpl).toHaveBeenCalledWith(
      `${BASE_URL}/app-open-popups?platform=web`,
      expect.objectContaining({ method: "GET" }),
    );
  });

  // #5117 defence in depth: even if the API ignores `platform` (an old or
  // misconfigured server), the app never renders a popup not marked for it.
  it("given platform ios and a feed with a web-only popup > then keeps only popups for ios or with no platforms field (old API)", async () => {
    const { platforms: _omitted, ...legacy } = POPUP;
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        popups: [
          { ...POPUP, id: "web-only", platforms: ["web"] },
          { ...POPUP, id: "ios", platforms: ["ios"] },
          { ...legacy, id: "legacy" },
          { ...POPUP, id: "nowhere", platforms: [] },
        ],
      }),
    );

    const popups = await fetchActiveAppOpenPopups(BASE_URL, fetchImpl as unknown as typeof fetch, null, "ios");

    expect(popups.map((popup) => popup.id)).toEqual(["ios", "legacy"]);
  });

  it("given no platform > then keeps every popup the API returned", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        popups: [
          { ...POPUP, id: "web-only", platforms: ["web"] },
          { ...POPUP, id: "ios", platforms: ["ios"] },
        ],
      }),
    );

    const popups = await fetchActiveAppOpenPopups(BASE_URL, fetchImpl as unknown as typeof fetch);

    expect(popups.map((popup) => popup.id)).toEqual(["web-only", "ios"]);
  });

  it("given no popups configured > then returns an empty list", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ popups: [] }));

    await expect(
      fetchActiveAppOpenPopups(BASE_URL, fetchImpl as unknown as typeof fetch),
    ).resolves.toEqual([]);
  });

  it("given the network throws > then resolves to an empty list instead of rejecting", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("network down");
    });

    await expect(
      fetchActiveAppOpenPopups(BASE_URL, fetchImpl as unknown as typeof fetch),
    ).resolves.toEqual([]);
  });

  it("given a non-2xx response > then resolves to an empty list", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ popups: [POPUP] }, false, 500));

    await expect(
      fetchActiveAppOpenPopups(BASE_URL, fetchImpl as unknown as typeof fetch),
    ).resolves.toEqual([]);
  });

  it("given the body is not JSON > then resolves to an empty list", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected token <");
      },
    }) as unknown as Response);

    await expect(
      fetchActiveAppOpenPopups(BASE_URL, fetchImpl as unknown as typeof fetch),
    ).resolves.toEqual([]);
  });

  it("given an empty base url > then returns an empty list without issuing a request", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ popups: [POPUP] }));

    await expect(
      fetchActiveAppOpenPopups("", fetchImpl as unknown as typeof fetch),
    ).resolves.toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("appOpenPopupPlatformFor (#5117)", () => {
  it("maps the runtime to the popup platform: every browser, the LINE mini-app included, is web", () => {
    expect(appOpenPopupPlatformFor("ios")).toBe("ios");
    expect(appOpenPopupPlatformFor("android")).toBe("android");
    expect(appOpenPopupPlatformFor("web")).toBe("web");
  });

  it("given a runtime the popups do not target > then sends no platform", () => {
    expect(appOpenPopupPlatformFor("windows")).toBeNull();
    expect(appOpenPopupPlatformFor("macos")).toBeNull();
  });
});

describe("normalizeAppOpenPopups", () => {
  it("given a non-object payload > then returns an empty list", () => {
    expect(normalizeAppOpenPopups(null)).toEqual([]);
    expect(normalizeAppOpenPopups("nope")).toEqual([]);
    expect(normalizeAppOpenPopups({ popups: "nope" })).toEqual([]);
  });

  it("given entries with missing or wrong-typed fields > then drops only the bad entries", () => {
    const popups = normalizeAppOpenPopups({
      popups: [
        POPUP,
        { ...POPUP, id: "" },
        { ...POPUP, id: "p3", duration: "7" },
        { ...POPUP, id: "p4", imageMobile: null, imageDesktop: null },
        null,
        42,
      ],
    });

    expect(popups.map((popup) => popup.id)).toEqual(["p1"]);
  });

  it("given a valid entry with nullish strings from a legacy writer > then coerces them to empty strings", () => {
    const popups = normalizeAppOpenPopups({
      popups: [{ ...POPUP, link: undefined, startDate: undefined, endDate: undefined }],
    });

    expect(popups).toHaveLength(1);
    expect(popups[0].link).toBe("");
    expect(popups[0].startDate).toBe("");
    expect(popups[0].endDate).toBe("");
  });

  it("given platforms from the API > then keeps them; given none (an API before #5117) > then every platform", () => {
    const popups = normalizeAppOpenPopups({
      popups: [
        { ...POPUP, id: "web-only", platforms: ["web"] },
        { ...POPUP, id: "legacy", platforms: undefined },
      ],
    });

    expect(popups.map((popup) => [popup.id, popup.platforms])).toEqual([
      ["web-only", ["web"]],
      ["legacy", ["web", "ios", "android"]],
    ]);
  });
});
