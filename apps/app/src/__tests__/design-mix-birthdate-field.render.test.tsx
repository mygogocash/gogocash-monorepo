import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules";
});

import { BirthDateField } from "@mobile/components/BirthDateField";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

describe("BirthDateField in the local design mix (owner, 2026-10-07: one text ladder everywhere)", () => {
  it("web date box > given the app-wide text rule > then the date draws 16, not 17", () => {
    render(
      createElement(ThemeProvider, { children: createElement(BirthDateField, { accessibilityLabel: "วันเกิด", value: "", onChange: () => {}, testID: "birth" }) }),
    );
    expect(getComputedStyle(screen.getByTestId("birth")).fontSize).toBe("16px");
  });
});
