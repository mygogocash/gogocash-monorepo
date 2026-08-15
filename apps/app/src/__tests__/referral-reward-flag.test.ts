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

describe("the referral screen gates every ฿20 claim behind it", () => {
  const screen = readMobileFile("src/screens/CustomerReferralScreen.tsx");

  it("gates the Step-by-Step section", () => {
    expect(screen).toMatch(/rewardEnabled \?\s*<ReferralStepsSection \/> : null/);
  });

  it("gates the reward pill, not just the steps", () => {
    // The pill is the promise a member actually reads. Leaving it while hiding the how-to
    // would still tell them they earn ฿20.
    expect(screen).toMatch(/rewardEnabled \?[\s\S]{0,500}Earn ฿20 for every friend who joins/);
  });

  it("reads the flag once, from the shared resolver", () => {
    expect(screen).toContain("isReferralRewardEnabled");
    // A direct process.env read here would drift from the resolver's "only 0 hides" contract.
    expect(screen).not.toContain("process.env.EXPO_PUBLIC_ENABLE_REFERRAL_REWARD");
  });

  it("gates the FAQ list through the shared visibility module", () => {
    // The screen must not filter inline: the question list and the filter live in
    // referralFaqVisibility.ts, where the reward-flag suite can test them by import.
    expect(screen).toMatch(/referralFaqItems\(rewardEnabled\)/);
  });

  it("leaves the invite mechanics alone — only the payout is unavailable", () => {
    for (const kept of [
      "Copy referral link",
      "<ReferralInvitationPanel",
      "<ReferralFaqsSection",
    ]) {
      expect(screen, `${kept} should still render`).toContain(kept);
    }
  });
});

describe("referralFaqItems — the FAQs stop presupposing a reward the flag hides", () => {
  /*
   * Founder-call follow-up, 2026-08-15: with the payout flagged off, three of the
   * four FAQ answers still spoke of "referral rewards" being excluded, adjusted,
   * or changed — quietly implying a live reward under a page that promises none.
   * Same flag, same pattern as the pill and the steps. Gated, not reworded,
   * because the copy is web parity and an English rewording would orphan the
   * Thai lookup (tc resolves Thai by the English text).
   */
  it("given the reward is off > then only reward-neutral FAQs remain", () => {
    const questions = referralFaqItems(false).map((item) => item.question);

    expect(questions).toEqual(["Tracking Disclaimers"]);
  });

  it("given the reward is on > then the full parity list renders", () => {
    expect(referralFaqItems(true)).toEqual(webReferralPage.faq.items);
  });

  it("given the parity copy is ever reworded > then the gating list cannot silently orphan", () => {
    // The filter matches by question text. If a question in webDesignParity.ts is
    // renamed and this list is not, the reward FAQs would reappear in flagged-off
    // builds with no signal — this pins every listed question to a real one.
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
