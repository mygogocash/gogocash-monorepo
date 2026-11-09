import { describe, expect, it } from "vitest";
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
