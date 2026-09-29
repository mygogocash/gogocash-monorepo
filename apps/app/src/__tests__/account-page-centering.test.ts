import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readSourceWithSplitModules } from "../test-support/splitScreenSources";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const screensDir = path.resolve(testDir, "../screens");
const mobileRoot = path.resolve(testDir, "../..");

const accountScreenFiles = fs
  .readdirSync(screensDir)
  .filter(
    (fileName) =>
      fileName.startsWith("Customer") && fileName.endsWith("Screen.tsx"),
  )
  .filter((fileName) =>
    fs
      .readFileSync(path.join(screensDir, fileName), "utf8")
      .includes("<AccountPageShell"),
  );

const negativeOuterSurfaceMargin =
  /\b[\w]*(?:surface|Surface|bleed|Bleed)[\w]*\s*:\s*\{[^}]*\bmarginHorizontal\s*:\s*-/g;

describe("AccountPageShell mobile content centering (#1337)", () => {
  it("keeps outer account surfaces inside the shell's equal horizontal gutters", () => {
    const offenders = accountScreenFiles.flatMap((fileName) => {
      // Split screens are read with their extracted modules (their styles live there).
      const source = readSourceWithSplitModules(mobileRoot, `src/screens/${fileName}`);
      const matches = source.match(negativeOuterSurfaceMargin) ?? [];

      return matches.map((match) => `${fileName}: ${match.split("\n")[0]}`);
    });

    // AccountPageShell owns the mobile content-frame padding. A negative margin on an
    // outer surface combined with width: "100%" shifts the frame toward the leading edge
    // instead of producing equal visual gutters on iOS/Yoga.
    expect(offenders).toEqual([]);
  });
});
