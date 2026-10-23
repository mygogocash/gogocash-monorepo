import { createElement, type ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #3101: the referral bonus is an admin switch (`referral_bonus_enabled`, off
 * by default) and the owner wants it off for now. Every surface that promised
 * the inviter's share of a friend's cashback now shows it only while
 * GET /point/referral-programme says the switch is on; off, an answer without
 * the switch, and no answer at all promise nothing. Quest points are not part
 * of the switch and keep showing.
 */
const view = vi.hoisted(() => ({ width: 390 }));
const programme = vi.hoisted(() => ({ value: undefined as unknown }));
const quest = vi.hoisted(() => ({ rows: [] as unknown[] }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/observability/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resetObservabilityIdentity: vi.fn(),
}));
vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({
      fontScale: 1,
      height: 844,
      scale: 1,
      width: view.width,
    }),
  };
});
vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useLocalSearchParams: () => ({}),
    useRouter: () => ({
      back: vi.fn(),
      canGoBack: () => true,
      navigate: vi.fn(),
      push: vi.fn(),
      replace: vi.fn(),
      setParams: vi.fn(),
    }),
  };
});
vi.mock("@mobile/auth/referralShare", () => ({ reportReferralShare: vi.fn() }));
// The one read the switch arrives on. Everything else in the module stays real.
vi.mock("@mobile/api/referralProgramme", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useReferralProgramme: () => programme.value,
}));
// A referral quest is running, so the points card has something to show in
// every state: it must not follow the cash switch.
vi.mock("@mobile/quest/questTaskResource", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useQuestTaskRows: () => ({
    error: null,
    retry: () => undefined,
    rows: quest.rows,
    status: "ready",
  }),
}));

import { InviteCodeField } from "@mobile/components/InviteCodeField";
import { ToastProvider } from "@mobile/components/Toast";
import { CustomerFaqsScreen } from "@mobile/screens/CustomerFaqsScreen";
import { CustomerReferralScreen } from "@mobile/screens/CustomerReferralScreen";
import { CustomerShopDetailScreen } from "@mobile/screens/CustomerShopDetailScreen";
import {
  InviteGuide,
  type InviteGuideProps,
} from "@mobile/screens/guide/invite/InviteGuide";
import { HomeGuideSheet } from "@mobile/screens/guide/home/HomeGuide";
import { ProfileGuidePage } from "@mobile/screens/guide/profile/ProfileGuide";

const COPY = { en: {}, th: {} };
const STATES = {
  on: { bonusEnabled: true, copy: COPY, percent: 15 },
  off: { bonusEnabled: false, copy: COPY, percent: 15 },
  // An answer that carries no switch: an API older than #3786.
  missing: { copy: COPY, percent: 15 },
  // No answer yet, or the read failed.
  unknown: undefined,
} as const;
type State = keyof typeof STATES;
const NOT_ON: readonly State[] = ["off", "missing", "unknown"];

const REFERRAL_TASK = {
  completionRule: "first_earning_conversion",
  current: 0,
  icon: "glow",
  key: "task-referral",
  points: "200",
  pointsValue: 200,
  taskType: "friend_referral",
  title: "Invite a friend",
};

function mount(element: ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ToastProvider, {}, element),
    ),
  );
}

/** A live build: the referral screens' own fixture offer must not stand in for the switch. */
function live(state: State) {
  vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
  programme.value = STATES[state];
}

beforeEach(() => {
  view.width = 390;
  quest.rows = [REFERRAL_TASK];
  programme.value = undefined;
});

