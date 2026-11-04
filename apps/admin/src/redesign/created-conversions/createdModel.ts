/**
 * Created conversions redesign helpers (tab 21, #4206). Maps the classic
 * `/admin/created-conversions` row into board words — status in sentence case,
 * the admin note, member user id. Read only.
 */
import type { DataConversion } from "@/types/api";
import { canonicalConversionStatus } from "@/lib/conversionStatus";

import type { StatusName, StatusTone } from "../ui/statusTones";

export type CreatedStatusPill =
  | { kind: "named"; status: StatusName }
  | { kind: "free"; label: string; tone: StatusTone };

/** Board status words from the stored conversion_status. */
export function createdStatusPill(
  conversionStatus: string | null | undefined,
): CreatedStatusPill {
  const status = canonicalConversionStatus(conversionStatus);
  switch (status) {
    case "approved":
      return { kind: "named", status: "Approved" };
    case "pending":
      return { kind: "named", status: "Pending" };
    case "rejected":
      return { kind: "named", status: "Rejected" };
    case "":
      return { kind: "free", label: "—", tone: "neutral" };
    default: {
      const label =
        status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, " ");
      return { kind: "free", label, tone: "neutral" };
    }
  }
}

/** The admin's note on the row (legacy quest reward or hand-added reason). */
export function createdNote(row: DataConversion): string {
  const note = row.affiliate_remarks ?? row.remark;
  if (typeof note === "string" && note.trim()) return note.trim();
  return "—";
}

/** Member user id for the mono Copy cell; never invent one. */
export function createdMemberUserId(row: DataConversion): string | null {
  if (typeof row.aff_sub1 === "string" && row.aff_sub1.trim()) {
    return row.aff_sub1.trim();
  }
  const id = row.user?._id;
  if (typeof id === "string" && id.trim()) return id.trim();
  return null;
}

/** Shop label on the board: offer name. */
export function createdShopName(row: DataConversion): string {
  const name = row.offer_name?.trim();
  return name || "—";
}
