/**
 * Admin mock for Held conversions, redesign page 17 (#4202). Fixture-only;
 * `/api/backend` (the real API) never reaches this module.
 *
 * The list: GET /admin/money-operations/held-conversions answers here only
 * when NEXT_PUBLIC_ADMIN_V2_MOCK names `held-conversions`; otherwise this
 * returns null and mockApiCore's own four-row list answers, which the Platform
 * dashboard reads and mockApiCore.test.ts pins (THB only).
 *
 * The decision (slice 2): POST .../held-conversions/preview and .../decide
 * always answer here, for the boards' ten rows (which hold mockApiCore's four
 * rows too). They mirror the API: the DTO's checks and words first (unknown
 * fields, the trimmed reason of 10 to 500 characters, confirm, the token and
 * key shapes, the decision), then the row's answer: a release the row cannot
 * take is a 200 refusal with its code, a keep of a closed hold is
 * `not_an_open_hold`. No state is kept: a decision does not change the list,
 * and any well-formed token is accepted. mockApiCore checks the write
 * permission first, so only the super admin mock user (admin@gogocash.co)
 * reaches preview and decide.
 *
 * NEXT_PUBLIC_ADMIN_V2_MOCK is a comma list of <key>:<state>, read on every
 * request.
 *   held-conversions  board | empty | error | refused   (the list)
 *   held-decision     error    500 on preview and decide
 *                     refused  403 with the API's RolesGuard words on both
 *                     stale    the decide answers 409 "This record changed ..."
 * "*" applies empty, error and refused; an exact key wins over "*". Unknown
 * states are ignored. Example:
 *   NEXT_PUBLIC_ADMIN_V2_MOCK="held-conversions:board,held-decision:stale" npm run dev
 */
// The boards' data lives here, not in the page's fixtures, so this module
// imports nothing: mockApiCore imports it, and every lib/api module imports
// the axios client, which imports mockApiCore (no-circular-deps.test.ts).
// redesign/held/heldFixtures.ts types every value below against
// moneyOperationsApi at compile time.

/** A held row as the API sends it; each board row overrides some fields. */
export const HELD_ROW_DEFAULTS = {
  conversion_id: "90411",
  offer_id: 1101,
  offer_name: "Shopee TH",
  member_ref: "...4f2a91",
  market: "TH",
  payout: "128.40",
  currency: "THB",
  flag_reason: "unmatched_attribution",
  awaiting_fx: false,
  held_since: "2026-10-20T03:15:00.000Z",
  evidence: "same_offer",
  open_hold: true,
  original_conversion_status: "approved",
  release: { possible: true, restores_to: "approved", refusal: null },
  release_refused_reason: null,
  kept: null,
} as const;

/** The boards' ten rows in the server's order (oldest held first). */
export const HELD_BOARD_ROW_OVERRIDES = [
  {
    conversion_id: "90401",
    member_ref: "...7c1d03",
    payout: "1290.00",
    held_since: "2026-10-12T02:00:00.000Z",
  },
  { conversion_id: "90411" },
  {
    conversion_id: "90418",
    offer_id: 1102,
    offer_name: "Lazada TH",
    member_ref: "...b83e10",
    payout: "96.20",
    held_since: "2026-10-22T05:30:00.000Z",
  },
  {
    conversion_id: "90433",
    offer_id: 1201,
    offer_name: "Trip.com",
    member_ref: "...19af4c",
    payout: "312.75",
    flag_reason: "unconfirmed_first_approval",
    held_since: "2026-10-24T07:45:00.000Z",
    original_conversion_status: "rejected",
    release: {
      possible: false,
      restores_to: null,
      refusal: "original_status_not_releasable",
    },
  },
  {
    conversion_id: "90452",
    offer_id: 1301,
    offer_name: "Agoda",
    member_ref: "...d2e7b5",
    payout: "141.00",
    held_since: "2026-10-26T09:00:00.000Z",
  },
  {
    conversion_id: "90455",
    offer_id: 1102,
    offer_name: "Lazada TH",
    member_ref: "...60c9e2",
    payout: "64.00",
    evidence: "no_deeplink",
    held_since: "2026-10-27T10:20:00.000Z",
    kept: {
      at: "2026-10-30T04:10:00.000Z",
      by: "ploy.k",
      note: "Asked the partner for the order export",
    },
  },
  {
    conversion_id: "90472",
    offer_id: 1401,
    offer_name: "Central Online",
    member_ref: "...a5f318",
    payout: "210.00",
    flag_reason: "predates_mint",
    evidence: "other_brand_only",
    held_since: "2026-10-28T11:40:00.000Z",
    original_conversion_status: "pending",
    release: { possible: true, restores_to: "pending", refusal: null },
  },
  {
    conversion_id: "90467",
    offer_id: 1501,
    offer_name: "Klook",
    member_ref: "...3b7d6f",
    payout: "47.00",
    held_since: "2026-10-29T12:05:00.000Z",
  },
  {
    conversion_id: "90488",
    offer_id: 1402,
    offer_name: "JD Central",
    member_ref: "...e41c27",
    payout: "75.25",
    flag_reason: "unconfirmed_first_approval",
    evidence: "same_brand_other_offer",
    held_since: "2026-10-30T13:30:00.000Z",
  },
  {
    conversion_id: "90480",
    offer_id: 1601,
    offer_name: "Booking.com",
    member_ref: "...8d0a54",
    payout: "18.50",
    currency: "USD",
    awaiting_fx: true,
    held_since: "2026-10-31T14:50:00.000Z",
    release: { possible: false, restores_to: null, refusal: "fx_pending" },
  },
] as const;

