import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function read(rel: string): string {
  return readFileSync(resolve(root, rel), "utf8");
}

describe("CustomerMobileBottomNav unify (#1148 Phase 2)", () => {
  const shared = read("src/components/CustomerMobileBottomNav.tsx");
  const homeNav = read("src/screens/home/CustomerMobileBottomNav.tsx");
  const homeScreen = read("src/screens/CustomerHomeScreen.tsx");
  const shell = read("src/components/AccountPageShell.tsx");

  it("shared bottom nav > given tabs > then each pressable has accessibilityLabel from tc(item.label)", () => {
    expect(shared).toMatch(
      /const label = tc\(item\.label\);[\s\S]*accessibilityLabel=\{label\}/,
    );
    expect(shared).toContain("MotionPressable");
    expect(shared).toContain("pressScale={motion.scale.subtlePress}");
  });

  it("shared bottom nav > given Thai labels > then allows two lines and does not hard-cap at 96px", () => {
    expect(shared).toMatch(/numberOfLines=\{2\}/);
    expect(shared).not.toMatch(/bottomNavLabel:[\s\S]*?maxWidth:\s*96/);
  });

  it("home bottom nav > given unify > then re-exports the shared component (no second implementation)", () => {
    expect(homeNav).toContain(
      'from "@mobile/components/CustomerMobileBottomNav"',
    );
    expect(homeNav).not.toContain("filterHiddenBottomNavItems");
    expect(homeNav).not.toContain("queueProtectedBottomNavWhileSessionHydrates");
  });

  it("CustomerHomeScreen > given bottom nav > then imports the shared component path", () => {
    expect(homeScreen).toContain(
      'from "@mobile/components/CustomerMobileBottomNav"',
    );
    expect(homeScreen).not.toContain(
      'from "./home/CustomerMobileBottomNav"',
    );
  });

  it("AccountPageShell desktop rail > given menu rows > then every control has an accessibilityLabel", () => {
    expect(shell).toContain("accessibilityLabel={label}");
    expect(shell).toContain("accessibilityLabel={tc(sub.label)}");
    expect(shell).toContain("accessibilityLabel={tc(\"Log Out\")}");
  });
});
