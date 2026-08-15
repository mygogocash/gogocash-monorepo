/**
 * Executive KPI catalog + the projection of `GET /admin/dashboard/insights`
 * onto it.
 *
 * Every entry names the EXACT field path inside `DashboardInsightsResponse`
 * that produces it, and that path is what the tooltip and the CSV export both
 * show. The previous version of this file cited SQL tables — `sessions`,
 * `transactions`, `revenue_events`, `merchant_partners`, `cashback_events`,
 * `KPI_targets`. None of them exist: this product stores data in MongoDB, and
 * those five metrics had no source anywhere in the company. A tooltip that
 * names a table nobody can query is worse than no tooltip, so the "source" here
 * is a response path a reader can verify in the network tab.
 *
 * Optional blocks (`catalogHealth`, `conversionHealth`) and nullable fields
 * (`payoutRatio`, the rate percentages) resolve to `value: null` plus a
 * `unavailableReason`, never to `0` or `"—"`. A zero that means "we did not
 * measure this" is indistinguishable from a zero that means "this really is
 * zero", and on a leadership page that difference is the whole point.
 */

import { formatMoney } from "@/lib/currencyFormat";
import { toCsv, type CsvColumn } from "@/lib/csvExport";
import type { DashboardInsightsResponse } from "@/types/api";

export type KpiDefinition = {
  id: string;
  name: string;
  /** Exact path within the `/admin/dashboard/insights` response body. */
  apiField: string;
  whyItMatters: string;
};

export const EXECUTIVE_KPI_DEFINITIONS: KpiDefinition[] = [
  {
    id: "total_users",
    name: "Total users",
    apiField: "kpis.current.gogocashUsers",
    whyItMatters:
      "Registered GoGoCash accounts. Anchor denominator for every per-user ratio.",
  },
  {
    id: "mycashback_users",
    name: "MyCashback users",
    apiField: "kpis.current.mycashbackUsers",
    whyItMatters:
      "Legacy MyCashback audience. A separate reachable base, not active GoGoCash users.",
  },
  {
    id: "new_users_in_period",
    name: "New users in period",
    apiField: "kpis.newUsersInPeriod",
    whyItMatters: "Registrations inside the selected window; acquisition pace.",
  },
  {
    id: "conversions",
    name: "Conversions",
    apiField: "kpis.current.conversionCount",
    whyItMatters:
      "Commercial conversions recorded in the window, across all currencies.",
  },
  {
    id: "gmv",
    name: "GMV",
    apiField: "kpis.current.conversionTotalSaleAmount",
    whyItMatters:
      "Sale amount flowing through the platform; the base that commission is earned on.",
  },
  {
    id: "cashback_issued",
    name: "Cashback issued",
    apiField: "kpis.current.conversionTotalPayout",
    whyItMatters: "Payout owed to users for the same conversions.",
  },
  {
    id: "payout_ratio",
    name: "Payout ratio",
    apiField: "payoutRatio",
    whyItMatters:
      "Payout divided by GMV. How much of each baht of sale is handed back to users.",
  },
  {
    id: "live_offers",
    name: "Live offers",
    apiField: "catalogHealth.liveOffers",
    whyItMatters:
      "Offers not disabled; the supply a customer can actually see.",
  },
  {
    id: "total_offers",
    name: "Total offers",
    apiField: "catalogHealth.totalOffers",
    whyItMatters:
      "Whole catalog including disabled rows; the ceiling on supply.",
  },
  {
    id: "approved_rate",
    name: "Approved rate",
    apiField: "conversionHealth.approvedRatePct",
    whyItMatters:
      "Share of conversions the network approved or paid. Revenue that is real rather than provisional.",
  },
  {
    id: "pending_rate",
    name: "Pending rate",
    apiField: "conversionHealth.pendingRatePct",
    whyItMatters:
      "Share still awaiting the network's decision. Structurally high — approval lag is normal.",
  },
  {
    id: "rejected_rate",
    name: "Rejected rate",
    apiField: "conversionHealth.rejectedRatePct",
    whyItMatters:
      "Share the network refused. Rising rejection is a tracking or policy problem.",
  },
  {
    id: "attribution_coverage",
    name: "Attribution coverage",
    apiField: "conversionHealth.attributionCoveragePct",
    whyItMatters:
      "Share of conversions tied to a known user. Uncovered conversions cannot be paid out.",
  },
];

export function getKpiDefinition(id: string): KpiDefinition | undefined {
  return EXECUTIVE_KPI_DEFINITIONS.find((k) => k.id === id);
}

/** Why a KPI has no number. Never phrased as a measurement. */
const REASON = {
  catalogAbsent:
    "The response carries no catalogHealth block. That block is optional so the API and admin can deploy independently; it returns once the API deploy finishes.",
  conversionHealthAbsent:
    "The response carries no conversionHealth block. That block is optional so the API and admin can deploy independently; it returns once the API deploy finishes.",
  rateUndefined:
    "The API returned null: no commercial conversions landed in this window, so the rate has no denominator.",
  payoutRatioUndefined:
    "The API returned null: GMV for this window is zero, so payout / GMV has no denominator.",
} as const;

export type ExecutiveKpiRow = {
  id: string;
  label: string;
  /** Exact API field path this cell reads. */
  apiField: string;
  /** Formatted value, or `null` when the API supplied no number. */
  value: string | null;
  /** Set exactly when `value` is null. */
  unavailableReason?: string;
  /** Signed change against `kpis.prior`, when the API supplied a prior period. */
  deltaLabel?: string;
};

function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

function formatPercentPoints(value: number): string {
  return `${value}%`;
}