/** The list answer's totals for the ten board rows. */
export const HELD_BOARD_SUMMARY = {
  total: 10,
  truncated: false,
  evidence: {
    same_offer: 7,
    same_brand_other_offer: 1,
    other_brand_only: 1,
    no_deeplink: 1,
    no_user: 0,
  },
  by_reason: {
    unmatched_attribution: 7,
    predates_mint: 1,
    unconfirmed_first_approval: 2,
  },
  payout_by_currency: { THB: "2364.60", USD: "18.50" },
} as const;

/** Nothing held: the totals the server sends for zero rows. */
export const HELD_EMPTY_SUMMARY = {
  total: 0,
  truncated: false,
  evidence: {
    same_offer: 0,
    same_brand_other_offer: 0,
    other_brand_only: 0,
    no_deeplink: 0,
    no_user: 0,
  },
  by_reason: {
    unmatched_attribution: 0,
    predates_mint: 0,
    unconfirmed_first_approval: 0,
  },
  payout_by_currency: {},
} as const;

/** The API's words for Keep (AdminMoneyOperationsService.previewHeldConversion). */
export const HELD_KEEP_EFFECT =
  "Stays held and unpaid. A later reviewed release is still possible.";

function heldListBody(state: "board" | "empty") {
  if (state === "empty") return { ...HELD_EMPTY_SUMMARY, rows: [] };
  return {
    ...HELD_BOARD_SUMMARY,
    rows: HELD_BOARD_ROW_OVERRIDES.map((row) => ({
      ...HELD_ROW_DEFAULTS,
      ...row,
    })),
  };
}

type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};

type MockApiResult = { status: number; body: unknown };

type ListState = "board" | "empty" | "error" | "refused";
type DecisionState = "error" | "refused" | "stale";

const LIST_KEY = "held-conversions";
const DECISION_KEY = "held-decision";
const ROUTE = "admin/money-operations/held-conversions";
const PREVIEW_ROUTE = `${ROUTE}/preview`;
const DECIDE_ROUTE = `${ROUTE}/decide`;
/** The DTO's token and key shape (dto/money-operation.dto.ts). */
const TOKEN = /^[A-Za-z0-9_-]{16,128}$/;
const PREVIEW_TTL_MS = 15 * 60 * 1000;
const PREVIEW_FIELDS = ["conversion_id"];
const DECIDE_FIELDS = [
  "conversion_id",
  "decision",
  "reason",
  "confirm",
  "preview_token",
  "idempotency_key",
];

/** The API's words (admin-money-operations.service.ts, roles.guard.ts). */
const HQ_ONLY = "Money and attribution decisions are HQ-only.";
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const NOT_FOUND = "That conversion does not exist.";
const PREVIEW_STALE =
  "This record changed after you previewed it. Nothing was written. Preview it again.";

function mockStates(): Map<string, string> {
  const states = new Map<string, string>();
  for (const pair of (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "").split(",")) {
    const [name = "", state = ""] = pair.split(":").map((part) => part.trim());
    if (name) states.set(name, state);
  }
  return states;
}

