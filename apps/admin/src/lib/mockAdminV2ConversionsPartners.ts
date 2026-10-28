/**
 * Admin redesign v2, Phase 2 mock (#4376): answers the routes typed in
 * `packages/contracts/src/admin-v2-conversions-partners.ts`, so the
 * Conversions and Partners pages build against the mock while the API lands.
 * Fixture-only; `/api/backend` (real API) never reaches this module.
 *
 * Owned here (success answers come from this file's fixtures):
 *   GET  /admin/rejection-reasons/unmapped        key rejection-notes
 *   GET  /admin/rejection-reasons/mapped          key saved-rejection-notes
 *   POST /admin/rejection-reasons/map             key rejection-note-map
 *   GET  /admin/conversion-all/export             key conversions-export
 *   GET  /admin/missing-orders                    key missing-orders
 *   GET  /admin/missing-orders/stats              key missing-order-stats
 *   GET  /admin/missing-orders/:id                key missing-order
 *   PUT  /admin/missing-orders/:id/submit         key missing-order-submit
 *   POST /admin/missing-orders/:id/notes          key missing-order-note
 * Switch only (success falls through to today's handlers in mockApiCore.ts,
 * which already send the contract shape):
 *   GET  /admin/affiliate/stuck-reservations        key stuck-links
 *   POST /admin/affiliate/stuck-reservations/clear  key stuck-links-clear
 *
 * Fixture switch: NEXT_PUBLIC_ADMIN_V2_MOCK, read on every request. A comma
 * list of <key>:<state>, where state is
 *   empty    the success shape with nothing in it (no rows, zero counts,
 *            a header-only CSV; a single claim answers 404);
 *   error    500 { statusCode: 500, message: "Internal server error" }
 *            (the drawn "Could not load" / "Could not save");
 *   refused  403 { statusCode: 403, message: <the API's words>, error: "Forbidden" }.
 * "*" applies to every key; an exact key wins over "*". Unknown keys and
 * states are ignored. Writes ignore "empty". Example:
 *   NEXT_PUBLIC_ADMIN_V2_MOCK="missing-orders:empty,saved-rejection-notes:error" npm run dev
 * Unset: every route answers success. Tests set it with vi.stubEnv.
 *
 * Roles, as the API: the map write is approver + conversion:manage (an
 * editor is refused here; mockApiCore refuses a viewer first), the export is
 * support and up. Reads at the viewer floor are not checked.
 */
import {
  ADMIN_V2_CONVERSION_EXPORT_COLUMNS,
  ADMIN_V2_CONVERSION_EXPORT_MAX_ROWS,
  ADMIN_V2_CONVERSION_EXPORT_TOO_LARGE_MESSAGE,
  ADMIN_V2_CONVERSION_SEARCH_KEYS,
  ADMIN_V2_MISSING_ORDER_PARTNERS,
  ADMIN_V2_MISSING_ORDER_STAGES,
  ADMIN_V2_MISSING_ORDERS_DEFAULT_LIMIT,
  ADMIN_V2_MISSING_ORDERS_MAX_LIMIT,
  ADMIN_V2_REJECTION_NOTES_DEFAULT_LIMIT,
  ADMIN_V2_REJECTION_NOTES_MAX_LIMIT,
  CONVERSION_REJECTION_REASON_TYPES,
  cutMoney2,
  type AdminV2ConversionSearchKey,
  type AdminV2ConversionsPartnersErrorBody,
  type AdminV2MapRejectionNoteResponse,
  type AdminV2MissingOrderClaim,
  type AdminV2MissingOrderListResponse,
  type AdminV2MissingOrderPartner,
  type AdminV2MissingOrderStage,
  type AdminV2MissingOrderStageCounts,
  type AdminV2MissingOrderStats,
  type AdminV2MissingOrderWriteResponse,
  type AdminV2SavedRejectionNote,
  type AdminV2SavedRejectionNotesResponse,
  type AdminV2StuckReservationsResponse,
  type AdminV2UnmappedRejectionNote,
  type AdminV2UnmappedRejectionNotesResponse,
  type ConversionRejectionReasonType,
  type MissingOrderStatus,
} from "@gogocash/contracts";
import { roleCan } from "@/lib/rbac/roleStore";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

// Structural copies of mockApiCore's MockApiInput and MockApiResult. A type
// import from mockApiCore would close a cycle (mockApiCore imports this hook),
// which the no-circular-deps guard counts even though it is erased at runtime.
type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};
type MockApiResult = { status: number; body: unknown };

const FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";
const HQ_ONLY_MESSAGE =
  "Unsorted rejection notes are for head-office admins only.";
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const CSV_BOM = "\uFEFF";
/** A plain number keeps its sign, so it is not a formula. */
const PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const MISSING_STATUS_LIST =
  /^(pending|under_review|approved|rejected)(,(pending|under_review|approved|rejected))*$/;
type MockState = "empty" | "error" | "refused";
const MOCK_STATES: readonly MockState[] = ["empty", "error", "refused"];
/**
 * The two list reads that refuse with the head-office words. The map write
 * has no head-office check on the API, so it refuses with the generic words.
 */
const REJECTION_KEYS: ReadonlySet<string> = new Set([
  "rejection-notes",
  "saved-rejection-notes",
]);

/** One conversion row the export reads (the API's list row, fixture form). */
type ExportSeedRow = {
  conversion_id: number;
  datetime_conversion: string;
  offer_name: string;
  offer_id: number;
  merchant_id: number;
  market: string;
  aff_sub1: string;
  adv_sub1: string;
  adv_sub2: string;
  adv_sub3: string;
  adv_sub4: string;
  currency: string;
  sale_amount: number;
  payout: number;
  payoutNew: number;
  conversion_status: string;
};

/** Read by the export only, so it is never reset. */
const CONVERSIONS: ExportSeedRow[] = [
  {
    conversion_id: 600101,
    datetime_conversion: "2026-10-27T08:15:00.000Z",
    offer_name: "Shopee TH",
    offer_id: 5005,
    merchant_id: 103851,
    market: "TH",
    aff_sub1: "665f0c0ffee0000000000001",
    adv_sub1: "250927ABCD1234",
    adv_sub2: "",
    adv_sub3: "",
    adv_sub4: "",
    currency: "THB",
    sale_amount: 1290.5,
    payout: 64.52,
    payoutNew: 51.61,
    conversion_status: "approved",
  },
  {
    conversion_id: 600102,
    datetime_conversion: "2026-10-26T13:02:00.000Z",
    offer_name: "Lazada TH",
    offer_id: 5010,
    merchant_id: 103900,
    market: "TH",
    aff_sub1: "665f0c0ffee0000000000002",
    adv_sub1: "LZ-88812",
    adv_sub2: "",
    adv_sub3: "",
    adv_sub4: "",
    currency: "THB",
    sale_amount: 899,
    payout: 26.97,
    payoutNew: 21.57,
    conversion_status: "pending",
  },
  {
    conversion_id: 600103,
    datetime_conversion: "2026-10-25T05:40:00.000Z",
    offer_name: "Shopee VN",
    offer_id: 6001,
    merchant_id: 204001,
    market: "VN",
    aff_sub1: "665f0c0ffee0000000000003",
    adv_sub1: "VN-5512",
    adv_sub2: "",
    adv_sub3: "",
    adv_sub4: "",
    currency: "VND",
    sale_amount: 250000,
    payout: 7500,
    payoutNew: 6000,
    conversion_status: "rejected",
  },
  {
    conversion_id: 600104,
    datetime_conversion: "2026-10-24T11:20:00.000Z",
    offer_name: "Agoda, Thailand",
    offer_id: 7002,
    merchant_id: 305500,
    market: "TH",
    aff_sub1: "665f0c0ffee0000000000001",
    adv_sub1: "AG-1",
    adv_sub2: "AG-2",
    adv_sub3: "",
    adv_sub4: "",
    currency: "THB",
    sale_amount: 4200,
    payout: 168,
    payoutNew: 134.4,
    conversion_status: "paid",
  },
  {
    conversion_id: 600105,
    datetime_conversion: "2026-10-23T02:05:00.000Z",
    offer_name: "=Promo shop",
    offer_id: 5005,
    merchant_id: 103851,
    market: "TH",
    aff_sub1: "665f0c0ffee0000000000004",
    adv_sub1: "250923WXYZ9876",
    adv_sub2: "",
    adv_sub3: "",
    adv_sub4: "",
    currency: "THB",
    sale_amount: 350.999,
    payout: 17.555,
    payoutNew: 14.044,
    conversion_status: "pending",
  },
];

