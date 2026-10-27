/**
 * Affiliate provider seam.
 *
 * GoGoCash integrates several affiliate networks (Involve Asia, Optimise,
 * Accesstrade, and Impact skeleton). This port is the ONE narrow surface every
 * network module implements so callers (offer sync cron, admin commission
 * refresh, deeplink minting) never `import` a concrete network service.
 *
 * The port is deliberately minimal. It covers exactly the three cross-network
 * operations that already have callers today:
 *   - offer catalogue sync   (syncOffers)
 *   - tracking-link minting   (mintTrackingLink)
 *   - single-offer refresh    (refreshOffer, for the admin commission fetch)
 *
 * DELIBERATELY OUT OF THE PORT: conversion pulls (the periodic "fetch new
 * conversions from the network" jobs). Those are NOT part of this interface on
 * purpose:
 *   1. Module cycle — the Involve conversion pull lives in
 *      withdraw/cronjob/job.service.ts (JobService), and WithdrawModule is a
 *      heavy money-path module. Pulling that behind this port would drag the
 *      affiliate seam into the withdraw/point graph and create an import cycle.
 *   2. Money-path stability — conversions feed cashback balances, points and
 *      withdrawals. That code is load-bearing and already tested where it
 *      lives; it must stay in withdraw/cronjob/job.service.ts, untouched by
 *      this refactor. Each network module owns its own conversion cron.
 */

/** Affiliate network an offer / deeplink / conversion originated from. */
export type NetworkSource = 'involve' | 'optimise' | 'accesstrade' | 'impact';

/**
 * The narrow port each affiliate network adapter implements. Callers depend on
 * this interface (resolved via {@link AffiliateProviderRegistry}) rather than on
 * any concrete network service.
 */
export interface AffiliateNetworkProvider {
  /** Network this adapter speaks for. Stable, used as the registry key. */
  readonly source: NetworkSource;

  /**
   * Whether the network is wired up in this environment (credentials present).
   * Callers check this before dispatching — a provider can be registered but
   * disabled (secret unset), in which case it is skipped.
   */
  isEnabled(): boolean;

  /**
   * #3111 — true when this network can tag a link with the member only
   * through a landing page (AccessTrade: its custom creative carries the
   * member's uid in `subIds`, its no-destination quicklink carries nothing).
   * A general click-out is then minted with the shop's home page from its
   * reviewed merchant domains, and refused when the offer has none. Absent
   * means the network tags every link it mints, with or without a page.
   */
  readonly memberTagNeedsLandingUrl?: boolean;

  /**
   * Pull the network's offer catalogue and upsert it into the local store.
   * @returns the number of offers upserted this run.
   */
  syncOffers(options?: CatalogueSyncOptions): Promise<{ upserted: number }>;

  /**
   * Mint (or reuse) a user-scoped tracking deeplink for an offer.
   * @returns the tracking deeplink URL, normalized to `{ deeplink }`.
   */
  mintTrackingLink(req: {
    userId: string;
    offerId: number;
    merchantId: number;
    targetUrl?: string;
    /**
     * #3054: true when `targetUrl` is the offer's Shop now page. A network keeps
     * such a mint out of its own failure bookkeeping (Involve's brand mint circuit
     * and its tracking relink). Absent for every other mint.
     */
    shopNowPage?: boolean;
  }): Promise<{ deeplink: string }>;

  /**
   * Whether a safe provider response belongs to this network. Provider-owned
   * redirect hosts do not always equal the catalog campaign URL, so this
   * contract keeps the reviewed authority policy inside the adapter.
   */
  isTrustedTrackingLink(deeplink: string, offerTrackingLink: unknown): boolean;

