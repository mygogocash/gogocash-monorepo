/**
 * Fixture-only programme-rules report for Admin mock mode (#4225). Answers
 * `GET /admin/programme-rules/report` so the Program rules redesign can mount
 * without a database. Fixture-only; `/api/backend` never reaches this module.
 *
 * Fixture switch: NEXT_PUBLIC_ADMIN_V2_MOCK, same shape as #4426 / Phase 1:
 *   program-rules:empty | program-rules:error | program-rules:refused
 * "*" applies to every keyed mock that reads it. Unset: success with sample
 * rows that cover every frame.
 *
 * #5705: also answers one programme's rules
 * (`GET /admin/programme-rules/offer/:id`, `ProgrammeRulesService
 * .viewForOffer`) for the mock offers in `@/app/api/mock/data`, so the
 * program page's Rules section draws instead of a failed read. The fixture
 * switch above is the report's only. As the API: viewer +
 * `brands:view`; an id that is not a mock offer is 404 "Programme not found."
 * in the API's envelope; status, block and re-check are worked out from the
 * records and the request time. `o1` (Involve 1001) has an operator record
 * read against the partner's current terms, `o3` (1003) one due a re-check,
 * and `o4` (1004) one whose partner's terms have since changed to prohibit
 * cashback (see `recordsFor`); every other offer has none yet.
 * Not modelled: a reading of the offer's own stored terms text (the API reads
 * one when the sync has written none), and recording rules
 * (`POST .../offer/:id`).
 */
import { bangkokDayKey } from "@gogocash/contracts";

import { mockOffers } from "@/app/api/mock/data";
import { roleCan } from "@/lib/rbac/roleStore";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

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

/* ---------- #5705: one programme's rules (`GET /admin/programme-rules/offer/:id`) ---------- */

/** The API's `PROMOTION_METHODS` (programme-rules.terms.ts), in its order. */
const PROMOTION_METHODS = [
  { key: "cashback", label: "Cashback" },
  { key: "incentivised_loyalty", label: "Incentivised traffic / Loyalty" },
  { key: "coupon_codes", label: "Coupon and discount codes" },
  { key: "social_media", label: "Social media" },
  { key: "chat_apps", label: "Chat apps (for example LINE)" },
  { key: "email", label: "Email" },
  { key: "search_ads", label: "Search ads and brand bidding" },
  { key: "display_ads", label: "Display ads and pop-ups" },
  { key: "content_sites", label: "Content sites and blogs" },
  { key: "sub_network", label: "Sub-network" },
  { key: "browser_extension", label: "Browser extensions and software" },
  { key: "push_notifications", label: "Push notifications" },
] as const;

/** The API's `PROGRAMME_RULES_RECHECK_AFTER_DAYS`. */
const RECHECK_AFTER_DAYS = 31;
const DAY_MS = 86_400_000;
const NOT_FOUND_MESSAGE = "Programme not found.";
/** `programmeRulesGoLiveBlock`'s words. */
const BLOCK_MESSAGES = {
  missing:
    "Record this programme's rules (allowed and prohibited promotion methods, from the partner's terms) before it can go live.",
  operatorProhibits:
    "This programme's rules prohibit cashback, so it cannot go live.",
  termsProhibit:
    "The partner's terms changed after the rules were recorded and now read as prohibiting cashback. Check the partner's terms and record the rules again before this programme can go live.",
} as const;

type Rule = "allowed" | "prohibited" | "unknown";

/** `OperatorRules`, dates as instants. */
type OperatorRecord = {
  sequence: number;
  cashback: "allowed" | "prohibited";
  allowed_methods: string[];
  prohibited_methods: string[];
  source_url: string;
  checked_on: number;
  recorded_at: number;
  recorded_by_label: string | null;
  note: string | null;
  against_terms_hash: string | null;
};

/** `PartnerTermsReading` from a record the sync wrote, with its text. */
type TermsRecord = {
  from: "sync";
  terms_hash: string;
  cashback: Rule;
  allowed_methods: string[];
  prohibited_methods: string[];
  parse_status: "parsed" | "unparsed";
  seen_at: number;
  sequence: number;
  text: string;
};

/**
 * A programme's records: the operator's, the partner's terms the sync read
 * last, and any terms it read before those (only the history lists them, as
 * the API's view lists every record).
 */
