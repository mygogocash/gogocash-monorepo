/**
 * Admin mock for Held conversions, redesign page 17 (#4202). Fixture-only;
 * `/api/backend` (the real API) never reaches this module.
 *
 * The list: GET /admin/money-operations/held-conversions answers here only
 * when NEXT_PUBLIC_ADMIN_V2_MOCK names `held-conversions`; otherwise this
 * returns null and mockApiCore's own four-row list answers, which the Platform
 * dashboard reads and mockApiCore.test.ts pins (THB only).
 *
 * Every row carries its order date and network (#5185). Asked with
 * `include_review=true` (page 17), the list also sends each row's member, D3
 * name and click proof (HELD_BOARD_REVIEW), as the API does, and so does the
 * preview asked with `include_review: true`; any other value is a plain
 * answer, as the API's DTOs read only true.
 *
 * The decision (slice 2): POST .../held-conversions/preview and .../decide
 * always answer here, for the boards' ten rows (which hold mockApiCore's four
 * rows too). They mirror the API: the DTO's checks and words first (unknown
 * fields, the trimmed reason of 10 to 500 characters, confirm, the token and
 * key shapes, the decision), then the row's answer: a release the row cannot
 * take is a 200 refusal with its code, a keep of a closed hold is
 * `not_an_open_hold`, and on a row already kept a keep changes only the note
 * (founder option B, #5218 round 3): the same note as the row's, after
 * trimming, is `already_kept`, and any other note answers `note_updated`. No state is kept: a decision does not
 * change the list, and any well-formed token is accepted. mockApiCore checks the write
 * permission first, so only the super admin mock user (admin@gogocash.co)
 * reaches preview and decide.
 *
 * NEXT_PUBLIC_ADMIN_V2_MOCK is a comma list of <key>:<state>, read on every
 * request.
 *   held-conversions  board | empty | error | refused   (the list)
 *   held-decision     error    500 on preview and decide
 *                     refused  403 with the API's RolesGuard words on both
 *                     stale    the decide answers 409 "This record changed ..."
 *                     unread   the server could not read the click proof
 *                              (#5185, founder decision 7 Nov 2026): every
 *                              preview sends Release off as
 *                              `click_proof_unread` (a review preview also a
 *                              null click proof), unless the row's own
 *                              refusal comes first; the decide refuses such a
 *                              release with that code; Keep answers as usual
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
  ordered_at: "2026-10-19T06:40:00.000Z",
  // #5185: stored before networks were recorded; null means Involve.
  source: null,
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
    ordered_at: "2026-10-11T08:30:00.000Z",
    source: "involve",
  },
  { conversion_id: "90411" },
  {
    conversion_id: "90418",
    offer_id: 1102,
    offer_name: "Lazada TH",
    member_ref: "...b83e10",
    payout: "96.20",
    held_since: "2026-10-22T05:30:00.000Z",
    ordered_at: "2026-10-21T11:05:00.000Z",
    source: "involve",
  },
  {
    conversion_id: "90433",
    offer_id: 1201,
    offer_name: "Trip.com",
    member_ref: "...19af4c",
    payout: "312.75",
    flag_reason: "unconfirmed_first_approval",
    held_since: "2026-10-24T07:45:00.000Z",
    ordered_at: "2026-10-23T13:20:00.000Z",
    source: "optimise",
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
    ordered_at: "2026-10-25T02:10:00.000Z",
    source: "accesstrade",
  },
  {
    conversion_id: "90455",
    offer_id: 1102,
    offer_name: "Lazada TH",
    member_ref: "...60c9e2",
    payout: "64.00",
    evidence: "no_deeplink",
    held_since: "2026-10-27T10:20:00.000Z",
    ordered_at: "2026-10-26T15:45:00.000Z",
    source: "involve",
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
    ordered_at: "2026-10-25T10:00:00.000Z",
    source: "involve",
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
    ordered_at: "2026-10-28T09:25:00.000Z",
    source: "impact",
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
    ordered_at: "2026-10-29T14:10:00.000Z",
    source: "involve",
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
    ordered_at: "2026-10-30T16:35:00.000Z",
    source: "optimise",
    release: { possible: false, restores_to: null, refusal: "fx_pending" },
  },
] as const;

/**
 * #5185: one board row's review facts, as the API builds them: the member
 * (24 hex, lower case), D3's name (the username, or a null name) and board
 * 1B's click proof over the 30 days up to the order.
 */
