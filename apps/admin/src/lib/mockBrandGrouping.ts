/**
 * #5705 mock: the recent groupings Group links into a brand reads
 * (`GET /admin/brand-grouping`, `BrandGroupingService.list`), so
 * /brands/grouping draws its history in mock mode instead of a failed read.
 * Fixture-only; `/api/backend` (real API) never reaches this module.
 *
 * The records name the Brands list mock's brands and links
 * (`mockAdminV2BrandsMarketing`), and agree with where those links sit now:
 *   Thailand  Zalora TH - App joined Zalora (…b1006);
 *             Central TH - CPS and Central TH - App made the new brand
 *             Central (…b1005);
 *             Lazada TH - App moved into Shopee (…b1001), then was undone,
 *             so it is back in Lazada (…b1002).
 *   Singapore Shopee SG - CPS joined Shopee.
 *
 * As the API: Super Admin only (`@Roles('superadmin')`, RolesGuard's words);
 * `country` is a market code or its name ("Thailand" reads as TH), anything
 * else is 400 with the service's words; no country lists every market (the
 * mock reads as head office); newest first; `limit` 1 to 50, 20 by default,
 * with the pipe's words past either end. Errors use the API's envelope
 * (`SanitisedExceptionFilter`).
 *
 * #5705 review round 1, L2: also answers Undo
 * (`POST /admin/brand-grouping/:id/undo`), which the history draws on every
 * applied row; an Undo stays on the list for the rest of the session.
 *
 * Not modelled: Preview and Apply (`POST /admin/brand-grouping/preview` and
 * `POST /admin/brand-grouping`), and the links an Undo puts back: the Brands
 * list mock keeps every link where it is.
 */
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

// Structural copies of mockApiCore's MockApiInput and MockApiResult (a type
// import from mockApiCore would close an import cycle).
type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};
type MockApiResult = { status: number; body: unknown };

type Actor = { id: string; label: string };
type Snapshot = {
  brand_name?: string;
  brand_slug?: string;
  logo?: string | null;
  banner?: string | null;
};
type UndoResult = {
  reverted: string[];
  skipped: string[];
  source_deleted?: string[];
  brand_removed: boolean;
  media_restored: boolean;
  notes: string[];
};

/** `BrandGroupingView`, as `BrandGroupingService.view` builds it. */
export type MockBrandGroupingRecord = {
  _id: string;
  request_id: string;
  country: string;
  brand_id: string;
  brand_name: string;
  brand_created: boolean;
  links: Array<{ offer_id: string; before_brand_id: string | null }>;
  brand_before: Snapshot | null;
  brand_after: Snapshot;
  status: "applied" | "undone";
  applied_by: Actor;
  applied_at: string;
  undone_by: Actor | null;
  undone_at: string | null;
  undo_result: UndoResult | null;
};

const FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";
const BAD_COUNTRY_MESSAGE = "Pick a country, e.g. TH.";
const BAD_ID_MESSAGE = "Invalid grouping id.";
const NOT_FOUND_MESSAGE = "Grouping not found.";
const MAX_COUNTRY_LENGTH = 40;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

const BRAND = "665f0c0ffee00000000b";
const GROUPING = "665f0c0ffee00000000f";
const ADMIN: Actor = { id: "a1", label: "admin@gogocash.co" };

const snapshot = (name: string, slug: string): Snapshot => ({
  brand_name: name,
  brand_slug: slug,
  logo: null,
  banner: null,
});

