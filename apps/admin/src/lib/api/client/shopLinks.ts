import type {
  ShopLink,
  ShopLinkInput,
  ShopLinkPatch,
  ShopLinkProgrammeOption,
  ShopLinksQuery,
  ShopLinksResponse,
  ShopMarketplace,
  XtraImportPreview,
  XtraImportResult,
} from "@/types/shopLinks";
import { OffersApi } from "@/lib/api/client/offers";

export class ShopLinksApi extends OffersApi {
  // Shops inside Shopee / Lazada (#2835).
  async getShopLinks(query: ShopLinksQuery): Promise<ShopLinksResponse> {
    const params = new URLSearchParams();
    if (query.marketplace) params.append("marketplace", query.marketplace);
    if (query.country) params.append("country", query.country);
    if (query.search) params.append("search", query.search);
    if (query.enabled) params.append("enabled", query.enabled);
    if (query.page) params.append("page", String(query.page));
    if (query.limit) params.append("limit", String(query.limit));
    const qs = params.toString();
    return this.request<ShopLinksResponse>(
      `/admin/shop-links${qs ? `?${qs}` : ""}`,
      { method: "GET" },
    );
  }

  async getShopLinkProgrammes(
    marketplace: ShopMarketplace,
    country: string,
  ): Promise<{ data: ShopLinkProgrammeOption[] }> {
    const params = new URLSearchParams({ marketplace, country });
    return this.request<{ data: ShopLinkProgrammeOption[] }>(
      `/admin/shop-links/programmes?${params.toString()}`,
      { method: "GET" },
    );
  }

  async createShopLink(input: ShopLinkInput): Promise<ShopLink> {
    return this.request<ShopLink>("/admin/shop-links", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  }

  async updateShopLink(id: string, patch: ShopLinkPatch): Promise<ShopLink> {
    return this.request<ShopLink>(
      `/admin/shop-links/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      },
    );
  }

  /** What an Xtra import would create, update and skip. Writes nothing. */
  async previewXtraImport(country: string): Promise<XtraImportPreview> {
    return this.request<XtraImportPreview>(
      "/admin/shop-links/xtra-import/preview",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ country }),
      },
    );
  }

  /** Applies the previewed import; the API refuses if the plan changed. */
  async applyXtraImport(
    country: string,
    planHash: string,
  ): Promise<XtraImportResult> {
    return this.request<XtraImportResult>("/admin/shop-links/xtra-import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ country, plan_hash: planHash, confirm: true }),
    });
  }
}
