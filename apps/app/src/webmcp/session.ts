import { useSyncExternalStore } from "react";

import {
  catalogShopToToolCard,
  filterCatalogShops,
  matchShop,
  type CatalogSearchPort,
  type CatalogSearchQuery,
  type CatalogShop,
  type MatchOk,
  type MatchResult,
} from "./catalog";

const BASE_TOOLS = [
  "search_offers",
  "filter_catalog",
  "show_offer",
  "match_shop",
] as const;

const GUESSED_IDS =
  "Activation requires shopId from the current match_shop. Re-match instead of guessing.";

export type WebMcpSnapshot = {
  confirmedShopId: string | null;
  filter: CatalogSearchQuery;
  filterEpoch: number;
  highlightedShopId: string | null;
  lastMatch: MatchOk | null;
  mintedShopId: string | null;
  navigationHref: string | null;
  pendingConfirm: MatchOk | null;
  registeredToolNames: readonly string[];
  visible: readonly CatalogShop[];
};

export class WebMcpSession {
  private checkoutOpener: (() => void) | null = null;
  private confirmedShopId: string | null = null;
  private filter: CatalogSearchQuery = {};
  private filterEpoch = 0;
  private highlightedShopId: string | null = null;
  private lastMatch: MatchOk | null = null;
  private listeners = new Set<() => void>();
  private localShops: CatalogShop[] = [];
  private mintedShopId: string | null = null;
  private navigationHref: string | null = null;
  private pendingConfirm: MatchOk | null = null;
  private searchPort: CatalogSearchPort | null = null;
  private snapshot: WebMcpSnapshot;
  private visible: CatalogShop[] = [];

  constructor(shops: readonly CatalogShop[] = []) {
    this.localShops = [...shops];
    this.visible = [...shops];
    this.snapshot = this.buildSnapshot();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = () => this.snapshot;

  notify = () => this.emit();

  setSearchPort(port: CatalogSearchPort | null) {
    this.searchPort = port;
  }

  setLocalShops(shops: readonly CatalogShop[]) {
    this.localShops = [...shops];
  }

  setCheckoutOpener(opener: (() => void) | null) {
    this.checkoutOpener = opener;
  }

  registeredToolNames(): string[] {
    const names: string[] = [...BASE_TOOLS];
    if (this.lastMatch) names.push("stage_activate");
    if (this.mintedShopId) names.push("open_tracked_checkout");
    return names;
  }

  async searchOffers(input: CatalogSearchQuery = {}) {
    return this.filterCatalog(input);
  }

  async filterCatalog(input: CatalogSearchQuery = {}) {
    this.filter = {
      query: input.query,
      category: input.category,
      sort: input.sort,
    };
    this.filterEpoch += 1;
    const fetched = this.searchPort
      ? await this.searchPort.search(this.filter)
      : filterCatalogShops(this.localShops, this.filter);
    this.visible = [...fetched];
    this.emit();
    return {
      visibleCount: this.visible.length,
      shops: this.visible.map(catalogShopToToolCard),
    };
  }

  showOffer(input: { shopId?: string; shopHint?: string }) {
    const pool = this.catalogPool();
    const resolved = matchShop(pool, input);
    if (!resolved.ok) {
      return { ok: false as const, reason: "Offer is not on the current grid." };
    }
    const onGrid = this.visible.some((shop) => shop.id === resolved.shopId);
    if (this.visible.length > 0 && !onGrid) {
      return { ok: false as const, reason: "Offer is not on the current grid." };
    }
    this.highlightedShopId = resolved.shopId;
    this.navigationHref = resolved.href;
    this.emit();
    return { ok: true as const, shopId: resolved.shopId, href: resolved.href };
  }

  matchShop(input: { shopId?: string; shopHint?: string }): MatchResult {
    const pool = this.catalogPool();
    const result = matchShop(pool, input);
    if (!result.ok) {
      this.lastMatch = null;
      this.pendingConfirm = null;
      this.emit();
      return result;
    }
    this.lastMatch = result;
    this.highlightedShopId = result.shopId;
    this.pendingConfirm = null;
    this.confirmedShopId = null;
    this.mintedShopId = null;
    this.emit();
    return result;
  }

  stageActivate(input: { shopId?: string }) {
    const shopId = input.shopId?.trim() ?? "";
    if (!this.lastMatch || !shopId || shopId !== this.lastMatch.shopId) {
      return { ok: false as const, reason: GUESSED_IDS };
    }
    this.pendingConfirm = this.lastMatch;
    this.navigationHref = this.lastMatch.href;
    this.mintedShopId = null;
    this.emit();
    return {
      ok: true as const,
      status: "awaiting_shopper_confirmation" as const,
      shopId: this.lastMatch.shopId,
      brand: this.lastMatch.brand,
      cashback: this.lastMatch.cashback,
    };
  }

  cancelStage() {
    this.pendingConfirm = null;
    this.emit();
  }

  confirmActivate(shopId: string) {
    if (!this.pendingConfirm || this.pendingConfirm.shopId !== shopId) {
      return { ok: false as const, reason: "Nothing is staged for this shop." };
    }
    this.confirmedShopId = shopId;
    this.pendingConfirm = null;
    this.emit();
    return { ok: true as const, shopId };
  }

  isConfirmed(shopId: string): boolean {
    return this.confirmedShopId === shopId;
  }

  markMinted(shopId: string) {
    if (this.confirmedShopId !== shopId) return;
    this.mintedShopId = shopId;
    this.emit();
  }

  openTrackedCheckout() {
    if (!this.mintedShopId) {
      return {
        ok: false as const,
        reason:
          "No minted checkout yet. The shopper must confirm Activate first.",
      };
    }
    this.checkoutOpener?.();
    this.emit();
    return { ok: true as const, shopId: this.mintedShopId };
  }

  clearNavigation() {
    if (this.navigationHref == null) return;
    this.navigationHref = null;
    this.emit();
  }

  private catalogPool(): readonly CatalogShop[] {
    // After a filter, the grid (even empty) is the only legal match pool.
    // Falling back to localShops here would let the agent bind a stall the
    // shopper can no longer see.
    if (this.filterEpoch > 0) return this.visible;
    return this.visible.length > 0 ? this.visible : this.localShops;
  }

  private emit() {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) listener();
  }

  private buildSnapshot(): WebMcpSnapshot {
    return {
      confirmedShopId: this.confirmedShopId,
      filter: this.filter,
      filterEpoch: this.filterEpoch,
      highlightedShopId: this.highlightedShopId,
      lastMatch: this.lastMatch,
      mintedShopId: this.mintedShopId,
      navigationHref: this.navigationHref,
      pendingConfirm: this.pendingConfirm,
      registeredToolNames: this.registeredToolNames(),
      visible: this.visible,
    };
  }
}

let instance = new WebMcpSession();

export function getWebMcpSession(): WebMcpSession {
  return instance;
}

export function resetWebMcpSessionForTests(
  shops: readonly CatalogShop[] = [],
): WebMcpSession {
  instance = new WebMcpSession(shops);
  return instance;
}

export function useWebMcpSnapshot(): WebMcpSnapshot {
  return useSyncExternalStore(
    instance.subscribe,
    instance.getSnapshot,
    instance.getSnapshot,
  );
}
