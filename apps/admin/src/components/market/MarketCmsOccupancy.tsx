"use client";

import { HOME_MARKET } from "@gogocash/contracts";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";

import {
  homeBannerAdminSurface,
  specificPageBannerAdminSurface,
} from "@/lib/bannerAdminSurfaces";
import { fetchAdminAppOpenPopups } from "@/lib/appOpenPopupApi";
import { fetcher } from "@/lib/axios/client";
import apiClient, { type MarketReadiness } from "@/lib/api";
import { FEE_RULE_CELL } from "@/components/market/MarketAvailabilityPanel";
import { type MarketFilter } from "@/lib/marketFilter";
import {
  HOME_BANNER_SLOT_TOTAL,
  marketCmsHrefs,
  marketLaunchReadinessGates,
  occupiedHomeBannerSlotCount,
} from "@/lib/marketsCockpit";
import type { BannerData } from "@/types/banner";

function OccupancyRow({
  href,
  title,
  detail,
  note,
}: {
  href: string;
  title: string;
  detail: string;
  note?: string;
}) {
  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]">
      <Link
        href={href}
        className="text-sm font-medium text-gray-900 hover:underline dark:text-white"
      >
        {title}
      </Link>
      <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">{detail}</p>
      {note ? (
        <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{note}</p>
      ) : null}
    </div>
  );
}

