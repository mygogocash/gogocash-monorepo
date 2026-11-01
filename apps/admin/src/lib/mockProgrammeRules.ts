/**
 * Fixture-only programme-rules report for Admin mock mode (#4225). Answers
 * `GET /admin/programme-rules/report` so the Program rules redesign can mount
 * without a database. Fixture-only; `/api/backend` never reaches this module.
 *
 * Fixture switch: NEXT_PUBLIC_ADMIN_V2_MOCK, same shape as #4426 / Phase 1:
 *   program-rules:empty | program-rules:error | program-rules:refused
 * "*" applies to every keyed mock that reads it. Unset: success with sample
 * rows that cover every frame.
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

const KEY = "program-rules";

const FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";

function isDrawn(state: string): state is Drawn {
  return state === "empty" || state === "error" || state === "refused";
}

function stateFor(key: string): Drawn | null {
  const drawn = new Map<string, Drawn>();
  for (const pair of (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "").split(",")) {
    const [name = "", state = ""] = pair.split(":").map((part) => part.trim());
    if (name && isDrawn(state)) drawn.set(name, state);
  }
  return drawn.get(key) ?? drawn.get("*") ?? null;
}

const ok = (body: unknown): MockApiResult => ({ status: 200, body });
const fail = (status: number, body: unknown): MockApiResult => ({
  status,
  body,
});

type ReportRow = {
  offer_id: string;
  name: string;
  source: string;
  programme_id: string | null;
  countries: string[];
  cashback_allowed: boolean | null;
  checked_on: string | null;
  rules_cashback: "allowed" | "prohibited" | "unknown";
  partner_terms_cashback: "allowed" | "prohibited" | "unknown" | null;
  partner_terms_from: "sync" | "stored_text" | null;
  prohibited_methods: string[];
  has_rules: boolean;
  go_live_block:
    "PROGRAMME_RULES_MISSING" | "PROGRAMME_RULES_PROHIBIT_CASHBACK" | null;
  terms_changed_since_check: boolean;
  recheck_due: boolean;
  prohibits_cashback: boolean;
};

const SAMPLE_ROWS: ReportRow[] = [
  {
    offer_id: "o_prohibit_1",
    name: "Lazada TH",
    source: "involve",
    programme_id: "4648",
    countries: ["TH"],
    cashback_allowed: false,
    checked_on: "2026-09-12",
    rules_cashback: "prohibited",
    partner_terms_cashback: "prohibited",
    partner_terms_from: "stored_text",
    prohibited_methods: ["cashback"],
    has_rules: true,
    go_live_block: "PROGRAMME_RULES_PROHIBIT_CASHBACK",
    terms_changed_since_check: false,
    recheck_due: false,
    prohibits_cashback: true,
  },
  {
    offer_id: "o_terms_1",
    name: "Agoda",
    source: "involve",
    programme_id: "9001",
    countries: ["TH", "SG"],
    cashback_allowed: true,
    checked_on: "2026-07-01",
    rules_cashback: "allowed",
    partner_terms_cashback: "prohibited",
    partner_terms_from: "sync",
    prohibited_methods: [],
    has_rules: true,
    go_live_block: null,
    terms_changed_since_check: true,
    recheck_due: false,
    prohibits_cashback: false,
  },
  {
    offer_id: "o_norules_1",
    name: "Shopee TH",
    source: "involve",
    programme_id: "1200",
    countries: ["TH"],
    cashback_allowed: null,
    checked_on: null,
    rules_cashback: "unknown",
    partner_terms_cashback: null,
    partner_terms_from: null,
    prohibited_methods: [],
    has_rules: false,
    go_live_block: "PROGRAMME_RULES_MISSING",
    terms_changed_since_check: false,
    recheck_due: false,
    prohibits_cashback: false,
  },
  {
    offer_id: "o_recheck_1",
    name: "Booking.com",
    source: "impact",
    programme_id: "imp-44",
    countries: ["TH"],
    cashback_allowed: true,
    checked_on: "2026-01-15",
    rules_cashback: "allowed",
    partner_terms_cashback: "allowed",
    partner_terms_from: "sync",
    prohibited_methods: [],
    has_rules: true,
    go_live_block: null,
    terms_changed_since_check: false,
    recheck_due: true,
    prohibits_cashback: false,
  },
];

function countsFor(rows: readonly ReportRow[]) {
  return {
    live: rows.length,
    prohibits_cashback: rows.filter((row) => row.prohibits_cashback).length,
    no_rules: rows.filter((row) => !row.has_rules).length,
    terms_changed: rows.filter((row) => row.terms_changed_since_check).length,
    recheck_due: rows.filter((row) => row.recheck_due).length,
  };
}

function reportBody(empty: boolean) {
  const rows = empty ? [] : SAMPLE_ROWS;
  return {
    generated_at: "2026-11-01T06:00:00.000Z",
    truncated: false,
    counts: empty
      ? {
          live: 0,
          prohibits_cashback: 0,
          no_rules: 0,
          terms_changed: 0,
          recheck_due: 0,
        }
      : countsFor(rows),
    rows,
  };
}

/**
 * Answers `GET /admin/programme-rules/report`. Returns null for every other
 * path so mockApiCore can keep walking.
 */
export function tryMockProgrammeRulesRequest(
  input: MockApiInput,
): MockApiResult | null {
  if (input.method.toUpperCase() !== "GET") return null;
  if (
    input.path.length !== 3 ||
    input.path[0] !== "admin" ||
    input.path[1] !== "programme-rules" ||
    input.path[2] !== "report"
  ) {
    return null;
  }

  const state = stateFor(KEY);
  if (state === "error") {
    return fail(500, {
      statusCode: 500,
      message: "Internal server error",
    });
  }
  if (state === "refused") {
    return fail(403, {
      statusCode: 403,
      message: FORBIDDEN_MESSAGE,
      error: "Forbidden",
    });
  }
  return ok(reportBody(state === "empty"));
}
