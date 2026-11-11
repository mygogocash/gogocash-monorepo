import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { findRnWebOverlapTapRisks } from "@mobile/test-support/rnWebOverlapTapGuard";

/**
 * Tripwire for the RN-web stacking class that froze Withdraw (#5923 / #5928)
 * and then clipped the money-card eye to 44×38 (#5938).
 *
 * Lesson: docs/agents/lessons/app/2026-11-09-a-later-spacer-sibling-steals-taps-on-web.md
 * (#5982 may extend the lesson copy — this suite is the executable guard.)
 */

const appSrc = resolve(fileURLToPath(new URL("..", import.meta.url)));

/** Pre-#5928 GuideTintTop: hanging card, later spacer with no pointerEvents none. */
const PRE_5928_SPACER = `
export function GuideTintTop({ card, header }: { card: unknown; header: unknown }) {
  return (
    <View>
      <View style={{ backgroundColor: "tint", gap: 20, paddingHorizontal: 16 }}>
        {header}
        <View style={{ marginBottom: -96 }}>{card}</View>
      </View>
      <View style={{ height: 96 }} />
    </View>
  );
}
`;

/** Fixed #5928 shape: spacer lets taps through. */
const FIXED_5928_SPACER = `
export function GuideTintTop({ card, header }: { card: unknown; header: unknown }) {
  return (
    <View>
      <View style={{ backgroundColor: "tint", gap: 20, paddingHorizontal: 16 }}>
        {header}
        <View style={{ marginBottom: -96 }}>{card}</View>
      </View>
      <View style={{ height: 96, pointerEvents: "none" }} />
    </View>
  );
}
`;

/** Pre-#5938 GuideMoneyCard eye row: hanging 44 box, row has no zIndex. */
const PRE_5938_EYE = `
function GuideMoneyEye() {
  return (
    <MotionPressable
      accessibilityRole="button"
      onPress={() => {}}
      style={{ height: 44, margin: -6, width: 44 }}
    />
  );
}
export function GuideMoneyCard() {
  return (
    <View>
      <View style={{ alignItems: "center", flexDirection: "row", gap: 8 }}>
        <Text>Withdrawable cashback</Text>
        <GuideMoneyEye />
      </View>
      <View style={{ alignItems: "baseline", flexDirection: "row", gap: 8 }}>
        <Text>100</Text>
      </View>
    </View>
  );
}
`;

/** Fixed #5938 shape: label row sits at zIndex 1. */
const FIXED_5938_EYE = `
function GuideMoneyEye() {
  return (
    <MotionPressable
      accessibilityRole="button"
      onPress={() => {}}
      style={{ height: 44, margin: -6, width: 44 }}
    />
  );
}
export function GuideMoneyCard() {
  return (
    <View>
      <View style={{ alignItems: "center", flexDirection: "row", gap: 8, zIndex: 1 }}>
        <Text>Withdrawable cashback</Text>
        <GuideMoneyEye />
      </View>
      <View style={{ alignItems: "baseline", flexDirection: "row", gap: 8 }}>
        <Text>100</Text>
      </View>
    </View>
  );
}
`;

/**
 * Files reviewed as safe false positives (decorative overlap, no member tap
 * target under the hang, or already guarded another way). Keep short; each
 * entry must still match the finder or the allowlist is stale.
 */
const REVIEWED_ALLOWLIST: Readonly<Record<string, string>> = {};

function listUiSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (
      entry === "node_modules" ||
      entry === "__tests__" ||
      entry === "test-support" ||
      entry === "dist"
    ) {
      continue;
    }
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...listUiSourceFiles(full));
      continue;
    }
    if (!/\.tsx$/.test(entry)) continue;
    if (/\.(?:test|spec|render\.test)\.tsx$/.test(entry)) continue;
    out.push(full);
  }
  return out;
}

describe("rn-web overlap tap finder (pre-#5928 / pre-#5938 mutants)", () => {
  it("RED: pre-#5928 spacer after a hanging card steals taps", () => {
    const hits = findRnWebOverlapTapRisks(PRE_5928_SPACER, "pre-5928.tsx");
    expect(hits.some((h) => h.kind === "spacer-cover")).toBe(true);
  });

  it("GREEN: #5928 spacer with pointerEvents none is clean", () => {
    expect(findRnWebOverlapTapRisks(FIXED_5928_SPACER, "fixed-5928.tsx")).toEqual(
      [],
    );
  });

  it("RED: pre-#5938 eye hang under a row with no zIndex steals the strip", () => {
    const hits = findRnWebOverlapTapRisks(PRE_5938_EYE, "pre-5938.tsx");
    expect(hits.some((h) => h.kind === "pressable-hang")).toBe(true);
  });

  it("GREEN: #5938 eye row with zIndex 1 is clean", () => {
    expect(findRnWebOverlapTapRisks(FIXED_5938_EYE, "fixed-5938.tsx")).toEqual(
      [],
    );
  });
});

describe("rn-web overlap tap sweep (apps/app UI)", () => {
  const files = listUiSourceFiles(appSrc).map((file) => ({
    rel: relative(appSrc, file).split("\\").join("/"),
    text: readFileSync(file, "utf8"),
  }));

  it("finds the app UI source tree", () => {
    expect(files.length).toBeGreaterThan(80);
  });

  it("no production UI file leaves a negative-margin hang covered by a later sibling without pointerEvents none or zIndex≥1", () => {
    const offenders = files
      .filter(({ rel }) => !REVIEWED_ALLOWLIST[rel])
      .flatMap(({ rel, text }) =>
        findRnWebOverlapTapRisks(text, rel).map((hit) => ({
          file: rel,
          ...hit,
        })),
      );
    expect(offenders).toEqual([]);
  });

  it("allowlist entries still match the finder (no stale excuses)", () => {
    const stale = Object.keys(REVIEWED_ALLOWLIST).filter((rel) => {
      const file = files.find((f) => f.rel === rel);
      if (!file) return true;
      return findRnWebOverlapTapRisks(file.text, rel).length === 0;
    });
    expect(stale).toEqual([]);
  });

  it("live GuideBlocks keeps both fixes the mutants encode", () => {
    const guide = files.find((f) => f.rel === "design/guide/GuideBlocks.tsx");
    expect(guide).toBeTruthy();
    expect(findRnWebOverlapTapRisks(guide!.text, guide!.rel)).toEqual([]);
    expect(guide!.text).toMatch(/pointerEvents:\s*"none"/);
    expect(guide!.text).toMatch(/zIndex:\s*1/);
  });
});
