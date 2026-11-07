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
        // Each family in its own class string, named in the MISSING list
        // itself, so one family cannot keep a line reported for another
        // (round 2 L2).
        "MISSING[border-[#C9D8F5]]",
        "MISSING[text-[#1F2421]]",
        "MISSING[border-t-[#EEF1E0]]",
        "MISSING[ring-[#C9D8F1]]",
        "MISSING[ring-offset-[#E1E4E0]]",
        "MISSING[decoration-[#E1E4E1]]",
        "MISSING[outline-[#E1E4E2]]",
        "MISSING[divide-[#E1E4E3]]",
        "MISSING[border-x-[#E1E4E4]]",
        "MISSING[border-y-[#E1E4E5]]",
        "MISSING[border-r-[#E1E4E6]]",
        "MISSING[border-b-[#E1E4E7]]",
        "MISSING[border-l-[#E1E4E8]]",
        "MISSING[border-s-[#E1E4E9]]",
        "MISSING[border-e-[#E1E4EA]]",
        "MISSING[accent-[#E1E4EB]]",
        "MISSING[stroke-[#E1E4EC]]",
        "MISSING[caret-[#E1E4ED]]",
        "MISSING[fill-[#E1E4EE]]",
        "MISSING[from-[#E1E4EF]]",
        "MISSING[via-[#E1E4F0]]",
        "MISSING[to-[#E1E4F1]]",
        // Every value shape, and both important marks.
        "MISSING[bg-[hsl(150,100%,33%)]]",
        "MISSING[bg-[hsla(150,100%,33%,0.5)]]",
        "MISSING[bg-[rgba(0,170,128,0.5)]]",
        "MISSING[bg-[#fffa]]",
        "MISSING[bg-[#00AA8880]]",
        "MISSING[bg-[#F3FAE5]!]",
        "MISSING[!bg-[#F3FAE6]]",
        "MISSING[bg-[#F3FAE7]/[0.5]]",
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
        // ... and after `image/*` inside a template literal.
        "MISSING[bg-[#F3FAE8]]",
        // A new swatch under an existing dark-ok reason does not pass on its
        // own design-ok comment, above it or at the end of its line, and a
        // reason ends at the next marker in a line run or a block
        // (round 2 M1).
        "MISSING[bg-[#EAF0FD]]",
        "MISSING[bg-[#EAF0FE]]",
        "MISSING[bg-[#EAF0FC]]",
        "MISSING[bg-[#EAF0F8]]",
        "MISSING[bg-[#EAF0F7]]",
        // A reason names whole colours: #FFF8E2 is no reason for #fff, and
        // #00AA8780 none for #00AA87 (round 2 L1).
        "MISSING[text-[#fff]]",
        "MISSING[bg-[#00AA87]]",
        // A reason six lines up, or under the class, is no reason.
        "MISSING[bg-[#F3FAE9]]",
        "MISSING[bg-[#F3FAEA]]",
      ]) {
        expect(result.stderr).toContain(token);
      }
      // The planted tile's token class is not itself a finding.
      expect(result.stderr).not.toContain("MISSING[text-ggc-info]");
      // A class quoted in a comment is prose.
      expect(result.stderr).not.toContain("bg-[#F3FAF3]");
      // The colours each dark-ok reason names are excused.
      for (const excused of [
        "border-[#F3C2AD]",
        "bg-[#00AA83]",
        "bg-[#9AA3A0]",
        "bg-[#00AA85]",
        "bg-[#00AA86]",
        "bg-[#00AA88]",
        "bg-[#FFF8E2]",
      ]) {
        expect(result.stderr).not.toContain(excused);
      }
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