function seedUnmapped(): AdminV2UnmappedRejectionNote[] {
  return [
    {
      note_key: "due to fraudulent activity detected",
      sample_note: "Due to fraudulent activity detected.",
      source: "involve",
      sightings: 1476,
      first_seen_at: "2026-09-02T03:00:00.000Z",
      last_seen_at: "2026-10-27T09:10:00.000Z",
      example_conversion_ids: [600001, 600002],
    },
    {
      note_key: "order cancelled by buyer before shipment",
      sample_note: "Order cancelled by buyer before shipment",
      source: "involve",
      sightings: 212,
      first_seen_at: "2026-09-14T06:30:00.000Z",
      last_seen_at: "2026-10-26T15:45:00.000Z",
      example_conversion_ids: [600010],
    },
    {
      note_key: "duplicate order",
      sample_note: "Duplicate order",
      source: "optimise",
      sightings: 37,
      first_seen_at: "2026-10-01T02:00:00.000Z",
      last_seen_at: "2026-10-25T08:00:00.000Z",
      example_conversion_ids: [600020, 600021, 600022],
    },
    {
      note_key: "not within campaign period",
      sample_note: "Not within campaign period.",
      source: "accesstrade",
      sightings: 9,
      first_seen_at: "2026-10-10T04:00:00.000Z",
      last_seen_at: "2026-10-22T12:00:00.000Z",
      example_conversion_ids: [600030],
    },
  ];
}

function seedSaved(): AdminV2SavedRejectionNote[] {
  return [
    {
      note_key: "not match with advertiser report",
      sample_note: "Not match with advertiser report",
      source: "involve",
      type: "shop_cant_find",
      mapped_by: "a1",
      mapped_by_label: "admin@gogocash.co",
      mapped_at: "2026-10-20T07:00:00.000Z",
      sightings: 640,
    },
    {
      note_key: "returned item",
      sample_note: "Returned item",
      source: "involve",
      type: "cancelled_or_returned",
      mapped_by: "a2",
      mapped_by_label: "mod@gogocash.co",
      mapped_at: "2026-10-12T03:30:00.000Z",
      sightings: 58,
    },
    {
      note_key: "commission not applicable for this product",
      sample_note: null,
      source: null,
      type: "item_no_earn",
      mapped_by: "a1",
      mapped_by_label: "admin@gogocash.co",
      mapped_at: "2026-10-05T10:15:00.000Z",
      sightings: 0,
    },
  ];
}

function seedClaims(): AdminV2MissingOrderClaim[] {
  const now = Date.now();
  const ago = (days: number) => new Date(now - days * DAY_MS).toISOString();
  const claim = (
    overrides: Partial<AdminV2MissingOrderClaim>,
  ): AdminV2MissingOrderClaim => ({
    id: "",
    userId: "665f0c0ffee00000000000a1",
    userName: "somchai.k",
    email: "somchai@example.com",
    phone: "+66812345678",
    merchantId: "6650000000000000000000b1",
    merchantName: "Shopee TH",
    offerSource: "involve",
    providerOfferId: 5005,
    orderId: "",
    orderAmount: 1290,
    currency: "THB",
    purchaseDate: ago(12),
    expectedCashback: null,
    overrideCashback: null,
    submittedDate: ago(10),
    remarks: "",
    status: "pending",
    assignedTo: null,
    evidence: [],
    notes: [],
    resolutionNote: null,
    rejectionReason: null,
    resolvedAt: null,
    schemaVersion: 2,
    partnerTracking: null,
    partnerSubmittedAt: null,
    partnerSubmittedByName: null,
    partnerSubmittedTo: null,
    trackedConversions: [],
    partnerRecord: null,
    partnerSettlement: null,
    resolvedBy: null,
    ...overrides,
  });
  return [
    claim({
      id: "mo_new",
      orderId: "250927ABCD1234",
      submittedDate: ago(1),
      partnerTracking: {
        found: false,
        partnerFrom: "customer_pick",
        partner: "involve",
        partnerSource: "involve",
        programme: "Shopee TH",
        providerOfferId: 5005,
        lastTapAt: null,
        tapCount: 0,
        programmeTaps: [],
        failedTapCount: 2,
        lastFailedTapAt: ago(13),
        failureCodes: ["DEEPLINK_TIMEOUT"],
      },
    }),
    claim({
      id: "mo_tracking",
      orderId: "LZ-88812",
      merchantName: "Lazada TH",
      providerOfferId: 5010,
      submittedDate: ago(2),
      trackedConversions: [
        {
          conversionId: "600102",
          status: "pending",
          offerName: "Lazada TH",
          convertedAt: ago(12),
        },
      ],
    }),
    claim({
      id: "mo_submitted",
      orderId: "AG-1",
      merchantName: "Agoda",
      providerOfferId: 7002,
      status: "under_review",
      submittedDate: ago(5),
      partnerSubmittedAt: ago(4),
      partnerSubmittedByName: "admin@gogocash.co",
      partnerSubmittedTo: "involve",
    }),
    claim({
      id: "mo_no_answer",
      orderId: "ORD-77001",
      status: "under_review",
      submittedDate: ago(45),
      partnerSubmittedAt: ago(40),
      partnerSubmittedByName: "mod@gogocash.co",
      partnerSubmittedTo: "involve",
      partnerTracking: {
        found: false,
        partnerFrom: null,
        partner: null,
        partnerSource: null,
        programme: null,
        providerOfferId: null,
        lastTapAt: null,
        tapCount: 0,
        programmeTaps: [],
      },
    }),
    claim({
      id: "mo_approved",
      orderId: "250901QWER5678",
      userId: "665f0c0ffee00000000000a2",
      userName: "nok.p",
      email: "nok@example.com",
      status: "approved",
      submittedDate: ago(20),
      resolvedAt: ago(3),
      resolvedBy: "partner_record",
      expectedCashback: 51.61,
      partnerRecord: {
        status: "approved",
        conversionIds: ["600301"],
        linkedAt: ago(3),
      },
      partnerSettlement: {
        payment: "approved",
        paymentKnown: true,
        partnerPaid: false,
        conversionIds: ["600301"],
        updatedAt: ago(3),
        cashback: 51.61,
        currency: "THB",
        withdrawable: true,
      },
    }),
    claim({
      id: "mo_paid",
      orderId: "250815ZXCV4321",
      userId: "665f0c0ffee00000000000a2",
      userName: "nok.p",
      email: "nok@example.com",
      offerSource: "optimise",
      status: "approved",
      submittedDate: ago(30),
      resolvedAt: ago(6),
      resolvedBy: "partner_record",
      expectedCashback: 134.4,
      partnerRecord: {
        status: "approved",
        conversionIds: ["600302"],
        linkedAt: ago(6),
      },
      partnerSettlement: {
        payment: "paid",
        paymentKnown: true,
        partnerPaid: true,
        conversionIds: ["600302"],
        updatedAt: ago(2),
        cashback: 134.4,
        currency: "THB",
        withdrawable: true,
      },
    }),
    claim({
      id: "mo_rejected",
      orderId: "ORD-66012",
      status: "rejected",
      submittedDate: ago(25),
      resolvedAt: ago(5),
      resolvedBy: "partner_record",
      rejectionReason: "Order cancelled by buyer",
      partnerRecord: {
        status: "rejected",
        conversionIds: ["600303"],
        linkedAt: ago(5),
      },
      partnerSettlement: {
        payment: "rejected",
        paymentKnown: true,
        partnerPaid: false,
        conversionIds: ["600303"],
        updatedAt: ago(5),
        cashback: null,
        currency: "THB",
        withdrawable: false,
      },
    }),
  ];
}

