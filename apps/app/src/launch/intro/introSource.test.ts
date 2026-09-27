import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Source rules for the intro (brief §4.1, §11, §15 slice 2.2), checked on the
 * files themselves:
 * - no hex literals: every colour comes from a token (the serviceArt rule);
 * - animated styles set transform and opacity only;
 * - nothing heavy (Lottie, Skia, Rive, expo-battery) and no gesture handler.
 */

const dir = path.dirname(fileURLToPath(import.meta.url));
const sources = fs
  .readdirSync(dir)
  .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
  .map((name) => ({ name, text: fs.readFileSync(path.join(dir, name), "utf8") }));

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

describe("intro source rules", () => {
  it("finds the intro's production files", () => {
    expect(sources.map((source) => source.name).sort()).toEqual(
      expect.arrayContaining([
        "BurstField.tsx",
        "GoCoin.tsx",
        "Halo.tsx",
        "IntroLaunch.tsx",
        "ZoomDisc.tsx",
        "introDirector.ts",
        "introMotion.ts",
        "introTimeline.ts",
      ]),
    );
  });

  it("uses colour tokens, never hex literals", () => {
    const offenders = sources.filter(({ text }) =>
      /#[0-9a-fA-F]{3,8}\b/.test(stripComments(text)),
    );
    expect(offenders.map((source) => source.name)).toEqual([]);
  });

  it("animates only transform and opacity", () => {
    const allowed = new Set(["opacity", "transform"]);
    const offenders: string[] = [];
    let scanned = 0;
    for (const { name, text } of sources) {
      const code = stripComments(text);
      const styles = code.matchAll(/useAnimatedStyle\(\s*\(\)\s*=>\s*\(\{([\s\S]*?)\}\)\)/g);
      for (const match of styles) {
        scanned += 1;
        for (const key of match[1].matchAll(/^\s*(\w+):/gm)) {
          if (!allowed.has(key[1])) offenders.push(`${name}: ${key[1]}`);
        }
      }
    }
    expect(scanned).toBeGreaterThanOrEqual(10);
    expect(offenders).toEqual([]);
  });

  it("imports no new native animation or battery module, and no gesture handler", () => {
    const banned =
      /from "(lottie-react-native|@shopify\/react-native-skia|@rive-app\/[^"]+|expo-battery|react-native-gesture-handler)"/;
    expect(sources.filter(({ text }) => banned.test(text)).map((s) => s.name)).toEqual([]);
  });
});
