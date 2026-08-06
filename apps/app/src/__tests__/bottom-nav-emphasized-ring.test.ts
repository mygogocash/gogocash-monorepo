import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const nav = readFileSync(
  resolve(root, "src/components/CustomerMobileBottomNav.tsx"),
  "utf8",
);

/** The `bottomNavIconEmphasized` style block — the raised Wallet disc. */
const emphasizedBlock =
  nav.match(/bottomNavIconEmphasized:\s*\{([\s\S]*?)\n\s*\},/)?.[1] ?? "";

/**
 * Owner call 2026-08-06: in light mode the near-black rim read as a hard
 * outline on the white bar, so the ring takes the same green the selected tab
 * label uses. Dark mode keeps the rim — there it deliberately punches the disc
 * through the frosted panel.
 */
describe("bottom nav emphasized ring", () => {
  it("wallet disc > given the style block > then it exists and is not empty", () => {
    expect(emphasizedBlock).not.toBe("");
  });

  it("wallet disc > given light mode > then the ring uses the selected-tab green", () => {
    expect(emphasizedBlock).toMatch(
      /borderColor:\s*pickThemed\(\s*colors,\s*colors\.primaryDark\s*,/,
    );
  });

  it("wallet disc > given dark mode > then the punched-through rim is preserved", () => {
    expect(emphasizedBlock).toMatch(
      /borderColor:\s*pickThemed\([\s\S]*?"rgba\(15,17,16,0\.9\)"\s*\)/,
    );
  });

  it("wallet disc > given either theme > then no bare hardcoded rim remains", () => {
    expect(emphasizedBlock).not.toMatch(/borderColor:\s*"rgba\(15,17,16,0\.9\)"/);
  });

  it("palette > given the ring green > then light resolves to the brand dark green", () => {
    expect(lightColors.primaryDark).toBe("#00AA80");
    // Documents that the dark branch is a literal, not this token.
    expect(darkColors.primaryDark).toBe("#33D9AD");
  });
});
