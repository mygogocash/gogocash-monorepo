import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hasConflictMarker } from "../../scripts/check-merge-conflicts.mjs";

const OPEN = "<".repeat(7);
const MID = "|".repeat(7);
const CLOSE = ">".repeat(7);

describe("build conflict guard (scripts/check-merge-conflicts.mjs)", () => {
  it("fails a file with a real marker line, with or without a label", () => {
    expect(
      hasConflictMarker(`a\n${OPEN} HEAD\nb\n=======\nc\n${CLOSE} main\n`),
    ).toBe(true);
    expect(hasConflictMarker(`a\r\n${OPEN}\r\nb`)).toBe(true);
    expect(hasConflictMarker(`${MID} base\n`)).toBe(true);
    expect(hasConflictMarker(`${CLOSE}`)).toBe(true);
  });

  it("passes a string literal that holds the marker mid-line", () => {
    expect(hasConflictMarker(`const fixture = "${OPEN} HEAD\\nx";\n`)).toBe(
      false,
    );
    expect(hasConflictMarker(`  const f = \`${OPEN} HEAD\`;\n`)).toBe(false);
    expect(hasConflictMarker(`// ${CLOSE} main\n`)).toBe(false);
  });

  it("passes longer runs and clean files", () => {
    expect(hasConflictMarker(`${OPEN}< x\n`)).toBe(false);
    expect(hasConflictMarker("const a = 1;\n")).toBe(false);
  });
});

describe("build conflict guard run as a child process", () => {
  const scriptSource = resolve(
    process.cwd(),
    "scripts/check-merge-conflicts.mjs",
  );
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  /** A temp app with scripts/ and src/, so the script scans only `srcText`. */
  function runGuard(srcText: string) {
    const dir = mkdtempSync(join(tmpdir(), "merge-guard-"));
    dirs.push(dir);
    mkdirSync(join(dir, "scripts"));
    mkdirSync(join(dir, "src"));
    const script = join(dir, "scripts", "check-merge-conflicts.mjs");
    copyFileSync(scriptSource, script);
    writeFileSync(join(dir, "src", "x.ts"), srcText);
    return spawnSync(process.execPath, [script], {
      cwd: dir,
      encoding: "utf8",
    });
  }

  it("exits 1 and names the file when src holds a real marker line", () => {
    const result = runGuard(`const a = 1;\n${OPEN} HEAD\nb\n`);

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("src/x.ts");
  });

  it("exits 0 when the marker only sits inside a string literal", () => {
    const result = runGuard(`const f = "${OPEN} HEAD\\nx";\n`);

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });
});