afterEach(() => {
  vi.unstubAllEnvs();
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("Referral screen (today's page)", () => {
  it("on > the cash row, step 3 and the two cash answers show beside the points row", () => {
    live("on");
    mount(createElement(CustomerReferralScreen));
    expect(
      screen.getByText("of your friend's cashback, every time they shop"),
    ).toBeTruthy();
    expect(screen.getByText("quest points per friend who joins")).toBeTruthy();
    expect(
      screen.getByText("Two ways to earn when a friend joins you."),
    ).toBeTruthy();
    expect(screen.getByText("You earn cash each time they shop.")).toBeTruthy();
    expect(screen.getByText("When do I get paid?")).toBeTruthy();
    expect(
      screen.getByText("How long does my friend have to shop?"),
    ).toBeTruthy();
  });

  it.each(NOT_ON)(
    "%s > no cash row, no cash step, no cash answers; the points row stays",
    (state) => {
      live(state);
      mount(createElement(CustomerReferralScreen));
      expect(
        screen.queryByText("of your friend's cashback, every time they shop"),
      ).toBeNull();
      expect(screen.queryByText("15%")).toBeNull();
      expect(
        screen.queryByText("You earn cash each time they shop."),
      ).toBeNull();
      expect(screen.queryByText("When do I get paid?")).toBeNull();
      expect(
        screen.queryByText("How long does my friend have to shop?"),
      ).toBeNull();
      expect(
        screen.getByText("quest points per friend who joins"),
      ).toBeTruthy();
      expect(
        screen.getByText("Earn quest points when a friend joins you."),
      ).toBeTruthy();
      expect(screen.getByText("Tracking Disclaimers")).toBeTruthy();
    },
  );
});

describe("Invite friends (the drawn page, design mix guideInvite)", () => {
  beforeEach(() => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "guideInvite";
  });

  it("on > the hero, the bonus row, the gift row, step 3 and the cash answers show", () => {
    live("on");
    mount(createElement(CustomerReferralScreen));
    expect(screen.getByText("Invite friends, earn a bonus")).toBeTruthy();
    expect(
      screen.getByText("Friends shop and get cashback, you get a bonus"),
    ).toBeTruthy();
    expect(screen.getByText("Friends shop, you get a 15% bonus")).toBeTruthy();
    expect(screen.getByText("Invite friends, get a bonus")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Easy ways to invite" }),
    );
    expect(
      within(screen.getByTestId("invite-guide-steps")).getByText(
        "You get 15% of your friend's cashback",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Understood" }));
    fireEvent.click(screen.getByRole("button", { name: "FAQs" }));
    expect(
      within(screen.getByTestId("invite-guide-faq")).getByText(
        "When do I get paid?",
      ),
    ).toBeTruthy();
  });

  it.each(NOT_ON)(
    "%s > no bonus promise in the hero, the rows, the steps or the answers",
    (state) => {
      live(state);
      mount(createElement(CustomerReferralScreen));
      expect(screen.queryByText("Invite friends, earn a bonus")).toBeNull();
      expect(
        screen.queryByText("Friends shop and get cashback, you get a bonus"),
      ).toBeNull();
      expect(
        within(screen.getByTestId("guide-invite-band")).getByText(
          "Invite friends",
        ),
      ).toBeTruthy();
      expect(screen.queryByText(/you get a 15% bonus/)).toBeNull();
      expect(screen.queryByText("Invite friends, get a bonus")).toBeNull();
      fireEvent.click(
        screen.getByRole("button", { name: "Easy ways to invite" }),
      );
      const steps = within(screen.getByTestId("invite-guide-steps"));
      expect(
        steps.getByText("Share your link or code with friends"),
      ).toBeTruthy();
      expect(steps.queryByText(/of your friend's cashback/)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Understood" }));
      fireEvent.click(screen.getByRole("button", { name: "FAQs" }));
      const faq = within(screen.getByTestId("invite-guide-faq"));
      expect(faq.queryByText("When do I get paid?")).toBeNull();
      expect(faq.getByText("Tracking Disclaimers")).toBeTruthy();
    },
  );
});

describe("Invite friends > Have an invite code? answer", () => {
  function inviteProps(percent: number | null): InviteGuideProps {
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
        typed: "ANN123",
      },
      inviteUrl: "https://app.gogocash.co/?ref=K7M2QX",
      onBack: vi.fn(),
      onCopyCode: vi.fn().mockResolvedValue(true),
      onCopyLink: vi.fn().mockResolvedValue(true),
      onMissingFriend: vi.fn(),
      onShare: vi.fn().mockResolvedValue("shared"),
      percent,
    };
  }

  function openCodeSheet(percent: number | null, inviterName: string | null) {
    const props = inviteProps(percent);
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
        inviteCode: {
          ...props.inviteCode!,
          feedback: { inviterName, kind: "success" },
        },
      }),
    );
    return within(screen.getByTestId("invite-guide-code"));
  }

  it("on > says the friend who invited them will get a bonus", () => {
    expect(
      openCodeSheet(15, "Ann").getByText("Ann will get a bonus when you shop."),
    ).toBeTruthy();
  });

  it("on, no name > says their friend will get a bonus", () => {
    expect(
      openCodeSheet(15, null).getByText(
        "Your friend will get a bonus when you shop.",
      ),
    ).toBeTruthy();
  });

  it("off > confirms who invited them and promises nothing", () => {
    const named = openCodeSheet(null, "Ann");
    expect(named.queryByText(/will get a bonus/)).toBeNull();
    expect(named.getByText("Invited by Ann")).toBeTruthy();
  });

  it("off, no name > says it was saved and promises nothing", () => {
    const unnamed = openCodeSheet(null, null);
    expect(unnamed.queryByText(/will get a bonus/)).toBeNull();
    expect(unnamed.getByText("Saved.")).toBeTruthy();
  });
});

