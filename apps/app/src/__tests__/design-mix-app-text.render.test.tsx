import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules";
});

import { Text, TextInput } from "@mobile/theme/AppText";

describe("app text in the local design mix: bank sizes and iPhone weights everywhere (owner, 2026-10-07)", () => {
  it("Text > given a 13 Heavy style > then it draws 12 Bold", () => {
    render(createElement(Text, { style: { fontSize: 13, fontWeight: "800" }, testID: "t" }, "สวัสดี"));
    const style = getComputedStyle(screen.getByTestId("t"));
    expect(style.fontSize).toBe("12px");
    expect(style.fontWeight).toBe("700");
  });

  it("TextInput > given a 17 style > then it draws 16", () => {
    render(createElement(TextInput, { style: { fontSize: 17 }, testID: "i" }));
    expect(getComputedStyle(screen.getByTestId("i")).fontSize).toBe("16px");
  });

  it("Text > given a tab bar word at 10 > then it keeps 10 (the only text under 12)", () => {
    render(createElement(Text, { style: { fontSize: 10 }, testID: "tab", textRole: "tabBar" }, "หน้าแรก"));
    expect(getComputedStyle(screen.getByTestId("tab")).fontSize).toBe("10px");
  });

  it("Text > given a grey 12 helper line > then it draws Light", () => {
    render(createElement(Text, { style: { fontSize: 12, fontWeight: "500", color: "#9AA3A0" }, testID: "grey" }, "อัปเดตล่าสุด"));
    expect(getComputedStyle(screen.getByTestId("grey")).fontWeight).toBe("300");
  });

  it("Text > given words at 28 > then they draw 16 with the 22 line", () => {
    render(createElement(Text, { style: { fontSize: 28, lineHeight: 30 }, testID: "w" }, "ตั้งค่า MyCashBack"));
    const style = getComputedStyle(screen.getByTestId("w"));
    expect(style.fontSize).toBe("16px");
    expect(style.lineHeight).toBe("22px");
  });

  it("Text > given a big money number, even split in parts > then it keeps the number ladder (72 → 34)", () => {
    render(createElement(Text, { style: { fontSize: 72 }, testID: "n" }, "฿", 3180, ".24"));
    expect(getComputedStyle(screen.getByTestId("n")).fontSize).toBe("34px");
  });

  it("Text > given a number inside a nested text > then the outer text reads it as a number", () => {
    render(createElement(Text, { style: { fontSize: 28 }, testID: "outer" }, createElement(Text, null, "0.00"), " THB"));
    expect(getComputedStyle(screen.getByTestId("outer")).fontSize).toBe("28px");
  });

  it("TextInput > given a guide box (the Withdraw amount, 44) > then it keeps its guide size", () => {
    render(createElement(TextInput, { keyboardType: "decimal-pad", style: { fontSize: 44 }, testID: "amount", textRole: "guide" }));
    expect(getComputedStyle(screen.getByTestId("amount")).fontSize).toBe("44px");
  });

  it("TextInput > given a number box without a role > then it keeps the number ladder (44 → 34)", () => {
    render(createElement(TextInput, { keyboardType: "decimal-pad", style: { fontSize: 44 }, testID: "plain" }));
    expect(getComputedStyle(screen.getByTestId("plain")).fontSize).toBe("34px");
  });

  it("Text > given the Home greeting role at 22 > then it keeps 22", () => {
    render(createElement(Text, { style: { fontSize: 22 }, testID: "g", textRole: "greeting" }, "สวัสดี!"));
    expect(getComputedStyle(screen.getByTestId("g")).fontSize).toBe("22px");
  });

  it("Text > given an emoji icon at 34 > then it keeps 34", () => {
    render(createElement(Text, { style: { fontSize: 34 }, testID: "e" }, "📂"));
    expect(getComputedStyle(screen.getByTestId("e")).fontSize).toBe("34px");
  });

  it("TextInput > given a number pad field at 44 > then it draws 34 and keeps its own line height", () => {
    render(createElement(TextInput, { style: { fontSize: 44, lineHeight: 52 }, keyboardType: "decimal-pad", testID: "amount" }));
    const style = getComputedStyle(screen.getByTestId("amount"));
    expect(style.fontSize).toBe("34px");
    expect(style.lineHeight).toBe("52px");
  });

  it("TextInput > given a words field at 20 > then it draws 16", () => {
    render(createElement(TextInput, { style: { fontSize: 20 }, testID: "words" }));
    expect(getComputedStyle(screen.getByTestId("words")).fontSize).toBe("16px");
  });

  it("Text > given a one-line name in a fixed slot (16 on a 20 line) > then the line stays 20", () => {
    render(createElement(Text, { style: { fontSize: 16, lineHeight: 20 }, numberOfLines: 1, testID: "one" }, "Nova Travel Club"));
    expect(getComputedStyle(screen.getByTestId("one")).lineHeight).toBe("20px");
  });
});
