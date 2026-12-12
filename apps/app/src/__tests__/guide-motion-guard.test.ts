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
  ["src/screens/guide/age/AgeWheel.tsx", "wheel rows sit in a scrolling picker: a press shrink would flicker on every drag"],
  ["src/screens/guide/profileInfo/ProfileInfoPasswordSheet.tsx", "the dim backdrop is not a control"],
  ["src/components/LearnCenterViewer.tsx", "the scrim behind the guide is not a control"],
  ["src/components/PushPermissionPrimer.tsx", "the dim backdrop is not a control"],
]);

/*
 * A sheet the screen closes by removing it (`<GuideSheet visible>` with no
 * value) slides out only inside a GuideSheetPresence. When the removal happens
 * in another file than the one that draws the sheet, that file is listed here
 * with the files that wrap it; each of those must import GuideSheetPresence.
 */
export const GUIDE_SHEET_PRESENCE_EXEMPT: ReadonlyMap<string, readonly string[]> = new Map([
  ["src/screens/guide/invite/InviteInfoSheets.tsx", ["src/screens/guide/invite/InviteGuide.tsx"]],
  ["src/screens/guide/invite/InviteShareSheet.tsx", ["src/screens/guide/invite/InviteGuide.tsx"]],
  ["src/screens/guide/profileInfo/AddSignInStepUpSheet.tsx", ["src/screens/guide/profileInfo/useAddSignInStepUp.tsx"]],
  ["src/screens/guide/profileInfo/ProfileInfoEmailChangeSheet.tsx", ["src/screens/guide/profileInfo/ProfileInfoSheets.tsx"]],
  ["src/screens/guide/profileInfo/ProfileInfoGuideParts.tsx", ["src/screens/guide/profileInfo/ProfileInfoGuideEdit.tsx"]],
  ["src/screens/guide/profileInfo/ProfileInfoPhoneChangeSheet.tsx", ["src/screens/guide/profileInfo/ProfileInfoSheets.tsx"]],
  ["src/screens/guide/quest/QuestShareSheet.tsx", ["src/screens/guide/quest/QuestGuide.tsx"]],
  ["src/screens/guide/settings/SettingsGuideParts.tsx", ["src/screens/guide/settings/SettingsGuide.tsx"]],
  [
    "src/screens/guide/settings/SettingsGuideSheets.tsx",
    ["src/screens/guide/settings/SettingsGuide.tsx", "src/screens/guide/settings/SettingsGuideRoute.tsx"],
  ],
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

function read(relativePath: string): string {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

function rawPressableCount(relativePath: string): number {
  return read(relativePath).match(/<Pressable\b/g)?.length ?? 0;
}

/** Each `<GuideSheet …>` opening tag in a file. */
function guideSheetTags(source: string): string[] {
  const tags: string[] = [];
  for (const match of source.matchAll(/<GuideSheet\b/g)) {
    let depth = 0;
    for (let i = match.index; i < source.length; i += 1) {
      const c = source[i];
      if (c === "{") depth += 1;
      else if (c === "}") depth -= 1;
      else if (c === ">" && depth === 0) {
        tags.push(source.slice(match.index, i + 1));
        break;
      }
    }
  }
  return tags;
}

/** `visible` passed with no value: the screen closes the sheet by removing it. */
function closesByRemoval(tag: string): boolean {
  return !/\bvisible=\{/.test(tag) && /\bvisible\b/.test(tag);
}

function importsPresence(relativePath: string): boolean {
  return /import \{[^}]*\bGuideSheetPresence\b[^}]*\} from "(@mobile\/design\/guide|\.)\/GuideSheet"/.test(read(relativePath));
}

/** Components outside the guide folders that new-design screens draw (spec: shared parts are in scope). */
const SHARED_PRESS_FILES = [
  "src/components/LearnCenterViewer.tsx",
  "src/components/LineMiniAppSignInSetupCard.tsx",
  "src/components/PushPermissionPrimer.tsx",
  "src/referral/InviteePhonePrompt.tsx",
];

const SHEET_SCAN_DIRS = ["src/design/guide", "src/screens/guide"];
const SHARED_SHEET_FILES = ["src/components/PushPermissionPrimer.tsx"];

describe("guide motion guard", () => {
  it("guide > given every kit file, guide screen and shared guide part > then presses go through MotionPressable except the allowlisted ones", () => {
    const offenders = [...tsxFilesUnder("src/design/guide"), ...tsxFilesUnder("src/screens/guide"), ...SHARED_PRESS_FILES]
      .filter((file) => !GUIDE_RAW_PRESSABLE_ALLOWLIST.has(file))
      .map((file) => [file, rawPressableCount(file)] as const)
      .filter(([, count]) => count > 0)
      .map(([file, count]) => `${file} (${count})`);
    expect(offenders, `raw <Pressable> left in:\n${offenders.join("\n")}`).toEqual([]);
  });

  it("sheets > given every guide sheet > then none fades in as a whole", () => {
    const fading = [...SHEET_SCAN_DIRS.flatMap(tsxFilesUnder), ...SHARED_SHEET_FILES].filter((file) =>
      read(file).includes('animationType="fade"'),
    );
    expect(fading, `animationType="fade" left in:\n${fading.join("\n")}`).toEqual([]);
  });

  it("sheets > given a sheet the screen closes by removing it > then a GuideSheetPresence wraps it so it slides out", () => {
    const uncovered: string[] = [];
    for (const file of SHEET_SCAN_DIRS.flatMap(tsxFilesUnder).filter((f) => f !== "src/design/guide/GuideSheet.tsx")) {
      if (!guideSheetTags(read(file)).some(closesByRemoval)) continue;
      const wrappers = GUIDE_SHEET_PRESENCE_EXEMPT.get(file);
      if (wrappers) {
        for (const wrapper of wrappers) if (!importsPresence(wrapper)) uncovered.push(`${file} (wrapper ${wrapper} has no GuideSheetPresence)`);
      } else if (!importsPresence(file)) {
        uncovered.push(file);
      }
    }
    expect(uncovered, `sheets closed by removal without a presence:\n${uncovered.join("\n")}`).toEqual([]);
  });

  it("allowlist > given every allowlisted file > then it still exists and still keeps a raw Pressable, so no entry goes stale", () => {
    const stale = [...GUIDE_RAW_PRESSABLE_ALLOWLIST.keys()].filter((file) => !fs.existsSync(path.join(mobileRoot, file)) || rawPressableCount(file) === 0);
    expect(stale, `stale allowlist entries:\n${stale.join("\n")}`).toEqual([]);
  });
});
