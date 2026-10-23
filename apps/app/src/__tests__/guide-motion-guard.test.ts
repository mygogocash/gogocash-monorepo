import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/*
 * Guide motion guard (founder option B, 2026-10-23): every press in the new
 * design goes through MotionPressable, so it shrinks and eases back like the
 * menu bar. A raw <Pressable> snaps, and only the entries below may keep one,
 * each with its reason. Paths are relative to apps/app.
 */
export const GUIDE_RAW_PRESSABLE_ALLOWLIST: ReadonlyMap<string, string> = new Map([
  ["src/design/guide/GuideSheet.tsx", "the dim backdrop is not a control"],
  ["src/design/guide/GuideDock.tsx", "the menu bar keeps its own motion"],
]);

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function tsxFilesUnder(relativeDir: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(path.join(mobileRoot, dir), { withFileTypes: true })) {
      const rel = path.posix.join(dir, entry.name);
      if (entry.isDirectory()) walk(rel);
      else if (entry.name.endsWith(".tsx") && !entry.name.includes(".test.")) out.push(rel);
    }
  };
  walk(relativeDir);
  return out.sort();
}

function rawPressableCount(relativePath: string): number {
  const source = fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
  return source.match(/<Pressable\b/g)?.length ?? 0;
}

describe("guide motion guard", () => {
  it("guide kit > given every kit file > then presses go through MotionPressable except the allowlisted ones", () => {
    const offenders = tsxFilesUnder("src/design/guide")
      .filter((file) => !GUIDE_RAW_PRESSABLE_ALLOWLIST.has(file))
      .map((file) => [file, rawPressableCount(file)] as const)
      .filter(([, count]) => count > 0)
      .map(([file, count]) => `${file} (${count})`);
    expect(offenders, `raw <Pressable> left in:\n${offenders.join("\n")}`).toEqual([]);
  });
});
