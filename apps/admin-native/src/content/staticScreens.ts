import type { InfoSection } from "@admin/screens/StaticInfoScreen";

/**
 * Content for the prose-only screens, kept as data so the layout lives in one
 * place. Deliberately terse: these mirror the web screens' intent, not their
 * exact copy, and the web versions remain the source of truth until the Next.js
 * app is retired.
 */
export const GOGOPASS_SECTIONS: readonly InfoSection[] = [
  {
    body: "GoGoPass administration is not yet available in the native admin app.",
  },
  {
    heading: "Where to go instead",
    body: "Use the web admin panel at admin.gogocash.co for GoGoPass configuration.",
  },
];

export const SUPPORT_SECTIONS: readonly InfoSection[] = [
  {
    heading: "Escalation",
    body: "Money-path issues (withdrawals, conversions, points) are handled in the web admin panel. This app is read-only.",
  },
  {
    heading: "Session problems",
    body: "If requests start failing with a session error, sign out and sign in again. The access token renews automatically every 15 minutes; a persistent failure usually means the account's password was reset.",
  },
  {
    heading: "Native sign-in unavailable",
    body: "If sign-in reports that native sign-in is not enabled, the API's native-session switch or session generation is not active for this environment.",
  },
];
