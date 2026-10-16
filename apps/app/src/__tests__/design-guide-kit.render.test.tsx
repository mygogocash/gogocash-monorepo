import { createElement } from "react";
import { View } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
// The app-wide text rules stay on, as on the preview: guide text must ignore them.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideWallet";
});

import { GText } from "@mobile/design/guide/GuideText";
import { GuideButton, GuideMenuRow, GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { GuideDock } from "@mobile/design/guide/GuideDock";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GUIDE } from "@mobile/design/guide/guideTokens";
import { X } from "@mobile/theme/icons";

/** Hex → the channel list a computed colour reports (react-native-web writes rgb() or rgba(…, 1.00)). */
const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};
const channels = (css: string) => (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => String(Math.round(Number(v)))).join(",");

/** A stand-in icon for a row: the icon stub drops colour, this one writes it onto the element. */
const RowIconProbe = (props: { color?: string }) => createElement(View as never, { dataSet: { color: props.color }, testID: "icon-row" });

describe("design guide kit (owner approved the guide + 7 picks, 2026-10-08)", () => {
  it("guide text > given the app text rules are on > then a 22 page title keeps 22 on a 28 line", () => {
    render(createElement(GText, { size: 22, bold: true, testID: "t" }, "กระเป๋าเงิน"));
    const el = screen.getByTestId("t");
    expect(getComputedStyle(el).fontSize).toBe("22px");
    expect(getComputedStyle(el).lineHeight).toBe("28px");
    expect(getComputedStyle(el).fontWeight).toBe("700");
  });

  it("guide text > given the 44 Quest number > then the app ladder does not shrink it to 34", () => {
    render(createElement(GText, { size: 44, bold: true, testID: "n" }, "1,250"));
    expect(getComputedStyle(screen.getByTestId("n")).fontSize).toBe("44px");
  });

  it("guide text > given grey 12 words > then they stay Regular, not the app's Light", () => {
    render(createElement(GText, { size: 12, color: GUIDE.ink2, testID: "g" }, "8 ต.ค."));
    const el = screen.getByTestId("g");
    expect(getComputedStyle(el).fontWeight).toBe("400");
    expect(channels(getComputedStyle(el).color)).toBe(rgb(GUIDE.ink2));
  });

  it("main button > given it is ready > then white words with a soft edge sit on the main green #00CC98, 52 high, full round", () => {
    render(createElement(GuideButton, { label: "ตกลง", onPress: () => {}, testID: "b" }));
    const el = screen.getByTestId("b");
    expect(channels(getComputedStyle(el).backgroundColor)).toBe(rgb("#00CC98"));
    const words = getComputedStyle(screen.getByText("ตกลง"));
    expect(channels(words.color)).toBe(rgb("#FFFFFF"));
    expect(words.textShadow).toContain("0.48");
    expect(getComputedStyle(el).height).toBe("52px");
    expect(getComputedStyle(el).borderTopLeftRadius).toBe("999px");
  });

  it("main button > given an icon beside the words > then the white icon gets the same soft deep-green edge (owner, 2026-10-15)", () => {
    render(createElement(GuideButton, { icon: X, label: "เพิ่มวิธีการ", onPress: () => {}, testID: "bi" }));
    const edge = getComputedStyle(screen.getByTestId("bi-icon")).filter;
    expect(edge).toContain("drop-shadow");
    expect(edge).toContain("0.48");
  });

  it("band button > given words beside its icon > then the words take the icon's green #00AA80 (owner, 2026-10-15)", () => {
    render(createElement(GuideButton, { icon: X, kind: "bandSmall", label: "ถอนเงิน", onPress: () => {}, testID: "band" }));
    expect(channels(getComputedStyle(screen.getByText("ถอนเงิน")).color)).toBe(rgb("#00AA80"));
  });

  it("band button > given no icon and a white card (Withdraw coupon Apply) > then the words stay the deep link green #005D46", () => {
    render(createElement(GuideButton, { kind: "bandSmall", label: "ใช้", onPress: () => {}, testID: "apply" }));
    expect(channels(getComputedStyle(screen.getByText("ใช้")).color)).toBe(rgb("#005D46"));
  });

  it("menu row badge > given the pale mint tag > then its words are the icon green #00AA80, as the Home disc (owner, 2026-10-15)", () => {
    render(createElement(GuideMenuRow, { badge: "เบต้า", icon: X, label: "แชทกับเรา", onPress: () => {} }));
    expect(channels(getComputedStyle(screen.getByText("เบต้า")).color)).toBe(rgb("#00AA80"));
  });

  it("menu row > given a plain row > then its icon is ink like its words (owner: icon and label one colour, 2026-10-15)", () => {
    render(createElement(GuideMenuRow, { icon: RowIconProbe, label: "แชทกับเรา", onPress: () => {} }));
    expect(screen.getByTestId("icon-row").getAttribute("data-color")).toBe("#1F2421");
    expect(channels(getComputedStyle(screen.getByText("แชทกับเรา")).color)).toBe(rgb("#1F2421"));
  });

  it("bottom nav > given the selected tab > then its word takes the icon's green #00AA80 (owner, 2026-10-15)", () => {
    const items = [
      { href: "/", label: "Home" },
      { href: "/profile", label: "Profile" },
    ] as never;
    render(createElement(GuideDock, { activeRouteId: "profile", bottomInset: 0, items, onPress: () => {} }));
    const selected = screen.getByRole("tab", { selected: true });
    const word = selected.querySelector("[dir]") ?? selected.lastElementChild;
    expect(word).not.toBeNull();
    expect(channels(getComputedStyle(word as Element).color)).toBe(rgb("#00AA80"));
  });

  it("main button > given it is not ready > then it is Surface with Ink 3 words and cannot be pressed", () => {
    const onPress = vi.fn();
    render(createElement(GuideButton, { disabled: true, label: "ตกลง", onPress, testID: "b" }));
    const el = screen.getByTestId("b");
    expect(channels(getComputedStyle(el).backgroundColor)).toBe(rgb(GUIDE.surface));
    expect(channels(getComputedStyle(screen.getByText("ตกลง")).color)).toBe(rgb(GUIDE.ink3));
    fireEvent.click(el);
    expect(onPress).not.toHaveBeenCalled();
  });

  it("main button > given it is working > then the words give way to a spinner and a second tap does nothing", () => {
    const onPress = vi.fn();
    render(createElement(GuideButton, { label: "ตกลง", loading: true, onPress, testID: "b" }));
    expect(screen.queryByText("ตกลง")).toBeNull();
    expect(screen.getByTestId("b-spinner")).toBeTruthy();
    fireEvent.click(screen.getByTestId("b"));
    expect(onPress).not.toHaveBeenCalled();
  });

  it("outline button > given the full-width outline kind > then it is white with a Line edge and 52 high (pick 3)", () => {
    render(createElement(GuideButton, { kind: "outline", label: "ดูเพิ่มเติม", onPress: () => {}, testID: "o" }));
    const el = screen.getByTestId("o");
    expect(channels(getComputedStyle(el).backgroundColor)).toBe(rgb(GUIDE.white));
    expect(channels(getComputedStyle(el).borderTopColor)).toBe(rgb(GUIDE.line));
    expect(getComputedStyle(el).height).toBe("52px");
  });

  it("round button > given any round button > then it is a 44 circle (pick 1)", () => {
    render(createElement(GuideRoundButton, { accessibilityLabel: "ปิด", icon: X, onPress: () => {}, testID: "r" }));
    const el = screen.getByTestId("r");
    expect(getComputedStyle(el).width).toBe("44px");
    expect(getComputedStyle(el).height).toBe("44px");
  });

  it("sheet > given it is open > then it has the handle, a 44 close button and 24 top corners; close calls back", () => {
    const onClose = vi.fn();
    render(createElement(GuideSheet, { children: createElement(GText, { size: 14 }, "body"), onClose, title: "เลือกเดือน", visible: true }));
    const panel = screen.getByTestId("guide-sheet-panel");
    expect(getComputedStyle(panel).borderTopLeftRadius).toBe("24px");
    expect(screen.getByTestId("guide-sheet-handle")).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/^(Close|ปิด)$/));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
