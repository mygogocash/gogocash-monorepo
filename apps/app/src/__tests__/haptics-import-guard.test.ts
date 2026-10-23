import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/*
 * Only `src/lib/haptics.ts` may import expo-haptics.
 *
 * The wrapper is where the haptic language lives (one feel per kind on both
 * platforms), where the member's Haptics switch is checked, and where web and
 * a missing native module are made harmless. A raw `Haptics.selectionAsync()`
 * bypasses all three: the tab bar had one, which buzzed on every tab change
 * for members who never asked for it and could not turn it off. This scan is
 * what keeps that from coming back.
 */
const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ALLOWED = new Set(["src/lib/haptics.ts"]);
const SKIPPED_DIRS = new Set(["node_modules", "__tests__", "test-support"]);

/** `import … from "expo-haptics"`, `import "expo-haptics"`, `import("expo-haptics")`, `require("expo-haptics")`, subpaths included. */
const EXPO_HAPTICS_IMPORT =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["']expo-haptics(?:\/[^"']*)?["']/;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) out.push(...sourceFiles(path.join(dir, entry.name)));
    } else if (/\.(?:[cm]?[jt]sx?)$/.test(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

describe("expo-haptics import guard", () => {
  const files = ["src", "app"].flatMap((dir) => sourceFiles(path.join(mobileRoot, dir)));

  it("scans the real app source", () => {
    // A broken walk would pass the guard by finding nothing to check.
    expect(files.length).toBeGreaterThan(500);
    expect(files.map((file) => path.relative(mobileRoot, file))).toContain("src/lib/haptics.ts");
  });

  it("the pattern recognises every import form", () => {
    for (const line of [
      'import * as Haptics from "expo-haptics";',
      "import { selectionAsync } from 'expo-haptics';",
      'import "expo-haptics";',
      'const mod = await import("expo-haptics");',
      'const mod = require("expo-haptics");',
      'import { AndroidHaptics } from "expo-haptics/build/Haptics.types";',
    ]) {
      expect(line).toMatch(EXPO_HAPTICS_IMPORT);
    }
    expect('import { haptics } from "@mobile/lib/haptics";').not.toMatch(EXPO_HAPTICS_IMPORT);
  });

  it("no module but src/lib/haptics.ts imports expo-haptics", () => {
    const offenders = files
      .map((file) => path.relative(mobileRoot, file).split(path.sep).join("/"))
      .filter((relative) => !ALLOWED.has(relative))
      .filter((relative) => EXPO_HAPTICS_IMPORT.test(fs.readFileSync(path.join(mobileRoot, relative), "utf8")));

    expect(offenders).toEqual([]);
  });
});

/*
 * Only `src/lib/` may drive the haptics engine itself.
 *
 * `lib/haptics` plays a KIND. Which kind a MOMENT gets, including "none", is
 * the owner-approved table `motion.haptic`, and `playHaptic(moment)`
 * (lib/hapticMoment) is its only reader. A screen that imports `lib/haptics`
 * and calls `haptics.success()` picks a feel by hand and cannot express
 * silence: that is how ten navigation rows came to buzz, the OTP field to tap
 * on every digit and a copy to play success (haptics audit, 2026-10-23). App
 * code names the moment; this scan fails any module outside `src/lib/` that
 * imports the engine or calls it.
 */
const ENGINE_MODULE = "src/lib/haptics";
/** Files that may still drive the engine directly, each with its reason. */
const ENGINE_ALLOWLIST = new Map<string, string>([
  // Out of scope for the 2026-10-24 migration (other work in flight on this screen).
  ["src/screens/CustomerWalletCouponsScreen.tsx", "migrated in a follow-up"],
]);
/** Every module specifier a file names: static, side-effect, dynamic and require forms. */
const MODULE_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;
/** A call on the engine object, any of its methods. */
const ENGINE_CALL = /\bhaptics\s*\.\s*(?:moment|press|commit|attention|success|impact|selection|error)\s*\(/;
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

const toRelative = (file: string) => path.relative(mobileRoot, file).split(path.sep).join("/");

/** Whether `specifier`, imported from `fromFile`, is `src/lib/haptics` (alias or relative, any extension). */
function namesEngine(fromFile: string, specifier: string): boolean {
  let target: string;
  if (specifier.startsWith("@mobile/")) {
    target = path.join(mobileRoot, "src", specifier.slice("@mobile/".length));
  } else if (specifier.startsWith(".")) {
    target = path.resolve(path.dirname(fromFile), specifier);
  } else {
    return false;
  }
  return toRelative(target).replace(/\.(?:[cm]?[jt]sx?)$/, "") === ENGINE_MODULE;
}

function drivesEngine(file: string): boolean {
  const source = fs.readFileSync(file, "utf8");
  if (ENGINE_CALL.test(source)) return true;
  return [...source.matchAll(MODULE_SPECIFIER)].some((match) => namesEngine(file, match[1]));
}

describe("haptics engine guard: app code plays moments through playHaptic", () => {
  const files = ["src", "app"].flatMap((dir) => sourceFiles(path.join(mobileRoot, dir)));
  const at = (relative: string) => path.join(mobileRoot, relative);

  it("recognises every way of naming lib/haptics, and nothing else", () => {
    expect(namesEngine(at("src/screens/X.tsx"), "@mobile/lib/haptics")).toBe(true);
    expect(namesEngine(at("src/screens/X.tsx"), "@mobile/lib/haptics.ts")).toBe(true);
    expect(namesEngine(at("src/screens/X.tsx"), "../lib/haptics")).toBe(true);
    expect(namesEngine(at("src/screens/guide/a/X.tsx"), "../../../lib/haptics")).toBe(true);
    expect(namesEngine(at("src/lib/hapticMoment.ts"), "./haptics")).toBe(true);
    for (const other of ["@mobile/lib/hapticMoment", "@mobile/lib/hapticsPreference", "@mobile/lib/hapticsPlatform", "expo-haptics", "../lib/haptics/extra"]) {
      expect(namesEngine(at("src/screens/X.tsx"), other), other).toBe(false);
    }
  });

  it("recognises a call on the engine, and not a moment played through the table", () => {
    for (const line of ["haptics.success();", 'void haptics.moment("failure");', "onPress={() => haptics.impact()}", "haptics . commit ()"]) {
      expect(line).toMatch(ENGINE_CALL);
    }
    expect('playHaptic("saveLanded");').not.toMatch(ENGINE_CALL);
    expect("// a phone that plays haptics. Silence by default").not.toMatch(ENGINE_CALL);
  });

  it("no module outside src/lib/ imports or calls the engine, except the allowlist", () => {
    const offenders = files
      .filter((file) => !TEST_FILE.test(file))
      .map(toRelative)
      .filter((relative) => !relative.startsWith("src/lib/") && !ENGINE_ALLOWLIST.has(relative))
      .filter((relative) => drivesEngine(at(relative)));

    // Name the moment instead: `playHaptic("saveLanded")` from @mobile/lib/hapticMoment,
    // adding a row to motion.haptic if no moment fits.
    expect(offenders).toEqual([]);
  });

  it("every allowlist entry still drives the engine and says why (a migrated file must leave the list)", () => {
    for (const [relative, reason] of ENGINE_ALLOWLIST) {
      expect(reason.trim(), relative).not.toBe("");
      expect(fs.existsSync(at(relative)), relative).toBe(true);
      expect(drivesEngine(at(relative)), relative).toBe(true);
    }
  });

  it("the router itself lives in src/lib/, so playHaptic can still reach the engine", () => {
    expect(drivesEngine(at("src/lib/hapticMoment.ts"))).toBe(true);
  });
});
