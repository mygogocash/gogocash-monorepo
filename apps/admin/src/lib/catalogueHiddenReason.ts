/**
 * #3112 S1: why a hidden brand was hidden, as the tracking-health list shows
 * it. The API sends the reason, who and when only while the brand is hidden;
 * a brand hidden before #3112 has no saved reason.
 */
export type CatalogueHiddenReasonFields = {
  partner_availability?: string;
  hidden_reason?: string | null;
  hidden_at?: string | null;
  hidden_by_type?: "admin" | "system" | null;
  hidden_by_label?: string | null;
};

const REASON_TEXT: Record<string, string> = {
  partner_dropped: "The partner no longer lists it",
  link_paused: "Its link reaches a pause page",
  mint_failures: "Its shopping links kept failing",
};

function utcDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const min = String(d.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`;
}

/**
 * "The partner no longer lists it · Involve catalogue sync · 2026-10-01 05:00
 * UTC", "No reason saved" for a hidden brand from before #3112, or null when
 * the brand is not hidden.
 */
export function catalogueHiddenReasonText(
  row: CatalogueHiddenReasonFields,
): string | null {
  if (row.partner_availability !== "unavailable") return null;
  const reason = row.hidden_reason ? REASON_TEXT[row.hidden_reason] : null;
  if (!reason) return "No reason saved";
  const by = row.hidden_by_label?.trim() || null;
  const at = utcDate(row.hidden_at);
  return [reason, by, at].filter(Boolean).join(" · ");
}
