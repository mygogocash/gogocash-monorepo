import { describe, expect, it } from "vitest";

import { mapGoGoTrackMerchants } from "@mobile/gototrack/useGoGoTrackMerchants";
import {
  filterGoGoTrackShops,
  resolveGoGoTrackActivationTime,
  resolveGoGoTrackPageState,
  resolveGoGoTrackReminderOn,
  resolveRecentGoGoTrackActivations,
  supportedGoGoTrackShops,
  type GoGoTrackPageInput,
} from "@mobile/screens/guide/gototrack/gototrackGuideModel";

/*
 * The GoGoTrack page (design approved 2026-10-23): one page, four boards.
 * Off: one Turn on button. On: the status, the reminder switch, recent
 * activations, Turn off. Catalog: store builds list the shops and send the
 * member to GoGoLink. Plus two states the boards imply: a quiet loading state
 * (never a red alert flashing before the facts are in) and unavailable (the
 * server kill switch is on).
 */
const known: GoGoTrackPageInput = {
  detectorSupported: true,
  featureEnabled: true,
  mode: "automatic",
  optedIn: false,
  settingsFailed: false,
  settingsKnown: true,
  usageAccess: false,
};

describe("resolveGoGoTrackPageState", () => {
  it("given automatic detection, opted in and Usage Access granted > then on", () => {
    expect(resolveGoGoTrackPageState({ ...known, optedIn: true, usageAccess: true })).toBe("on");
  });

  it("given not opted in > then off, even with Usage Access granted", () => {
    expect(resolveGoGoTrackPageState({ ...known, usageAccess: true })).toBe("off");
  });

  it("given opted in but Usage Access was taken away in Android > then off: Turn on asks for it again", () => {
    expect(resolveGoGoTrackPageState({ ...known, optedIn: true, usageAccess: false })).toBe("off");
  });

  it("given the settings are not known yet > then loading, never off", () => {
    expect(resolveGoGoTrackPageState({ ...known, settingsKnown: false })).toBe("loading");
  });

  it("given the settings failed to load > then error (with a retry), never the defaults shown as off", () => {
    expect(resolveGoGoTrackPageState({ ...known, settingsFailed: true, settingsKnown: false })).toBe("error");
  });

  it("given Usage Access not checked yet > then loading", () => {
    expect(resolveGoGoTrackPageState({ ...known, optedIn: true, usageAccess: null })).toBe("loading");
  });

  it("given the server kill switch is on > then unavailable instead of the Turn on button", () => {
    expect(resolveGoGoTrackPageState({ ...known, featureEnabled: false })).toBe("unavailable");
    expect(resolveGoGoTrackPageState({ ...known, featureEnabled: false, usageAccess: null })).toBe("unavailable");
  });

  it("given a store build (catalog mode) > then catalog, whatever the settings say", () => {
    expect(resolveGoGoTrackPageState({ ...known, mode: "catalog", settingsKnown: false, usageAccess: null })).toBe("catalog");
  });

  it("given no detector on this device (web, a build without the module) > then catalog: Turn on could never work here", () => {
    expect(resolveGoGoTrackPageState({ ...known, detectorSupported: false })).toBe("catalog");
  });
});

describe("resolveGoGoTrackReminderOn", () => {
  it("given the preference on and notifications allowed or unknown > then on", () => {
    expect(resolveGoGoTrackReminderOn({ notifications: true, preference: true })).toBe(true);
    expect(resolveGoGoTrackReminderOn({ notifications: null, preference: true })).toBe(true);
  });

  it("given the preference on but notifications blocked on the phone > then off: the real state", () => {
    expect(resolveGoGoTrackReminderOn({ notifications: false, preference: true })).toBe(false);
  });

  it("given the preference off > then off", () => {
    expect(resolveGoGoTrackReminderOn({ notifications: true, preference: false })).toBe(false);
  });
});

const merchants = mapGoGoTrackMerchants([
  { merchant_id: "m-lazada", merchant_name: "Lazada", android_packages: ["com.lazada.android"], cashback_rate: "6%" },
  { merchant_id: "m-shopee", merchant_name: "Shopee", android_packages: ["com.shopee.th"], cashback_rate: "18.13%" },
  { merchant_id: "m-gother", merchant_name: "Gother", android_packages: [], cashback_rate: "4%" },
  { merchant_id: "m-off", merchant_name: "Agoda", android_packages: ["com.agoda.mobile"], enabled: false },
]);