// Module state: rebuilt at load and by `__resetMockAdminV2ConversionsPartnersForTest`.
let unmapped = seedUnmapped();
let saved = seedSaved();
let claims = seedClaims();

export function __resetMockAdminV2ConversionsPartnersForTest(): void {
  unmapped = seedUnmapped();
  saved = seedSaved();
  claims = seedClaims();
}

function ok(body: unknown): MockApiResult {
  return { status: 200, body };
}

function err(status: number, body: unknown): MockApiResult {
  return { status, body };
}

function refusedBody(message: string): AdminV2ConversionsPartnersErrorBody {
  return { statusCode: 403, message, error: "Forbidden" };
}

function errorBody(): AdminV2ConversionsPartnersErrorBody {
  return { statusCode: 500, message: "Internal server error" };
}

function badRequest(message: string | string[]): MockApiResult {
  const body: AdminV2ConversionsPartnersErrorBody = {
    statusCode: 400,
    message,
    error: "Bad Request",
  };
  return err(400, body);
}

function notFound(message: string): MockApiResult {
  const body: AdminV2ConversionsPartnersErrorBody = {
    statusCode: 404,
    message,
    error: "Not Found",
  };
  return err(404, body);
}

function conflict(message: string): MockApiResult {
  const body: AdminV2ConversionsPartnersErrorBody = {
    statusCode: 409,
    message,
    error: "Conflict",
  };
  return err(409, body);
}

function isMockState(value: string | undefined): value is MockState {
  return MOCK_STATES.some((state) => state === value);
}

/** `NEXT_PUBLIC_ADMIN_V2_MOCK`, read on every request: an exact key wins over "*". */
function stateFor(key: string): MockState | null {
  const states = new Map<string, MockState>();
  for (const part of (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "").split(",")) {
    const [name, state] = part.split(":").map((text) => text.trim());
    if (name && isMockState(state)) states.set(name, state);
  }
  return states.get(key) ?? states.get("*") ?? null;
}