function reviewOf(
  userId: string,
  username: string | null,
  thisShopClicks: number,
  otherClicks: number,
  firstLinkAt: string | null,
) {
  return {
    user_id: userId,
    memberName: username
      ? { displayName: username, source: "username" as const }
      : { displayName: null, source: null },
    click_proof: {
      window_days: 30,
      this_shop_clicks: thisShopClicks,
      other_clicks: otherClicks,
      first_link_at: firstLinkAt,
    },
  };
}

/**
 * #5185: what each board row adds when the list or the preview is asked with
 * include_review. 90418's member has no username. 90455 has no recorded click
 * (no first link); 90472's first link comes after its order, the reason it is
 * held; 90488's member clicked only another link of the brand.
 */
export const HELD_BOARD_REVIEW: Record<string, ReturnType<typeof reviewOf>> = {
  "90401": reviewOf(
    "6650a1b2c3d4e5f6a77c1d03",
    "somchai.p",
    2,
    1,
    "2026-10-02T03:15:00.000Z",
  ),
  "90411": reviewOf(
    "6650a1b2c3d4e5f6a74f2a91",
    "nok_sirin",
    1,
    0,
    "2026-10-05T09:10:00.000Z",
  ),
  "90418": reviewOf(
    "6650a1b2c3d4e5f6a7b83e10",
    null,
    3,
    2,
    "2026-09-28T04:00:00.000Z",
  ),
  "90433": reviewOf(
    "6650a1b2c3d4e5f6a719af4c",
    "travel.kai",
    1,
    0,
    "2026-10-23T12:58:00.000Z",
  ),
  "90452": reviewOf(
    "6650a1b2c3d4e5f6a7d2e7b5",
    "mint.j",
    1,
    4,
    "2026-10-20T07:30:00.000Z",
  ),
  "90455": reviewOf("6650a1b2c3d4e5f6a760c9e2", "beam.t", 0, 0, null),
  "90472": reviewOf(
    "6650a1b2c3d4e5f6a7a5f318",
    "arthit99",
    0,
    3,
    "2026-10-27T08:15:00.000Z",
  ),
  "90467": reviewOf(
    "6650a1b2c3d4e5f6a73b7d6f",
    "fern_w",
    1,
    0,
    "2026-10-28T09:01:00.000Z",
  ),
  "90488": reviewOf("6650a1b2c3d4e5f6a7e41c27", "pim.r", 0, 2, null),
  "90480": reviewOf(
    "6650a1b2c3d4e5f6a78d0a54",
    "joe.b",
    2,
    1,
    "2026-10-15T10:00:00.000Z",
  ),
};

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

/** What a Keep does on a row already kept (#5218 round 3, founder option B). */
export const HELD_KEEP_NOTE_EFFECT =
  "Changes the note only. The hold, its status and the money stay as they are.";

function heldListBody(state: "board" | "empty", review: boolean) {
  if (state === "empty") return { ...HELD_EMPTY_SUMMARY, rows: [] };
  return {
    ...HELD_BOARD_SUMMARY,
    rows: HELD_BOARD_ROW_OVERRIDES.map((row) => ({
      ...HELD_ROW_DEFAULTS,
      ...row,
      ...(review ? HELD_BOARD_REVIEW[row.conversion_id] : {}),
    })),
  };
}

