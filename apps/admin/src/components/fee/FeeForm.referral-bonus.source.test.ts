import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const formSource = readFileSync(resolve(here, "FeeForm.tsx"), "utf8");
const apiTypes = readFileSync(
  resolve(here, "..", "..", "types", "api.ts"),
  "utf8",
);

describe("FeeForm — referral bonus %", () => {
  it("renders a Referral bonus % input bound to forms.referral_bonus_percent", () => {
    expect(formSource).toContain("Referral bonus %");
    expect(formSource).toMatch(
      /value=\{forms\.referral_bonus_percent\}[\s\S]*?referral_bonus_percent: parseNum\(e\.target\.value\)/,
    );
  });

  it("hydrates referral_bonus_percent from the API response (with a 10% fallback)", () => {
    expect(formSource).toMatch(
      /referral_bonus_percent: res\.referral_bonus_percent \?\? 10/,
    );
  });

  // The helper text is the only place an admin learns which money this moves.
  // It said the share is a cut of the friend's cashback; it is not. The brand
  // pays 100, the friend keeps their 70 either way, and the inviter's 10 comes
  // out of GoGoCash's own 30. Getting this backwards means whoever sets the
  // number is reasoning about the wrong pot.
  describe("its helper text describes the right pot of money", () => {
    it("no longer calls the share a cut of the friend's cashback", () => {
      expect(formSource).not.toContain("of a referred friend&apos;s approved");
      expect(formSource).not.toContain("of a referred friend's approved");
    });

    it("says the share comes out of GoGoCash's own fee", () => {
      expect(formSource).toMatch(/GoGoCash(&apos;|')s own fee/);
    });

    it("says the friend's cashback does not change", () => {
      // JSX wraps prose across lines, so match across whitespace.
      expect(formSource).toMatch(
        /friend(&apos;|')s\s+cashback\s+(is unchanged|does not|never)/i,
      );
    });

    it("states the ten-conversion ceiling the payout engine enforces", () => {
      expect(formSource).toMatch(/first 10 approved/i);
    });

    it("still names the kill switch", () => {
      expect(formSource).toContain("REFERRAL_BONUS_ENABLED");
    });
  });

  it("carries referral_bonus_percent on both fee types so the save payload includes it", () => {
    // payload spreads `...forms`, so the field must exist on FeeSettingsForm.
    expect(apiTypes).toMatch(/referral_bonus_percent: number;/);
    expect(apiTypes).toMatch(/referral_bonus_percent\?: number;/);
  });
});