const RECORDS: readonly MockBrandGroupingRecord[] = [
  {
    _id: `${GROUPING}0004`,
    request_id: "mock-grouping-zalora-th",
    country: "TH",
    brand_id: `${BRAND}1006`,
    brand_name: "Zalora",
    brand_created: false,
    links: [{ offer_id: `${BRAND}0017`, before_brand_id: null }],
    brand_before: snapshot("Zalora", "zalora"),
    brand_after: snapshot("Zalora", "zalora"),
    status: "applied",
    applied_by: ADMIN,
    applied_at: "2026-10-30T04:15:00.000Z",
    undone_by: null,
    undone_at: null,
    undo_result: null,
  },
  {
    _id: `${GROUPING}0003`,
    request_id: "mock-grouping-shopee-sg",
    country: "SG",
    brand_id: `${BRAND}1001`,
    brand_name: "Shopee",
    brand_created: false,
    links: [{ offer_id: `${BRAND}0015`, before_brand_id: null }],
    brand_before: snapshot("Shopee", "shopee"),
    brand_after: snapshot("Shopee", "shopee"),
    status: "applied",
    applied_by: ADMIN,
    applied_at: "2026-10-27T09:40:00.000Z",
    undone_by: null,
    undone_at: null,
    undo_result: null,
  },
  {
    _id: `${GROUPING}0002`,
    request_id: "mock-grouping-lazada-app-th",
    country: "TH",
    brand_id: `${BRAND}1001`,
    brand_name: "Shopee",
    brand_created: false,
    links: [{ offer_id: `${BRAND}0008`, before_brand_id: `${BRAND}1002` }],
    brand_before: snapshot("Shopee", "shopee"),
    brand_after: snapshot("Shopee", "shopee"),
    status: "undone",
    applied_by: ADMIN,
    applied_at: "2026-10-21T02:05:00.000Z",
    undone_by: ADMIN,
    undone_at: "2026-10-21T02:20:00.000Z",
    undo_result: {
      reverted: [`${BRAND}0008`],
      skipped: [],
      source_deleted: [],
      brand_removed: false,
      media_restored: false,
      notes: [],
    },
  },
  {
    _id: `${GROUPING}0001`,
    request_id: "mock-grouping-central-th",
    country: "TH",
    brand_id: `${BRAND}1005`,
    brand_name: "Central",
    brand_created: true,
    links: [
      { offer_id: `${BRAND}0013`, before_brand_id: null },
      { offer_id: `${BRAND}0014`, before_brand_id: null },
    ],
    brand_before: null,
    brand_after: snapshot("Central", "central"),
    status: "applied",
    applied_by: ADMIN,
    applied_at: "2026-10-14T07:30:00.000Z",
    undone_by: null,
    undone_at: null,
    undo_result: null,
  },
];

/** The admin's market names the API's `toIso2Server` reads as a code. */
const MARKET_NAMES: Readonly<Record<string, string>> = {
  THAILAND: "TH",
  SINGAPORE: "SG",
  MALAYSIA: "MY",
  INDONESIA: "ID",
  VIETNAM: "VN",
  PHILIPPINES: "PH",
  LAOS: "LA",
};

/** The service's `marketOf`: an ISO-2 code (a known name reads as its code); null otherwise. */
function marketOf(raw: string): string | null {
  const text = raw.trim().toUpperCase();
  const code = MARKET_NAMES[text] ?? text;
  return /^[A-Z]{2}$/.test(code) ? code : null;
}

/** `ListBrandGroupingsQueryDto` as the pipe words it (the bottom decorator first). */
function queryMessages(query: URLSearchParams): string[] {
  const messages: string[] = [];
  const country = query.get("country");
  if (country !== null && [...country].length > MAX_COUNTRY_LENGTH) {
    messages.push(
      `country must be shorter than or equal to ${MAX_COUNTRY_LENGTH} characters`,
    );
  }
  const limit = query.get("limit");
  if (limit !== null) {
    const value = Number(limit);
    if (!(value <= MAX_LIMIT)) {
      messages.push(`limit must not be greater than ${MAX_LIMIT}`);
    }
    if (!(value >= 1)) messages.push("limit must not be less than 1");
    if (!Number.isInteger(value)) {
      messages.push("limit must be an integer number");
    }
  }
  return messages;
}

