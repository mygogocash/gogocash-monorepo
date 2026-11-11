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

/**
 * The redesign tree (AdminFrame and everything under it: the command palette,
 * MotionRoot, the kit Dialog) and the motion library, by alias or by a
 * relative path.
 */
const FIRST_LOAD_BANNED =
  /^(?:@\/redesign\/|(?:\.\.?\/)+(?:[^"']*\/)?redesign\/|(?:framer-)?motion(?:\/|$))/;

/**
 * Every banned module the source pulls in statically: `import … from`,
 * `import type … from`, a bare `import "…"`, `export … from` and `require("…")`
 * (`import x = require("…")` too). A dynamic `import("…")` is the one form
 * that keeps a module off the first load, so it is not listed. Comments are
 * blanked first, so prose about an import never counts.
 */
function staticFirstLoadImports(source: string): string[] {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[\s;{}(),])\/\/.*$/gm, "$1");
  const specifiers = [
    ...code.matchAll(/\bfrom\s*["']([^"']+)["']/g),
    ...code.matchAll(/\bimport\s*["']([^"']+)["']/g),
    ...code.matchAll(/\brequire\s*\(\s*["']([^"']+)["']\s*\)/g),
  ].map((match) => match[1]);
  return specifiers.filter((specifier) => FIRST_LOAD_BANNED.test(specifier));
}

describe("(admin) layout first-load bundle", () => {
  it("pulls nothing from the redesign tree or motion in statically", () => {
    expect(staticFirstLoadImports(layout)).toEqual([]);
  });

  it("loads AdminFrame on demand, not in the classic layout's first chunk", () => {
    expect(layout).toMatch(
      /const AdminFrame = dynamic\(\s*\(\) => import\("@\/redesign\/frame\/AdminFrame"\)/,
    );
  });

  it("loads CarriedToast on demand (create-brand piece only)", () => {
    expect(layout).toMatch(
      /const CarriedToast = dynamic\(\s*\(\) => import\("@\/redesign\/create-brand\/CarriedToast"\)/,
    );
  });
});

// #5841 review round 1, L-1: a side-effect import or a re-export brought the
// frame back (shared 340.9 KB, over budget) while the old one-spelling check
// stayed green. Every static spelling counts; only `import()` does not.
describe("the static-import scan behind that check", () => {
  it.each([
    ['import AdminFrame from "@/redesign/frame/AdminFrame";'],
    ['import "@/redesign/frame/AdminFrame";'],
    ["import '@/redesign/frame/AdminFrame';"],
    ['import {\n  default as Frame,\n} from "@/redesign/frame/AdminFrame";'],
    ['import type { FrameSheetKey } from "@/redesign/frame/FrameDock";'],
    ['import Frame from "../../redesign/frame/AdminFrame";'],
    ['export { default as AdminFrame } from "@/redesign/frame/AdminFrame";'],
    ['export * from "@/redesign/frame/AdminFrame";'],
    ['const Frame = require("@/redesign/frame/AdminFrame");'],
    ['import Frame = require("@/redesign/frame/AdminFrame");'],
    ['import CommandPalette from "@/redesign/frame/CommandPalette";'],
    ['import MotionRoot, { KitPresence } from "@/redesign/ui/MotionRoot";'],
    ['import Dialog from "@/redesign/ui/Dialog";'],
    ['import { AnimatePresence } from "motion/react";'],
    ['import { motion } from "framer-motion";'],
  ])("flags %j", (line) => {
    expect(staticFirstLoadImports(`"use client";\n${line}\n`)).toHaveLength(1);
  });

  it.each([
    [
      'const AdminFrame = dynamic(() => import("@/redesign/frame/AdminFrame"));',
    ],
    ['void import("@/redesign/frame/AdminFrame");'],
    ['// import "@/redesign/frame/AdminFrame";'],
    ['/* import AdminFrame from "@/redesign/frame/AdminFrame"; */'],
    ['{/* export * from "@/redesign/frame/AdminFrame" */}'],
    ['import AppHeader from "@/layout/AppHeader";'],
    ['import { isAdminDesignMixOn } from "@/config/adminDesignMix";'],
  ])("lets %j through", (line) => {
    expect(staticFirstLoadImports(`"use client";\n${line}\n`)).toEqual([]);
  });
});
