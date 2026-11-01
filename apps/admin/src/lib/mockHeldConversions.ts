/**
 * Admin mock for Held conversions, redesign page 17 (#4202). Fixture-only;
 * `/api/backend` (the real API) never reaches this module.
 *
 * Switch only. GET /admin/money-operations/held-conversions answers from here
 * only when NEXT_PUBLIC_ADMIN_V2_MOCK names `held-conversions`; otherwise this
 * returns null and mockApiCore's own four-row list answers, which the Platform
 * dashboard reads and mockApiCore.test.ts pins (THB only).
 *
 * NEXT_PUBLIC_ADMIN_V2_MOCK is a comma list of <key>:<state>, read on every
 * request. States for `held-conversions`:
 *   board    the boards' ten rows: three reasons, a kept row, a partner-rejected
 *            row and a USD row waiting for the day's exchange rate (1A, 1C)
 *   empty    nothing held (1E)
 *   error    500 in the API's envelope (1F)
 *   refused  403 in the API's envelope, with the API's HQ-only words
 * "*" applies empty, error and refused; an exact key wins over "*". Unknown
 * states are ignored. Example:
 *   NEXT_PUBLIC_ADMIN_V2_MOCK="held-conversions:board" npm run dev
 */
import { boardList, emptyList } from "@/redesign/held/heldFixtures";

type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};

type MockApiResult = { status: number; body: unknown };

type HeldState = "board" | "empty" | "error" | "refused";

const KEY = "held-conversions";
const ROUTE = "admin/money-operations/held-conversions";
/** The API's words (AdminMoneyOperationsService, MONEY_OPERATIONS_HQ_ONLY). */
const HQ_ONLY = "Money and attribution decisions are HQ-only.";

function stateFor(): HeldState | null {
  const states = new Map<string, string>();
  for (const pair of (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "").split(",")) {
    const [name = "", state = ""] = pair.split(":").map((part) => part.trim());
    if (name) states.set(name, state);
  }
  const exact = states.get(KEY);
  if (
    exact === "board" ||
    exact === "empty" ||
    exact === "error" ||
    exact === "refused"
  ) {
    return exact;
  }
  const any = states.get("*");
  if (any === "empty" || any === "error" || any === "refused") return any;
  return null;
}

/** The API's error envelope (SanitisedExceptionFilter): four keys, one message. */
function envelope(statusCode: number, message: string) {
  return {
    statusCode,
    message,
    timestamp: new Date().toISOString(),
    path: `/${ROUTE}`,
  };
}

/** Answers the held list in the drawn states; null for every other request. */
export function tryMockHeldConversionsRequest(
  input: MockApiInput,
): MockApiResult | null {
  if (input.method.toUpperCase() !== "GET") return null;
  if (input.path.join("/") !== ROUTE) return null;
  const state = stateFor();
  if (state === null) return null;
  if (state === "error") {
    return { status: 500, body: envelope(500, "Internal server error") };
  }
  if (state === "refused") {
    return { status: 403, body: envelope(403, HQ_ONLY) };
  }
  return { status: 200, body: state === "empty" ? emptyList : boardList };
}
