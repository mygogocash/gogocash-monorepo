import type {
  BottomNav4Destination,
  CustomerShell,
  GolinkFeatureState,
  CountryRecord,
  HomeLayoutModule,
  MobileNavDensity,
  QuestFeatureState,
  WithdrawMarket,
} from "@gogocash/contracts";
import type {
  AppChromeView,
  ProductAccessProduct,
  ProductAccessMode,
  ProductAccessView,
  ProductAccessGrantsView,
  HomeLayoutView,
  MarketAvailabilityView,
} from "@/lib/api/client/types";
import { AdminUsersApi } from "@/lib/api/client/adminUsers";

export class MarketsApi extends AdminUsersApi {
  // Market availability (#1898): which markets are open, and whether each one's
  // payouts are running. These were environment variables until the source of
  // truth moved into Mongo, which is why there is no older client method here.
  async getMarketAvailability(token?: string): Promise<MarketAvailabilityView> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<MarketAvailabilityView>("/admin/market-availability", {
      method: "GET",
      headers,
    });
  }

  /**
   * Change one market. Both flags are optional so the brake can be pulled
   * without restating the launch state; the API refuses a body naming neither.
   */
  async updateMarketAvailability(
    input: {
      market: string;
      launched?: boolean;
      withdrawalsEnabled?: boolean;
    },
    token?: string,
  ): Promise<MarketAvailabilityView> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<MarketAvailabilityView>("/admin/market-availability", {
      method: "PATCH",
      headers,
      body: JSON.stringify(input),
    });
  }

  async getProductAccess(token?: string): Promise<ProductAccessView> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<ProductAccessView>("/admin/product-access", {
      method: "GET",
      headers,
    });
  }

  async updateProductAccessMode(
    product: ProductAccessProduct,
    mode: ProductAccessMode,
    token?: string,
  ): Promise<{ product: ProductAccessProduct; mode: ProductAccessMode }> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request(`/admin/product-access/${product}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ mode }),
    });
  }

  async getProductAccessGrants(
    product: ProductAccessProduct,
    q?: string,
    token?: string,
  ): Promise<ProductAccessGrantsView> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const suffix = q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : "";
    return this.request<ProductAccessGrantsView>(
      `/admin/product-access/${product}/grants${suffix}`,
      { method: "GET", headers },
    );
  }

  async addProductAccessGrant(
    product: ProductAccessProduct,
    userId: string,
    token?: string,
  ): Promise<{ product: ProductAccessProduct; user_id: string }> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request(`/admin/product-access/${product}/grants`, {
      method: "POST",
      headers,
      body: JSON.stringify({ user_id: userId }),
    });
  }

  async removeProductAccessGrant(
    product: ProductAccessProduct,
    userId: string,
    token?: string,
  ): Promise<{ ok: true }> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request(`/admin/product-access/${product}/grants/${userId}`, {
      method: "DELETE",
      headers,
    });
  }

  async getAppChrome(token?: string): Promise<AppChromeView> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<AppChromeView>("/admin/app-chrome", {
      method: "GET",
      headers,
    });
  }

  /**
   * Change one market's features, 4th tab, default density, and/or app
   * shell. One market per request so two operators editing VN and PH cannot
   * clobber each other.
   */
  async updateAppChrome(
    input: {
      market: string;
      bottom_nav_4?: BottomNav4Destination;
      features?: {
        golink?: GolinkFeatureState;
        quest?: QuestFeatureState;
        gogopass?: "hidden" | "live";
        gototrack?: "hidden" | "live";
        referral?: "hidden" | "live";
        credit_score?: "hidden" | "live";
        missing_order?: "hidden" | "live";
        spend?: "hidden" | "live";
        compare?: "hidden" | "live";
        onboarding?: "hidden" | "live";
        welcome_v2?: "hidden" | "live";
        chat?: "hidden" | "live";
        support_chat?: "hidden" | "live";
      };
      feature_badges?: {
        golink?: "none" | "beta";
        quest?: "none" | "beta";
        gogopass?: "none" | "beta";
        gototrack?: "none" | "beta";
        referral?: "none" | "beta";
        credit_score?: "none" | "beta";
        missing_order?: "none" | "beta";
        spend?: "none" | "beta";
        compare?: "none" | "beta";
        onboarding?: "none" | "beta";
        welcome_v2?: "none" | "beta";
      };
      mobile_density?: MobileNavDensity;
      customer_shell?: CustomerShell;
    },
    token?: string,
  ): Promise<AppChromeView> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<AppChromeView>("/admin/app-chrome", {
      method: "PATCH",
      headers,
      body: JSON.stringify(input),
    });
  }

  async getHomeLayout(market: string, token?: string): Promise<HomeLayoutView> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<HomeLayoutView>(
      `/admin/home-layout?market=${encodeURIComponent(market)}`,
      {
        method: "GET",
        headers,
      },
    );
  }

  async listCountries(token?: string): Promise<{ countries: CountryRecord[] }> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<{ countries: CountryRecord[] }>("/admin/countries", {
      method: "GET",
      headers,
    });
  }

  async createCountry(
    input: CountryRecord,
    token?: string,
  ): Promise<{ countries: CountryRecord[] }> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<{ countries: CountryRecord[] }>("/admin/countries", {
      method: "POST",
      headers,
      body: JSON.stringify(input),
    });
  }

  async saveHomeLayout(
    input: { market: WithdrawMarket; modules: HomeLayoutModule[] },
    token?: string,
  ): Promise<HomeLayoutView> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<HomeLayoutView>("/admin/home-layout", {
      method: "PUT",
      headers,
      body: JSON.stringify(input),
    });
  }
}
