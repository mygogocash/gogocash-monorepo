/**
 * Fixture-only test-order log for Admin mock mode (#3133 B4). An in-memory
 * store, so a save shows at once and a reload starts from the seed again. It
 * never writes to the real API or customer surfaces.
 */

type Input = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
};
type Reply = { status: number; body: unknown };

type Row = {
  id: string;
  tested_at: string;
  platform: string;
  app_version: string;
  device?: string;
  shop_name: string;
  offer_id?: number;
  order_number?: string;
  result: string;
  conversion_id?: string;
  note?: string;
  recorded_by: string;
  result_updated_at?: string;
  result_updated_by?: string;
};

const RESULTS: readonly string[] = ["waiting", "tracked", "not_tracked"];
const PLATFORMS: readonly string[] = ["android", "ios"];
const OBJECT_ID = /^[0-9a-f]{24}$/i;
const CONVERSION_ID = /^\d{1,16}$/;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;
const EARLIEST_TESTED_AT_MS = Date.parse("2026-01-01T00:00:00.000Z");
const FUTURE_SLACK_MS = 24 * 60 * 60 * 1000;

const seed: Row[] = [
  {
    id: "652a3ed1d92d82000b8b5036",
    tested_at: "2026-10-28T09:15:00.000Z",
    platform: "android",
    app_version: "1.0.12 (131)",
    shop_name: "Shopee TH",
    order_number: "241028ABCD",
    result: "waiting",
    recorded_by: "ops",
  },
  {
    id: "652a3ed1d92d82000b8b5037",
    tested_at: "2026-10-27T03:30:00.000Z",
    platform: "ios",
    app_version: "1.0.12 (49)",
    shop_name: "Lazada TH",
    offer_id: 520,
    order_number: "LZD-555",
    result: "tracked",
    conversion_id: "763322654",
    recorded_by: "tester",
    result_updated_at: "2026-10-28T12:00:00.000Z",
    result_updated_by: "ops",
  },
];

let rows: Row[] = seed.map((row) => ({ ...row }));
let seq = 0;

function copy(row: Row): Row {
  return { ...row };
}

function bodyRecord(body: unknown): Record<string, unknown> {
  return typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

function oneOf(list: readonly string[], value: unknown): value is string {
  return typeof value === "string" && list.includes(value);
}

function limitOf(raw: string | null): number {
  const limit = Number(raw);
  return Number.isInteger(limit) && limit >= 1 && limit <= MAX_LIMIT
    ? limit
    : DEFAULT_LIMIT;
}

function list(searchParams: URLSearchParams): Reply {
  const items = [...rows]
    .sort((a, b) => Date.parse(b.tested_at) - Date.parse(a.tested_at))
    .slice(0, limitOf(searchParams.get("limit")))
    .map(copy);
  return { status: 200, body: { items } };
}

function record(body: Record<string, unknown>): Reply {
  if (!oneOf(PLATFORMS, body.platform)) {
    return {
      status: 400,
      body: {
        message: "platform must be one of the following values: android, ios",
      },
    };
  }
  const testedAt =
    typeof body.tested_at === "string"
      ? Date.parse(body.tested_at)
      : Number.NaN;
  if (
    Number.isNaN(testedAt) ||
    testedAt < EARLIEST_TESTED_AT_MS ||
    testedAt > Date.now() + FUTURE_SLACK_MS
  ) {
    return {
      status: 400,
      body: {
        message:
          "Enter when the test purchase was made: a date from 2026 on, and not in the future.",
      },
    };
  }
  const appVersion =
    typeof body.app_version === "string" ? body.app_version.trim() : "";
  const shopName =
    typeof body.shop_name === "string" ? body.shop_name.trim() : "";
  if (!appVersion || !shopName) {
    return {
      status: 400,
      body: {
        message: "Enter the app version and the shop of the test purchase.",
      },
    };
  }
  seq += 1;
  const row: Row = {
    id: String(seq).padStart(24, "0"),
    tested_at: new Date(testedAt).toISOString(),
    platform: body.platform,
    app_version: appVersion,
    shop_name: shopName,
    result: oneOf(RESULTS, body.result) ? body.result : "waiting",
    recorded_by: "mock-admin",
  };
  for (const field of ["device", "order_number", "note"] as const) {
    const raw = body[field];
    const value = typeof raw === "string" ? raw.trim() : "";
    if (value) row[field] = value;
  }
  if (
    typeof body.offer_id === "number" &&
    Number.isSafeInteger(body.offer_id) &&
    body.offer_id > 0
  ) {
    row.offer_id = body.offer_id;
  }
  rows = [row, ...rows];
  return { status: 201, body: copy(row) };
}

function setResult(id: string, body: Record<string, unknown>): Reply {
  if (!OBJECT_ID.test(id)) {
    return {
      status: 400,
      body: { message: "That test order id is not valid." },
    };
  }
  if (!oneOf(RESULTS, body.result)) {
    return {
      status: 400,
      body: { message: "Choose Waiting, Tracked or Not tracked." },
    };
  }
  const link = body.conversion_id;
  if (
    link !== undefined &&
    link !== null &&
    !(typeof link === "string" && CONVERSION_ID.test(link))
  ) {
    return {
      status: 400,
      body: {
        message: "conversion_id must match /^\\d{1,16}$/ regular expression",
      },
    };
  }
  const index = rows.findIndex((row) => row.id === id);
  if (index < 0) {
    return { status: 404, body: { message: "That test order was not found." } };
  }
  const next: Row = {
    ...rows[index],
    result: body.result,
    result_updated_at: new Date().toISOString(),
    result_updated_by: "mock-admin",
  };
  if (link === null) delete next.conversion_id;
  else if (typeof link === "string") next.conversion_id = link;
  rows = rows.map((row, i) => (i === index ? next : row));
  return { status: 200, body: copy(next) };
}

export function tryMockTrackingTestOrdersRequest(input: Input): Reply | null {
  const { path } = input;
  if (path[0] !== "admin" || path[1] !== "tracking-test-orders") return null;
  const method = input.method.toUpperCase();
  if (method === "GET" && path.length === 2) return list(input.searchParams);
  if (method === "POST" && path.length === 2) {
    return record(bodyRecord(input.body));
  }
  if (method === "PATCH" && path.length === 4 && path[3] === "result") {
    return setResult(path[2], bodyRecord(input.body));
  }
  return null;
}
