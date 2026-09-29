import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  REWARD_PRESUPPOSING_FAQ_QUESTIONS,
  referralFaqItems,
} from "@mobile/design/referralFaqVisibility";
import { webReferralPage } from "@mobile/design/webDesignParity";

/*
 * The ฿20 referral reward was retired on 2026-09-09 and its claims were deleted
 * from the referral screen and FAQ rather than hidden. The build-time env flag
 * that used to hide them gated nothing after that and was removed on 2026-09-29;
 * the live switch is the per-market `feature.referral` slot in Country OS
 * (asserted in referral-market-switch.test.ts).
 *
 * WHAT THIS SUITE STILL GUARDS: the ฿20 promise stays gone, and the invite
 * mechanics (link, copy button, invitation table, FAQ section) stay rendered.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const readMobileFile = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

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
    expect(screen).toContain("<ReferralStepsSection />");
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
