/**
 * Daily Bonus card and rewarded-ad toast copy. English is the i18n lookup key —
 * keep overlay TH/VI in the same edit when these strings change.
 *
 * An ad pays bonus points, never quest points: "bonus" keeps them apart from
 * the quest board's points and rank (AdMob policy, knowledge/rewards/rewarded-ads.md).
 * Toasts are a title plus an optional `…Detail` line (ToastOptions.detail).
 */
export const DAILY_BONUS_COPY = {
  title: "Daily Bonus",
  body: "Watch a short video for bonus points. Up to {count} a day.",
  watch: "Watch now",
  remaining: "{remaining} left today",
  cap: "Come back tomorrow",
  loading: "Loading ad…",
  /** The card's status line between the ad closing and the server's answer. */
  confirming: "Checking your points…",
  signIn: "Sign in to watch",
  noFill: "No ads available right now",
  noFillDetail: "Try again in a few minutes.",
  dismissed: "No bonus points this time",
  dismissedDetail: "Watch the video to the end to earn them.",
  pending: "Still checking your bonus points",
  pendingDetail: "Your total updates once the ad is confirmed.",
  mintedOne: "+1 bonus point added",
  minted: "+{points} bonus points added",
  /** A grant from a server that does not say what one ad pays. */
  mintedAny: "Bonus points added",
  capToast: "That's all the ads for today",
  error: "Couldn't play the ad",
  errorDetail: "Please try again in a moment.",
  unavailable: "Bonus ads are not available on this build.",
} as const;