type ProgrammeRecords = {
  operator: OperatorRecord;
  terms: TermsRecord;
  earlierTerms: TermsRecord[];
};

type Methods = { allowed_methods: string[]; prohibited_methods: string[] };

const BANANA_TERMS =
  "Allowed promotion methods: Cashback, Coupon and discount codes, Social media, Content sites and blogs.\nProhibited: Search ads and brand bidding, Browser extensions and software.";
const BANANA_TERMS_HASH =
  "8f6f7f2a1c0d4b9e3a5c7e1f2b4d6a8c0e2f4a6b8c0d2e4f6a8b0c2d4e6f8a0b";
const BANANA_METHODS: Methods = {
  allowed_methods: [
    "cashback",
    "coupon_codes",
    "social_media",
    "content_sites",
  ],
  prohibited_methods: ["search_ads", "browser_extension"],
};
const AIRASIA_TERMS =
  "Allowed promotion methods: Cashback, Email, Social media.\nProhibited: Search ads and brand bidding.";
const AIRASIA_TERMS_HASH =
  "3c1a9e7b5d2f4a6c8e0b1d3f5a7c9e1b3d5f7a9c1e3b5d7f9a1c3e5b7d9f1a3c";
const AIRASIA_METHODS: Methods = {
  allowed_methods: ["cashback", "email", "social_media"],
  prohibited_methods: ["search_ads"],
};
const FOOD_OLD_TERMS =
  "Allowed promotion methods: Cashback, Coupon and discount codes.\nProhibited: Push notifications.";
const FOOD_OLD_TERMS_HASH =
  "a4b6c8d0e2f4a6b8c0d2e4f6a8b0c2d4e6f8a0b2c4d6e8f0a2b4c6d8e0f2a4b6";
const FOOD_OLD_METHODS: Methods = {
  allowed_methods: ["cashback", "coupon_codes"],
  prohibited_methods: ["push_notifications"],
};
const FOOD_NEW_TERMS =
  "Allowed promotion methods: Social media, Content sites and blogs.\nProhibited: Cashback, Incentivised traffic / Loyalty, Push notifications.";
const FOOD_NEW_TERMS_HASH =
  "e9d7c5b3a1f9e7d5c3b1a9f7e5d3c1b9a7f5e3d1c9b7a5f3e1d9c7b5a3f1e9d7";
const FOOD_NEW_METHODS: Methods = {
  allowed_methods: ["social_media", "content_sites"],
  prohibited_methods: [
    "cashback",
    "incentivised_loyalty",
    "push_notifications",
  ],
};

/** An operator record allowing cashback, recorded 3 hours after its check. */
function operatorRecord(
  checkedOn: number,
  methods: Methods,
  sourceUrl: string,
  againstTermsHash: string,
): OperatorRecord {
  return {
    sequence: 1,
    cashback: "allowed",
    ...methods,
    source_url: sourceUrl,
    checked_on: checkedOn,
    recorded_at: checkedOn + 3 * 3_600_000,
    recorded_by_label: "admin@gogocash.co",
    note: null,
    against_terms_hash: againstTermsHash,
  };
}

/** Terms the sync read and parsed. */
function termsRecord(
  sequence: number,
  seenAt: number,
  hash: string,
  cashback: Rule,
  methods: Methods,
  text: string,
): TermsRecord {
  return {
    from: "sync",
    terms_hash: hash,
    cashback,
    ...methods,
    parse_status: "parsed",
    seen_at: seenAt,
    sequence,
    text,
  };
}

/**
 * Recorded programmes, keyed `source:programme_id`, dated from the request's
 * Bangkok day so each one stays in its frame (#5705 review round 1, L1):
 *  - Banana IT (TH) (`o1`, Involve 1001): checked 10 days ago against the
 *    partner's current terms, so nothing is due.
 *  - AirAsia (Travel) (`o3`, Involve 1003): checked 40 days ago against the
 *    partner's current terms, past the 31 re-check days, so a re-check is
 *    due; it may still go live.
 *  - Banana IT (TH) — Food (`o4`, Involve 1004): checked 20 days ago; the
 *    sync read new terms 5 days ago that prohibit cashback, so it is blocked
 *    until the rules are recorded again.
 * Every other mock offer has no record yet.
 */
