import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FLOATING_WIDGET_PATH,
  fetchFloatingWidget,
  floatingWidgetQueryKey,
  parseFloatingWidgetResponse,
} from "@mobile/screens/home/floatingWidget/floatingWidgetApi";
import {
  FLOATING_WIDGET_BUBBLE_SIZE,
  FLOATING_WIDGET_DISMISSAL_STORAGE_KEY,
  FLOATING_WIDGET_EDGE_INSET,
  FLOATING_WIDGET_POSITION_STORAGE_KEY,
  FLOATING_WIDGET_TAP_SLOP,
  bangkokDayKey,
  clampDragPoint,
  clampToBounds,
  claimFloatingWidgetView,
  defaultFloatingWidgetPlacement,
  floatingWidgetMotionTransform,
  isFloatingWidgetTap,
  markFloatingWidgetDismissed,
  readFloatingWidgetPrefs,
  resetFloatingWidgetSessionForTests,
  resolveFloatingWidgetImage,
  resolveFloatingWidgetTarget,
  saveFloatingWidgetPosition,
  setFloatingWidgetStoreForTests,
  shouldAutoplayFloatingWidget,
  shouldLoopFloatingWidgetMotion,
  snapToEdge,
  type FloatingWidgetBounds,
  type FloatingWidgetStore,
} from "@mobile/screens/home/floatingWidget/floatingWidgetModel";

/** A 390×844 phone frame: header bottom 120 (top = 120 + 22), overlayBottom 110. */
const PHONE: FloatingWidgetBounds = {
  width: 390,
  height: 844,
  top: 142,
  bottom: 110,
};
const LEFT_X = FLOATING_WIDGET_EDGE_INSET;
const RIGHT_X = PHONE.width - FLOATING_WIDGET_EDGE_INSET - FLOATING_WIDGET_BUBBLE_SIZE;
const MIN_Y = PHONE.top;
const MAX_Y = PHONE.height - PHONE.bottom - FLOATING_WIDGET_BUBBLE_SIZE;

const WIDGET = {
  id: "songkran_2026",
  label: "Songkran rewards",
  imageUrl: "https://media.gogocash.co/floating-widget/static.webp",
  animatedImageUrl: "https://media.gogocash.co/floating-widget/animated.webp",
  motion: "bob",
  link: { kind: "app", destination: "quest" },
  endsAt: "2026-10-01T16:59:59.000Z",
} as const;