function bodyObject(body: unknown): Record<string, unknown> {
  return typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

/** A query number, truncated; `fallback` when it is missing or not a number. */
function intParam(
  searchParams: URLSearchParams,
  name: string,
  fallback: number,
): number {
  const raw = searchParams.get(name);
  const value = raw === null ? Number.NaN : Math.trunc(Number(raw));
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** The API's `partnerNoteKey`: lower case, single spaces, no trailing full stop, cut at 500. */
function noteKey(note: string): string {
  return note
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\.+$/, "")
    .slice(0, 500)
    .trim();
}

function isRejectionType(
  value: unknown,
): value is ConversionRejectionReasonType {
  return (CONVERSION_REJECTION_REASON_TYPES as readonly unknown[]).includes(
    value,
  );
}

/** The API's `csvCell`: a formula guard, then quotes when the cell needs them. */
function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text) && !PLAIN_NUMBER.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function canonicalStatus(row: ExportSeedRow): string {
  return row.conversion_status === "paid" ? "approved" : row.conversion_status;
}

function buildCsv(rows: ExportSeedRow[]): string {
  const lines = rows.map((row) =>
    [
      row.conversion_id,
      row.datetime_conversion,
      row.offer_name,
      row.offer_id,
      row.merchant_id,
      row.market,
      row.aff_sub1,
      row.adv_sub1,
      row.adv_sub2,
      row.adv_sub3,
      row.adv_sub4,
      row.currency,
      cutMoney2(row.sale_amount).toFixed(2),
      cutMoney2(row.payout).toFixed(2),
      cutMoney2(row.payoutNew).toFixed(2),
      canonicalStatus(row),
    ]
      .map(csvCell)
      .join(","),
  );
  return `${CSV_BOM}${[ADMIN_V2_CONVERSION_EXPORT_COLUMNS.join(","), ...lines].join("\n")}\n`;
}

function isSearchKey(value: string): value is AdminV2ConversionSearchKey {
  return (ADMIN_V2_CONVERSION_SEARCH_KEYS as readonly string[]).includes(value);
}

function matchesConversion(
  row: ExportSeedRow,
  key: AdminV2ConversionSearchKey,
  search: string,
): boolean {
  if (key === "conversion_id") return String(row.conversion_id) === search;
  return row[key].toLowerCase().includes(search.toLowerCase());
}

function exportConversions(
  searchParams: URLSearchParams,
  state: MockState | null,
): MockApiResult {
  if (state === "empty") return ok(buildCsv([]));
  const keyParam = searchParams.get("key") ?? "";
  if (keyParam !== "" && !isSearchKey(keyParam)) {
    return badRequest(
      `search key must be one of ${ADMIN_V2_CONVERSION_SEARCH_KEYS.join(", ")}`,
    );
  }
  const searchKey = isSearchKey(keyParam) ? keyParam : null;
  const search = (searchParams.get("search") ?? "").trim();
  const requested = (searchParams.get("status") ?? "").toLowerCase();
  const status = requested === "paid" ? "approved" : requested;
  const markets = (searchParams.get("market") ?? "")
    .split(",")
    .map((code) => code.trim().toUpperCase())
    .filter((code) => code !== "");
  const rows = CONVERSIONS.filter(
    (row) =>
      (status === "" || canonicalStatus(row) === status) &&
      (searchKey === null ||
        search === "" ||
        matchesConversion(row, searchKey, search)) &&
      (markets.length === 0 || markets.includes(row.market.toUpperCase())),
  ).sort(
    (a, b) =>
      Date.parse(b.datetime_conversion) - Date.parse(a.datetime_conversion),
  );
  if (rows.length > ADMIN_V2_CONVERSION_EXPORT_MAX_ROWS) {
    return badRequest(ADMIN_V2_CONVERSION_EXPORT_TOO_LARGE_MESSAGE);
  }
  return ok(buildCsv(rows));
}

function rejectionLimit(searchParams: URLSearchParams): number {
  return clamp(
    intParam(searchParams, "limit", ADMIN_V2_REJECTION_NOTES_DEFAULT_LIMIT),
    1,
    ADMIN_V2_REJECTION_NOTES_MAX_LIMIT,
  );
}