  /**
   * #1331 — read an ALREADY-minted link for this user+offer from the adapter's
   * durable cache, without contacting the network. Backs the non-blocking mint
   * poll: `POST /affiliate/tracking-link` may answer 202 "pending" while the
   * mint runs on, and the client polls this until the link is ready.
   *
   * Contract: observe only. An implementation MUST NOT call the provider, start
   * or advance a mint reservation, or record a click — a poll runs many times
   * per click-out. Returns `null` for "not minted yet", which the caller reports
   * as still-pending rather than as a failure.
   *
   * OPTIONAL on purpose: only the networks whose mint can outlive the request
   * budget need it (Involve today). A provider without it simply never answers
   * 202, so its mint keeps the plain blocking contract.
   */
  readCachedTrackingLink?(req: {
    userId: string;
    offerId: number;
    merchantId: number;
    targetUrl?: string;
  }): Promise<{ deeplink: string } | null>;

  /**
   * #3054: the same observe-only read as `readCachedTrackingLink`, for the Shop
   * now page fallback: a member's cached link for a destination, served when a
   * page mint fails. It is deliberately NOT the poll contract. A provider that
   * has only this method never answers 202, so its mint keeps the blocking
   * contract it has today. Returns `null` when nothing is cached.
   *
   * `recordTap`, when present, appends the member's tap time to the served row
   * (best effort). Only a mint-path fallback calls it. The poll never does.
   */
  readCachedDestinationLink?(req: {
    userId: string;
    offerId: number;
    merchantId: number;
    targetUrl?: string;
  }): Promise<{ deeplink: string; recordTap?: () => void } | null>;

  /**
   * Live-refresh a single offer's commercial fields from the network and return
   * the patch to apply (commissions / tracking_link / commission_tracking), or
   * `null` when nothing changed. The caller persists the patch.
   *
   * By default a failed partner request also resolves `null`, so an outage and
   * a delisted offer look the same. Pass `surfaceRequestErrors: true` to have
   * the request failure thrown instead; `null` then means the partner answered
   * and had no confirmed commercial data for the offer (#2881).
   */
  refreshOffer(
    offer: Record<string, unknown>,
    options?: RefreshOfferOptions,
  ): Promise<Record<string, unknown> | null>;
}

export interface RefreshOfferOptions {
  /** Throw a failed partner request instead of resolving `null`. */
  surfaceRequestErrors?: boolean;
}

/** Options for a network service's single-offer lookup. */
/**
 * #3112 S3: how a catalogue sync run differs from the monthly one. Absent or
 * empty is the monthly sync, unchanged.
 */
export interface CatalogueSyncOptions {
  /**
   * Keep every stored programme's `max_cap` (a new programme is still seeded
   * with the partner's). The daily 05:00 run sets it: the withdraw balance
   * reads `max_cap` live, so refreshing it daily would change what members can
   * withdraw on purchases they already made, which the owner decision does not
   * cover. The monthly sync keeps refreshing it as before.
   */
  keepPayoutCap?: boolean;
}

export interface OfferLookupOptions {
  /**
   * Throw when the partner could not be asked (transport error, timeout, 5xx,
   * auth failure). A partner answer of "no such offer" still resolves `null`.
   */
  throwOnRequestError?: boolean;
}

/** The lookup options a provider forwards for {@link RefreshOfferOptions}. */
export function offerLookupOptions(
  options: RefreshOfferOptions | undefined,
): [] | [OfferLookupOptions] {
  // Forward nothing by default so existing callers keep their exact contract.
  return options?.surfaceRequestErrors === true
    ? [{ throwOnRequestError: true }]
    : [];
}

/**
 * Whether a partner request error is an answered "not found" (the offer is not
 * listed) rather than a failure to reach the partner. Network adapters wrap
 * upstream failures as `{ upstreamStatusCode }` without the raw axios error.
 */
export function isUpstreamNotFound(error: unknown): boolean {
  const response = (error as { getResponse?: () => unknown })?.getResponse?.();
  return (
    typeof response === 'object' &&
    response !== null &&
    (response as { upstreamStatusCode?: unknown }).upstreamStatusCode === 404
  );
}

/**
 * DI token for the array of registered {@link AffiliateNetworkProvider}s. The
 * affiliate module binds this to a factory over the concrete adapters; the
 * registry injects it.
 */
export const AFFILIATE_PROVIDERS = Symbol('AFFILIATE_PROVIDERS');
