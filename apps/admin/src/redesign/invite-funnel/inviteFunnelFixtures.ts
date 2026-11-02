import type { ReferralFunnel } from "@/types/adminModules";

/** The board's next deletion; tests print it with the page's own formatter. */
export const BOARD_NEXT_DELETION = "2027-01-30T06:59:00.000Z";

/** The API's step list, in its order (apps/api/src/user/referral-visit.ts). */
const API_STEPS = [
  "link_opened",
  "inviter_shown",
  "consent_shown",
  "consent_declined",
  "consent_accepted",
  "signup_started",
  "signup_completed",
  "phone_verified",
  "first_activation",
  "first_conversion_approved",
] as const;

/**
 * Board 1A as the client hands it to the page (adminModulesApi
 * getReferralFunnel, camelCase): the classic mock's counts
 * (mockAdminFeatures.ts), the three steps the API also sends once an account
 * exists, which the page must not draw, and the dead links worst first, as
 * the API sorts them. A fresh object on every call.
 */
export function boardFunnel(): ReferralFunnel {
  return {
    range: "30d",
    steps: [
      { step: "link_opened", reached: 1284, lost: null, lostPercent: null },
      { step: "inviter_shown", reached: 1097, lost: 187, lostPercent: 15 },
      { step: "consent_shown", reached: 1041, lost: 56, lostPercent: 5 },
      { step: "consent_declined", reached: 318, lost: 723, lostPercent: 69 },
      { step: "consent_accepted", reached: 612, lost: 0, lostPercent: 0 },
      { step: "signup_started", reached: 548, lost: 64, lostPercent: 10 },
      { step: "signup_completed", reached: 431, lost: 117, lostPercent: 21 },
      { step: "phone_verified", reached: 388, lost: 43, lostPercent: 10 },
      { step: "first_activation", reached: 205, lost: 183, lostPercent: 47 },
      {
        step: "first_conversion_approved",
        reached: 64,
        lost: 141,
        lostPercent: 69,
      },
    ],
    devices: [
      { device: "iphone", opened: 604, joined: 236, joinPercent: 39 },
      { device: "samsung", opened: 331, joined: 87, joinPercent: 26 },
      { device: "android", opened: 214, joined: 61, joinPercent: 29 },
      { device: "windows", opened: 51, joined: 20, joinPercent: 39 },
      { device: "ipad", opened: 47, joined: 19, joinPercent: 40 },
      { device: "mac", opened: 28, joined: 8, joinPercent: 29 },
      { device: "unknown", opened: 9, joined: 0, joinPercent: 0 },
    ],
    deadLinks: [
      { referralCode: "4PLZ8N", opened: 88, shown: 2, deadPercent: 98 },
      { referralCode: "K7M2QX", opened: 143, shown: 4, deadPercent: 97 },
      { referralCode: "M8XK2P", opened: 54, shown: 11, deadPercent: 80 },
      { referralCode: "R2D9WQ", opened: 31, shown: 9, deadPercent: 71 },
    ],
    holding: { visitors: 2431, nextDeletion: BOARD_NEXT_DELETION },
  };
}

/**
 * Board 1C as the API answers a period nobody opened an invite link in
 * (referral-funnel.ts shapeReferralFunnel with no tally): every step at 0,
 * no device, no dead link, nothing held.
 */
export function quietFunnel(): ReferralFunnel {
  return {
    range: "30d",
    steps: API_STEPS.map((step, index) =>
      index === 0
        ? { step, reached: 0, lost: null, lostPercent: null }
        : { step, reached: 0, lost: 0, lostPercent: null },
    ),
    devices: [],
    deadLinks: [],
    holding: { visitors: 0, nextDeletion: null },
  };
}
