"use client";

import { useQuery } from "@tanstack/react-query";

import { ControlLink } from "@/components/ui/control/Control";
import { apiClient } from "@/lib/api";
import type { ShopMarketplace } from "@/types/shopLinks";

import { CARD_CLASS, CardDescription, CardTitle } from "../brand/brandPageUi";
import { shopsHref } from "./shopLinkDisplay";

/**
 * The one summary line on a Shopee / Lazada brand page:
 * "Shops inside: N · M on · View all", linking to the Shops page filtered to
 * this brand and country (every country on the All tab).
 */
export default function ShopsInsideCard({
  brandName,
  marketplace,
  country,
}: {
  brandName: string;
  marketplace: ShopMarketplace;
  /** A country code, or undefined on the All tab. */
  country?: string;
}) {
  const { data, isPending, isError } = useQuery({
    queryKey: [
      "shop-links",
      "list",
      { marketplace, country, limit: 1, summary: true },
    ],
    queryFn: () =>
      apiClient.getShopLinks({
        marketplace,
        ...(country ? { country } : {}),
        limit: 1,
      }),
  });

  return (
    <section
      className={`${CARD_CLASS} flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between`}
    >
      <div className="min-w-0">
        <CardTitle>Shops inside {brandName}</CardTitle>
        <CardDescription>
          {isError
            ? "The shops could not be loaded."
            : isPending
              ? "Loading shops…"
              : `Shops inside: ${data.total.toLocaleString()} · ${data.on.toLocaleString()} on`}
        </CardDescription>
      </div>
      <ControlLink href={shopsHref(marketplace, country)}>
        View all shops →
      </ControlLink>
    </section>
  );
}
