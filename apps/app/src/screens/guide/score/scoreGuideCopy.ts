import { webCreditScorePage } from "@mobile/design/webDesignParity";

/**
 * My Rating Score, look B (owner, 2026-10-16), in English; tc() reads each in
 * the member's language. Lines new with this page carry guideScore* keys in the
 * mobile overlays; the rest are today's words.
 */
export const SCORE_GUIDE_COPY = {
  back: "Back",
  completeProfile: "Complete profile",
  done: "Complete",
  errorBody: "Your points are safe — this was a connection problem, not a change to your score.",
  errorTitle: "We could not load your rating score",
  everythingIn: "Everything in {tier}, plus",
  goShop: "Go shop",
  gotIt: "Got it",
  howToEarn: "See how to earn points",
  invite: "Invite friends",
  isNew: "New",
  levelUp: "You reached {tier}!",
  levels: "Member levels",
  loading: "Loading your rating score…",
  morePoints: "{points} more points",
  otherPages: "Go to other pages",
  outOf: "out of {max} points",
  perks: "What you get",
  perksHere: "Perks at this level",
  earn: "Earn more points",
  retry: "Try again",
  section: "Account",
  tapHint: "Tap a level to see its perks",
  title: webCreditScorePage.title,
  todo: "Still to do",
  verifyPhone: "Verify phone",
  yourLevel: "Your level",
} as const;
