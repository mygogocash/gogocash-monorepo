import { trackingLinkSourceLabel } from "@/lib/trackingLinkSource";
import { formatDateTimeLine } from "@/redesign/format";
import type { TrackingLinkRow } from "@/types/adminModules";

export type TrackingLinkListRow = {
  id: string;
  userId: string;
  email: string;
  shop: string;
  partner: string;
  clicks: number;
  madeLine: string;
  deeplink: string;
  lastUsedLine: string;
  createDate: string;
  lastClickAt: string;
};

export function buildTrackingLinkListRow(
  row: TrackingLinkRow,
): TrackingLinkListRow {
  return {
    id: row.id,
    userId: row.userId,
    email: row.email,
    shop: row.offerName || (row.offerId != null ? `Offer ${row.offerId}` : "—"),
    partner: trackingLinkSourceLabel(row.source),
    clicks: row.clicks,
    madeLine: formatDateTimeLine(row.createDate),
    deeplink: row.deeplink,
    lastUsedLine: row.lastClickAt
      ? formatDateTimeLine(row.lastClickAt)
      : "Not used yet",
    createDate: row.createDate,
    lastClickAt: row.lastClickAt,
  };
}

/** `/ops-search?q=<User ID>` — Find linked records (#4424). */
export function linkedRecordsHref(userId: string): string {
  return `/ops-search?q=${encodeURIComponent(userId.trim())}`;
}
