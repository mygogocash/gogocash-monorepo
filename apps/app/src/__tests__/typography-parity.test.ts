import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { typography } from "@mobile/theme/tokens";
import { readCustomerQuestSources } from "../test-support/customerQuestSource";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

function collectSourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      return collectSourceFiles(entryPath);
    }

    if (!/\.(ts|tsx)$/.test(entry.name)) {
      return [];
    }

    return [entryPath];
  });
}

describe("Expo typography parity", () => {
  it("typography parity > given the Next text scale > then Expo exposes matching shared tokens", () => {
    expect(typography).toMatchObject({
      action: 17,
      actionLineHeight: 22,
      actionWeight: "700",
      body: 17,
      bodyLineHeight: 23,
      bodyWeight: "400",
      caption: 13,
      captionLineHeight: 18,
      captionWeight: "400",
      label: 15,
      labelLineHeight: 20,
      labelWeight: "500",
      letterSpacing: 0,
      pageTitle: 34,
      pageTitleLineHeight: 41,
      pageTitleWeight: "600",
      title: 22,
      titleLineHeight: 28,
      titleWeight: "600",
    });
  });

  it("typography parity > given the font contract > then Expo loads matching web and native font families", () => {
    // The legacy Next customer web (src/lib/fonts.ts + src/app/globals.css) was
    // retired. The font contract now lives entirely in the Expo app: the runtime
    // font registry (appFonts.ts) is the native source of truth, the locale
    // mechanism moved to the html lang attribute, and the web/native families are
    // still pinned by the shared tokens, the web index.html, and app.config.js.
    const appFonts = readMobileFile("src/theme/appFonts.ts");
    const mobileHtml = readMobileFile("public/index.html");
    const mobileConfig = readMobileFile("app.config.js");
    const providers = readMobileFile("src/providers/AppProviders.tsx");
    const packageJson = readMobileFile("package.json");

    // Native runtime registers both families under the names the styles reference.
    expect(appFonts).toContain('"DM Sans": DMSans_400Regular');
    expect(appFonts).toContain("Anuphan: Anuphan_400Regular");
    // Apex document lang is Thai for SERP; in-app locale still switches copy.
    expect(mobileHtml).toContain('<html lang="th">');
    expect(typography).toMatchObject({
      family: '"DM Sans", Anuphan, system-ui, sans-serif',
      thaiFamily: 'Anuphan, "DM Sans", system-ui, sans-serif',
    });
    expect(packageJson).toContain('"@expo-google-fonts/dm-sans"');
    expect(packageJson).toContain('"@expo-google-fonts/anuphan"');
    expect(mobileHtml).toContain('family=Anuphan:wght@400;500;600;700');
    expect(mobileHtml).toContain('family=DM+Sans:wght@400;500;600;700;800;900');
    expect(mobileHtml).toContain('font-family: "DM Sans", Anuphan, system-ui, sans-serif');
    expect(mobileHtml).toContain("font: inherit");
    expect(mobileHtml).toContain("text-decoration: none");
    expect(mobileConfig).toContain('fontFamily: "DM Sans"');
    expect(mobileConfig).toContain('fontFamily: "Anuphan"');
    expect(mobileConfig).toContain("DMSans_900Black.ttf");
    expect(mobileConfig).toContain("Anuphan_700Bold.ttf");
    expect(providers).toContain("useFonts(gogoCashRuntimeFonts)");
  });

  it("typography parity > given Expo text styles > then no text style uses negative letter spacing", () => {
    const offenders = collectSourceFiles(path.join(mobileRoot, "src"))
      .flatMap((filePath) =>
        fs
          .readFileSync(filePath, "utf8")
          .split("\n")
          .map((line, index) => ({ filePath, index, line }))
      )
      .filter(({ line }) => /letterSpacing:\s*-\d/.test(line))
      .map(({ filePath, index, line }) => {
        const relativePath = path.relative(mobileRoot, filePath);
        return `${relativePath}:${index + 1}: ${line.trim()}`;
      });

    expect(offenders).toEqual([]);
  });

  it("typography parity > given the Next font-weight range > then Expo customer styles do not use black 900 text", () => {
    const offenders = collectSourceFiles(path.join(mobileRoot, "src"))
      .flatMap((filePath) =>
        fs
          .readFileSync(filePath, "utf8")
          .split("\n")
          .map((line, index) => ({ filePath, index, line }))
      )
      .filter(({ line }) => /fontWeight:\s*"900"/.test(line))
      .map(({ filePath, index, line }) => {
        const relativePath = path.relative(mobileRoot, filePath);
        return `${relativePath}:${index + 1}: ${line.trim()}`;
      });

    expect(offenders).toEqual([]);
  });

  // #1336 — the Quest task list shipped with page header, task title and points
  // pill all at a flat 18pt. With no size difference, the repeated dark task
  // rows dominated the single accent-coloured header and the list read as
  // having an inverted hierarchy. Ordering, not the literals, is the contract:
  // this fails the moment any rung is flattened or reordered again.
  it("quest task list > given the typography ladder > then header > task title > points pill", () => {
    const source = readCustomerQuestSources(mobileRoot)
      // Read code, not prose: a comment mentioning fontSize is not a style.
      .replace(/\/\/.*$/gm, "");

    const resolve = (raw: string): number => {
      const literal = Number(raw);
      if (Number.isFinite(literal)) {
        return literal;
      }
      const token = raw.replace(/^typography\./, "") as keyof typeof typography;
      const value = typography[token];
      if (typeof value !== "number") {
        throw new Error(`Unresolvable font size: ${raw}`);
      }
      return value;
    };

    const fontSizeOf = (styleName: string): number => {
      const match = source.match(
        new RegExp(`${styleName}:\\s*\\{[^}]*?fontSize:\\s*([\\w.]+)`, "s"),
      );
      if (!match?.[1]) {
        throw new Error(`No fontSize found for style '${styleName}'`);
      }
      return resolve(match[1]);
    };

    const header = fontSizeOf("taskTitle");
    const title = fontSizeOf("taskName");
    const pill = fontSizeOf("taskPointsText");

    expect(
      header,
      `page header (${header}) must be larger than task title (${title})`,
    ).toBeGreaterThan(title);
    expect(
      title,
      `task title (${title}) must be larger than points pill (${pill})`,
    ).toBeGreaterThan(pill);

    // The reported deltas from the flat-18 baseline: +4 / -2 / -6.
    expect({ header, pill, title }).toEqual({ header: 22, pill: 13, title: 17 });
  });
});
