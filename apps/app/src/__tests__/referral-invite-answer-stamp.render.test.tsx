import { createElement } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #3101 — the invite-code answer ("{name} will get a bonus when you shop.").
 *
 * The answer speaks about the member's OWN purchases, and those pay their
 * inviter by the stamp saved on the member's account at sign-up
 * (`referral_bonus_eligible`), not by today's admin switch. The named answer
 * of POST /user/referral-inviter now reports it as `bonus_eligible`, and the
 * answer follows it:
 *
 *  - eligible: promises the bonus, even while today's switch is off;
 *  - not eligible: promises nothing, even while today's switch is on;
 *  - not reported (an API older than the field): today's rule from #3846,
 *    the live switch.
 *
 * Both places the answer is drawn are covered: the "Did a friend invite you?"
 * card (after sign-up, and the row on the Referral page) and the Invite
 * friends page's "Have an invite code?" sheet.
 */
const programme = vi.hoisted(() => ({ value: undefined as unknown }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/observability/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resetObservabilityIdentity: vi.fn(),
}));
// The live switch arrives on this read. Everything else in the module stays real.
vi.mock("@mobile/api/referralProgramme", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useReferralProgramme: () => programme.value,
}));
// A signed-in member whose session is already read.
vi.mock("@mobile/storage/useStorageAccount", () => ({
  useStorageAccount: () => ({ accountId: "acct-3101", known: true }),
}));

import { NameInviterCard } from "@mobile/referral/NameInviterCard";
import type { NameInviterResult } from "@mobile/referral/nameInviterClient";
import {
  resetNameInviterMemoryForTests,
  setNameInviterStoreForTests,
} from "@mobile/referral/nameInviterMemory";
import {
  InviteGuide,
  type InviteGuideProps,
} from "@mobile/screens/guide/invite/InviteGuide";

const COPY = { en: {}, th: {} };
const SWITCH = {
  on: { bonusEnabled: true, copy: COPY, percent: 15 },
  off: { bonusEnabled: false, copy: COPY, percent: 15 },
} as const;

const NAMED_PROMISE = "Ann will get a bonus when you shop.";

beforeEach(() => {
  programme.value = undefined;
  // A fresh device each time: an answered question is remembered and hides the card.
  resetNameInviterMemoryForTests();
  setNameInviterStoreForTests({
    getItem: () => null,
    setItem: () => undefined,
  });
});

describe("Did a friend invite you? > the answer after Confirm", () => {
  async function confirmCode(result: NameInviterResult) {
    render(
      createElement(NameInviterCard, {
        lookUp: async () => ({ picture: null, username: "Ann" }),
        source: "post_signup",
        submit: async () => result,
      }),
    );
    fireEvent.change(
      await screen.findByLabelText("Your friend's invite code"),
      {
        target: { value: "K7M2QX" },
      },
    );
    await screen.findByTestId("name-inviter-found");
    // #4562, the #2219 idiom: Confirm turns live in the same commit that shows
    // the inviter, but react-native-web copies `disabled` and `onPress` into the
    // Pressable's press responder from a passive effect. findBy resolves on the
    // DOM commit and RTL then waits only one setTimeout(0), so on a busy CI shard
    // the click could land before React's deferred effect flush and be dropped
    // as still-disabled. Settling inside act() lets that flush run first.
    await act(async () => {});
    fireEvent.click(screen.getByTestId("name-inviter-confirm"));
    return screen.findByTestId("name-inviter-feedback");
  }

  it("eligible, while today's switch is off > says the inviter will get a bonus", async () => {
    programme.value = SWITCH.off;
    const answer = await confirmCode({ bonusEligible: true, kind: "named" });
    expect(within(answer).getByText(NAMED_PROMISE)).toBeTruthy();
  });

  it("not eligible, while today's switch is on > confirms who and promises nothing", async () => {
    programme.value = SWITCH.on;
    const answer = await confirmCode({ bonusEligible: false, kind: "named" });
    expect(within(answer).queryByText(/will get a bonus/)).toBeNull();
    expect(within(answer).getByText("Invited by Ann")).toBeTruthy();
  });

  it("eligible, but no payable share is known (the read failed) > promises nothing", async () => {
    programme.value = undefined;
    const answer = await confirmCode({ bonusEligible: true, kind: "named" });
    expect(within(answer).queryByText(/will get a bonus/)).toBeNull();
  });

  it("not reported (older API), switch on > keeps today's promise", async () => {
    programme.value = SWITCH.on;
    const answer = await confirmCode({ kind: "named" });
    expect(within(answer).getByText(NAMED_PROMISE)).toBeTruthy();
  });

  it("not reported (older API), switch off > keeps today's silence", async () => {
    programme.value = SWITCH.off;
    const answer = await confirmCode({ kind: "named" });
    expect(within(answer).queryByText(/will get a bonus/)).toBeNull();
    expect(within(answer).getByText("Invited by Ann")).toBeTruthy();
  });
});

