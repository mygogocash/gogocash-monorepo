import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isReferralRewardEnabled,
  resolveReferralRewardEnabled,
} from "@mobile/config/featureFlags";
import {
  REWARD_PRESUPPOSING_FAQ_QUESTIONS,
  referralFaqItems,
} from "@mobile/design/referralFaqVisibility";
import { webReferralPage } from "@mobile/design/webDesignParity";

/*
 * Founder call 2026-08-14: the ฿20 referral reward is not live, so the page must stop
 * promising it.
 *
 * WHY A FLAG RATHER THAN A DELETE: the reward is coming, and the founder asked for it hidden,
 * not removed. This mirrors GOGOPASS / GOTOTRACK / CREDIT_SCORE exactly — ENABLED by default
 * so an unset env can never regress a build, and ONLY the literal "0" hides it.
 *
 * WHAT IT GATES: the Step-by-Step section AND the "Earn ฿20 for every friend who joins" pill
 * on the earn card. Hiding only the steps would have left the pill promising money that will
 * not arrive, which is the part that actually matters to a member.
 *
 * WHAT IT DOES NOT GATE: the referral LINK, the copy button, the social shares and the
 * invitation table. Inviting still works and still records invites; it is the payout that is
 * not live.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const readMobileFile = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

describe("resolveReferralRewardEnabled", () => {
  it("given unset > then the reward is enabled (default-on)", () => {
    expect(resolveReferralRewardEnabled(undefined)).toBe(true);
  });

  it('given the literal "0" > then the reward is hidden', () => {
    expect(resolveReferralRewardEnabled("0")).toBe(false);
  });

  it('given any non-"0" string > then it stays enabled', () => {
    for (const value of ["1", "", "false", "off"]) {
      expect(resolveReferralRewardEnabled(value), value).toBe(true);
    }
  });
});

describe("isReferralRewardEnabled", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("given EXPO_PUBLIC_ENABLE_REFERRAL_REWARD unset > then returns true", () => {
    delete process.env.EXPO_PUBLIC_ENABLE_REFERRAL_REWARD;
    expect(isReferralRewardEnabled()).toBe(true);
  });

  it('given EXPO_PUBLIC_ENABLE_REFERRAL_REWARD="0" > then returns false', () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_REFERRAL_REWARD", "0");
    expect(isReferralRewardEnabled()).toBe(false);
  });
});

describe("the ฿20 claims are gone, so the flag no longer gates them", () => {
  const screen = readMobileFile("src/screens/CustomerReferralScreen.tsx");

  /*
   * Until 2026-09-09 this suite asserted the OPPOSITE: that every ฿20 promise
   * sat behind `rewardEnabled`, because the founder had hidden the reward
   * rather than removed it. The reward has since been deleted from the payout
   * engine, so hiding it is no longer the right shape — a promise we will never
   * keep should not survive behind a switch someone could flip.
   *
   * What replaced it is asserted in referral-screen-rewards.test.ts: two cards
   * built from what is true now, cash always and quest points while a quest runs.
   */

  it("no longer reads the flag at all", () => {
    expect(screen).not.toContain("isReferralRewardEnabled");
    expect(screen).not.toContain("rewardEnabled");
  });

  it("carries no ฿20 promise left to gate", () => {
    expect(screen).not.toContain("Earn ฿20 for every friend who joins");
  });

  it("shows the Step-by-Step section unconditionally now", () => {
    // #3101 gates only the section's cash step on the admin bonus switch; the
    // section itself always renders.
    expect(screen).toContain("<ReferralStepsSection cashBonus={cashBonus} />");
  });

  it("leaves the invite mechanics alone, exactly as before", () => {
    for (const kept of [
      "Copy referral link",
      "<ReferralInvitationPanel",
      "<ReferralFaqsSection",
    ]) {
      expect(screen, `${kept} should still render`).toContain(kept);
    }
  });
});

describe("referralFaqItems — the reward answers are dropped in every build", () => {
  it("keeps only the answers that do not presuppose the deleted reward", () => {
    const questions = referralFaqItems().map((item) => item.question);

    for (const gone of REWARD_PRESUPPOSING_FAQ_QUESTIONS) {
      expect(questions).not.toContain(gone);
    }
    expect(questions).toContain("Tracking Disclaimers");
  });

  it("takes no required flag, because there is no state in which they should return", () => {
    // The only option left is #2586's referral rules, and it is optional:
    // it swaps one payout answer, it never brings a reward answer back.
    expect(referralFaqItems).toHaveLength(0);
  });

  it("given the parity copy is ever reworded > then the gating list cannot silently orphan", () => {
    // The filter matches by question text. If a question in webDesignParity.ts is
    // renamed and this list is not, the reward FAQs reappear with no signal —
    // this pins every listed question to a real one.
    const parityQuestions = webReferralPage.faq.items.map(
      (item) => item.question,
    );

    for (const question of REWARD_PRESUPPOSING_FAQ_QUESTIONS) {
      expect(parityQuestions).toContain(question);
    }
  });
});

describe("the flag is declared everywhere a build can read it", () => {
  it("is documented in the example env file", () => {
    // CLAUDE.md 4.2: a required env var is declared in the example file with a comment.
    expect(readMobileFile(".env.example")).toContain(
      "EXPO_PUBLIC_ENABLE_REFERRAL_REWARD",
    );
  });

  it.each(["Dockerfile.web.railway", "Dockerfile.web.depot"])(
    "%s declares it as a build ARG and passes it to the build",
    (dockerfile) => {
      /*
       * The gotcha the featureFlags header records: EXPO_PUBLIC_* vars are inlined at BUILD
       * time, so a web image that never declares the ARG sees `undefined` — which reads as
       * ENABLED. That is exactly how the beta GoGoPass surface leaked, so the flag is useless
       * on web until both images declare it.
       */
      const image = readMobileFile(dockerfile);

      expect(image).toContain("ARG EXPO_PUBLIC_ENABLE_REFERRAL_REWARD");
      expect(image).toContain(
        "EXPO_PUBLIC_ENABLE_REFERRAL_REWARD=$EXPO_PUBLIC_ENABLE_REFERRAL_REWARD",
      );
    },
  );

  it("is pinned to 0 in the native build profiles, since the reward is not live", () => {
    expect(readMobileFile("eas.json")).toContain(
      '"EXPO_PUBLIC_ENABLE_REFERRAL_REWARD": "0"',
    );
  });
});