function recordsFor(key: string, now: number): ProgrammeRecords | null {
  const today = Date.parse(`${bangkokDayKey(now) ?? ""}T00:00:00.000Z`);
  const daysAgo = (days: number) => today - days * DAY_MS;
  if (key === "involve:1001") {
    const checkedOn = daysAgo(10);
    return {
      operator: operatorRecord(
        checkedOn,
        BANANA_METHODS,
        "https://www.banana.co.th/affiliate-terms",
        BANANA_TERMS_HASH,
      ),
      terms: termsRecord(
        1,
        checkedOn - 2 * DAY_MS,
        BANANA_TERMS_HASH,
        "allowed",
        BANANA_METHODS,
        BANANA_TERMS,
      ),
      earlierTerms: [],
    };
  }
  if (key === "involve:1003") {
    const checkedOn = daysAgo(40);
    return {
      operator: operatorRecord(
        checkedOn,
        AIRASIA_METHODS,
        "https://www.airasia.com/affiliate-terms",
        AIRASIA_TERMS_HASH,
      ),
      terms: termsRecord(
        1,
        checkedOn - 2 * DAY_MS,
        AIRASIA_TERMS_HASH,
        "allowed",
        AIRASIA_METHODS,
        AIRASIA_TERMS,
      ),
      earlierTerms: [],
    };
  }
  if (key === "involve:1004") {
    const checkedOn = daysAgo(20);
    return {
      operator: operatorRecord(
        checkedOn,
        FOOD_OLD_METHODS,
        "https://www.banana.co.th/food/affiliate-terms",
        FOOD_OLD_TERMS_HASH,
      ),
      terms: termsRecord(
        2,
        daysAgo(5),
        FOOD_NEW_TERMS_HASH,
        "prohibited",
        FOOD_NEW_METHODS,
        FOOD_NEW_TERMS,
      ),
      earlierTerms: [
        termsRecord(
          1,
          checkedOn - 2 * DAY_MS,
          FOOD_OLD_TERMS_HASH,
          "allowed",
          FOOD_OLD_METHODS,
          FOOD_OLD_TERMS,
        ),
      ],
    };
  }
  return null;
}

type OfferRow = {
  _id: string;
  offer_id?: unknown;
  source?: unknown;
  offer_name?: unknown;
  offer_name_display?: unknown;
  cashback_allowed?: unknown;
};

/** The API's `programmeKeyOf` (no `source` reads as Involve). */
function programmeKeyOf(
  offer: OfferRow,
): { source: string; programme_id: string } | null {
  const source =
    typeof offer.source === "string" && offer.source.trim()
      ? offer.source.trim().toLowerCase()
      : "involve";
  const raw =
    typeof offer.offer_id === "string" ? offer.offer_id.trim() : offer.offer_id;
  const numeric = typeof raw === "string" ? Number(raw) : raw;
  if (
    typeof numeric === "number" &&
    Number.isSafeInteger(numeric) &&
    numeric > 0
  ) {
    return { source, programme_id: String(numeric) };
  }
  return /^[0-9a-f]{24}$/i.test(offer._id)
    ? { source, programme_id: `row:${offer._id.toLowerCase()}` }
    : null;
}

