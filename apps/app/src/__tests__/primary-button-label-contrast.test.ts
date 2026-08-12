import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(testDir, "..");

function relativeLuminance(hex: string): number {
  const normalized = hex.replace("#", "");
  const channels = [0, 2, 4]
    .map((i) => parseInt(normalized.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return (
    0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
  );
}

function contrast(a: string, b: string): number {
  const [lighter, darker] = [relativeLuminance(a), relativeLuminance(b)].sort(
    (x, y) => y - x,
  );
  return (lighter + 0.05) / (darker + 0.05);
}

/** Every .ts/.tsx under src, excluding tests. */
function sourceFiles(dir: string, found: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "test-support") continue;
      sourceFiles(full, found);
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      found.push(full);
    }
  }
  return found;
}

/**
 * Owner call 2026-08-12 ("Option A"): a label on a primaryDark fill uses
 * `colors.onPrimaryDark`, never `colors.white`.
 *
 * White on primaryDark measures 1.80:1 in the dark palette and 2.97:1 in the
 * light one. WCAG AA wants 4.5:1 for normal text and 3:1 even for large bold
 * text, so the old pairing failed everywhere. Save is the only control that
 * commits a profile edit, and at 1.80:1 its label can disappear entirely for a
 * low-vision reader — a green pill with no visible purpose.
 */
describe("labels on a primaryDark fill", () => {
  it("the onPrimaryDark token clears WCAG AA in both palettes", () => {
    const dark = contrast(darkColors.primaryDark, darkColors.onPrimaryDark);
    const light = contrast(lightColors.primaryDark, lightColors.onPrimaryDark);
    expect(dark).toBeGreaterThanOrEqual(4.5);
    expect(light).toBeGreaterThanOrEqual(4.5);
  });

  it("proves the pairing it replaces actually failed", () => {
    // Guards the premise: if primaryDark is ever darkened enough that white
    // would pass, this fails and the token can be revisited.
    expect(contrast(darkColors.primaryDark, darkColors.white)).toBeLessThan(3);
    expect(contrast(lightColors.primaryDark, lightColors.white)).toBeLessThan(3);
  });

  it("no text inside a primaryDark button is rendered in colors.white", () => {
    // Follows actual style references in the JSX rather than guessing at a
    // `<name>Text` convention — that guess missed CustomerReferralScreen's
    // `copyLink`, which is a label by role and not by name.
    const offenders: string[] = [];

    for (const file of sourceFiles(srcRoot)) {
      const source = fs.readFileSync(file, "utf8");
      if (!source.includes("colors.primaryDark")) continue;
      const lines = source.split("\n");

      const blocks = [
        ...source.matchAll(/^(\s+)([a-zA-Z][\w]*): \{([\s\S]*?)^\1\},$/gm),
      ];
      const byName = new Map(blocks.map((m) => [m[2], m[3]]));
      const filled = blocks
        .filter((m) => m[3].includes("backgroundColor: colors.primaryDark"))
        .map((m) => m[2]);
      if (!filled.length) continue;

      // A style that sets a primaryDark background and its own white colour.
      for (const name of filled) {
        if ((byName.get(name) ?? "").includes("color: colors.white")) {
          offenders.push(`${path.relative(srcRoot, file)} > ${name}`);
        }
      }

      lines.forEach((line, index) => {
        if (!filled.some((name) => line.includes(`styles.${name}`))) return;
        for (const candidate of lines.slice(
          index,
          Math.min(lines.length, index + 16),
        )) {
          for (const ref of candidate.matchAll(/styles\.([a-zA-Z][\w]*)/g)) {
            if ((byName.get(ref[1]) ?? "").includes("color: colors.white")) {
              offenders.push(`${path.relative(srcRoot, file)} > ${ref[1]}`);
            }
          }
        }
      });
    }

    expect([...new Set(offenders)].sort()).toEqual([]);
  });

  /**
   * An icon beside the label is text as far as a reader is concerned — the
   * first pass recoloured the words and left the glyph white, so Save read as
   * dark text next to an invisible floppy disk.
   */
  it("no icon inside a primaryDark button is rendered in colors.white", () => {
    const offenders: string[] = [];

    for (const file of sourceFiles(srcRoot)) {
      const source = fs.readFileSync(file, "utf8");
      if (!source.includes("colors.primaryDark")) continue;
      const lines = source.split("\n");

      // Style names known to paint a primaryDark background in this file.
      const filled = [
        ...source.matchAll(/^(\s+)([a-zA-Z][\w]*): \{([\s\S]*?)^\1\},$/gm),
      ]
        .filter((m) => m[3].includes("backgroundColor: colors.primaryDark"))
        .map((m) => m[2]);
      if (!filled.length) continue;

      lines.forEach((line, index) => {
        if (!filled.some((name) => line.includes(`styles.${name}`))) return;
        // A white glyph rendered inside this control's JSX block.
        const window = lines.slice(index, Math.min(lines.length, index + 16));
        window.forEach((candidate, offset) => {
          if (/color=\{colors\.white\}/.test(candidate)) {
            offenders.push(
              `${path.relative(srcRoot, file)}:${index + offset + 1}`,
            );
          }
        });
      });
    }

    expect([...new Set(offenders)]).toEqual([]);
  });
});
