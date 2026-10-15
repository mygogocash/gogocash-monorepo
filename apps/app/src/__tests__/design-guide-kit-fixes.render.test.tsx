import { createElement, forwardRef } from "react";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "phoneDock,dockLabelsBank,appTextRules,guideDock";
  process.env.EXPO_PUBLIC_ENABLE_GOLINK = "1";
});

// Same seams as design-guide-dock.render.test.tsx.
vi.mock("expo-router", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), navigate: vi.fn() }),
  usePathname: () => "/category/fashion",
  useLocalSearchParams: () => ({}),
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: false, ready: true }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => null,
}));
vi.mock("@mobile/lib/haptics", () => ({
  haptics: { impact: vi.fn(async () => {}), selection: vi.fn(async () => {}) },
}));

// react-native-web drops `hitSlop` on Pressable (only the iPhone build uses it),
// so this probe writes the touch area the control asks for onto the element.
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  const Pressable = forwardRef<unknown, Record<string, unknown>>(function SlopProbe(props, ref) {
    return createElement(actual.Pressable as never, { ...props, dataSet: { hitSlop: JSON.stringify(props.hitSlop ?? null) }, ref });
  });
  return { ...actual, Pressable };
});

// The icon stub drops colour; this probe writes the copy icon's colour onto the element.
vi.mock("@mobile/theme/icons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/theme/icons")>();
  const { View } = await vi.importActual<typeof import("react-native")>("react-native");
  const Copy = (props: { color?: string }) => createElement(View as never, { dataSet: { color: props.color }, testID: "icon-copy" });
  return { ...actual, Copy };
});

import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { GuideCopyPill, GuidePill, GuideSegmented } from "@mobile/design/guide/GuideBlocks";
import { View } from "react-native";

/** Hex → the channel list a computed colour reports (react-native-web writes rgb() or rgba(…, 1.00)). */
const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};
const channels = (css: string) => (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => String(Math.round(Number(v)))).join(",");

/** The touch area each side gets beyond the drawn box (a number means every side). */
const slopOf = (el: HTMLElement) => {
  const raw = JSON.parse(el.getAttribute("data-hit-slop") ?? "null") as number | Partial<Record<"bottom" | "left" | "right" | "top", number>> | null;
  const all = typeof raw === "number" ? raw : 0;
  const sides = typeof raw === "object" && raw ? raw : {};
  return { bottom: sides.bottom ?? all, left: sides.left ?? all, right: sides.right ?? all, top: sides.top ?? all };
};

describe("design guide kit fixes (preview bug sweep, 2026-10-09)", () => {
  it("guide bottom bar > given a page that renders it outside its scroll area > then it keeps the drawn absolute place", () => {
    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));
    expect(getComputedStyle(screen.getByTestId("guide-dock")).position).toBe("absolute");
  });

  it("guide tabs > given the drawn 36-high tabs > then each still answers a 44 touch, without growing or reaching into its neighbour", () => {
    render(
      createElement(GuideSegmented, {
        onChange: () => {},
        options: [
          { label: "ทั้งหมด", value: "all" },
          { label: "เข้า", value: "in" },
        ],
        value: "all",
      }),
    );
    for (const tab of screen.getAllByRole("tab")) {
      expect(getComputedStyle(tab).height).toBe("36px");
      const slop = slopOf(tab);
      expect(36 + slop.top + slop.bottom).toBeGreaterThanOrEqual(44);
      expect(slop.left + slop.right).toBe(0);
    }
  });

  it("copy pill > given its mint fill > the copy icon and the words are the Home menu icon green #00AA80 (owner, 2026-10-15)", () => {
    render(createElement(GuideCopyPill, { value: "WD-1234" }));
    const pill = screen.getByRole("button", { name: "Copy WD-1234" });
    expect(within(pill).getByTestId("icon-copy").getAttribute("data-color")).toBe("#00AA80");
    expect(channels(getComputedStyle(within(pill).getByText("Copy")).color)).toBe(rgb("#00AA80"));
  });

  it("month pill > given its leading icon beside the Ink words > the icon is Ink too (owner, 2026-10-15: one colour per button)", () => {
    const Calendar = (props: { color?: string }) => createElement(View as never, { dataSet: { color: props.color }, testID: "icon-month" });
    render(createElement(GuidePill, { icon: Calendar as never, label: "October 2026", onPress: () => {} }));
    const words = channels(getComputedStyle(screen.getByText("October 2026")).color);
    expect(words).toBe(rgb("#1F2421"));
    expect(rgb(screen.getByTestId("icon-month").getAttribute("data-color") ?? "#000000")).toBe(words);
  });
});
