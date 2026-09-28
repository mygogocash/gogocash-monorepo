import { describe, expect, it } from "vitest";
import { parseFlashSaleCurrentResponse } from "@mobile/screens/home/flashSale/flashSaleModel";
import { parseFloatingWidgetResponse } from "@mobile/screens/home/floatingWidget/floatingWidgetApi";
import { clampDragPoint, clampToBounds, defaultFloatingWidgetPlacement, snapToEdge } from "@mobile/screens/home/floatingWidget/floatingWidgetModel";

const campaign = {
  id: "sale", title: "Sale", subtitle: null,
  startsAt: "2026-09-28T00:00:00Z", endsAt: "2026-09-29T00:00:00Z",
};
const widget = {
  id: "widget", label: "Rewards", imageUrl: "https://media.gogocash.co/widget.png",
  animatedImageUrl: null, motion: "none", link: { kind: "app", destination: "quest" },
  endsAt: "2026-09-29T00:00:00Z",
};
const custom = {
  preset: "custom",
  light: { background: "#FFFFFF", text: "#111111", accent: "#005500" },
  dark: { background: "#000000", text: "#FFFFFF", accent: "#FFFF00" },
};
function sale(appearance: unknown) {
  return parseFlashSaleCurrentResponse({
    status: "upcoming", serverNow: "2026-09-27T20:00:00Z",
    campaign: { ...campaign, appearance },
  })?.campaign;
}
describe("customer appearance parsing", () => {
  it.each([{ preset: "coral" }, { preset: "green" }, { preset: "blue" }, custom])(
    "preserves a valid Flash Sale appearance %j", (appearance) => {
      expect(sale(appearance)).toEqual({ ...campaign, appearance });
    },
  );
  it.each([undefined, null, [], "blue", { preset: "unknown" }, { ...custom, dark: null },
    { ...custom, light: { background: "#FFFFFF", text: "#FFFFFF", accent: "#005500" } }])(
    "defaults malformed or absent Flash Sale appearance %j without hiding the campaign", (appearance) => {
      expect(sale(appearance)).toEqual({ ...campaign, appearance: null });
    },
  );
  it.each([48, 64, 80] as const)("preserves every widget shape and corner at %idp", (size) => {
    for (const shape of ["circle", "rounded-square", "artwork"] as const) {
      for (const corner of ["top-left", "top-right", "bottom-left", "bottom-right"] as const) {
        const appearance = { size, shape, corner };
        expect(parseFloatingWidgetResponse({ widget: { ...widget, appearance } })?.appearance).toEqual(appearance);
      }
    }
  });
  it.each([undefined, null, [], "circle", { size: 49, shape: "circle", corner: "top-left" },
    { size: 64, shape: "circle" }, { size: 64, shape: "bad", corner: "bottom-right" }])(
    "defaults malformed or absent widget appearance %j without hiding the widget", (appearance) => {
      expect(parseFloatingWidgetResponse({ widget: { ...widget, appearance } })).toEqual({ ...widget, appearance: null });
    },
  );
});

describe("appearance-sized widget placement", () => {
  const bounds = { width: 390, height: 844, top: 142, bottom: 110 };
  it("hides when the safe area cannot hold the selected size", () => {
    expect(defaultFloatingWidgetPlacement({ ...bounds, height: 390, bottom: 180, size: 80 })).toBeNull();
  });
  it("keeps the whole 44dp close target in bounds at a left corner and during a drag", () => {
    expect(defaultFloatingWidgetPlacement({ ...bounds, size: 48 }, "top-left")!.x).toBeGreaterThanOrEqual(22);
    expect(clampDragPoint({ x: -100, y: 142 }, { ...bounds, size: 80 }).x).toBeGreaterThanOrEqual(22);
  });
  it.each([
    [48, 320, 686], [64, 304, 670], [80, 288, 654],
  ] as const)("places %idp in every starting corner", (size, right, bottom) => {
    const frame = { ...bounds, size };
    expect(defaultFloatingWidgetPlacement(frame, "top-left")).toEqual({ side: "left", x: 22, y: 142 });
    expect(defaultFloatingWidgetPlacement(frame, "top-right")).toEqual({ side: "right", x: right, y: 142 });
    expect(defaultFloatingWidgetPlacement(frame, "bottom-left")).toEqual({ side: "left", x: 22, y: bottom });
    expect(defaultFloatingWidgetPlacement(frame, "bottom-right")).toEqual({ side: "right", x: right, y: bottom });
  });
  it("preserves a saved side and height, then clamps for rotation and a tall Flash Sale bar", () => {
    const saved = { side: "left", y: 600 } as const;
    expect(clampToBounds(saved, { ...bounds, size: 80 })).toEqual({ side: "left", x: 22, y: 600 });
    expect(clampToBounds(saved, { width: 844, height: 390, top: 100, bottom: 110, size: 80 }))
      .toEqual({ side: "left", x: 22, y: 200 });
    expect(clampToBounds(saved, { ...bounds, bottom: 300, size: 80 })?.y).toBe(464);
  });
  it("uses the displayed size for drag bounds, nearest edge, and frames too small to display", () => {
    const frame = { ...bounds, size: 80 as const };
    expect(clampDragPoint({ x: 1000, y: 1000 }, frame)).toEqual({ x: 310, y: 654 });
    expect(snapToEdge({ x: 156, y: 500 }, frame)).toEqual({ side: "right", x: 288, y: 500 });
    expect(defaultFloatingWidgetPlacement({ ...frame, width: 100 })).toBeNull();
  });
});
