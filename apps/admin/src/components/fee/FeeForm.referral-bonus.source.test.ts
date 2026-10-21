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

  it("hydrates referral_bonus_percent from the API response, falling back to the engine's own default", () => {
    // 15, matching REFERRAL_BONUS_DEFAULT_PERCENT in the API. The screen must
    // never show a friendlier number than the one that would actually pay.
    expect(formSource).toMatch(
      /referral_bonus_percent: res\.referral_bonus_percent \?\? 15/,
    );
  });

  /*
   * The helper text is the only place an admin learns which money this moves,
   * and the base changed on 2026-09-10.
   *
   * The number is now a share of the cashback the friend actually receives —
   * the same figure the app quotes members — where it used to be a share of the
   * brand's raw payout. The two are not close: on a 100 payout with a 30% fee
   * the old 10 paid 10, the new 15 pays 10.50, and a 15 typed against the old
   * reading would pay 15. Whoever sets this number has to know which pot it
   * comes out of, and it is still GoGoCash's fee, never the friend's cashback.
   */
  describe("its helper text describes the right pot of money", () => {
    it("says which figure the percentage is taken from", () => {
      expect(formSource).toMatch(
        /share\s+of\s+the\s+cashback\s+their\s+friend\s+actually/i,
      );
    });

    it("warns that a stored value left at the old 10 now pays less", () => {
      // The migration hazard: nothing rewrites a live singleton, so an
      // untouched 10 silently becomes 10% of the net.
      expect(formSource).toMatch(/old\s+10/i);
      expect(formSource).toMatch(/LESS\s+than\s+before/);
    });

    it("says the share comes out of GoGoCash's own fee", () => {
      expect(formSource).toMatch(/GoGoCash(&apos;|')s own fee/);
    });

    it("says the friend's cashback does not change", () => {
      // JSX wraps prose across lines, so match across whitespace.
      expect(formSource).toMatch(
        /friend(&apos;|')s\s+cashback\s+(is\s+unchanged|does\s+not|never)/i,
      );
    });

    it("states the ten-conversion ceiling the payout engine enforces", () => {
      expect(formSource).toMatch(/first\s+10\s+approved/i);
    });

    it("names the admin Referral bonus switch, not the retired variable (#3101)", () => {
      expect(formSource).toMatch(/Referral\s+bonus\s+switch/);
      expect(formSource).not.toContain("REFERRAL_BONUS_ENABLED");
    });
  });

  it("carries referral_bonus_percent on both fee types so the save payload includes it", () => {
    // payload spreads `...forms`, so the field must exist on FeeSettingsForm.
    expect(apiTypes).toMatch(/referral_bonus_percent: number;/);
    expect(apiTypes).toMatch(/referral_bonus_percent\?: number;/);
  });
});