describe("supportedGoGoTrackShops", () => {
  it("automatic > given every live brand > then only enabled shops GoGoTrack can spot (with an Android app), A to Z", () => {
    expect(supportedGoGoTrackShops(merchants, "automatic").map((shop) => shop.name)).toEqual(["Lazada", "Shopee"]);
  });

  it("catalog > given every live brand > then every enabled shop, A to Z (GoGoLink works for all)", () => {
    expect(supportedGoGoTrackShops(merchants, "catalog").map((shop) => shop.name)).toEqual(["Gother", "Lazada", "Shopee"]);
  });

  it("each shop > then carries its first letter as the mark and its rate", () => {
    const [lazada] = supportedGoGoTrackShops(merchants, "automatic");
    expect(lazada).toEqual({ id: "m-lazada", mark: "L", name: "Lazada", rate: "6%" });
  });

  it("carries logoUrl when present on the merchant", () => {
    const [lazada] = supportedGoGoTrackShops(
      [{ ...merchants[0], logoUrl: "https://media.gogocash.co/brands/lazada/logo.webp" }],
      "automatic",
    );
    expect(lazada).toEqual({
      id: "m-lazada",
      logoUrl: "https://media.gogocash.co/brands/lazada/logo.webp",
      mark: "L",
      name: "Lazada",
      rate: "6%",
    });
  });
});

describe("filterGoGoTrackShops", () => {
  const shops = supportedGoGoTrackShops(merchants, "catalog");

  it("given a query > then shops whose name contains it, any case, trimmed", () => {
    expect(filterGoGoTrackShops(shops, "  sho ").map((shop) => shop.name)).toEqual(["Shopee"]);
    expect(filterGoGoTrackShops(shops, "A").map((shop) => shop.name)).toEqual(["Lazada"]);
  });

  it("given an empty query > then every shop", () => {
    expect(filterGoGoTrackShops(shops, " ")).toHaveLength(3);
  });
});

/** GET /gototrack/timeline as the API serializes it (getMemberTimeline: lean rows, no stored link). */
const timeline = {
  detections: [
    { _id: "d-shopee", matched: true, merchant_id: "m-shopee", merchant_name: "Shopee", observed_at: "2026-10-23T05:00:00.000Z" },
    { _id: "d-unknown", matched: false, observed_at: "2026-10-23T04:00:00.000Z" },
  ],
  activations: [
    { _id: "a-1", createdAt: "2026-10-23T05:01:00.000Z", detection_event_id: "d-shopee", merchant_id: "m-shopee", source: "gototrack" },
    { _id: "a-2", createdAt: "2026-10-22T02:10:00.000Z", merchant_id: "m-lazada", source: "gototrack_background_prompt" },
    // A Shop Now click receipt shares the collection; it is not a GoGoTrack activation.
    { _id: "a-3", createdAt: "2026-10-23T06:00:00.000Z", merchant_id: "offer-9", source: "shop_detail_manual" },
    // No name anywhere: left out rather than shown as an id.
    { _id: "a-4", createdAt: "2026-10-21T06:00:00.000Z", merchant_id: "m-gone", source: "gototrack" },
    { _id: "a-5", createdAt: "2026-10-20T06:00:00.000Z", merchant_id: "m-gother", source: "gototrack_agent" },
    { _id: "a-6", createdAt: "2026-10-19T06:00:00.000Z", merchant_id: "m-shopee", source: "gototrack" },
  ],
};

describe("resolveRecentGoGoTrackActivations", () => {
  it("given the timeline > then GoGoTrack activations only, newest first, named from the detection or the shop list, at most 3", () => {
    expect(resolveRecentGoGoTrackActivations(timeline, merchants)).toEqual([
      { at: "2026-10-23T05:01:00.000Z", id: "a-1", mark: "S", name: "Shopee" },
      { at: "2026-10-22T02:10:00.000Z", id: "a-2", mark: "L", name: "Lazada" },
      { at: "2026-10-20T06:00:00.000Z", id: "a-5", mark: "G", name: "Gother" },
    ]);
  });

  it("given nothing usable (empty, wrong shape, rows without a date) > then an empty list, never a throw", () => {
    expect(resolveRecentGoGoTrackActivations(null, merchants)).toEqual([]);
    expect(resolveRecentGoGoTrackActivations({ activations: "nope" }, merchants)).toEqual([]);
    expect(
      resolveRecentGoGoTrackActivations({ activations: [{ _id: "x", merchant_id: "m-shopee", source: "gototrack" }] }, merchants),
    ).toEqual([]);
  });
});

describe("resolveGoGoTrackActivationTime", () => {
  // 2026-10-23 14:00 in Bangkok.
  const now = Date.parse("2026-10-23T07:00:00.000Z");

  it("given today in Bangkok > then today with the clock time", () => {
    expect(resolveGoGoTrackActivationTime("2026-10-23T05:01:00.000Z", now, "en")).toEqual({ kind: "today", time: "12:01" });
  });

  it("given yesterday in Bangkok > then yesterday with the clock time", () => {
    expect(resolveGoGoTrackActivationTime("2026-10-22T02:10:00.000Z", now, "en")).toEqual({ kind: "yesterday", time: "09:10" });
  });

  it("given an older day > then the short date", () => {
    expect(resolveGoGoTrackActivationTime("2026-10-20T06:00:00.000Z", now, "en")).toEqual({ kind: "date", text: "20 Oct" });
  });

  it("given an unreadable time > then null, never a made-up one", () => {
    expect(resolveGoGoTrackActivationTime("not a date", now, "en")).toBeNull();
  });
});
