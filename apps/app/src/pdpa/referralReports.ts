import { getSharedMobileApiClient } from "@mobile/api/sharedClient";

/**
 * Every missing-friend report this member has sent, newest first.
 *
 * EACH WITH ITS OUTCOME (owner decision 2026-10-18, #3672): `pending` while a
 * person checks it, then `approved` or `not_found`. A report is no longer
 * credited on the spot.
 *
 * `masked` is the only form of the detail that exists — `friend•••`,
 * `081•••5678`. The typed value is never stored, so it cannot be read back
 * here or anywhere else.
 */

export type ReferralReport = {
  /** ISO day the report was sent, or null when the server had none. */
  at: string | null;
  masked: string;
  status: string;
};

/**
 * Typed from the real client's own `get`, for the reason the claim poster is:
 * the first pass at that one invented a `{ data }` wrapper the client has never
 * returned, and a test built on the same invention agreed with it.
 */
export type ReferralReportReader = Pick<
  ReturnType<typeof getSharedMobileApiClient> extends Promise<infer C>
    ? NonNullable<C>
    : never,
  "get"
>;

function reportOf(value: unknown): ReferralReport | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const masked = typeof row.masked === "string" ? row.masked : "";
  // A row with nothing to show is not a row. It would render as an empty
  // line the member cannot tell apart from any other.
  if (!masked) return null;
  return {
    at: typeof row.at === "string" ? row.at : null,
    masked,
    status: typeof row.status === "string" ? row.status : "",
  };
}

export async function fetchReferralReports(
  apiUrl: string | null | undefined,
  client?: ReferralReportReader,
): Promise<ReferralReport[]> {
  try {
    const api = client ?? (await getSharedMobileApiClient(apiUrl ?? ""));
    if (!api) return [];

    const body = await api.get<{ reports?: unknown }>("/user/referral-claim");
    const rows = Array.isArray(body?.reports) ? body.reports : [];
    return rows.map(reportOf).filter((row): row is ReferralReport => row !== null);
  } catch {
    // The list is a record of past attempts, not the page's reason for being.
    // An empty list reads as "nothing to show"; an error here would take the
    // form down with it.
    return [];
  }
}