function apiError(
  status: number,
  message: string,
  input: MockApiInput,
): MockApiResult {
  const names = [...input.searchParams.keys()];
  const base = `/${input.path.join("/")}`;
  return {
    status,
    body: {
      statusCode: status,
      message,
      timestamp: new Date().toISOString(),
      path: names.length
        ? `${base}?${names.map((name) => `${name}=[redacted]`).join("&")}`
        : base,
    },
  };
}

const copy = (record: MockBrandGroupingRecord): MockBrandGroupingRecord =>
  JSON.parse(JSON.stringify(record)) as MockBrandGroupingRecord;

/** Groupings undone in this session, by id: who, when and the result. */
const undone = new Map<
  string,
  Pick<MockBrandGroupingRecord, "undone_by" | "undone_at" | "undo_result">
>();

/** Forgets this session's Undos (tests). */
export function __resetMockBrandGroupingForTest(): void {
  undone.clear();
}

/** A fixture record with this session's Undo on it, if any. */
function current(record: MockBrandGroupingRecord): MockBrandGroupingRecord {
  const done = undone.get(record._id);
  return copy(done ? { ...record, status: "undone", ...done } : record);
}

/**
 * `POST /admin/brand-grouping/:id/undo` (`BrandGroupingService.undo`), as
 * head office: 400 for an id that is not an ObjectId, 404 for one that names
 * no grouping, an undone grouping answered as it is. Undoing puts every link
 * back (no fixture link has moved since), restores no media (no fixture
 * grouping changed any), and removes a brand the grouping made, as the API
 * does when no link, route or later grouping keeps it (none does here).
 */
function undoGrouping(input: MockApiInput): MockApiResult {
  const id = input.path[2] ?? "";
  if (!/^[a-f0-9]{24}$/i.test(id)) {
    return apiError(400, BAD_ID_MESSAGE, input);
  }
  const record = RECORDS.find((row) => row._id === id.toLowerCase());
  if (!record) return apiError(404, NOT_FOUND_MESSAGE, input);
  if (record.status === "applied" && !undone.has(record._id)) {
    undone.set(record._id, {
      undone_by: { ...ADMIN },
      undone_at: new Date().toISOString(),
      undo_result: {
        reverted: record.links.map((link) => link.offer_id),
        skipped: [],
        source_deleted: [],
        brand_removed: record.brand_created,
        media_restored: false,
        notes: [],
      },
    });
  }
  return { status: 200, body: { grouping: current(record) } };
}

/**
 * Answers `GET /admin/brand-grouping` and
 * `POST /admin/brand-grouping/:id/undo`, or returns null for every other
 * route so the next module answers.
 */
export function tryMockBrandGroupingRequest(
  input: MockApiInput,
): MockApiResult | null {
  const method = input.method.toUpperCase();
  const isUndo =
    method === "POST" &&
    input.path.length === 4 &&
    input.path[0] === "admin" &&
    input.path[1] === "brand-grouping" &&
    input.path[3] === "undo";
  const isList =
    method === "GET" && input.path.join("/") === "admin/brand-grouping";
  if (!isUndo && !isList) return null;
  if (!meetsApiRoleFloor(input.role ?? "viewer", "superadmin")) {
    return apiError(403, FORBIDDEN_MESSAGE, input);
  }
  if (isUndo) return undoGrouping(input);
  const messages = queryMessages(input.searchParams);
  if (messages.length > 0) return apiError(400, messages.join(", "), input);
  const rawCountry = input.searchParams.get("country");
  let country: string | null = null;
  if (rawCountry) {
    country = marketOf(rawCountry);
    if (!country) return apiError(400, BAD_COUNTRY_MESSAGE, input);
  }
  const limit = Number(input.searchParams.get("limit") ?? DEFAULT_LIMIT);
  const data = RECORDS.filter((row) => !country || row.country === country)
    .sort((a, b) => b.applied_at.localeCompare(a.applied_at))
    .slice(0, limit)
    .map(current);
  return { status: 200, body: { data } };
}