/** Saves a type for a note, or changes the saved one (the API upserts by note_key). */
function saveRejectionNote(body: unknown): MockApiResult {
  const payload = bodyObject(body);
  const key = typeof payload.note === "string" ? noteKey(payload.note) : "";
  const type = payload.type;
  if (key === "" || !isRejectionType(type)) {
    const message: AdminV2ConversionsPartnersErrorBody = {
      message: "Enter the partner note and one of the reason types.",
    };
    return err(400, message);
  }
  const unsorted = unmapped.find((row) => row.note_key === key);
  const previous = saved.find((row) => row.note_key === key);
  const row: AdminV2SavedRejectionNote = {
    note_key: key,
    sample_note: unsorted?.sample_note ?? previous?.sample_note ?? null,
    source: unsorted?.source ?? previous?.source ?? null,
    type,
    mapped_by: "mock-admin",
    mapped_by_label: "mock-admin@gogocash.co",
    mapped_at: new Date().toISOString(),
    sightings: unsorted?.sightings ?? previous?.sightings ?? 0,
  };
  saved = [row, ...saved.filter((item) => item.note_key !== key)];
  unmapped = unmapped.filter((item) => item.note_key !== key);
  const answer: AdminV2MapRejectionNoteResponse = {
    note_key: key,
    type,
    previous_type: previous?.type ?? null,
  };
  return ok(answer);
}

function isMissingOrderStage(
  value: string | null,
): value is AdminV2MissingOrderStage {
  return (
    value !== null &&
    (ADMIN_V2_MISSING_ORDER_STAGES as readonly string[]).includes(value)
  );
}

function isMissingOrderPartner(
  value: string | null,
): value is AdminV2MissingOrderPartner {
  return (
    value !== null &&
    (ADMIN_V2_MISSING_ORDER_PARTNERS as readonly string[]).includes(value)
  );
}

/** The stage rules, as the API reads them. A claim can sit in two stages. */
function inStage(
  claim: AdminV2MissingOrderClaim,
  stage: AdminV2MissingOrderStage,
  now: number,
): boolean {
  switch (stage) {
    case "to_send":
      return claim.status === "pending";
    case "submitted":
      return claim.status === "under_review";
    case "approved":
      return (
        claim.status === "approved" &&
        claim.partnerSettlement?.partnerPaid !== true
      );
    case "paid":
      return (
        claim.status === "approved" &&
        claim.partnerSettlement?.partnerPaid === true
      );
    case "rejected":
      return claim.status === "rejected";
    case "no_answer":
      return (
        claim.status === "under_review" &&
        claim.partnerRecord === null &&
        Date.parse(claim.partnerSubmittedAt ?? "") <= now - 30 * DAY_MS
      );
  }
}

function matchesSearch(
  claim: AdminV2MissingOrderClaim,
  search: string,
): boolean {
  if (/^[0-9a-f]{24}$/i.test(search) && claim.userId === search) return true;
  const needle = search.toLowerCase();
  return [
    claim.orderId,
    claim.userName,
    claim.email ?? "",
    claim.merchantName,
  ].some((field) => field.toLowerCase().includes(needle));
}

function listMissingOrders(
  searchParams: URLSearchParams,
  state: MockState | null,
  now: number,
): MockApiResult {
  const status = searchParams.get("status");
  if (status !== null && !MISSING_STATUS_LIST.test(status)) {
    return badRequest([
      "status must be pending, under_review, approved or rejected, or a comma list of them",
    ]);
  }
  const stage = searchParams.get("stage");
  if (stage !== null && !isMissingOrderStage(stage)) {
    return badRequest([
      `stage must be one of the following values: ${ADMIN_V2_MISSING_ORDER_STAGES.join(", ")}`,
    ]);
  }
  const partner = searchParams.get("partner");
  if (partner !== null && !isMissingOrderPartner(partner)) {
    return badRequest([
      `partner must be one of the following values: ${ADMIN_V2_MISSING_ORDER_PARTNERS.join(", ")}`,
    ]);
  }
  const page = Math.max(1, intParam(searchParams, "page", 1));
  const limit = clamp(
    intParam(searchParams, "limit", ADMIN_V2_MISSING_ORDERS_DEFAULT_LIMIT),
    1,
    ADMIN_V2_MISSING_ORDERS_MAX_LIMIT,
  );
  if (state === "empty") {
    const body: AdminV2MissingOrderListResponse = {
      data: [],
      meta: { total: 0, page, limit, totalPages: 0 },
    };
    return ok(body);
  }
  const statuses = status === null ? null : new Set(status.split(","));
  const userId = searchParams.get("userId");
  const offerId = searchParams.get("offerId");
  const search = (searchParams.get("search") ?? "").trim();
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  const rows = claims
    .filter((claim) => !userId || claim.userId === userId)
    .filter((claim) => !statuses || statuses.has(claim.status))
    .filter(
      (claim) => !isMissingOrderStage(stage) || inStage(claim, stage, now),
    )
    .filter((claim) => partner === null || claim.offerSource === partner)
    .filter((claim) => !offerId || claim.merchantId === offerId)
    .filter((claim) => !search || matchesSearch(claim, search))
    .filter(
      (claim) => !from || claim.submittedDate.slice(0, 10) >= from.slice(0, 10),
    )
    .filter(
      (claim) => !to || claim.submittedDate.slice(0, 10) <= to.slice(0, 10),
    )
    .sort((a, b) =>
      stage === "no_answer"
        ? Date.parse(a.partnerSubmittedAt ?? "") -
          Date.parse(b.partnerSubmittedAt ?? "")
        : Date.parse(b.submittedDate) - Date.parse(a.submittedDate),
    );
  const body: AdminV2MissingOrderListResponse = {
    data: rows.slice((page - 1) * limit, page * limit),
    meta: {
      total: rows.length,
      page,
      limit,
      totalPages: Math.ceil(rows.length / limit),
    },
  };
  return ok(body);
}

