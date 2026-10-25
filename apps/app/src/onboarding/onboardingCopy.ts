/**
 * Every line the first-launch onboarding can render — and nothing else.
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
 */
export type OnboardingCardId = "brands" | "payouts" | "golink";

export type OnboardingCardCopy = {
  readonly id: OnboardingCardId;
  readonly title: string;
  readonly body: string;
};

export const ONBOARDING_CARD_COPY: readonly OnboardingCardCopy[] = [
  {
    id: "brands",
    title: "Cashback at 220+ brands",
    body: "Shop the brands you already love. Every order hands a slice back to you.",
  },
  {
    id: "payouts",
    title: "Get paid your way",
    body: "Bank transfer, PromptPay or a crypto wallet. Your cashback, your call.",
  },
  {
    /*
     * The differentiator, and the reason it closes rather than opens: the first
     * two cards establish that this is a cashback app, which is what makes
     * "paste any link" land as more than a feature.
     */
    id: "golink",
    title: "Paste a link. Earn cashback.",
    body: "Found something anywhere? Drop the link into GoGoLink and we track it for you.",
  },
];

/** Chrome around the cards, written as literals in the screen's JSX. */
export const ONBOARDING_CHROME_COPY = [
  "Skip",
  "Next",
  "Start earning",
  /** The last card's link to How GoGoCash works (design C1, behind `how-it-works-v1`). */
  "How it works",
  /** Drawn inside the GoGoLink card's mock result. */
  "Cashback tracked",
] as const;

export const ONBOARDING_COPY: readonly string[] = [
  ...ONBOARDING_CARD_COPY.flatMap((card) => [card.title, card.body]),
  ...ONBOARDING_CHROME_COPY,
];
