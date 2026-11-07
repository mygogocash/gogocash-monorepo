import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import { contrastRatio, ggcColour, type Theme } from "./testing/themeColours";

/**
 * Placeholder text in the redesign comes from a ggc token pair that reads at
 * least 4.5:1 in both themes (#5705, S5). The board drew the browser's own
 * grey, `#757575`, which is 4.61:1 on the light field but 3.85:1 on the dark
 * one. This walks every redesign source file, so a text box added later with a
 * raw grey, or with a token too faint for its ground, fails here.
 *
 * happy-dom loads no stylesheet, so the colours come from tokens.json through
 * `themeColours.ts`, which `ggcTokens.css.test.ts` pins to globals.css.
 */

const REDESIGN = __dirname;
const THEMES: readonly Theme[] = ["light", "dark"];
/** The grounds a redesign text box sits on. */
const GROUNDS = ["field", "surface", "surface-raised", "subtle"] as const;
const AA_TEXT = 4.5;

function sourceFiles(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, files);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

/** Splits `dark:placeholder:text-x` at the colons outside brackets. */
function segments(token: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < token.length; i += 1) {
    const c = token[i];
    if (c === "[" || c === "(") depth += 1;
    else if (c === "]" || c === ")") depth -= 1;
    else if (c === ":" && depth === 0) {
      parts.push(token.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(token.slice(start));
  return parts;
}

type PlaceholderClass = { file: string; token: string; dark: boolean };

/** Every class that colours placeholder text, file by file. */
function placeholderClasses(): PlaceholderClass[] {
  const found: PlaceholderClass[] = [];
  for (const file of sourceFiles(REDESIGN)) {
    const words = readFileSync(file, "utf8").split(/[\s"'`{}]+/);
    for (const token of words) {
      const parts = segments(token);
      const base = parts.pop() ?? "";
      if (!parts.includes("placeholder") || !base.startsWith("text-")) {
        continue;
      }
      found.push({
        file: relative(REDESIGN, file),
        token,
        dark: parts.includes("dark"),
      });
    }
  }
  return found;
}

/** The ggc colour a placeholder class names, or why it cannot be measured. */
function tokenName(token: string): string | Error {
  const value = segments(token).pop()!.slice("text-".length);
  if (!value.startsWith("ggc-")) {
    return new Error(`${token} is not a ggc colour token`);
  }
  if (value.includes("/")) {
    return new Error(`${token} has an opacity, which cannot be measured`);
  }
  return value.slice("ggc-".length);
}

describe("placeholder text in the redesign", () => {
  const classes = placeholderClasses();

  it("finds the text boxes it judges, so the walk is not empty", () => {
    const files = new Set(classes.map((c) => c.file));
    for (const file of [
      "frame/FrameTopBar.tsx",
      "ui/FilterBar.tsx",
      "withdraw/WithdrawPanelParts.tsx",
      "member/MemberDrill.tsx",
    ]) {
      expect(files).toContain(file);
    }
  });

  it("uses a ggc token pair at least 4.5:1 on every ground in both themes", () => {
    const failures: string[] = [];
    for (const { file, token, dark } of classes) {
      const name = tokenName(token);
      if (name instanceof Error) {
        failures.push(`${file}: ${name.message}`);
        continue;
      }
      const darkTwin = classes.some((c) => c.file === file && c.dark);
      const themes = dark
        ? ["dark" as const]
        : darkTwin
          ? ["light" as const]
          : THEMES;
      for (const theme of themes) {
        for (const ground of GROUNDS) {
          const ratio = contrastRatio(
            ggcColour(name, theme),
            ggcColour(ground, theme),
          );
          if (ratio < AA_TEXT) {
            failures.push(
              `${file}: ${token} on ${ground} in ${theme} is ${ratio.toFixed(2)}:1`,
            );
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it("the placeholder pair, ink-faint on the field, reads at least 4.5:1 in both themes", () => {
    // Measured: 5.44:1 in light (#626c67 on #ffffff), 6.03:1 in dark
    // (#8e9994 on #151917). The board's #757575 is 4.61:1 and 3.85:1.
    for (const theme of THEMES) {
      expect(
        contrastRatio(ggcColour("ink-faint", theme), ggcColour("field", theme)),
      ).toBeGreaterThanOrEqual(AA_TEXT);
    }
    expect(contrastRatio("#757575", ggcColour("field", "dark"))).toBeLessThan(
      AA_TEXT,
    );
  });
});