/** #5185: the API's DTOs read `include_review` as true or "true", else no. */
function asksForReview(value: unknown): boolean {
  return value === true || value === "true";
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
type DecisionState = "error" | "refused" | "stale" | "unread";

const LIST_KEY = "held-conversions";
const DECISION_KEY = "held-decision";
const ROUTE = "admin/money-operations/held-conversions";
const PREVIEW_ROUTE = `${ROUTE}/preview`;
const DECIDE_ROUTE = `${ROUTE}/decide`;
/** The DTO's token and key shape (dto/money-operation.dto.ts). */
const TOKEN = /^[A-Za-z0-9_-]{16,128}$/;
const PREVIEW_TTL_MS = 15 * 60 * 1000;
const PREVIEW_FIELDS = ["conversion_id", "include_review"];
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
  if (
    exact === "error" ||
    exact === "refused" ||
    exact === "stale" ||
    exact === "unread"
  ) {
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

/** The API's Keep refusal (#5218): only a closed hold. */
export function keepRefusal(row: {
  open_hold: boolean;
}): "not_an_open_hold" | null {
  return row.open_hold ? null : "not_an_open_hold";
}

/** The preview's Keep part, as the API answers it since founder option B (#5218 round 3). */
export function keepPreview(row: {
  open_hold: boolean;
  kept: { note: string | null } | null;
}) {
  const refusal = keepRefusal(row);
  const noteOnly = refusal === null && row.kept !== null;
  return {
    possible: refusal === null,
    effect: noteOnly ? HELD_KEEP_NOTE_EFFECT : HELD_KEEP_EFFECT,
    refusal,
    note_only: noteOnly,
    current_note: row.kept ? row.kept.note : null,
  };
}

/**
 * The row as the API answers it when its preview could not read the click
 * proof (#5185, founder decision 7 Nov 2026): Release off as
 * `click_proof_unread`, unless the row's own refusal comes first.
 */
function unreadRelease(row: NonNullable<ReturnType<typeof boardRow>>) {
  return row.release.possible
    ? { possible: false, restores_to: null, refusal: "click_proof_unread" }
    : row.release;
}

function previewAnswer(
  body: Record<string, unknown>,
  now: number,
  state: DecisionState | null,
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
  const unread = state === "unread";
  return {
    status: 200,
    body: {
      preview_token: `mock-preview-${id}-${now.toString(36)}`,
      expires_at: new Date(now + PREVIEW_TTL_MS).toISOString(),
      summary: {
        ...row,
        ...(asksForReview(body.include_review)
          ? {
              ...HELD_BOARD_REVIEW[id],
              ...(unread ? { click_proof: null } : {}),
            }
          : {}),
        ...(unread ? { release: unreadRelease(row) } : {}),
        keep: keepPreview(row),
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
    const release = state === "unread" ? unreadRelease(row) : row.release;
    return {
      status: 200,
      body: release.possible
        ? {
            released: true,
            conversion_id: id,
            restored_status: row.release.restores_to,
            operation_status: "completed",
            ...answer,
          }
        : {
            released: false,
            reason: release.refusal,
            operation_status: "refused",
            ...answer,
          },
    };
  }
  const refusal = keepRefusal(row);
  if (refusal !== null) {
    return {
      status: 200,
      body: {
        kept: false,
        reason: refusal,
        operation_status: "refused",
        ...answer,
      },
    };
  }
  if (row.kept !== null) {
    // Founder option B (#5218 round 3): on a kept row, a note change.
    if (reason === (row.kept.note ?? "").trim()) {
      return {
        status: 200,
        body: {
          kept: false,
          reason: "already_kept",
          operation_status: "refused",
          ...answer,
        },
      };
    }
    return {
      status: 200,
      body: {
        kept: true,
        note_updated: true,
        conversion_id: id,
        operation_status: "completed",
        ...answer,
      },
    };
  }
  return {
    status: 200,
    body: {
      kept: true,
      conversion_id: id,
      operation_status: "completed",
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
      body: heldListBody(
        state === "empty" ? "empty" : "board",
        asksForReview(input.searchParams.get("include_review")),
      ),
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
    ? previewAnswer(body, Date.now(), state)
    : decideAnswer(body, state);
}