describe("Invite friends > Have an invite code? answer", () => {
  type Feedback = {
    bonusEligible?: boolean;
    inviterName: string | null;
    kind: "success";
  };

  function inviteProps(
    percent: number | null,
    sharePayable: boolean | undefined,
  ): InviteGuideProps {
    return {
      adminLine: null,
      code: "K7M2QX",
      faqItems: [],
      friends: [],
      friendsState: null,
      inviteCode: {
        canConfirm: false,
        confirm: vi.fn(),
        done: true,
        feedback: { inviterName: "Ann", kind: "success" },
        hidden: false,
        hydrated: true,
        inviterName: "Ann",
        lookup: "found",
        onChangeText: vi.fn(),
        skip: vi.fn(),
        submitting: false,
        typed: "K7M2QX",
      },
      inviteUrl: "https://app.gogocash.co/?ref=K7M2QX",
      onBack: vi.fn(),
      onCopyCode: vi.fn().mockResolvedValue(true),
      onCopyLink: vi.fn().mockResolvedValue(true),
      onMissingFriend: vi.fn(),
      onShare: vi.fn().mockResolvedValue("shared"),
      percent,
      ...(sharePayable === undefined ? {} : { sharePayable }),
    };
  }

  /**
   * `percent` is the page's live-switch offer (null while the switch is off);
   * `sharePayable` is whether the page has a payable share at all, the switch
   * aside (the market's rewards on and a payable percentage).
   */
  function openCodeSheet(
    percent: number | null,
    sharePayable: boolean | undefined,
    feedback: Feedback,
  ) {
    const props = inviteProps(percent, sharePayable);
    const entry = { ...props.inviteCode!, done: false, feedback: null };
    const { rerender } = render(
      createElement(InviteGuide, { ...props, inviteCode: entry }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Have an invite code\?/ }),
    );
    rerender(
      createElement(InviteGuide, {
        ...props,
        inviteCode: { ...props.inviteCode!, feedback },
      }),
    );
    return within(screen.getByTestId("invite-guide-code"));
  }

  it("eligible, while today's switch is off > says the inviter will get a bonus", () => {
    const sheet = openCodeSheet(null, true, {
      bonusEligible: true,
      inviterName: "Ann",
      kind: "success",
    });
    expect(sheet.getByText(NAMED_PROMISE)).toBeTruthy();
  });

  it("eligible, no name > says their friend will get a bonus", () => {
    const sheet = openCodeSheet(null, true, {
      bonusEligible: true,
      inviterName: null,
      kind: "success",
    });
    expect(
      sheet.getByText("Your friend will get a bonus when you shop."),
    ).toBeTruthy();
  });

  it("not eligible, while today's switch is on > confirms who and promises nothing", () => {
    const sheet = openCodeSheet(15, true, {
      bonusEligible: false,
      inviterName: "Ann",
      kind: "success",
    });
    expect(sheet.queryByText(/will get a bonus/)).toBeNull();
    expect(sheet.getByText("Invited by Ann")).toBeTruthy();
  });

  it("eligible, but the page has no payable share (market rewards off) > promises nothing", () => {
    const sheet = openCodeSheet(null, false, {
      bonusEligible: true,
      inviterName: "Ann",
      kind: "success",
    });
    expect(sheet.queryByText(/will get a bonus/)).toBeNull();
  });

  it("not reported (older API), switch on > keeps today's promise", () => {
    const sheet = openCodeSheet(15, true, {
      inviterName: "Ann",
      kind: "success",
    });
    expect(sheet.getByText(NAMED_PROMISE)).toBeTruthy();
  });

  it("not reported (older API), switch off > keeps today's silence", () => {
    const sheet = openCodeSheet(null, true, {
      inviterName: "Ann",
      kind: "success",
    });
    expect(sheet.queryByText(/will get a bonus/)).toBeNull();
    expect(sheet.getByText("Invited by Ann")).toBeTruthy();
  });
});
