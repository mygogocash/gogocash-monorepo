import client from "@/lib/axios/client";

/*
 * #3130 slice C — orders with no member tag, counted per shop per Bangkok ISO
 * week (`GET /admin/untagged-orders/weekly`, HQ only). Counts and shop names
 * only: the API never sends an order number or a member id, and this mapper
 * keeps nothing else either.
 */

export type UntaggedWeek = {
  week: string;
  /** Monday, yyyy-mm-dd on the Bangkok calendar. */
  startsOn: string;
  /** Sunday, yyyy-mm-dd on the Bangkok calendar. */
  endsOn: string;
  total: number;
  /** The current week, not over yet. */
  inProgress: boolean;
};

export type UntaggedShopWeek = {
  week: string;
  network: string;
  offerId: number;
  shop: string;
  count: number;
  previousCount: number;
  /** Brand page id when the server sent one (#4201); null while waiting. */
  brandPageId: string | null;
};

export type UntaggedOrdersReport = {
  /** Alert level per shop per week; null when the API did not say. */
  threshold: number | null;
  alertEnabled: boolean;
  weeks: UntaggedWeek[];
  rows: UntaggedShopWeek[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null;
}

export async function getUntaggedOrdersWeekly(): Promise<UntaggedOrdersReport> {
  const { data } = await client.get<unknown>("/admin/untagged-orders/weekly");
  const body = isRecord(data) ? data : {};
  const weeks = (Array.isArray(body.weeks) ? body.weeks : []).flatMap(
    (value): UntaggedWeek[] => {
      if (!isRecord(value)) return [];
      const total = count(value.total);
      if (
        typeof value.week !== "string" ||
        typeof value.starts_on !== "string" ||
        typeof value.ends_on !== "string" ||
        total === null
      ) {
        return [];
      }
      return [
        {
          week: value.week,
          startsOn: value.starts_on,
          endsOn: value.ends_on,
          total,
          inProgress: value.in_progress === true,
        },
      ];
    },
  );
  const rows = (Array.isArray(body.rows) ? body.rows : []).flatMap(
    (value): UntaggedShopWeek[] => {
      if (!isRecord(value)) return [];
      const rowCount = count(value.count);
      if (typeof value.week !== "string" || rowCount === null) return [];
      const brandPageId =
        typeof value.brand_page_id === "string" && value.brand_page_id.trim()
          ? value.brand_page_id.trim()
          : null;
      return [
        {
          week: value.week,
          network: String(value.network ?? ""),
          offerId: Number(value.offer_id ?? 0),
          shop: String(value.shop ?? ""),
          count: rowCount,
          previousCount: count(value.previous_count) ?? 0,
          brandPageId,
        },
      ];
    },
  );
  const threshold = count(body.threshold);
  return {
    threshold: threshold && threshold > 0 ? threshold : null,
    alertEnabled: body.alert_enabled === true,
    weeks,
    rows,
  };
}
