import { ApiError, Offer, OffersQuery, OffersResponse } from "@/types/api";
import { friendlyStatusMessage } from "@/lib/getApiErrorMessage";
import { multipartPostConfig } from "@/lib/multipartFormHeaders";
import type { InvolveOfferImportResult } from "@/lib/api/client/types";
import { DashboardApi } from "@/lib/api/client/dashboard";

export class OffersApi extends DashboardApi {
  // Offer Management (from /offer endpoint)
  async getOffers(query: OffersQuery = {}): Promise<OffersResponse> {
    // Build query parameters
    const params = new URLSearchParams();
    if (query.search) params.append("search", query.search);
    if (query.limit) params.append("limit", query.limit.toString());
    if (query.page) params.append("page", query.page.toString());
    if (query.category) params.append("category", query.category);
    if (query.status) params.append("status", query.status);
    if (query.type) params.append("type", query.type);
    if (query.country) params.append("country", query.country);
    // #1890 — launch-market scope. Composes with `country` as an AND; the API
    // resolves market membership from `countries_iso` and keeps
    // International/Global brands visible in every market.
    if (query.market) params.append("market", query.market);

    const queryString = params.toString();
    const endpoint = queryString
      ? `/offer/admin?${queryString}`
      : "/offer/admin";

    return this.request<OffersResponse>(endpoint, {
      method: "GET",
    });
  }

  async patchOfferCountryMembership(
    offerId: string,
    input: { market: string; op: "add" | "remove" },
  ): Promise<{ countries_iso: string[] }> {
    return this.request<{ countries_iso: string[] }>(
      `/admin/offer/${encodeURIComponent(offerId)}/country-membership`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  }

  /**
   * Logo and/or cover of one link (`PATCH /admin/update-offer/:id`), the same
   * save as the link's Logos & media section.
   */
  async uploadOfferMedia(
    offerId: string,
    files: { logo: File | null; banner: File | null },
  ): Promise<void> {
    const formData = new FormData();
    if (files.logo) formData.append("logo_desktop", files.logo);
    if (files.banner) formData.append("banner", files.banner);
    const axios = await import("axios");
    try {
      await axios.default.patch(
        `${this.getBaseURL()}/admin/update-offer/${encodeURIComponent(offerId)}`,
        formData,
        multipartPostConfig({ headers: { Accept: "application/json" } }),
      );
    } catch (err) {
      if (axios.isAxiosError(err)) {
        const data = err.response?.data as { message?: string } | undefined;
        throw {
          message:
            data?.message ||
            (err.response
              ? friendlyStatusMessage(err.response.status)
              : "Couldn't reach the server. Check your connection and try again."),
          status: err.response?.status ?? 0,
        } satisfies ApiError;
      }
      throw err;
    }
  }

  /**
   * Approve an offer awaiting review. `POST /admin/offer/:id/approve`,
   * `@Roles('approver')`. Pending offers are listed via
   * `getOffers({ status: "pending_review" })`.
   *
   * #3112: `cashbackAllowed` is the "Partner allows cashback" answer, saved
   * with the approval. The API refuses (409) to approve an unanswered offer.
   */
  async approveOffer(id: string, cashbackAllowed?: boolean): Promise<unknown> {
    return this.request<unknown>(
      `/admin/offer/${encodeURIComponent(id)}/approve`,
      {
        method: "POST",
        ...(typeof cashbackAllowed === "boolean"
          ? { body: JSON.stringify({ cashback_allowed: cashbackAllowed }) }
          : {}),
      },
    );
  }

  /** Reject an offer awaiting review. `POST /admin/offer/:id/reject`. */
  async rejectOffer(id: string, reason: string): Promise<unknown> {
    return this.request<unknown>(
      `/admin/offer/${encodeURIComponent(id)}/reject`,
      { method: "POST", body: JSON.stringify({ reason: reason.trim() }) },
    );
  }

  async getOffer(offerId: string): Promise<Offer> {
    return this.request<Offer>(`/offer/${offerId}`, {
      method: "GET",
    });
  }

  async updateListOffer(token?: string): Promise<Offer[]> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<Offer[]>(`/involve`, {
      method: "GET",
      headers,
    });
  }

  /**
   * #2885 — bring ONE Involve-approved brand into admin as a review draft.
   * `POST /involve/import-offer`, superadmin. Insert-only: a brand admin
   * already has comes back as `already_in_admin`, untouched.
   */
  async importInvolveOffer(offerId: number): Promise<InvolveOfferImportResult> {
    return this.request<InvolveOfferImportResult>(`/involve/import-offer`, {
      method: "POST",
      body: JSON.stringify({ offer_id: offerId }),
    });
  }

  // No generic updateOffer here on purpose. The old one sent PUT /offer/:id,
  // a route the API has never served (offer edits are PATCH
  // /admin/update-offer/:id, superadmin, multipart) — it 404ed for years and
  // nothing noticed because nothing called it. See OFFERS_API.md "Update Offer".

  async deleteOffer(
    offerId: string,
    token?: string,
  ): Promise<{ message: string }> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<{ message: string }>(`/offer/${offerId}`, {
      method: "DELETE",
      headers,
    });
  }
}