/** `payoutRatio` is a 0–1 fraction, unlike the `*Pct` fields which are already points. */
function formatRatioAsPercent(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

/**
 * Direction and magnitude only. Whether "cashback issued up 12%" is good news is
 * a judgement this page has no business making, so no red/green is applied.
 */
function deltaLabel(
  current: number,
  prior: number | undefined,
): string | undefined {
  if (prior == null || prior === 0) return undefined;
  const pct = Math.round(((current - prior) / prior) * 1000) / 10;
  if (pct === 0) return "No change vs prior period";
  return `${pct > 0 ? "↑" : "↓"} ${Math.abs(pct)}% vs prior period`;
}

function present(
  id: string,
  value: string,
  extra?: { deltaLabel?: string },
): ExecutiveKpiRow {
  const def = getKpiDefinition(id);
  return {
    id,
    label: def?.name ?? id,
    apiField: def?.apiField ?? id,
    value,
    deltaLabel: extra?.deltaLabel,
  };
}

function absent(id: string, unavailableReason: string): ExecutiveKpiRow {
  const def = getKpiDefinition(id);
  return {
    id,
    label: def?.name ?? id,
    apiField: def?.apiField ?? id,
    value: null,
    unavailableReason,
  };
}

/** Catalog ids, named so a typo is a compile error rather than a silent "unknown KPI" row. */
const KPI_ID = {
  totalUsers: "total_users",
  mycashbackUsers: "mycashback_users",
  newUsersInPeriod: "new_users_in_period",
  conversions: "conversions",
  gmv: "gmv",
  cashbackIssued: "cashback_issued",
  payoutRatio: "payout_ratio",
  liveOffers: "live_offers",
  totalOffers: "total_offers",
  approvedRate: "approved_rate",
  pendingRate: "pending_rate",
  rejectedRate: "rejected_rate",
  attributionCoverage: "attribution_coverage",
} as const;

/**
 * One row per catalog entry, in catalog order, always the same length — so a
 * missing block shifts nothing and the CSV has a stable shape.
 */
export function buildExecutiveKpiRows(
  insights: DashboardInsightsResponse,
): ExecutiveKpiRow[] {
  const current = insights.kpis.current;
  const prior = insights.kpis.prior;
  const currency = insights.currency;
  const catalog = insights.catalogHealth;
  const health = insights.conversionHealth;

  const rate = (
    id: string,
    value: number | null | undefined,
  ): ExecutiveKpiRow => {
    if (!health) return absent(id, REASON.conversionHealthAbsent);
    if (value == null) return absent(id, REASON.rateUndefined);
    return present(id, formatPercentPoints(value));
  };

  return [
    present(KPI_ID.totalUsers, formatCount(current.gogocashUsers), {
      deltaLabel: deltaLabel(current.gogocashUsers, prior?.gogocashUsers),
    }),
    present(KPI_ID.mycashbackUsers, formatCount(current.mycashbackUsers), {
      deltaLabel: deltaLabel(current.mycashbackUsers, prior?.mycashbackUsers),
    }),
    present(
      KPI_ID.newUsersInPeriod,
      formatCount(insights.kpis.newUsersInPeriod),
    ),
    present(KPI_ID.conversions, formatCount(current.conversionCount), {
      deltaLabel: deltaLabel(current.conversionCount, prior?.conversionCount),
    }),
    present(
      KPI_ID.gmv,
      formatMoney(current.conversionTotalSaleAmount, currency),
      {
        deltaLabel: deltaLabel(
          current.conversionTotalSaleAmount,
          prior?.conversionTotalSaleAmount,
        ),
      },
    ),
    present(
      KPI_ID.cashbackIssued,
      formatMoney(current.conversionTotalPayout, currency),
      {
        deltaLabel: deltaLabel(
          current.conversionTotalPayout,
          prior?.conversionTotalPayout,
        ),
      },
    ),
    insights.payoutRatio == null
      ? absent(KPI_ID.payoutRatio, REASON.payoutRatioUndefined)
      : present(KPI_ID.payoutRatio, formatRatioAsPercent(insights.payoutRatio)),
    catalog
      ? present(KPI_ID.liveOffers, formatCount(catalog.liveOffers))
      : absent(KPI_ID.liveOffers, REASON.catalogAbsent),
    catalog
      ? present(KPI_ID.totalOffers, formatCount(catalog.totalOffers))
      : absent(KPI_ID.totalOffers, REASON.catalogAbsent),
    rate(KPI_ID.approvedRate, health?.approvedRatePct),
    rate(KPI_ID.pendingRate, health?.pendingRatePct),
    rate(KPI_ID.rejectedRate, health?.rejectedRatePct),
    rate(KPI_ID.attributionCoverage, health?.attributionCoveragePct),
  ];
}

export const EXECUTIVE_KPI_CSV_COLUMNS: CsvColumn[] = [
  { key: "label", header: "KPI" },
  { key: "value", header: "Value" },
  { key: "apiField", header: "API field" },
  { key: "note", header: "Note" },
];

/**
 * CSV of the KPI strip. Carries the API field path per row so the file explains
 * where each number came from without the reader having to open the admin.
 */
export function buildExecutiveKpiCsv(
  insights: DashboardInsightsResponse,
): string {
  const rows = buildExecutiveKpiRows(insights).map((row) => ({
    label: row.label,
    value: row.value ?? "Unavailable",
    apiField: row.apiField,
    note: row.unavailableReason ?? "",
  }));
  return toCsv(rows, EXECUTIVE_KPI_CSV_COLUMNS);
}
