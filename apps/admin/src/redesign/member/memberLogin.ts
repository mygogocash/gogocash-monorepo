import { trackingLinkSourceLabel } from "@/lib/trackingLinkSource";
import type { TrackingLinkRow } from "@/types/adminModules";

import { EMPTY_VALUE, formatDateTimeParts } from "../format";

/**
 * Board 7A, "Login and tracking history" (MemberC, login view): the brand
 * links the member opened from Shop Now (#2882). The sign-ins above them come
 * from the sign-in log (`@/lib/memberSignIns`, #3478).
 */

export type TrackingLine = {
  id: string;
  source: string;
  shop: string;
  clicks: string;
  link: string;
  created: { date: string; time: string };
  updated: { date: string; time: string };
};

export function trackingLines(
  rows: readonly TrackingLinkRow[],
): TrackingLine[] {
  return rows.map((row) => ({
    id: row.id,
    source: trackingLinkSourceLabel(row.source) || EMPTY_VALUE,
    shop: row.offerName.trim(),
    clicks: String(row.clicks),
    link: row.deeplink.trim() || EMPTY_VALUE,
    created: formatDateTimeParts(row.createDate),
    updated: formatDateTimeParts(row.updateDate),
  }));
}