function emptyStats(): AdminV2MissingOrderStats {
  return {
    byStatus: {},
    totalOpen: 0,
    pendingReview: 0,
    approvedWeek: 0,
    rejectedWeek: 0,
    avgResolutionHours: null,
    oldestPendingAt: null,
    byStage: {
      toSend: 0,
      submitted: 0,
      approved: 0,
      paid: 0,
      rejected: 0,
      noAnswer: 0,
    },
    stageCountCapped: false,
  };
}

function statsOf(
  list: AdminV2MissingOrderClaim[],
  now: number,
): AdminV2MissingOrderStats {
  const byStatus: Partial<Record<MissingOrderStatus, number>> = {};
  for (const claim of list) {
    byStatus[claim.status] = (byStatus[claim.status] ?? 0) + 1;
  }
  const weekAgo = now - 7 * DAY_MS;
  const withinWeek = (at: string | null) =>
    at !== null && Date.parse(at) >= weekAgo;
  const count = (stage: AdminV2MissingOrderStage) =>
    list.filter((claim) => inStage(claim, stage, now)).length;
  const resolved = list.filter((claim) => claim.resolvedAt !== null);
  const pendingSince = list
    .filter((claim) => claim.status === "pending")
    .map((claim) => claim.submittedDate);
  const totalOpen = (byStatus.pending ?? 0) + (byStatus.under_review ?? 0);
  const byStage: AdminV2MissingOrderStageCounts = {
    toSend: count("to_send"),
    submitted: count("submitted"),
    approved: count("approved"),
    paid: count("paid"),
    rejected: count("rejected"),
    noAnswer: count("no_answer"),
  };
  return {
    byStatus,
    totalOpen,
    pendingReview: totalOpen,
    approvedWeek: list.filter(
      (claim) => claim.status === "approved" && withinWeek(claim.resolvedAt),
    ).length,
    rejectedWeek: list.filter(
      (claim) => claim.status === "rejected" && withinWeek(claim.resolvedAt),
    ).length,
    avgResolutionHours:
      resolved.length === 0
        ? null
        : resolved.reduce(
            (sum, claim) =>
              sum +
              (Date.parse(claim.resolvedAt ?? "") -
                Date.parse(claim.submittedDate)) /
                HOUR_MS,
            0,
          ) / resolved.length,
    oldestPendingAt:
      pendingSince.length === 0
        ? null
        : pendingSince.reduce((oldest, at) =>
            Date.parse(at) < Date.parse(oldest) ? at : oldest,
          ),
    byStage,
    stageCountCapped: false,
  };
}

/** What submit and add-note answer: the stored claim, without the tracked conversions and the panel-only fields. */
function writeAnswer(
  claim: AdminV2MissingOrderClaim,
): AdminV2MissingOrderWriteResponse {
  const answer: AdminV2MissingOrderWriteResponse = {
    ...claim,
    partnerTracking: null,
    partnerSettlement: null,
    expectedCashback: null,
  };
  delete answer.trackedConversions;
  return answer;
}

function submitClaim(id: string): MockApiResult {
  const claim = claims.find((item) => item.id === id);
  if (!claim) return notFound(`Missing order ${id} not found`);
  const [tracked] = claim.trackedConversions;
  if (tracked) {
    return conflict(
      `This order is already tracked as conversion ${tracked.conversionId} (${tracked.status}). Do not send it to the partner again.`,
    );
  }
  if (claim.status !== "pending") {
    return conflict("Only a New claim can be submitted.");
  }
  claim.status = "under_review";
  claim.partnerSubmittedAt = new Date().toISOString();
  claim.partnerSubmittedByName = "mock-admin@gogocash.co";
  claim.partnerSubmittedTo = claim.offerSource;
  return ok(writeAnswer(claim));
}