function listState(): ListState | null {
  const states = mockStates();
  const exact = states.get(LIST_KEY);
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

function decisionState(): DecisionState | null {
  const states = mockStates();
  const exact = states.get(DECISION_KEY);
  if (exact === "error" || exact === "refused" || exact === "stale") {
    return exact;
  }
  const any = states.get("*");
  if (any === "error" || any === "refused") return any;
  return null;
}

/** The API's error envelope (SanitisedExceptionFilter): four keys, one message. */
function envelope(
  route: string,
  statusCode: number,
  message: string,
): MockApiResult {
  return {
    status: statusCode,
    body: {
      statusCode,
      message,
      timestamp: new Date().toISOString(),
      path: `/${route}`,
    },
  };
}

/** A board row as the API sends it: the defaults under its overrides. */
function boardRow(id: string) {
  const override = HELD_BOARD_ROW_OVERRIDES.find(
    (row) => row.conversion_id === id,
  );
  return override ? { ...HELD_ROW_DEFAULTS, ...override } : null;
}

/** The global pipe's whitelist (forbidNonWhitelisted): an unknown field is a 400. */
function unknownField(
  body: Record<string, unknown>,
  allowed: readonly string[],
): string | null {
  return Object.keys(body).find((key) => !allowed.includes(key)) ?? null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function previewAnswer(
  body: Record<string, unknown>,
  now: number,
): MockApiResult {
  const extra = unknownField(body, PREVIEW_FIELDS);
  if (extra) {
    return envelope(PREVIEW_ROUTE, 400, `property ${extra} should not exist`);
  }
  const id = text(body.conversion_id);
  if (!id) {
    return envelope(
      PREVIEW_ROUTE,
      400,
      "conversion_id must be longer than or equal to 1 characters",
    );
  }
  const row = boardRow(id);
  if (!row) return envelope(PREVIEW_ROUTE, 404, NOT_FOUND);
  return {
    status: 200,
    body: {
      preview_token: `mock-preview-${id}-${now.toString(36)}`,
      expires_at: new Date(now + PREVIEW_TTL_MS).toISOString(),
      summary: {
        ...row,
        keep: { possible: row.open_hold, effect: HELD_KEEP_EFFECT },
      },
    },
  };
}

function decideAnswer(
  body: Record<string, unknown>,
  state: DecisionState | null,
): MockApiResult {
  const extra = unknownField(body, DECIDE_FIELDS);
  if (extra) {
    return envelope(DECIDE_ROUTE, 400, `property ${extra} should not exist`);
  }
  const reason = text(body.reason);
  if (reason.length < 10) {
    return envelope(
      DECIDE_ROUTE,
      400,
      "reason must be longer than or equal to 10 characters",
    );
  }
  if (reason.length > 500) {
    return envelope(
      DECIDE_ROUTE,
      400,
      "reason must be shorter than or equal to 500 characters",
    );
  }
  if (body.confirm !== true) {
    return envelope(DECIDE_ROUTE, 400, "confirm must be equal to true");
  }
  const token =
    typeof body.preview_token === "string" ? body.preview_token : "";
  if (!TOKEN.test(token)) {
    return envelope(
      DECIDE_ROUTE,
      400,
      "preview_token must match /^[A-Za-z0-9_-]{16,128}$/ regular expression",
    );
  }
  const key =
    typeof body.idempotency_key === "string" ? body.idempotency_key : "";
  if (!TOKEN.test(key)) {
    return envelope(
      DECIDE_ROUTE,
      400,
      "idempotency_key must match /^[A-Za-z0-9_-]{16,128}$/ regular expression",
    );
  }
  const id = text(body.conversion_id);
  if (!id) {
    return envelope(
      DECIDE_ROUTE,
      400,
      "conversion_id must be longer than or equal to 1 characters",
    );
  }
  if (body.decision !== "release" && body.decision !== "keep") {
    return envelope(
      DECIDE_ROUTE,
      400,
      "decision must be one of the following values: release, keep",
    );
  }
  const row = boardRow(id);
  if (!row) return envelope(DECIDE_ROUTE, 404, NOT_FOUND);
  if (state === "stale") return envelope(DECIDE_ROUTE, 409, PREVIEW_STALE);
  const answer = { idempotency_key: key, replayed: false };
  if (body.decision === "release") {
    return {
      status: 200,
      body: row.release.possible
        ? {
            released: true,
            conversion_id: id,
            restored_status: row.release.restores_to,
            operation_status: "completed",
            ...answer,
          }
        : {
            released: false,
            reason: row.release.refusal,
            operation_status: "refused",
            ...answer,
          },
    };
  }
  return {
    status: 200,
    body: row.open_hold
      ? {
          kept: true,
          conversion_id: id,
          operation_status: "completed",
          ...answer,
        }
      : {
          kept: false,
          reason: "not_an_open_hold",
          operation_status: "refused",
          ...answer,
        },
  };
}

/** Answers the held list (switch only), the preview and the decide; null for every other request. */
export function tryMockHeldConversionsRequest(
  input: MockApiInput,
): MockApiResult | null {
  const method = input.method.toUpperCase();
  const path = input.path.join("/");
  if (method === "GET" && path === ROUTE) {
    const state = listState();
    if (state === null) return null;
    if (state === "error") return envelope(ROUTE, 500, "Internal server error");
    if (state === "refused") return envelope(ROUTE, 403, HQ_ONLY);
    return {
      status: 200,
      body: heldListBody(state === "empty" ? "empty" : "board"),
    };
  }
  if (method !== "POST" || (path !== PREVIEW_ROUTE && path !== DECIDE_ROUTE)) {
    return null;
  }
  const state = decisionState();
  if (state === "refused") return envelope(path, 403, FORBIDDEN);
  if (state === "error") return envelope(path, 500, "Internal server error");
  const body =
    input.body && typeof input.body === "object"
      ? (input.body as Record<string, unknown>)
      : {};
  return path === PREVIEW_ROUTE
    ? previewAnswer(body, Date.now())
    : decideAnswer(body, state);
}
