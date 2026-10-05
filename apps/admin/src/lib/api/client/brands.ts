import type {
  BrandPageInfoInput,
  BrandPagesQuery,
  BrandPagesResponse,
  BrandPageView,
} from "@/types/brandPages";
import type {
  BrandGroupingApplyResult,
  BrandGroupingInput,
  BrandGroupingPreview,
  BrandGroupingRecord,
} from "@/types/brandGrouping";
import type { Paginated } from "@/types/adminModules";
import {
  ApiError,
  Offer,
  TopBrandConfigEntry,
  TopBrandsAdminResponse,
  SaveTopBrandsPayload,
  SaveTopBrandsResponse,
  LandingRailsAdminResponse,
  SaveLandingRailsPayload,
  SaveLandingRailsResponse,
} from "@/types/api";
import { friendlyStatusMessage } from "@/lib/getApiErrorMessage";
import { isStaticHostingClient } from "@/lib/isStaticHostingClient";
import { multipartPostConfig } from "@/lib/multipartFormHeaders";
import type {
  CanonicalBrand,
  AffiliateIntegrationCandidate,
  AffiliateIntegrationSyncResult,
  AttachAffiliateIntegrationInput,
} from "@/lib/api/client/types";
import { ShopLinksApi } from "@/lib/api/client/shopLinks";

export class BrandsApi extends ShopLinksApi {
  // Brand-country pages (Brands › country › brand › programmes).
  async getBrandPages(query: BrandPagesQuery): Promise<BrandPagesResponse> {
    const params = new URLSearchParams({ country: query.country });
    if (query.search) params.append("search", query.search);
    if (query.multi) params.append("multi", query.multi);
    if (query.status) params.append("status", query.status);
    if (query.page) params.append("page", String(query.page));
    if (query.limit) params.append("limit", String(query.limit));
    return this.request<BrandPagesResponse>(
      `/admin/brand-pages?${params.toString()}`,
      { method: "GET" },
    );
  }

  async getBrandPage(brandId: string, country: string): Promise<BrandPageView> {
    return this.request<BrandPageView>(
      `/admin/brand-pages/${encodeURIComponent(brandId)}/${encodeURIComponent(country)}`,
      { method: "GET" },
    );
  }