/** The API's `offerDisplayName`. */
function offerDisplayName(offer: OfferRow): string {
  for (const value of [offer.offer_name_display, offer.offer_name]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

const dayOf = (instant: number) => new Date(instant).toISOString().slice(0, 10);

/** `ProgrammeRulesService.view` for one mock offer. */
function programmeView(offer: OfferRow, now: number) {
  const key = programmeKeyOf(offer);
  const records = key
    ? recordsFor(`${key.source}:${key.programme_id}`, now)
    : null;
  const operator = records?.operator ?? null;
  const terms = records?.terms ?? null;
  const termsChanged = Boolean(
    operator && terms && terms.terms_hash !== operator.against_terms_hash,
  );
  const block = !operator
    ? { code: "PROGRAMME_RULES_MISSING", message: BLOCK_MESSAGES.missing }
    : operator.cashback === "prohibited"
      ? {
          code: "PROGRAMME_RULES_PROHIBIT_CASHBACK",
          message: BLOCK_MESSAGES.operatorProhibits,
        }
      : termsChanged && terms?.cashback === "prohibited"
        ? {
            code: "PROGRAMME_RULES_PROHIBIT_CASHBACK",
            message: BLOCK_MESSAGES.termsProhibit,
          }
        : null;
  const history = [
    ...(operator
      ? [
          {
            kind: "operator" as const,
            sequence: operator.sequence,
            cashback: operator.cashback as Rule,
            allowed_methods: operator.allowed_methods,
            prohibited_methods: operator.prohibited_methods,
            recorded_at: operator.recorded_at,
            checked_on: dayOf(operator.checked_on) as string | null,
            source_url: operator.source_url as string | null,
            note: operator.note,
            recorded_by_label: operator.recorded_by_label,
            contradicts_partner_terms: false,
          },
        ]
      : []),
    ...(terms ? [terms, ...(records?.earlierTerms ?? [])] : []).map(
      (reading) => ({
        kind: "partner_terms" as const,
        sequence: reading.sequence,
        cashback: reading.cashback,
        allowed_methods: reading.allowed_methods,
        prohibited_methods: reading.prohibited_methods,
        recorded_at: reading.seen_at,
        checked_on: null,
        source_url: null,
        note: null,
        recorded_by_label: null,
        contradicts_partner_terms: false,
      }),
    ),
  ]
    .sort((a, b) => b.recorded_at - a.recorded_at || b.sequence - a.sequence)
    .map((row) => ({
      ...row,
      recorded_at: new Date(row.recorded_at).toISOString(),
    }));
  return {
    offer: {
      id: offer._id,
      name: offerDisplayName(offer),
      source: key?.source ?? null,
      programme_id: key?.programme_id ?? null,
      cashback_allowed:
        typeof offer.cashback_allowed === "boolean"
          ? offer.cashback_allowed
          : null,
    },
    status: {
      has_rules: Boolean(operator),
      cashback: (operator?.cashback ?? "unknown") as Rule,
      partner_terms_cashback: terms?.cashback ?? null,
      go_live_block: block?.code ?? null,
      terms_changed_since_check: termsChanged,
      recheck_due: Boolean(
        operator && now - operator.checked_on > RECHECK_AFTER_DAYS * DAY_MS,
      ),
      prohibits_cashback:
        operator?.cashback === "prohibited" ||
        (terms?.cashback === "prohibited" && (!operator || termsChanged)),
    },
    block,
    current: operator
      ? {
          ...operator,
          checked_on: dayOf(operator.checked_on),
          recorded_at: new Date(operator.recorded_at).toISOString(),
        }
      : null,
    partner_terms: terms
      ? { ...terms, seen_at: new Date(terms.seen_at).toISOString() }
      : null,
    history,
    methods: PROMOTION_METHODS.map((method) => ({ ...method })),
    recheck_after_days: RECHECK_AFTER_DAYS,
  };
}

/** `GET /admin/programme-rules/offer/:id`, as `viewForOffer` answers. */
function offerRules(input: MockApiInput): MockApiResult {
  const role = input.role ?? "viewer";
  const path = `/${input.path.join("/")}`;
  const envelope = (status: number, message: string) =>
    fail(status, {
      statusCode: status,
      message,
      timestamp: new Date().toISOString(),
      path,
    });
  if (!meetsApiRoleFloor(role, "viewer", () => roleCan(role, "brands:view"))) {
    return envelope(403, FORBIDDEN_MESSAGE);
  }
  const offer = mockOffers.find((row) => row._id === input.path[3]);
  if (!offer) return envelope(404, NOT_FOUND_MESSAGE);
  return ok(programmeView(offer, Date.now()));
}

/**
 * Answers `GET /admin/programme-rules/report` and
 * `GET /admin/programme-rules/offer/:id`. Returns null for every other path
 * so mockApiCore can keep walking.
 */
export function tryMockProgrammeRulesRequest(
  input: MockApiInput,
): MockApiResult | null {
  if (input.method.toUpperCase() !== "GET") return null;
  if (
    input.path.length === 4 &&
    input.path[0] === "admin" &&
    input.path[1] === "programme-rules" &&
    input.path[2] === "offer"
  ) {
    return offerRules(input);
  }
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
