/**
 * Admin mock for the Invite funnel, redesign page 46 (#4235). Fixture-only;
 * `/api/backend` (the real API) never reaches this module.
 *
 * GET /admin/referral-funnel answers here only when NEXT_PUBLIC_ADMIN_V2_MOCK
 * names `invite-funnel` (or "*"); otherwise this returns null and
 * mockAdminFeatures' sample funnel answers, as it does for the classic page
 * (board 1A).
 *
 * NEXT_PUBLIC_ADMIN_V2_MOCK is a comma list of <key>:<state>, read on every
 * request.
 *   invite-funnel  empty    the API's answer for a period nobody opened an
 *                           invite link in: every step 0, no device, no dead
 *                           link, nothing held (board 1C)
 *                  error    500 "Internal server error" (board 1E)
 *                  refused  403 with the API's words for an admin whose
 *                           markets leave out Thailand
 * "*" applies the same states; an exact key wins over "*". Unknown states are
 * ignored. Example:
 *   NEXT_PUBLIC_ADMIN_V2_MOCK="invite-funnel:empty" npm run dev
 *
 * This module reads no other module: mockApiCore loads it, and every lib/api
 * module loads the axios client, which loads mockApiCore
 * (no-circular-deps.test.ts).
 */

type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};

type MockApiResult = { status: number; body: unknown };

type Drawn = "empty" | "error" | "refused";

const KEY = "invite-funnel";
const ROUTE = "admin/referral-funnel";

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

/** The periods the page asks for; anything else answers as 30d here. */
const RANGES = ["7d", "30d", "90d"];

/** The API's words (apps/api/src/admin/scope/admin-geo-scope.ts, ADMIN_GEO_OUT_OF_SCOPE). */
const OUT_OF_SCOPE = "This record is outside your assigned markets.";

function isDrawn(state: string): state is Drawn {
  return state === "empty" || state === "error" || state === "refused";
}

function stateFor(): Drawn | null {
  const drawn = new Map<string, Drawn>();
  for (const pair of (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "").split(",")) {
    const [name = "", state = ""] = pair.split(":").map((part) => part.trim());
    if (name && isDrawn(state)) drawn.set(name, state);
  }
  return drawn.get(KEY) ?? drawn.get("*") ?? null;
}

/** The API's error envelope (sanitised-exception.filter.ts): four keys, one message. */
function envelope(statusCode: number, message: string): MockApiResult {
  return {
    status: statusCode,
    body: {
      statusCode,
      message,
      timestamp: new Date().toISOString(),
      path: `/${ROUTE}`,
    },
  };
}

/** What the API answers for a period with no tally (referral-funnel.ts shapeReferralFunnel). */
function quietBody(range: string) {
  return {
    range,
    steps: API_STEPS.map((step, index) =>
      index === 0
        ? { step, reached: 0, lost: null, lost_percent: null }
        : { step, reached: 0, lost: 0, lost_percent: null },
    ),
    devices: [],
    dead_links: [],
    holding: { visitors: 0, next_deletion: null },
  };
}

/** Answers GET /admin/referral-funnel when the switch names it; null for every other request. */
export function tryMockInviteFunnelRequest(
  input: MockApiInput,
): MockApiResult | null {
  if (input.method.toUpperCase() !== "GET") return null;
  if (input.path.join("/") !== ROUTE) return null;
  const state = stateFor();
  if (state === null) return null;
  if (state === "error") return envelope(500, "Internal server error");
  if (state === "refused") return envelope(403, OUT_OF_SCOPE);
  const asked = input.searchParams.get("range") ?? "";
  return {
    status: 200,
    body: quietBody(RANGES.includes(asked) ? asked : "30d"),
  };
}
