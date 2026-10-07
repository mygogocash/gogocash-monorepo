import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  applyIosFontToStyle,
  numericFontWeight,
  resolveIosFontFace,
} from "@mobile/theme/iosFontFace";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const srcRoot = path.join(mobileRoot, "src");

function collectSourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "test-support") {
        return [];
      }
      return collectSourceFiles(entryPath);
    }
    if (!/\.(ts|tsx)$/.test(entry.name)) {
      return [];
    }
    return [entryPath];
  });
}

describe("iOS font face resolution (#2746)", () => {
  it("numericFontWeight > given RN weight spellings > then they collapse to a 100-step axis", () => {
    expect(numericFontWeight("400")).toBe(400);
    expect(numericFontWeight("500")).toBe(500);
    expect(numericFontWeight("600")).toBe(600);
    expect(numericFontWeight("700")).toBe(700);
    expect(numericFontWeight("800")).toBe(800);
    expect(numericFontWeight("normal")).toBe(400);
    expect(numericFontWeight("bold")).toBe(700);
    expect(numericFontWeight(500)).toBe(500);
    expect(numericFontWeight(undefined)).toBe(400);
  });

  it("resolveIosFontFace > given DM Sans weights > then 500/600/800/900 hit the registered face, not the 400/700 family", () => {
    expect(resolveIosFontFace("DM Sans", "400")).toEqual({
      fontFamily: "DM Sans",
      fontWeight: "400",
    });
    expect(resolveIosFontFace("DM Sans", "500")).toEqual({
      fontFamily: "DMSans_500Medium",
    });
    expect(resolveIosFontFace("DM Sans", "600")).toEqual({
      fontFamily: "DMSans_600SemiBold",
    });
    expect(resolveIosFontFace("DM Sans", "700")).toEqual({
      fontFamily: "DM Sans",
      fontWeight: "700",
    });
    expect(resolveIosFontFace("DM Sans", "800")).toEqual({
      fontFamily: "DMSans_800ExtraBold",
    });
    expect(resolveIosFontFace("DM Sans", "900")).toEqual({
      fontFamily: "DMSans_900Black",
    });
  });

  it("resolveIosFontFace > given DM Sans Light > then it is its own face (the design mix's grey helper lines)", () => {
    expect(resolveIosFontFace("DM Sans", "300")).toEqual({
      fontFamily: "DMSans_300Light",
    });
  });

  it("resolveIosFontFace > given Anuphan weights > then Medium/SemiBold are their own faces and 800 falls to Bold", () => {
    expect(resolveIosFontFace("Anuphan", "400")).toEqual({
      fontFamily: "Anuphan",
      fontWeight: "400",
    });
    expect(resolveIosFontFace("Anuphan", "500")).toEqual({
      fontFamily: "Anuphan_500Medium",
    });
    expect(resolveIosFontFace("Anuphan", "600")).toEqual({
      fontFamily: "Anuphan_600SemiBold",
    });
    expect(resolveIosFontFace("Anuphan", "700")).toEqual({
      fontFamily: "Anuphan",
      fontWeight: "700",
    });
    expect(resolveIosFontFace("Anuphan", "800")).toEqual({
      fontFamily: "Anuphan",
      fontWeight: "700",
    });
  });

  it("applyIosFontToStyle > given iOS > then it rewrites family+weight and drops weight on specific faces", () => {
    expect(
      applyIosFontToStyle(
        { color: "#111", fontFamily: "DM Sans", fontSize: 17, fontWeight: "500" },
        "ios",
      ),
    ).toEqual({
      color: "#111",
      fontFamily: "DMSans_500Medium",
      fontSize: 17,
    });
  });

  it("applyIosFontToStyle > given web or android > then the style is left alone so CSS/Android keep drawing all five weights", () => {
    const style = {
      fontFamily: "DM Sans",
      fontWeight: "500" as const,
    };
    expect(applyIosFontToStyle(style, "web")).toEqual(style);
    expect(applyIosFontToStyle(style, "android")).toEqual(style);
  });

  it("production Text/TextInput > given react-native named imports > then they come from AppText so iOS can remap at draw time", () => {
    const offenders: string[] = [];
    const roots = [srcRoot, path.join(mobileRoot, "app")];
    for (const root of roots) {
      if (!fs.existsSync(root)) continue;
      for (const filePath of collectSourceFiles(root)) {
        const rel = path.relative(mobileRoot, filePath);
        if (rel === "src/theme/AppText.tsx") continue;
        const source = fs.readFileSync(filePath, "utf8");
        const importRe =
          /import\s+(type\s+)?\{([^}]+)\}\s+from\s+["']react-native["']/g;
        let match: RegExpExecArray | null;
        while ((match = importRe.exec(source))) {
          if (match[1]) continue;
          const names = match[2].split(",").map((part) => {
            const cleaned = part.trim();
            const [exported, alias] = cleaned.split(/\s+as\s+/);
            return { alias: (alias ?? exported).trim(), exported: exported.trim() };
          });
          for (const name of names) {
            if (name.exported === "Text" || name.exported === "TextInput") {
              offenders.push(`${rel}: ${name.exported}`);
            }
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
