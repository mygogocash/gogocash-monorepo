/**
 * Daily Rewards (v2 Home 7-day check-in) copy.
 *
 * English is the i18n lookup key: every value here goes through `tc()`, and the
 * TH/VI translations live in `src/messages/mobile-overlay.{en,th,vi}.json`
 * under the `homeV2DailyRewards*` keys. Change all three catalogs in the same
 * edit as a string here: `i18n-screen-copy-coverage.test.ts` walks this whole
 * module and fails on a missing Thai or Vietnamese line or a lost placeholder.
 *
 * Numbers are always `{placeholder}` values filled from the server response.
 * No string here states a point value, a coupon lifetime or a rate on its own.
 * `SHARED_*` strings are already in the catalogs and are reused on purpose.
 */
export const DAILY_REWARDS_COPY = {
  title: "Daily Rewards",
  rulesButton: "How Daily Rewards work",
  loading: "Loading Daily Rewards",
  loadError: "Couldn't load Daily Rewards",
  /** In the design-guide Home sheet, when the server has check-in switched off. */
  unavailable: "Check-in isn't available right now",
  guestText: "Sign in to start your streak",
  claim: "Claim today's +{points}",
  claimBusy: "Claiming today's reward",
  claimedText: "Come back tomorrow for +{points}",
  claimedCycleCompleteText: "Come back tomorrow to start your next streak",
  watchBoost: "Watch a video for +{points}",
  boostBusy: "Loading video",
  boostPending: "We're confirming your bonus",
  termsText: "Accept the latest Terms to claim",
  freeWithdrawalChip: "Free withdrawal",
  couponActive: "Free withdrawal ready · Use by {date}",
  couponUse: "Use",
  couponUseLabel: "Use your free withdrawal",
  couponHoldNote: "Use it before your next Day 7 to earn another",
  couponRedeemed: "Your last free withdrawal has been used",
  couponExpired: "Your last free withdrawal has expired",
  ineligiblePhone: "Verify your phone to receive your free withdrawal",
  ineligibleLane: "Free withdrawals are for THB bank transfers only",
  ineligibleDeletion:
    "Free withdrawals aren't available while your account is set to be deleted",
  ineligibleHolding: "Use your current free withdrawal to earn another on Day 7",
  verifyPhone: "Verify phone",
  tokenClaimed: "Day {day}, {points} points, claimed",
  tokenToday: "Day {day}, {points} points, today",
  tokenUpcoming: "Day {day}, {points} points",
  tokenClaimedVoucher: "Day {day}, {points} points plus one free withdrawal, claimed",
  tokenTodayVoucher: "Day {day}, {points} points plus one free withdrawal, today",
  tokenUpcomingVoucher: "Day {day}, {points} points plus one free withdrawal",
  claimAnnouncement: "You got {points} points. Day {day} of {total}.",
  claimError: "Couldn't claim today's reward. Please try again.",
  boostGranted: "You got {points} bonus points.",
  boostNoFill: "No video right now. Try again in a moment.",
  boostDismissed: "Watch the whole video to get your bonus.",
  boostUnavailable: "The bonus isn't available right now.",
  boostError: "Couldn't play the video. Please try again.",
  rulesTitle: "How Daily Rewards work",
  rulesScheduleHeading: "Points for each day",
  rulesDay: "Day {day}",
  rulesDayPoints: "+{points}",
  rulesDayPointsVoucher: "+{points} and a free withdrawal",
  rulesCap: "You can get up to {cap} points a day from Daily Rewards.",
  rulesReset: "Resets daily at {time}",
  rulesStreak:
    "Claim once a day. If you miss a day, your streak starts again from Day 1. Points you already got stay yours.",
  rulesNotCash: "GoGoQuest Points aren't cash and can't be withdrawn.",
  rulesNoRanking: "Daily Rewards points don't count toward monthly prize rankings.",
  rulesCoupon:
    "Finishing Day 7 gives you one free withdrawal, with no withdrawal fee, for a THB bank transfer. You can hold one at a time, and it expires on the date shown on the card.",
  rulesCouponPhone: "You need a verified phone number to receive it.",
  rulesCouponGoGoPass:
    "A free withdrawal and a GoGoPass fee waiver can't be combined on the same withdrawal.",
  rulesBoost:
    "Watching a video for bonus points is optional. You never need to watch one to claim.",
} as const;

/** Strings the catalogs already translate; reused so no duplicate key appears. */
export const DAILY_REWARDS_SHARED_COPY = {
  signIn: "Sign in",
  close: "Close",
  tryAgain: "Try again",
  offline: "You are offline",
  reviewTerms: "Review Terms now",
  termsUnavailable:
    "We could not open the Terms right now. Please try again in a moment.",
} as const;
