/**
 * Plain words for the API's step and device names.
 *
 * Shared by the funnel screen (A1) and one friend's own journey (A2). Two
 * copies of this map is how the same step ends up called two different things
 * on two screens describing the same record — the exact confusion the funnel
 * work set out to remove.
 *
 * An unknown key falls back to its raw name at the call site rather than
 * vanishing: a step the API added and this map has not caught up with should
 * look unfamiliar, not absent.
 */

export const REFERRAL_STEP_LABELS: Record<string, string> = {
  link_opened: "Opened the link",
  inviter_shown: "Link worked",
  consent_shown: "Saw the cookie banner",
  consent_declined: "Said no",
  consent_accepted: "Accepted",
  signup_started: "Started signing up",
  signup_completed: "Created an account",
};

export const REFERRAL_DEVICE_LABELS: Record<string, string> = {
  iphone: "iPhone",
  ipad: "iPad",
  samsung: "Samsung",
  android: "Other Android",
  mac: "Mac",
  windows: "Windows",
  other: "Other",
  unknown: "Unknown",
};