function addClaimNote(id: string, body: unknown): MockApiResult {
  const claim = claims.find((item) => item.id === id);
  if (!claim) return notFound(`Missing order ${id} not found`);
  const text = bodyObject(body).text;
  if (typeof text !== "string" || text.length === 0) {
    return badRequest(["text must be a string"]);
  }
  claim.notes.push({
    adminId: "mock-admin",
    adminName: "mock-admin@gogocash.co",
    note: text,
    timestamp: new Date().toISOString(),
  });
  return ok(writeAnswer(claim));
}

/** The mock key of a route this module owns, or null for every other route. */
function routeKey(method: string, path: string[]): string | null {
  if (path[0] !== "admin") return null;
  const area = path[1];
  const id = path[2];
  const action = path[3];
  if (area === "rejection-reasons" && path.length === 3) {
    if (method === "GET" && id === "unmapped") return "rejection-notes";
    if (method === "GET" && id === "mapped") return "saved-rejection-notes";
    if (method === "POST" && id === "map") return "rejection-note-map";
    return null;
  }
  if (area === "conversion-all" && id === "export" && path.length === 3) {
    return method === "GET" ? "conversions-export" : null;
  }
  if (area === "missing-orders") {
    if (path.length === 2 && method === "GET") return "missing-orders";
    if (path.length === 3 && method === "GET") {
      return id === "stats" ? "missing-order-stats" : "missing-order";
    }
    if (path.length === 4 && method === "PUT" && action === "submit") {
      return "missing-order-submit";
    }
    if (path.length === 4 && method === "POST" && action === "notes") {
      return "missing-order-note";
    }
    return null;
  }
  if (area === "affiliate" && id === "stuck-reservations") {
    if (path.length === 3 && method === "GET") return "stuck-links";
    if (path.length === 4 && method === "POST" && action === "clear") {
      return "stuck-links-clear";
    }
  }
  return null;
}

/**
 * Answers the routes this module owns, or returns null so the next module
 * (and then today's handlers in mockApiCore) answers. Synchronous, like the
 * other hooks; `handleMockApiRequest` calls it after its own write check.
 */
export function tryMockAdminV2ConversionsPartnersRequest(
  input: MockApiInput,
): MockApiResult | null {
  const key = routeKey(input.method.toUpperCase(), input.path);
  if (!key) return null;
  const role = input.role ?? "viewer";
  if (
    key === "rejection-note-map" &&
    !meetsApiRoleFloor(role, "approver", () =>
      roleCan(role, "conversion:manage"),
    )
  ) {
    return err(403, refusedBody(FORBIDDEN_MESSAGE));
  }
  if (key === "conversions-export" && !meetsApiRoleFloor(role, "support")) {
    return err(403, refusedBody(FORBIDDEN_MESSAGE));
  }
  const state = stateFor(key);
  if (state === "error") return err(500, errorBody());
  if (state === "refused") {
    return err(
      403,
      refusedBody(
        REJECTION_KEYS.has(key) ? HQ_ONLY_MESSAGE : FORBIDDEN_MESSAGE,
      ),
    );
  }
  const { searchParams, body } = input;
  const id = input.path[2] ?? "";
  const now = Date.now();
  switch (key) {
    case "rejection-notes": {
      const answer: AdminV2UnmappedRejectionNotesResponse = {
        items:
          state === "empty"
            ? []
            : unmapped.slice(0, rejectionLimit(searchParams)),
      };
      return ok(answer);
    }
    case "saved-rejection-notes": {
      const answer: AdminV2SavedRejectionNotesResponse = {
        items:
          state === "empty" ? [] : saved.slice(0, rejectionLimit(searchParams)),
      };
      return ok(answer);
    }
    case "rejection-note-map":
      return saveRejectionNote(body);
    case "conversions-export":
      return exportConversions(searchParams, state);
    case "stuck-links": {
      if (state !== "empty") return null;
      const answer: AdminV2StuckReservationsResponse = { rows: [] };
      return ok(answer);
    }
    case "stuck-links-clear":
      return null;
    case "missing-orders":
      return listMissingOrders(searchParams, state, now);
    case "missing-order-stats": {
      const answer: AdminV2MissingOrderStats =
        state === "empty" ? emptyStats() : statsOf(claims, now);
      return ok(answer);
    }
    case "missing-order": {
      const claim =
        state === "empty" ? undefined : claims.find((item) => item.id === id);
      if (!claim) return notFound(`Missing order ${id} not found`);
      const answer: AdminV2MissingOrderClaim = claim;
      return ok(answer);
    }
    case "missing-order-submit":
      return submitClaim(id);
    case "missing-order-note":
      return addClaimNote(id, body);
    default:
      return null;
  }
}
