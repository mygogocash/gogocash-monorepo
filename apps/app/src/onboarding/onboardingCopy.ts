import type { CountryPayoutRail } from "@gogocash/contracts";

/**
 * Every line the first-launch onboarding can render, and nothing else.
 *
 * Deliberately free of `require()`d artwork. `onboardingCards.ts` pulls in
 * WebP logos, which the node test environment cannot parse; keeping the strings
 * here lets the i18n sweep and the seen-flag suite import them without dragging
 * binaries into a unit test.
 *
 * Each `string` is English AND the translation key: `tc()` resolves it through
 * the overlay catalogue, so a reword without a matching th/vi entry silently
 * serves English to a Thai or Vietnamese member. `onboarding-seen.test.ts`
 * fails on that.
 *
 * Product truth (Welcome & Get started brief §6): no counts, no payout rail
 * the country registry does not have, no tracking ETA and no reward. Those
 * rules hold for today's cards as much as for Welcome 2.0.
 */

/** Today's cards (the `feature.welcome_v2` Off experience). */
export type OnboardingCardId = "brands" | "payouts" | "golink";
/** Welcome 2.0 slides (brief §4.1). GoGoLink is the same slide in both. */
export type WelcomeSlideId = "hook" | "brands_wall" | "rewards";
export type OnboardingSlideId = OnboardingCardId | WelcomeSlideId;

export type OnboardingCardCopy = {
  readonly id: OnboardingSlideId;
  readonly title: string;
  /** Empty when the slide draws its explanation instead (How you earn). */
  readonly body: string;
};

/*
 * The title used to be "Cashback at 220+ brands": a count written by hand,
 * tied to nothing in the catalogue (D4). The wall of logos makes the claim.
 */
export const ONBOARDING_BRANDS_COPY = {
  title: "Cashback every time you shop",
  body: "Shop the brands you already love. Every order hands a slice back to you.",
} as const;

/*
 * The body used to promise "Bank transfer, LINE Pay or a crypto wallet". No
 * market pays out to LINE Pay and Thailand's PromptPay was missing (D5). The
 * body is now the market's own rails line from PAYOUT_RAIL_LINES.
 *
 * "Your way" promises a choice, so it is only the title where there is one.
 * A one-rail market (crypto only: VN, PH, LA) gets the plain title instead.
 */
export const ONBOARDING_PAYOUTS_TITLE = "Get paid your way";
export const ONBOARDING_PAYOUTS_SINGLE_RAIL_TITLE = "Withdraw your cashback";

/** The payouts card's title for a market with `railCount` payout rails. */
export function onboardingPayoutsTitle(railCount: number): string {
  return railCount > 1
    ? ONBOARDING_PAYOUTS_TITLE
    : ONBOARDING_PAYOUTS_SINGLE_RAIL_TITLE;
}

/**
 * The differentiator, and the reason it closes rather than opens: the first
 * slides establish that this is a cashback app, which is what makes "paste any
 * link" land as more than a feature.
 */
export const ONBOARDING_GOLINK_COPY = {
  title: "Paste a link. Earn cashback.",
  body: "Found something anywhere? Drop the link into GoGoLink and we track it for you.",
} as const;

export const WELCOME_HOOK_COPY = {
  title: ONBOARDING_BRANDS_COPY.title,
  body: "Shop the brands you already use. Part of every order comes back to you.",
} as const;

/**
 * The brands slide (owner mockup 2026-09-30). The number is the live
 * catalogue count for the member's market, rounded down (`brandCountFloor`);
 * without one the slide claims no number.
 */
export const WELCOME_BRANDS_WALL_COPY = {
  title: "Shop all your favourite brands",
  bodyWithCount: "Deals from {count}+ leading partners.",
  body: "Deals from leading partners, all in one app.",
} as const;

/** The rewards slide. Quests are named only where they are live. */
export const WELCOME_REWARDS_COPY = {
  title: "Collect even more rewards",
  bodyWithQuests:
    "The more you shop, the more you get: cashback, quests and perks.",
  body: "The more you shop, the more you get: cashback and perks.",
  /** The chip the app draws beside the mascot. It never shows an amount. */
  chip: "Cashback received!",
} as const;

