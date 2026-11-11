/**
 * #5705 mock: the weekly untagged-orders report Conversion management's
 * Untagged orders page reads (`GET /admin/untagged-orders/weekly`,
 * `UntaggedOrdersWeeklyService.weeklyReport`), so the page draws its weeks
 * and shops in mock mode instead of a failed read. Fixture-only;
 * `/api/backend` (real API) never reaches this module.
 *
 * As the API: 12 ISO weeks on the Bangkok calendar, newest first, drawn from
 * the request time, so the first week is always the current one and the only
 * one in progress. Each shop-week has its count and the same shop's count the
 * week before; a week's total is its shops' counts; rows come newest week
 * first, then by count (highest first), shop and network. Counts and shop
 * names only, never an order or a member. The alert level is the API's
 * default (5) and the alert is off, as with no saved settings and no env.
 *
 * Shops are the Brands list mock's links (`mockAdminV2BrandsMarketing`), so
 * `brand_page_id` is that mock's brand id; Banana IT has no brand yet, so its
 * id is null, as the API sends for an offer with no `brand_id`. Shopee TH -
 * CPS passes the alert level in last week's count.
 *
 * Reads sit at the viewer floor, like the API's `@Roles('viewer')`. The mock
 * reads as head office, so the API's country-team 403 is not modelled.
 */
import { BANGKOK_UTC_OFFSET_MS, bangkokDayKey } from "@gogocash/contracts";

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

type WeekSummary = {
  week: string;
  starts_on: string;
  ends_on: string;
  total: number;
  in_progress: boolean;
};

type ShopWeek = {
  week: string;
  network: string;
  offer_id: number;
  shop: string;
  count: number;
  previous_count: number;
  brand_page_id: string | null;
};

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
/** The API's `REPORT_WEEKS`. */
const REPORT_WEEKS = 12;
/** The API's `DEFAULT_WEEKLY_THRESHOLD`, used with no saved settings. */
const DEFAULT_WEEKLY_THRESHOLD = 5;

const BRAND = "665f0c0ffee00000000b";

/**
 * One shop and its untagged orders per week, `counts[0]` the current week,
 * `counts[1]` the week before, and so on. The network is the API's
 * `affiliateNetworkName` for the offer's source.
 */
const SHOPS: ReadonlyArray<{
  network: string;
  offer_id: number;
  shop: string;
  brand_page_id: string | null;
  counts: readonly number[];
}> = [
  {
    network: "Involve Asia",
    offer_id: 5031,
    shop: "Shopee TH - CPS",
    brand_page_id: `${BRAND}1001`,
    counts: [3, 7, 4, 0, 2],
  },
  {
    network: "Involve Asia",
    offer_id: 4648,
    shop: "Lazada TH - CPS",
    brand_page_id: `${BRAND}1002`,
    counts: [1, 0, 2, 1],
  },
  {
    network: "Involve Asia",
    offer_id: 1001,
    shop: "Banana IT TH - CPS",
    brand_page_id: null,
    counts: [0, 2, 0, 1],
  },
  {
    network: "Accesstrade",
    offer_id: 9001,
    shop: "Zalora TH - App",
    brand_page_id: `${BRAND}1006`,
    counts: [0, 1],
  },
];

type IsoWeek = { key: string; startsOn: string; endsOn: string; start: number };

/** The API's `bangkokIsoWeek`: the Bangkok ISO week an instant falls in. */
function bangkokIsoWeek(at: number): IsoWeek {
  const dayIndex = Math.floor((at + BANGKOK_UTC_OFFSET_MS) / DAY_MS);
  // Day 0 (1970-01-01) was a Thursday; ISO weekdays run Monday 0 to Sunday 6.
  const weekday = (((dayIndex + 3) % 7) + 7) % 7;
  const mondayIndex = dayIndex - weekday;
  const thursday = new Date((mondayIndex + 3) * DAY_MS);
  const isoYear = thursday.getUTCFullYear();
  const week =
    Math.floor((thursday.getTime() - Date.UTC(isoYear, 0, 1)) / DAY_MS / 7) + 1;
  const start = mondayIndex * DAY_MS - BANGKOK_UTC_OFFSET_MS;
  return {
    key: `${isoYear}-W${String(week).padStart(2, "0")}`,
    startsOn: bangkokDayKey(start) ?? "",
    endsOn: bangkokDayKey(start + 6 * DAY_MS) ?? "",
    start,
  };
}

/** `weeklyReport()` for the request time. */
export function mockUntaggedWeeklyReport(now: number = Date.now()) {
  const current = bangkokIsoWeek(now);
  const rows: ShopWeek[] = [];
  const weeks: WeekSummary[] = Array.from({ length: REPORT_WEEKS }, (_, i) => {
    const week = bangkokIsoWeek(current.start - i * WEEK_MS);
    const weekRows = SHOPS.flatMap((shop): ShopWeek[] => {
      const count = shop.counts[i] ?? 0;
      if (count <= 0) return [];
      return [
        {
          week: week.key,
          network: shop.network,
          offer_id: shop.offer_id,
          shop: shop.shop,
          count,
          previous_count: shop.counts[i + 1] ?? 0,
          brand_page_id: shop.brand_page_id,
        },
      ];
    }).sort(
      (a, b) =>
        b.count - a.count ||
        a.shop.localeCompare(b.shop) ||
        a.network.localeCompare(b.network),
    );
    rows.push(...weekRows);
    return {
      week: week.key,
      starts_on: week.startsOn,
      ends_on: week.endsOn,
      total: weekRows.reduce((sum, row) => sum + row.count, 0),
      in_progress: i === 0,
    };
  });
  return {
    timezone: "Asia/Bangkok" as const,
    threshold: DEFAULT_WEEKLY_THRESHOLD,
    alert_enabled: false,
    weeks,
    rows,
  };
}

/**
 * Answers `GET /admin/untagged-orders/weekly`, or returns null for every
 * other route so the next module answers.
 */
export function tryMockUntaggedOrdersRequest(
  input: MockApiInput,
): MockApiResult | null {
  if (input.method.toUpperCase() !== "GET") return null;
  if (input.path.join("/") !== "admin/untagged-orders/weekly") return null;
  return { status: 200, body: mockUntaggedWeeklyReport() };
}