describe("FAQs page", () => {
  it("on > the referral group answers when the cash bonus is paid", () => {
    live("on");
    view.width = 1280;
    mount(createElement(CustomerFaqsScreen));
    expect(screen.getByText("When do I get paid?")).toBeTruthy();
    expect(
      screen.getByText("How long does my friend have to shop?"),
    ).toBeTruthy();
  });

  it.each(NOT_ON)(
    "%s > the referral group keeps only the tracking answer",
    (state) => {
      live(state);
      view.width = 1280;
      mount(createElement(CustomerFaqsScreen));
      expect(screen.queryByText("When do I get paid?")).toBeNull();
      expect(
        screen.queryByText("How long does my friend have to shop?"),
      ).toBeNull();
      expect(screen.getByText("Tracking Disclaimers")).toBeTruthy();
    },
  );
});

/*
 * The sign-up form's invite-code field. The switch at the moment of sign-up
 * decides whether the inviter earns anything from this account, so the live
 * value is exactly the right one here.
 */
describe("Sign-up > Have an invite code from a friend?", () => {
  function openField() {
    mount(
      createElement(InviteCodeField, {
        apiUrl: null,
        readPendingReferral: async () => null,
      }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: /Have an invite code from a friend\?/,
      }),
    );
    expect(screen.getByLabelText("Your friend's invite code")).toBeTruthy();
  }

  it("on > says whoever invited them earns a bonus", () => {
    programme.value = STATES.on;
    openField();
    expect(
      screen.getByText("Whoever invited you earns a bonus from your shopping."),
    ).toBeTruthy();
  });

  it.each(NOT_ON)("%s > the code entry stays, the bonus line goes", (state) => {
    programme.value = STATES[state];
    openField();
    expect(
      screen.queryByText(
        "Whoever invited you earns a bonus from your shopping.",
      ),
    ).toBeNull();
  });
});

describe("Home (design guide) > Invite friends quick card", () => {
  it("on > promises a bonus", () => {
    live("on");
    mount(createElement(HomeGuideSheet, { brandCatalogData: null }));
    expect(
      screen.getByRole("button", { name: "Invite friends Get a bonus" }),
    ).toBeTruthy();
  });

  it.each(NOT_ON)("%s > invites without a promise", (state) => {
    live(state);
    mount(createElement(HomeGuideSheet, { brandCatalogData: null }));
    expect(screen.queryByText("Get a bonus")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Invite friends Share now" }),
    ).toBeTruthy();
  });
});

describe("Profile (design guide) > invite card", () => {
  const identity = {
    amount: "0.00",
    currency: "THB",
    maskedId: "204•••963",
    name: "Ann",
    userId: "204815963",
  };

  it("on > promises cash on the friend's first approved orders, at the live ceiling", () => {
    live("on");
    programme.value = { ...STATES.on, maxConversions: 6 };
    mount(
      createElement(ProfileGuidePage, {
        identity,
        items: [],
        onLogout: vi.fn(),
      }),
    );
    expect(
      screen.getByText("Invite friends, get cash every time they shop"),
    ).toBeTruthy();
    expect(
      screen.getByText("Counts their first 6 approved orders"),
    ).toBeTruthy();
  });

  it.each(NOT_ON)("%s > invites without a promise", (state) => {
    live(state);
    mount(
      createElement(ProfileGuidePage, {
        identity,
        items: [],
        onLogout: vi.fn(),
      }),
    );
    expect(
      screen.queryByText("Invite friends, get cash every time they shop"),
    ).toBeNull();
    expect(screen.queryByText(/Counts their first/)).toBeNull();
    expect(
      screen.getByText("Share your link and invite your friends."),
    ).toBeTruthy();
    expect(screen.getByTestId("guide-profile-copy-link")).toBeTruthy();
  });
});

/*
 * The shop page renders from the fixture shop (the render suite's data source);
 * only the switch read changes between cases.
 */
describe("Shop page > referral card", () => {
  it("on > quotes the live percentage", () => {
    programme.value = STATES.on;
    mount(createElement(CustomerShopDetailScreen));
    expect(screen.getByText("15% Cashback Bonus")).toBeTruthy();
  });

  it.each(NOT_ON)("%s > no referral bonus card", (state) => {
    programme.value = STATES[state];
    mount(createElement(CustomerShopDetailScreen));
    expect(screen.getByText("Cashback Tracking Period")).toBeTruthy();
    expect(screen.queryByText(/Cashback Bonus/)).toBeNull();
    expect(screen.queryByText(/friend cashback payout/)).toBeNull();
  });

  it("design mix shop page > on shows the card, off drops it", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "shopPage";
    programme.value = STATES.on;
    const first = mount(createElement(CustomerShopDetailScreen));
    expect(screen.getByTestId("shop-detail-v2-referral")).toBeTruthy();
    first.unmount();
    programme.value = STATES.off;
    mount(createElement(CustomerShopDetailScreen));
    expect(screen.getByTestId("shop-detail-v2")).toBeTruthy();
    expect(screen.queryByTestId("shop-detail-v2-referral")).toBeNull();
  });
});
