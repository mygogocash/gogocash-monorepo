import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Production and the Perf budgets admin check build with
 * `NEXT_PUBLIC_ADMIN_DESIGN_MIX` empty (fail-closed classic). A static import
 * of `AdminFrame` still put the redesign frame — motion, command palette, and
 * the kit Dialog — on every page's first-load JavaScript. Load the redesign
 * frame only through `next/dynamic` so the classic build's shared and median
 * budgets stay clear of it.
 */
const layout = readFileSync(join(__dirname, "layout.tsx"), "utf8");

describe("(admin) layout first-load bundle", () => {
  it("loads AdminFrame on demand, not in the classic layout's first chunk", () => {
    expect(layout).not.toMatch(/^import AdminFrame from/m);
    expect(layout).toMatch(
      /const AdminFrame = dynamic\(\s*\(\) => import\("@\/redesign\/frame\/AdminFrame"\)/,
    );
  });

  it("loads CarriedToast on demand (create-brand piece only)", () => {
    expect(layout).not.toMatch(/^import CarriedToast from/m);
    expect(layout).toMatch(
      /const CarriedToast = dynamic\(\s*\(\) => import\("@\/redesign\/create-brand\/CarriedToast"\)/,
    );
  });
});