export default function MarketCmsOccupancy({
  market,
}: {
  market: MarketFilter;
}) {
  const hrefs = marketCmsHrefs(market);
  const bannerSurface = homeBannerAdminSurface(market);

  const availabilityQuery = useQuery({
    queryKey: ["admin", "market-availability"],
    queryFn: () => apiClient.getMarketAvailability(),
  });
  const bannerQuery = useQuery({
    queryKey: [...bannerSurface.queryKey],
    queryFn: () => fetcher(bannerSurface.fetchPath) as Promise<BannerData>,
  });
  const popupsQuery = useQuery({
    queryKey: ["admin", "app-open-popups", market],
    queryFn: () => fetchAdminAppOpenPopups(market),
  });
  const topBrandsQuery = useQuery({
    queryKey: ["admin", "top-brands", market],
    queryFn: () => apiClient.getTopBrands(market),
  });
  const railsQuery = useQuery({
    queryKey: ["admin", "landing-rails", market],
    queryFn: () => apiClient.getLandingRails(market),
  });
  const allBrandsSurface = specificPageBannerAdminSurface("all-brands", market);
  const allShopsSurface = specificPageBannerAdminSurface("all-shops", market);
  const discoverySurface = specificPageBannerAdminSurface(
    "product-discovery",
    market,
  );
  const allBrandsQuery = useQuery({
    queryKey: [...allBrandsSurface.queryKey],
    queryFn: () => fetcher(allBrandsSurface.fetchPath) as Promise<BannerData>,
  });
  const allShopsQuery = useQuery({
    queryKey: [...allShopsSurface.queryKey],
    queryFn: () => fetcher(allShopsSurface.fetchPath) as Promise<BannerData>,
  });
  const discoveryQuery = useQuery({
    queryKey: [...discoverySurface.queryKey],
    queryFn: () => fetcher(discoverySurface.fetchPath) as Promise<BannerData>,
  });

  const readiness: MarketReadiness | undefined =
    availabilityQuery.data?.readiness?.find((row) => row.market === market);
  const feeCell = readiness ? FEE_RULE_CELL[readiness.feeRule] : undefined;
  const bannerCount = occupiedHomeBannerSlotCount(bannerQuery.data);
  const popupCount = popupsQuery.data?.length ?? 0;
  const desktopBrands = topBrandsQuery.data?.brandsDesktop?.length ?? 0;
  const mobileBrands = topBrandsQuery.data?.brandsMobile?.length ?? 0;
  const railCount = railsQuery.data?.rails?.length ?? 0;
  const launchGates = marketLaunchReadinessGates({
    feeRule: readiness?.feeRule,
    legalVariants: readiness?.legalVariants,
    homeBannerSlots: bannerCount,
    topBrandsDesktop: desktopBrands,
    topBrandsMobile: mobileBrands,
    landingRails: railCount,
  });

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
          Launch readiness
        </h2>
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Five gates on one surface. Fee still blocks unpause on the API. Empty
          market-tagged CMS does not inherit Thailand; untagged legacy docs may
          still serve until operators tag them.
        </p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {launchGates.map((gate) => (
            <div
              key={gate.id}
              className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]"
            >
              <p className="text-sm font-medium text-gray-900 dark:text-white">
                {gate.label}
              </p>
              <p className="mt-1 text-xs tracking-wide text-gray-500 uppercase dark:text-gray-400">
                {gate.status}
              </p>
              <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">
                {gate.detail}
              </p>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
          Home CMS
        </h2>
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Counts only. Edit artwork on the linked pages so a save cannot
          overwrite another country.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <OccupancyRow
            href={hrefs.banners}
            title="Home banners"
            detail={
              bannerQuery.isError
                ? "Could not read banners"
                : `${bannerCount} of ${HOME_BANNER_SLOT_TOTAL} slots with artwork`
            }
            note="Empty is empty — this market does not inherit Thailand."
          />
          <OccupancyRow
            href={hrefs.popups}
            title="App-open popups"
            detail={
              popupsQuery.isError
                ? "Could not read popups"
                : `${popupCount} popup${popupCount === 1 ? "" : "s"} in this market’s set`
            }
            note="Empty is empty — this market does not inherit Thailand."
          />
          <OccupancyRow
            href={hrefs.topBrands}
            title="Top brands"
            detail={
              topBrandsQuery.isError
                ? "Could not read top brands"
                : `${desktopBrands} desktop · ${mobileBrands} mobile`
            }
          />
          <OccupancyRow
            href={hrefs.landingRails}
            title="Landing rails"
            detail={
              railsQuery.isError
                ? "Could not read landing rails"
                : `${railCount} rail${railCount === 1 ? "" : "s"}`
            }
            note={
              market === HOME_MARKET
                ? undefined
                : "Empty stays empty — this market no longer inherits Thailand Top Brands or landing rails."
            }
          />
          <OccupancyRow
            href={hrefs.allBrands}
            title="All Brands carousel"
            detail={
              allBrandsQuery.isError
                ? "Could not read directory banners"
                : `${occupiedHomeBannerSlotCount(allBrandsQuery.data)} of 3 slides with artwork`
            }
            note="Empty is empty — this market does not inherit Thailand."
          />
          <OccupancyRow
            href={hrefs.allShops}
            title="All Shops carousel"
            detail={
              allShopsQuery.isError
                ? "Could not read directory banners"
                : `${occupiedHomeBannerSlotCount(allShopsQuery.data)} of 3 slides with artwork`
            }
            note="Empty is empty — this market does not inherit Thailand."
          />
          <OccupancyRow
            href={hrefs.productDiscovery}
            title="Product Discovery carousel"
            detail={
              discoveryQuery.isError
                ? "Could not read directory banners"
                : `${occupiedHomeBannerSlotCount(discoveryQuery.data)} of 3 slides with artwork`
            }
            note="Empty is empty — this market does not inherit Thailand."
          />
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
          Legal
        </h2>
        <OccupancyRow
          href={hrefs.legal}
          title="Legal documents"
          detail={
            readiness
              ? readiness.legalVariants > 0
                ? `${readiness.legalVariants} variant${readiness.legalVariants === 1 ? "" : "s"}`
                : "Base documents"
              : availabilityQuery.isError
                ? "Could not read legal readiness"
                : "—"
          }
          note="Zero = base documents. Signup still accepts BASE terms."
        />
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
          Fee
        </h2>
        <OccupancyRow
          href={hrefs.fee}
          title="Fee structure"
          detail={
            feeCell
              ? `${feeCell.label}${readiness?.feeRuleCurrency ? ` (${readiness.feeRuleCurrency})` : ""}`
              : availabilityQuery.isError
                ? "Could not read fee readiness"
                : "—"
          }
          note="The home market uses the global fee lane. Other markets need a USD withdraw-regions row."
        />
      </section>
    </div>
  );
}