  async updateBrandPageInfo(
    brandId: string,
    country: string,
    input: BrandPageInfoInput,
  ): Promise<BrandPageView> {
    return this.request<BrandPageView>(
      `/admin/brand-pages/${encodeURIComponent(brandId)}/${encodeURIComponent(country)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  }

  async setBrandMainLink(
    brandId: string,
    country: string,
    offerId: string,
  ): Promise<BrandPageView> {
    return this.request<BrandPageView>(
      `/admin/brand-pages/${encodeURIComponent(brandId)}/${encodeURIComponent(country)}/main-link`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ offer_id: offerId }),
      },
    );
  }

  /**
   * Enabled brands from every market (`GET /brand` with no country), so a
   * link can join a brand that has no links in its own market yet (#2875).
   */
  async listBrands(
    query: { search?: string; limit?: number } = {},
  ): Promise<Paginated<CanonicalBrand>> {
    const params = new URLSearchParams();
    if (query.search) params.append("search", query.search);
    if (query.limit) params.append("limit", String(query.limit));
    const suffix = params.toString() ? `?${params.toString()}` : "";
    return this.request<Paginated<CanonicalBrand>>(`/brand${suffix}`, {
      method: "GET",
    });
  }

  // Group links into a brand (#2875): preview, apply, undo. Superadmin only.
  async previewBrandGrouping(
    input: BrandGroupingInput,
  ): Promise<BrandGroupingPreview> {
    return this.request<BrandGroupingPreview>(`/admin/brand-grouping/preview`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  /** `requestId` makes a retried Apply return the first result. */
  async applyBrandGrouping(
    input: BrandGroupingInput,
    requestId: string,
    planHash?: string,
  ): Promise<BrandGroupingApplyResult> {
    return this.request<BrandGroupingApplyResult>(`/admin/brand-grouping`, {
      method: "POST",
      body: JSON.stringify({
        ...input,
        request_id: requestId,
        ...(planHash ? { plan_hash: planHash } : {}),
      }),
    });
  }

  async undoBrandGrouping(
    groupingId: string,
  ): Promise<{ grouping: BrandGroupingRecord }> {
    return this.request<{ grouping: BrandGroupingRecord }>(
      `/admin/brand-grouping/${encodeURIComponent(groupingId)}/undo`,
      { method: "POST" },
    );
  }

  /**
   * Delete (switch off) a brand. The API refuses with a 409
   * `BRAND_DELETE_BLOCKED` while the brand still has links or an active
   * grouping; `force` (superadmin only) deletes anyway and is audited (#2875).
   */
  async deleteBrand(
    brandId: string,
    options: { force?: boolean } = {},
  ): Promise<{ id: string; disabled: true; forced?: true }> {
    const query = options.force ? "?force=true" : "";
    return this.request<{ id: string; disabled: true; forced?: true }>(
      `/brand/${encodeURIComponent(brandId)}${query}`,
      { method: "DELETE" },
    );
  }

  /**
   * What deleting this brand would cost without blocking it (#2875): e.g.
   * an applied grouping that moved links out of it can no longer put them
   * back. Shown before the delete is confirmed.
   */
  async getBrandDeleteWarnings(
    brandId: string,
  ): Promise<{ warnings: string[] }> {
    return this.request<{ warnings: string[] }>(
      `/brand/${encodeURIComponent(brandId)}/delete-warnings`,
      { method: "GET" },
    );
  }

  async listBrandGroupings(
    country: string,
  ): Promise<{ data: BrandGroupingRecord[] }> {
    const params = new URLSearchParams({ country, limit: "20" });
    return this.request<{ data: BrandGroupingRecord[] }>(
      `/admin/brand-grouping?${params.toString()}`,
      { method: "GET" },
    );
  }

  /**
   * One logo and/or cover for the whole brand (`POST /brand/:id/media`); the
   * app shows it on every link of the brand.
   */
  async uploadBrandMedia(
    brandId: string,
    files: { logo: File | null; banner: File | null },
  ): Promise<void> {
    if (typeof window !== "undefined" && isStaticHostingClient()) {
      throw {
        message:
          "Saving a logo or cover needs a connected GoGoCash API; static demo mode cannot upload media.",
        status: 503,
      } satisfies ApiError;
    }
    const formData = new FormData();
    if (files.logo) formData.append("logo", files.logo);
    if (files.banner) formData.append("banner", files.banner);
    const axios = await import("axios");
    try {
      await axios.default.post(
        `${this.getBaseURL()}/brand/${encodeURIComponent(brandId)}/media`,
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

  async getTopBrands(market?: string): Promise<TopBrandsAdminResponse> {
    const query = market ? `?market=${encodeURIComponent(market)}` : "";
    return this.request<TopBrandsAdminResponse>(`/admin/top-brands${query}`, {
      method: "GET",
    });
  }

  async saveTopBrands(
    payload: SaveTopBrandsPayload | TopBrandConfigEntry[],
    market?: string,
  ): Promise<SaveTopBrandsResponse> {
    const body = Array.isArray(payload)
      ? { brands: payload }
      : {
          brandsDesktop: payload.brandsDesktop,
          brandsMobile: payload.brandsMobile,
          brands: payload.brandsDesktop,
        };
    const query = market ? `?market=${encodeURIComponent(market)}` : "";
    return this.request<SaveTopBrandsResponse>(`/admin/top-brands${query}`, {
      method: "PUT",
      body: JSON.stringify(body),
    });
  }

  async getLandingRails(market?: string): Promise<LandingRailsAdminResponse> {
    const query = market ? `?market=${encodeURIComponent(market)}` : "";
    return this.request<LandingRailsAdminResponse>(
      `/admin/landing-rails${query}`,
      {
        method: "GET",
      },
    );
  }

  async saveLandingRails(
    payload: SaveLandingRailsPayload,
    market?: string,
  ): Promise<SaveLandingRailsResponse> {
    const query = market ? `?market=${encodeURIComponent(market)}` : "";
    return this.request<SaveLandingRailsResponse>(
      `/admin/landing-rails${query}`,
      {
        method: "PUT",
        body: JSON.stringify(payload),
      },
    );
  }

  /**
   * Registers a new brand/offer from affiliate tracking data, optional app link, and optional image assets.
   * Use `FormData`: text fields (brand_name, affiliate_network_id, …) plus optional files
   * `logo_desktop`, `logo_mobile`, `logo_circle`, `banner`, `banner_mobile` (same keys as offer edit).
   */
  async createBrandFromAffiliate(
    formData: FormData,
    token?: string,
  ): Promise<Offer> {
    const baseURL = this.getBaseURL();
    const endpoint = "/offer";
    const headers: Record<string, string> = { Accept: "application/json" };
    if (token && !(typeof window !== "undefined" && this.isRealApi)) {
      headers.Authorization = `Bearer ${token}`;
    }

    const formDataToMockBody = (fd: FormData): Record<string, string> => {
      const safeName = (name: string) => name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const bodyObj: Record<string, string> = {};
      let fileSeq = 0;
      for (const [key, value] of fd.entries()) {
        if (value instanceof File) {
          if (value.size === 0) continue;
          fileSeq += 1;
          bodyObj[key] =
            `uploads/offer/create/${key}/${Date.now()}-${fileSeq}-${safeName(value.name)}`;
        } else {
          bodyObj[key] = String(value);
        }
      }
      return bodyObj;
    };

    if (typeof window !== "undefined" && isStaticHostingClient()) {
      const { handleMockApiRequest } = await import("@/lib/mockApiCore");
      const body = formDataToMockBody(formData);
      const result = await handleMockApiRequest({
        method: "POST",
        path: ["offer"],
        searchParams: new URLSearchParams(),
        body,
      });
      if (result.status >= 400) {
        const data = result.body as { message?: string; errors?: unknown };
        const apiError: ApiError = {
          message: data?.message || friendlyStatusMessage(result.status),
          status: result.status,
          errors: data?.errors as ApiError["errors"],
        };
        throw apiError;
      }
      return result.body as Offer;
    }

    const axios = await import("axios");
    try {
      const response = await axios.default.post<Offer>(
        `${baseURL}${endpoint}`,
        formData,
        {
          headers,
        },
      );
      return response.data;
    } catch (err) {
      // Normalize to the same ApiError shape the rest of the client throws,
      // instead of leaking a raw AxiosError on this one endpoint.
      if (axios.isAxiosError(err)) {
        const data = err.response?.data as
          { message?: string; errors?: unknown } | undefined;
        // Prefer the backend message; otherwise friendly copy — status-aware
        // when a response arrived, connection copy when none did. Never leak
        // the raw axios error string ("Request failed with status code 403").
        const fallback = err.response
          ? friendlyStatusMessage(err.response.status)
          : "Couldn't reach the server. Check your connection and try again.";
        const apiError: ApiError = {
          message: data?.message || fallback,
          status: err.response?.status ?? 0,
          errors: data?.errors as ApiError["errors"],
        };
        throw apiError;
      }
      throw err;
    }
  }

  /**
   * Brand-owned creation path. The multipart request is sent through the
   * same-origin admin BFF in real deployments, keeping JWT credentials out of
   * browser JavaScript.
   */
  async createCanonicalBrand(formData: FormData): Promise<CanonicalBrand> {
    if (typeof window !== "undefined" && isStaticHostingClient()) {
      throw {
        message:
          "Brand-owned creation needs a connected GoGoCash API; static demo mode cannot upload R2 media.",
        status: 503,
      } satisfies ApiError;
    }
    const axios = await import("axios");
    try {
      const response = await axios.default.post<CanonicalBrand>(
        `${this.getBaseURL()}/brand`,
        formData,
        { headers: { Accept: "application/json" } },
      );
      return response.data;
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

  async getAffiliateIntegrationCandidates(
    source?: "involve" | "optimise" | "accesstrade" | "impact",
    search?: string,
  ): Promise<AffiliateIntegrationCandidate[]> {
    const params = new URLSearchParams();
    if (source) params.set("source", source);
    if (search?.trim()) params.set("search", search.trim());
    const suffix = params.toString() ? `?${params.toString()}` : "";
    return this.request<AffiliateIntegrationCandidate[]>(
      `/brand/integration-candidates${suffix}`,
      { method: "GET" },
    );
  }

  async attachAffiliateIntegration(
    brandId: string,
    input: AttachAffiliateIntegrationInput,
  ): Promise<Offer> {
    return this.request<Offer>(`/brand/${brandId}/integrations`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async syncAffiliateIntegration(
    brandId: string,
    integrationId: string,
  ): Promise<AffiliateIntegrationSyncResult> {
    return this.request<AffiliateIntegrationSyncResult>(
      `/brand/${brandId}/integrations/${integrationId}/sync`,
      { method: "POST" },
    );
  }
}