function memoryStore(initial: Record<string, string> = {}): FloatingWidgetStore & {
  data: Map<string, string>;
} {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

describe("floating widget geometry", () => {
  it("defaults to bottom-right, just above overlayBottom", () => {
    expect(defaultFloatingWidgetPlacement(PHONE)).toEqual({
      side: "right",
      x: RIGHT_X,
      y: MAX_Y,
    });
  });

  it("snapToEdge picks the nearest side edge while keeping the close target in bounds", () => {
    expect(snapToEdge({ x: 40, y: 400 }, PHONE)).toEqual({
      side: "left",
      x: LEFT_X,
      y: 400,
    });
    expect(snapToEdge({ x: 300, y: 400 }, PHONE)).toEqual({
      side: "right",
      x: RIGHT_X,
      y: 400,
    });
    // Centre exactly on the midline stays on the right (the default side).
    const midX = PHONE.width / 2 - FLOATING_WIDGET_BUBBLE_SIZE / 2;
    expect(snapToEdge({ x: midX, y: 400 }, PHONE)?.side).toBe("right");
  });

  it("snapToEdge clamps y into [headerBottom + 22, screenH − overlayBottom − 64]", () => {
    expect(snapToEdge({ x: 10, y: -500 }, PHONE)?.y).toBe(MIN_Y);
    expect(snapToEdge({ x: 10, y: 5000 }, PHONE)?.y).toBe(MAX_Y);
  });

  it("clampToBounds restores a saved side and clamps y when the screen size changes", () => {
    expect(clampToBounds({ side: "left", y: 500 }, PHONE)).toEqual({
      side: "left",
      x: LEFT_X,
      y: 500,
    });
    // Rotated / smaller frame: the saved y no longer fits.
    const small: FloatingWidgetBounds = { width: 320, height: 568, top: 100, bottom: 100 };
    expect(clampToBounds({ side: "right", y: 700 }, small)).toEqual({
      side: "right",
      x: 320 - FLOATING_WIDGET_EDGE_INSET - FLOATING_WIDGET_BUBBLE_SIZE,
      y: 568 - 100 - FLOATING_WIDGET_BUBBLE_SIZE,
    });
    // The Flash Sale bar lifting overlayBottom pushes a low bubble up.
    const withBar = { ...PHONE, bottom: PHONE.bottom + 64 };
    expect(clampToBounds({ side: "right", y: MAX_Y }, withBar)?.y).toBe(MAX_Y - 64);
  });

  it("hides when the vertical range is inverted instead of covering the bottom overlay", () => {
    const squat: FloatingWidgetBounds = { width: 390, height: 300, top: 200, bottom: 120 };
    expect(clampToBounds({ side: "left", y: 999 }, squat)).toBeNull();
  });

  it("returns null for unusable bounds so the widget hides", () => {
    expect(clampToBounds({ side: "left", y: 0 }, { ...PHONE, width: 0 })).toBeNull();
    expect(snapToEdge({ x: 0, y: 0 }, { ...PHONE, height: Number.NaN })).toBeNull();
    expect(defaultFloatingWidgetPlacement({ ...PHONE, width: 90 })).toBeNull();
  });

  it("clampDragPoint keeps a lifted bubble inside the frame", () => {
    expect(clampDragPoint({ x: -40, y: -40 }, PHONE)).toEqual({ x: 22, y: MIN_Y });
    expect(clampDragPoint({ x: 999, y: 9999 }, PHONE)).toEqual({
      x: PHONE.width - FLOATING_WIDGET_BUBBLE_SIZE,
      y: MAX_Y,
    });
  });

  it("treats movement of 6dp or less as a tap and more as a drag", () => {
    expect(FLOATING_WIDGET_TAP_SLOP).toBe(6);
    expect(isFloatingWidgetTap(0, 0)).toBe(true);
    expect(isFloatingWidgetTap(6, 0)).toBe(true);
    expect(isFloatingWidgetTap(-4, 4)).toBe(true);
    expect(isFloatingWidgetTap(5, 5)).toBe(false);
    expect(isFloatingWidgetTap(0, -7)).toBe(false);
    expect(isFloatingWidgetTap(Number.NaN, 0)).toBe(false);
  });
});

describe("floating widget destinations", () => {
  it("resolves a closed app key through the banner contract", () => {
    expect(resolveFloatingWidgetTarget({ kind: "app", destination: "quest" })).toEqual({
      kind: "app",
      href: "/quest",
    });
    expect(
      resolveFloatingWidgetTarget({ kind: "app", destination: "shop:6512ab" }),
    ).toEqual({ kind: "app", href: "/shop/6512ab" });
  });

  it("resolves only https external links", () => {
    expect(
      resolveFloatingWidgetTarget({
        kind: "external",
        url: "https://gogocash.co/songkran",
      }),
    ).toEqual({ kind: "external", url: "https://gogocash.co/songkran" });
    for (const url of [
      "http://gogocash.co/songkran",
      "javascript:alert(1)",
      "intent://scan#Intent;end",
      "https://user:pass@gogocash.co/",
      " https://gogocash.co/",
      "",
    ]) {
      expect(resolveFloatingWidgetTarget({ kind: "external", url })).toBeNull();
    }
  });

  it("returns null for an unknown key or kind so the widget hides", () => {
    expect(resolveFloatingWidgetTarget({ kind: "app", destination: "withdraw" })).toBeNull();
    expect(resolveFloatingWidgetTarget({ kind: "app", destination: "shop:" })).toBeNull();
    expect(
      resolveFloatingWidgetTarget({ kind: "sheet", destination: "quest" } as never),
    ).toBeNull();
    expect(resolveFloatingWidgetTarget(null as never)).toBeNull();
  });
});

describe("floating widget motion", () => {
  it("uses the animated image only without Reduce Motion", () => {
    expect(resolveFloatingWidgetImage(WIDGET, false)).toEqual({
      uri: WIDGET.animatedImageUrl,
      animated: true,
    });
    expect(resolveFloatingWidgetImage(WIDGET, true)).toEqual({
      uri: WIDGET.imageUrl,
      animated: false,
    });
    expect(
      resolveFloatingWidgetImage({ ...WIDGET, animatedImageUrl: null }, false),
    ).toEqual({ uri: WIDGET.imageUrl, animated: false });
  });

  it("autoplays only when not reduced, focused and the app is active", () => {
    const base = { animated: true, reduced: false, focused: true, appActive: true };
    expect(shouldAutoplayFloatingWidget(base)).toBe(true);
    expect(shouldAutoplayFloatingWidget({ ...base, reduced: true })).toBe(false);
    expect(shouldAutoplayFloatingWidget({ ...base, focused: false })).toBe(false);
    expect(shouldAutoplayFloatingWidget({ ...base, appActive: false })).toBe(false);
    expect(shouldAutoplayFloatingWidget({ ...base, animated: false })).toBe(false);
  });

  it("loops a preset only when focused, active and not reduced", () => {
    const base = { motion: "pulse" as const, reduced: false, focused: true, appActive: true };
    expect(shouldLoopFloatingWidgetMotion(base)).toBe(true);
    expect(shouldLoopFloatingWidgetMotion({ ...base, motion: "none" })).toBe(false);
    expect(shouldLoopFloatingWidgetMotion({ ...base, reduced: true })).toBe(false);
    expect(shouldLoopFloatingWidgetMotion({ ...base, focused: false })).toBe(false);
    expect(shouldLoopFloatingWidgetMotion({ ...base, appActive: false })).toBe(false);
  });

  it("maps presets to transform-only values (bob −7, pulse 1.08, wiggle ±8°)", () => {
    expect(floatingWidgetMotionTransform("none", 1)).toEqual([]);
    expect(floatingWidgetMotionTransform("bob", 0)).toEqual([{ translateY: -0 }]);
    expect(floatingWidgetMotionTransform("bob", 1)).toEqual([{ translateY: -7 }]);
    expect(floatingWidgetMotionTransform("pulse", 0)).toEqual([{ scale: 1 }]);
    expect(floatingWidgetMotionTransform("pulse", 1)).toEqual([{ scale: 1.08 }]);
    const peak = floatingWidgetMotionTransform("wiggle", 1 / 6)[0] as { rotate: string };
    expect(Number.parseFloat(peak.rotate)).toBeCloseTo(8, 5);
    const trough = floatingWidgetMotionTransform("wiggle", 0.5)[0] as { rotate: string };
    expect(Number.parseFloat(trough.rotate)).toBeCloseTo(-8, 5);
    // Every preset returns transforms only — no opacity, size or layout keys.
    for (const motion of ["bob", "pulse", "wiggle"] as const) {
      for (const entry of floatingWidgetMotionTransform(motion, 0.3)) {
        expect(Object.keys(entry).every((key) => ["translateY", "scale", "rotate"].includes(key))).toBe(true);
      }
    }
  });
});

describe("bangkokDayKey", () => {
  it("turns over at 17:00Z (Bangkok midnight, UTC+7, no DST)", () => {
    expect(bangkokDayKey(Date.parse("2026-09-27T16:59:59.999Z"))).toBe("2026-09-27");
    expect(bangkokDayKey(Date.parse("2026-09-27T17:00:00.000Z"))).toBe("2026-09-28");
  });

  it("rolls months and years", () => {
    expect(bangkokDayKey(Date.parse("2026-09-30T17:00:00Z"))).toBe("2026-10-01");
    expect(bangkokDayKey(Date.parse("2026-12-31T17:00:00Z"))).toBe("2027-01-01");
    expect(bangkokDayKey(Date.parse("2028-02-28T17:30:00Z"))).toBe("2028-02-29");
  });
});

describe("floating widget persistence", () => {
  beforeEach(() => {
    resetFloatingWidgetSessionForTests();
  });
  afterEach(() => {
    setFloatingWidgetStoreForTests(null);
    resetFloatingWidgetSessionForTests();
  });

  it("restores the position saved for the same widget id only", async () => {
    const store = memoryStore();
    setFloatingWidgetStoreForTests(store);
    await saveFloatingWidgetPosition("songkran_2026", { side: "left", y: 412 });
    const now = Date.parse("2026-09-27T05:00:00Z");
    expect((await readFloatingWidgetPrefs("songkran_2026", now)).position).toEqual({
      side: "left",
      y: 412,
    });
    expect((await readFloatingWidgetPrefs("another_widget", now)).position).toBeNull();
    // Only one position record is kept: storage cannot grow per widget id.
    expect(JSON.parse(store.data.get(FLOATING_WIDGET_POSITION_STORAGE_KEY) ?? "")).toEqual({
      v: 1,
      widgetId: "songkran_2026",
      side: "left",
      y: 412,
    });
  });

  it("ignores a corrupt or foreign position record", async () => {
    for (const raw of [
      "not json",
      JSON.stringify({ v: 2, widgetId: "songkran_2026", side: "left", y: 1 }),
      JSON.stringify({ v: 1, widgetId: "songkran_2026", side: "top", y: 1 }),
      JSON.stringify({ v: 1, widgetId: "songkran_2026", side: "left", y: "1" }),
      JSON.stringify({ v: 1, widgetId: "songkran_2026", side: "left", y: Number.MAX_VALUE * 10 }),
      JSON.stringify(null),
    ]) {
      setFloatingWidgetStoreForTests(
        memoryStore({ [FLOATING_WIDGET_POSITION_STORAGE_KEY]: raw }),
      );
      expect((await readFloatingWidgetPrefs("songkran_2026", 0)).position).toBeNull();
    }
  });

  it("keeps a dismissal until the next Bangkok day, for that widget only", async () => {
    const store = memoryStore();
    setFloatingWidgetStoreForTests(store);
    const morning = Date.parse("2026-09-27T01:00:00Z"); // 08:00 Bangkok
    await markFloatingWidgetDismissed("songkran_2026", morning);
    expect(JSON.parse(store.data.get(FLOATING_WIDGET_DISMISSAL_STORAGE_KEY) ?? "")).toEqual({
      v: 1,
      widgetId: "songkran_2026",
      dayKey: "2026-09-27",
    });

    resetFloatingWidgetSessionForTests();
    const lateNight = Date.parse("2026-09-27T16:59:59Z"); // 23:59:59 Bangkok
    expect((await readFloatingWidgetPrefs("songkran_2026", lateNight)).dismissed).toBe(true);
    expect((await readFloatingWidgetPrefs("new_campaign", lateNight)).dismissed).toBe(false);
    const nextDay = Date.parse("2026-09-27T17:00:00Z"); // 00:00 Bangkok
    expect((await readFloatingWidgetPrefs("songkran_2026", nextDay)).dismissed).toBe(false);
  });

  it("holds a dismissal for the session even when the store cannot be written", async () => {
    setFloatingWidgetStoreForTests({
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    const now = Date.parse("2026-09-27T03:00:00Z");
    await expect(markFloatingWidgetDismissed("songkran_2026", now)).resolves.toBeUndefined();
    expect(await readFloatingWidgetPrefs("songkran_2026", now)).toEqual({
      position: null,
      dismissed: true,
    });
    // The latch is day-scoped too.
    expect(
      (await readFloatingWidgetPrefs("songkran_2026", Date.parse("2026-09-28T03:00:00Z")))
        .dismissed,
    ).toBe(false);
  });

  it("reads as not dismissed with no position when the store throws", async () => {
    setFloatingWidgetStoreForTests({
      getItem: () => Promise.reject(new Error("private mode")),
      setItem: () => Promise.reject(new Error("private mode")),
    });
    await expect(saveFloatingWidgetPosition("songkran_2026", { side: "left", y: 1 })).resolves.toBeUndefined();
    expect(await readFloatingWidgetPrefs("songkran_2026", 0)).toEqual({
      position: null,
      dismissed: false,
    });
  });

  it("claims the viewed event once per widget per session", () => {
    expect(claimFloatingWidgetView("songkran_2026")).toBe(true);
    expect(claimFloatingWidgetView("songkran_2026")).toBe(false);
    expect(claimFloatingWidgetView("new_campaign")).toBe(true);
    resetFloatingWidgetSessionForTests();
    expect(claimFloatingWidgetView("songkran_2026")).toBe(true);
  });
});

describe("parseFloatingWidgetResponse (strict)", () => {
  it("accepts the contract shape and drops unknown fields", () => {
    expect(
      parseFloatingWidgetResponse({
        widget: { ...WIDGET, tracking_link: "https://track.example/x", priority: 9 },
      }),
    ).toEqual({ ...WIDGET, appearance: null });
    expect(
      parseFloatingWidgetResponse({
        widget: {
          ...WIDGET,
          animatedImageUrl: null,
          motion: "none",
          link: { kind: "external", url: "https://gogocash.co/songkran" },
        },
      }),
    ).toEqual({
      ...WIDGET,
      appearance: null,
      animatedImageUrl: null,
      motion: "none",
      link: { kind: "external", url: "https://gogocash.co/songkran" },
    });
  });

  it("returns null for the flag-off / empty shape", () => {
    expect(parseFloatingWidgetResponse({ widget: null })).toBeNull();
    expect(parseFloatingWidgetResponse({})).toBeNull();
    expect(parseFloatingWidgetResponse(null)).toBeNull();
    expect(parseFloatingWidgetResponse("<html>")).toBeNull();
    expect(parseFloatingWidgetResponse([])).toBeNull();
  });

  it.each([
    ["id with spaces", { id: "bad id" }],
    ["empty id", { id: "" }],
    ["numeric id", { id: 12 }],
    ["blank label", { label: "   " }],
    ["long label", { label: "x".repeat(41) }],
    ["http image", { imageUrl: "http://media.gogocash.co/a.webp" }],
    ["missing image", { imageUrl: undefined }],
    ["data animated image", { animatedImageUrl: "data:image/gif;base64,AAAA" }],
    ["unknown motion", { motion: "spin" }],
    ["unknown app key", { link: { kind: "app", destination: "withdraw" } }],
    ["http external", { link: { kind: "external", url: "http://gogocash.co" } }],
    ["js external", { link: { kind: "external", url: "javascript:alert(1)" } }],
    ["link kind missing", { link: { destination: "quest" } }],
    ["endsAt without offset", { endsAt: "2026-10-01T16:59:59" }],
    ["endsAt garbage", { endsAt: "tomorrow" }],
  ])("rejects %s", (_name, patch) => {
    expect(parseFloatingWidgetResponse({ widget: { ...WIDGET, ...patch } })).toBeNull();
  });
});

describe("fetchFloatingWidget (never throws)", () => {
  const okResponse = (body: unknown) =>
    ({ ok: true, json: async () => body }) as unknown as Response;

  it("GETs the public path with the market country and parses the body", async () => {
    const fetchImpl = vi.fn(async () => okResponse({ widget: WIDGET }));
    await expect(
      fetchFloatingWidget("https://api.example.test/", fetchImpl as never, "VN"),
    ).resolves.toEqual({ ...WIDGET, appearance: null });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.example.test${FLOATING_WIDGET_PATH}?country=VN`);
    expect(init.method).toBe("GET");
  });

  it("resolves null on a non-OK status, a bad body, a network error or no base URL", async () => {
    await expect(
      fetchFloatingWidget(
        "https://api.example.test",
        (async () => ({ ok: false, json: async () => ({ widget: WIDGET }) })) as never,
        "TH",
      ),
    ).resolves.toBeNull();
    await expect(
      fetchFloatingWidget(
        "https://api.example.test",
        (async () => ({
          ok: true,
          json: async () => {
            throw new SyntaxError("Unexpected token <");
          },
        })) as never,
        "TH",
      ),
    ).resolves.toBeNull();
    await expect(
      fetchFloatingWidget(
        "https://api.example.test",
        (async () => {
          throw new TypeError("Network request failed");
        }) as never,
        "TH",
      ),
    ).resolves.toBeNull();
    const neverCalled = vi.fn();
    await expect(fetchFloatingWidget("  ", neverCalled as never, "TH")).resolves.toBeNull();
    expect(neverCalled).not.toHaveBeenCalled();
  });
});

describe("floatingWidgetQueryKey", () => {
  it("roots on 'floating-widget' so Home pull-to-refetch can invalidate it", () => {
    expect(floatingWidgetQueryKey("https://api.example.test", "TH")).toEqual([
      "floating-widget",
      "https://api.example.test",
      "TH",
    ]);
  });
});
