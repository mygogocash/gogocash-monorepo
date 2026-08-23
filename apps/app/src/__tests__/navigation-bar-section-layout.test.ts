import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(
  path.join(testDir, "../components/NavigationBarSection.tsx"),
  "utf8",
);

describe("NavigationBarSection layout", () => {
  it("uses a single-row segmented track with equal-width options", () => {
    expect(source).toContain("segmentTrack");
    expect(source).toMatch(/segmentTrack:[\s\S]*flexDirection: "row"/);
    expect(source).not.toMatch(/segmentTrack:[\s\S]*flexWrap/);
    expect(source).toMatch(/segment:[\s\S]*flex: 1/);
    expect(source).toMatch(/segment:[\s\S]*flexBasis: 0/);
    expect(source).not.toContain('flexWrap: "wrap"');
  });

  it("maps string option ids to numeric density so 3 tabs can look selected", () => {
    expect(source).toContain("optionToOverride");
    expect(source).toContain('case "3":');
    expect(source).toContain("selected={override === optionId}");
  });
});