export const WELCOME_HOW_IT_WORKS_TITLE = "How you earn";

/**
 * W2's three steps, in order. Step 3 says "confirm" and never gives a time:
 * no tracking or confirmation SLA exists in code (brief §6).
 */
export const HOW_IT_WORKS_STEPS = [
  "Tap Shop Now on a brand.",
  "Buy as usual in the store's app or site.",
  "We track your cashback, then confirm it.",
] as const;

/** The honest answer to "what's the catch" (brief §4.1 W2 footnote). */
export const WELCOME_FREE_NOTE = {
  title: "Why is it free?",
  body: "Stores pay us for sending shoppers, and we share it with you.",
} as const;

/**
 * One sentence per rail set the compiled registry actually has, plus the set a
 * Solana dApp Store build shows for Thailand (bank and PromptPay: no crypto
 * rail there, `presentedPayoutRails`). A market whose set is not listed gets
 * no sentence rather than a wrong one (`payoutRailsLine`), and
 * welcomeModel.test.ts fails if a compiled payout market is left without one.
 */
export const PAYOUT_RAIL_LINES: readonly {
  readonly rails: readonly CountryPayoutRail[];
  readonly line: string;
}[] = [
  {
    rails: ["bank", "promptpay", "crypto"],
    line: "Withdraw to a bank account, PromptPay or a crypto wallet.",
  },
  { rails: ["crypto"], line: "Withdraw to a crypto wallet." },
  // #2998: Thailand on a dApp Store build.
  { rails: ["bank", "promptpay"], line: "Withdraw to a bank account or PromptPay." },
];

/**
 * A rail's name on the payouts card. Text, never a logo: the PromptPay mark
 * has brand rules, and a wallet brand's mark would promise that one wallet.
 */
export const PAYOUT_RAIL_LABELS: Readonly<Record<CountryPayoutRail, string>> = {
  bank: "Bank Account",
  promptpay: "PromptPay",
  crypto: "Crypto Wallet",
};

/** Brand names that read the same in every language (the th/vi pin skips them). */
export const ONBOARDING_UNTRANSLATED_NAMES: readonly string[] = ["PromptPay"];

/** Chrome around the cards, written as literals in the screens' JSX. */
export const ONBOARDING_CHROME_COPY = [
  "Skip",
  "Next",
  "Start earning",
  /** Drawn inside the GoGoLink card's mock result. */
  "Cashback tracked",
  /** Welcome 2.0's pinned exits (brief §4.1 footer). */
  "Get started",
  "I already have an account",
  /** The language chip's accessible name ("Language: EN"); it opens the language sheet. */
  "Language",
  /** The Gojek welcome (WelcomeCarouselV2, owner call 2026-09-30). */
  "Log in",
  "I'm new, sign me up",
  "Close sign in",
  "{name} invited you",
] as const;

export const ONBOARDING_COPY: readonly string[] = [
  ONBOARDING_BRANDS_COPY.title,
  ONBOARDING_BRANDS_COPY.body,
  ONBOARDING_PAYOUTS_TITLE,
  ONBOARDING_PAYOUTS_SINGLE_RAIL_TITLE,
  ONBOARDING_GOLINK_COPY.title,
  ONBOARDING_GOLINK_COPY.body,
  WELCOME_HOOK_COPY.title,
  WELCOME_HOOK_COPY.body,
  WELCOME_HOW_IT_WORKS_TITLE,
  ...HOW_IT_WORKS_STEPS,
  ...Object.values(WELCOME_BRANDS_WALL_COPY),
  ...Object.values(WELCOME_REWARDS_COPY),
  WELCOME_FREE_NOTE.title,
  WELCOME_FREE_NOTE.body,
  ...PAYOUT_RAIL_LINES.map((entry) => entry.line),
  ...Object.values(PAYOUT_RAIL_LABELS),
  ...ONBOARDING_CHROME_COPY,
].filter((line, index, all) => line !== "" && all.indexOf(line) === index);
