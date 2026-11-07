import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Meta-test for `scripts/check-dark-pairs.mjs`, structured like
 * `lintContract.test.ts`: spawn the real checker against fixtures whose verdict
 * is known, so the gate itself is covered rather than merely present.
 *
 * A gate nobody tests is a gate that silently stops finding things — this is the
 * check that would notice if a regex edit made the scanner permissive.
 */
const adminRoot = process.cwd();
const scriptPath = resolve(adminRoot, "scripts/check-dark-pairs.mjs");

function runChecker(fixture: string) {
  return spawnSync(
    process.execPath,
    [scriptPath, resolve(adminRoot, "lint-fixtures/dark-mode", fixture)],
    { cwd: adminRoot, encoding: "utf8" },
  );
}

describe("Admin dark-mode pairing contract", () => {
  it("rejects a card shell, severity map, and pill that lack dark twins", () => {
    const result = runChecker("unpaired-surface.tsx");

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);

    // Every shape from the original regression must be named, not just some.
    for (const token of [
      "bg-white",
      "text-gray-900",
      "bg-gray-100",
      "bg-error-50",
      "bg-success-50",
      "bg-warning-50",
    ]) {
      expect(result.stderr).toContain(token);
    }
    expect(result.stderr).toContain("unpaired-surface.tsx");
  });

  it("accepts correctly paired surfaces and honours the dark-ok escape hatch", () => {
    const result = runChecker("paired-surface.tsx");

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });

  describe("raw colours in src/redesign (#5705)", () => {
    it("rejects the pre-#5729 Member hub tiles with their design-ok reason, and every other raw colour with no dark twin or named dark-ok reason", () => {
      const result = runChecker("src/redesign/raw-hex-unpaired.tsx");

      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("raw-hex-unpaired.tsx");

      // Every shape is named as written, so none of them passes by accident.
      for (const token of [
        // The 1.7:1 info tile and the danger tile, design-ok comment and all
        // (round 1 M1: the ratchet asks for that comment on every raw hex).
        "MISSING[bg-[#EAF0FB]]",
        "MISSING[bg-[#FDEDE6]]",
        "border-[#C9D8F5]",
        "text-[#1F2421]",
        "border-t-[#EEF1E0]",
        "ring-[#C9D8F1]",
        "MISSING[bg-[#FDEDE5]]",
        "MISSING[sm:bg-[#FFFBF9]]",
        "MISSING[placeholder:text-[#757575]]",
        "MISSING[bg-[#fff]/50]",
        "MISSING[bg-[rgb(234,240,251)]]",
        "MISSING[bg-[#F3FAF0]]",
        "MISSING[bg-[#00AA81]]",
        "MISSING[border-[#C9D8F2]]",
        "MISSING[text-[#1F2420]]",
        // A `color:` hint, a colon in an arbitrary variant, and a shadow
        // token that is no colour twin (round 1 L2).
        "MISSING[bg-[color:#EAF0FA]]",
        "MISSING[supports-[display:grid]:bg-[#FFFFFE]]",
        "MISSING[shadow-[#000]]",
        // `design-ok:` excuses nothing here, a ramp surface included.
        "MISSING[bg-sky-50]",
        // A dark-ok reason naming #F3C2AD does not spill onto the next line.
        "MISSING[placeholder:text-[#767676]]",
        // After a URL, after `accept="image/*"`, and after a regex literal
        // with a quote in it: the comment mask steps over strings.
        "MISSING[bg-[#F3FAF2]]",
        "MISSING[bg-[#F3FAF1]]",
        "MISSING[bg-[#F3FAF4]]",
      ]) {
        expect(result.stderr).toContain(token);
      }
      // The planted tile's token class is not itself a finding.
      expect(result.stderr).not.toContain("MISSING[text-ggc-info]");
      // A class quoted in a comment is prose.
      expect(result.stderr).not.toContain("bg-[#F3FAF3]");
      // The colour the dark-ok reason names is excused.
      expect(result.stderr).not.toContain("border-[#F3C2AD]");
      // The way out asks for a dark-ok reason that names the colour.
      expect(result.stderr).toContain("names the colour");
    });

    it("accepts raw colours with a dark twin for the same property and variants, or a dark-ok reason that names them", () => {
      const result = runChecker("src/redesign/raw-hex-paired.tsx");

      expect(result.error).toBeUndefined();
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
    });

    it("leaves raw colours outside src/redesign to the design-token ratchet", () => {
      const result = runChecker("raw-hex-outside-redesign.tsx");

      expect(result.error).toBeUndefined();
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
    });
  });

  // NOTE: the whole-tree scan is deliberately NOT repeated here. `lint:dark-pairs`
  // already runs it in `lint` and `lint:ci`, and duplicating a 450-file subprocess
  // scan inside vitest only added CPU contention to the coverage run — enough to
  // make an unrelated timing-sensitive test flake. The fixtures above are what
  // this file is for: they prove the scanner still reports, and still exonerates.
});
