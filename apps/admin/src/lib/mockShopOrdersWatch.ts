/**
 * Fixture-only shop orders watch for Admin mock mode (#3133 F2). Two saved
 * runs in the API's shape, so the page has something to show without a
 * database. Nothing is computed and nothing is written; it never reaches the
 * real API or customer surfaces.
 */

type Input = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
};
type Reply = { status: number; body: unknown };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const RETENTION_DAYS = 90;

const SHOPS_29 = [
  {
    partner: "Involve Asia",
    offer_id: 1001,
    shop: "Shopee",
    verdict: "flagged",
    baseline_taps: 2000,
    baseline_orders: 1660,
    recent_taps: 1000,
    recent_orders: 630,
    expected: 830,
    drop: 0.24,
    z: 5.67,
    baseline_rate: "83%",
    recent_rate: "63%",
  },
  {
    partner: "Involve Asia",
    offer_id: 1002,
    shop: "Lazada",
    verdict: "near_miss",
    baseline_taps: 2000,
    baseline_orders: 1660,
    recent_taps: 1000,
    recent_orders: 700,
    expected: 830,
    drop: 0.16,
    z: 3.68,
    baseline_rate: "83%",
    recent_rate: "70%",
  },
  {
    partner: "Involve Asia",
    offer_id: 1003,
    shop: "Agoda",
    verdict: "ok",
    baseline_taps: 2000,
    baseline_orders: 1660,
    recent_taps: 1000,
    recent_orders: 820,
    expected: 830,
    drop: 0.01,
    z: 0.28,
    baseline_rate: "83%",
    recent_rate: "82%",
  },
];

/** The list rows carry no shops; a run's detail adds its period and its shops. */
const SUMMARY_29 = {
  day: "2026-10-29",
  ran_at: "2026-10-28T17:30:00.000Z",
  mode: "dry-run",
  status: "dry_run",
  programmes: 3,
  judged: 3,
  flagged: 1,
  near_misses: 1,
};
const SUMMARY_28 = {
  day: "2026-10-28",
  ran_at: "2026-10-27T17:30:00.000Z",
  mode: "dry-run",
  status: "taps_unreadable",
  tap_read_reason: "missing_index",
  programmes: 0,
  judged: 0,
  flagged: 0,
  near_misses: 0,
};
const DETAILS: Readonly<Record<string, unknown>> = {
  "2026-10-29": {
    ...SUMMARY_29,
    period: "20-10-2026 to 26-10-2026",
    shops: SHOPS_29,
    shops_left_out: 0,
  },
  "2026-10-28": {
    ...SUMMARY_28,
    period: "19-10-2026 to 25-10-2026",
    shops: [],
    shops_left_out: 0,
  },
};

function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** No `day`: the newest run. A day: that run, or null when there is none. */
function read(searchParams: URLSearchParams): Reply {
  const day = searchParams.get("day");
  if (day !== null && !DAY.test(day)) {
    return {
      status: 400,
      body: { message: "Choose a day as yyyy-mm-dd." },
    };
  }
  const run = day === null ? DETAILS["2026-10-29"] : (DETAILS[day] ?? null);
  return {
    status: 200,
    body: copy({
      retention_days: RETENTION_DAYS,
      runs: [SUMMARY_29, SUMMARY_28],
      run,
    }),
  };
}

export function tryMockShopOrdersWatchRequest(input: Input): Reply | null {
  const { path } = input;
  if (
    path.length !== 3 ||
    path[0] !== "admin" ||
    path[1] !== "shop-orders-watch" ||
    path[2] !== "runs"
  ) {
    return null;
  }
  if (input.method.toUpperCase() !== "GET") return null;
  return read(input.searchParams);
}
