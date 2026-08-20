/**
 * Offer approval queue — the first WRITE surface ported to native.
 *
 * Approving is what puts an offer in front of customers, and there is no undo
 * in the UI on either admin. Every call here therefore goes through
 * useConfirmedMutation at the screen, never directly.
 *
 * Both routes are @Roles('approver'). A viewer or support account gets 403 from
 * the API rather than a hidden button, which is the correct order: the server
 * decides, the UI only reflects it.
 */
import type { AdminApiClient } from "./client";
import {
  applyClampedMarket,
  type AdminCountrySet,
} from "@admin/auth/adminGeoScope";

export type PendingOffer = {
  _id: string;
  name?: string;
  brand_name?: string;
  status?: string;
  createdAt?: string;
  created_at?: string;
};

type OfferListResponse = { data?: PendingOffer[]; total?: number };

/**
 * Pending offers come from the LIST endpoint filtered by status, not from a
 * dedicated queue route — same as the web admin. There is no
 * GET /admin/offer/pending.
 */
export async function listPendingOffers(
  client: AdminApiClient,
  query: { page: number; pageSize: number; search: string },
  countrySet?: AdminCountrySet,
): Promise<{ rows: PendingOffer[]; total: number }> {
  const params = new URLSearchParams();
  params.set("status", "pending_review");
  params.set("page", String(query.page + 1));
  params.set("limit", String(query.pageSize));
  if (query.search.trim()) params.set("search", query.search.trim());
  // Same `/offer/admin` clamp as `listOffers`. Empty assignment → empty page,
  // not a silent worldwide queue.
  if (!applyClampedMarket(params, countrySet)) {
    return { rows: [], total: 0 };
  }

  const body = await client.request<OfferListResponse>(
    `/offer/admin?${params.toString()}`,
  );
  const rows = Array.isArray(body?.data) ? body.data : [];
  return { rows, total: Number(body?.total ?? rows.length) };
}

/** `POST /admin/offer/:id/approve`. Publishes the offer to customers. */
export async function approveOffer(
  client: AdminApiClient,
  id: string,
): Promise<void> {
  await client.request(`/admin/offer/${encodeURIComponent(id)}/approve`, {
    method: "POST",
  });
}

/**
 * `POST /admin/offer/:id/reject`. The reason is optional on the API and stays
 * optional here — requiring one in the UI would only produce "n/a".
 */
export async function rejectOffer(
  client: AdminApiClient,
  id: string,
  reason?: string,
): Promise<void> {
  const trimmed = reason?.trim();
  await client.request(`/admin/offer/${encodeURIComponent(id)}/reject`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(trimmed ? { reason: trimmed } : {}),
  });
}

/** What the confirmation says. Exported so a test can pin the wording. */
export function describeOfferDecision(
  decision: "approve" | "reject",
  offer: PendingOffer,
): string {
  const label = offer.name?.trim() || offer._id;
  const brand = offer.brand_name?.trim();
  const subject = brand ? `${label} (${brand})` : label;
  return decision === "approve"
    ? `Publish ${subject} to customers`
    : `Reject ${subject}`;
}
