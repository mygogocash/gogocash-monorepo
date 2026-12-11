"use client";

/**
 * Pop-up status redesign (#4244 / tab 55): Not showing list for pop-ups and
 * banners together, plus today's Active pop-up on the phone. Behind
 * `NEXT_PUBLIC_ADMIN_DESIGN_MIX=popup-status`.
 */

import { COMPILED_COUNTRIES } from "@gogocash/contracts";
import { useQueries, useQuery } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useMemo } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { fetchAdminAppOpenPopups } from "@/lib/appOpenPopupApi";
import { popupTimezoneForAdminMarket } from "@/lib/appOpenPopupUiStatus";
import { fetcher } from "@/lib/axios/client";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { parseMarketFilter } from "@/lib/marketFilter";
import { safeMediaSrc } from "@/lib/securityPrimitives";
import type { BannerData } from "@/types/banner";

import PageHeader from "../PageHeader";
import { ButtonLink } from "../ui/Button";
import CountryPicker, { type CountryOption } from "../ui/CountryPicker";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import PhonePreview from "../ui/PhonePreview";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  buildPopupStatusSnapshot,
  popupStatusBannerSurfaces,
  type NotShowingRow,
} from "./popupStatusModel";
import PageContainer from "../ui/PageContainer";

const MARKET_COUNTRIES: readonly CountryOption[] = COMPILED_COUNTRIES.map(
  (country) => ({ code: country.iso2, name: country.name }),
);

/**
 * Pop-up status (Marketing › Pop-up status). Boards 1A–1D.
 */
export default function PopupStatusPage() {
  const { can, canMutateGlobal } = usePermissions();
  const canFix = Boolean(can("banner:manage") && (canMutateGlobal ?? true));

  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const market = parseMarketFilter(searchParams.get("market")) ?? "TH";
  const timezone = popupTimezoneForAdminMarket(market);

  const surfaces = useMemo(() => popupStatusBannerSurfaces(market), [market]);

  const popupsQuery = useQuery({
    queryKey: ["admin", "app-open-popups", market],
    queryFn: () => fetchAdminAppOpenPopups(market),
    retry: false,
  });

  const bannerQueries = useQueries({
    queries: surfaces.map((surface) => ({
      queryKey: surface.queryKey,
      queryFn: () => fetcher(surface.fetchPath) as Promise<BannerData>,
      retry: false,
    })),
  });

  const setMarket = useCallback(
    (code: string) => {
      const next = code || "TH";
      if (next === market) return;
      const params = new URLSearchParams(searchParams.toString());
      if (next === "TH") params.delete("market");
      else params.set("market", next);
      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname);
    },
    [market, pathname, router, searchParams],
  );

  const bannersPending = bannerQueries.some((query) => query.isPending);
  const bannersError = bannerQueries.find((query) => query.isError);
  const loadError = popupsQuery.isError
    ? popupsQuery.error
    : bannersError?.error;
  const isPending = popupsQuery.isPending || bannersPending;

  const snapshot = useMemo(() => {
    if (isPending || loadError || !popupsQuery.data) return null;
    return buildPopupStatusSnapshot({
      popups: popupsQuery.data,
      banners: surfaces.map((surface, index) => ({
        surface,
        data: bannerQueries[index]?.data,
      })),
      timezone,
      market,
    });
  }, [
    bannerQueries,
    isPending,
    loadError,
    market,
    popupsQuery.data,
    surfaces,
    timezone,
  ]);

  const columns = useMemo<DataTableColumn<NotShowingRow>[]>(
    () => [
      {
        key: "place",
        header: "Place",
        width: "minmax(0, 1.4fr)",
        cell: (row) => (
          <TextCell sub={row.pageLabel}>{row.placeLabel}</TextCell>
        ),
      },
      {
        key: "why",
        header: "Reason",
        width: "160px",
        cell: (row) => <StatusPill label={row.reason} tone={row.reasonTone} />,
      },
      {
        key: "opens",
        header: "Opens",
        width: "minmax(0, 1.2fr)",
        cell: (row) => <TextCell>{row.opensLabel}</TextCell>,
      },
      {
        key: "fix",
        header: "Fix",
        hideHeader: true,
        width: "140px",
        align: "end",
        cell: (row) =>
          canFix ? (
            <ButtonLink
              href={row.fixHref}
              variant="secondary"
              size="sm"
              aria-label={`${row.fixLabel} · ${row.placeLabel}`}
            >
              {row.fixLabel}
            </ButtonLink>
          ) : null,
      },
    ],
    [canFix],
  );

  let body;
  if (isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading pop-up status"
      />
    );
  } else if (loadError) {
    body = (
      <StateBlock
        variant="error"
        what="pop-up status"
        reason={getApiErrorMessage(loadError, "the server did not answer.")}
        onRetry={() => {
          void popupsQuery.refetch();
          for (const query of bannerQueries) void query.refetch();
        }}
      />
    );
  } else if (snapshot) {
    body = (
      <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <h2 className="text-ggc-section-title text-ggc-ink m-0 font-bold">
            Not showing
          </h2>
          {snapshot.notShowing.length === 0 ? (
            <StateBlock
              variant="empty"
              title="Nothing broken"
              text="Every place with content is live right now."
            />
          ) : (
            <DataTable
              title="Not showing"
              columns={columns}
              rows={snapshot.notShowing}
              rowKey={(row) => row.key}
              density="list"
              stacked={{
                title: (row) => `${row.placeLabel}, ${row.pageLabel}`,
                status: "why",
                facts: ["place", "opens"],
                action: "fix",
              }}
            />
          )}
        </div>

        <PhonePreview label={`App open preview, ${market}`}>
          <TodayPhoneArt today={snapshot.todayPopup} />
        </PhonePreview>
      </div>
    );
  }

  return (
    <PageContainer width="wide" className="relative">
      <PageHeader
        title="Pop-up status"
        icon="pulse"
        tile="violet"
        subtitle="See what members get today, and every pop-up or banner place that is not showing — with the reason and a way to fix it."
        actions={
          <CountryPicker
            countries={MARKET_COUNTRIES}
            value={
              MARKET_COUNTRIES.some((country) => country.code === market)
                ? market
                : "TH"
            }
            allLabel="Thailand"
            onChange={setMarket}
          />
        }
      />

      {body}
    </PageContainer>
  );
}

function TodayPhoneArt({
  today,
}: {
  today: ReturnType<typeof buildPopupStatusSnapshot>["todayPopup"];
}) {
  if (!today) {
    return (
      <div className="bg-ggc-subtle flex h-full w-full flex-col items-center justify-center gap-2 p-6">
        <p className="text-ggc-body text-ggc-ink m-0 font-medium">
          No pop-up today
        </p>
        <p className="text-ggc-caption text-ggc-ink-muted m-0 text-center">
          Members open straight to the home.
        </p>
      </div>
    );
  }

  const src = safeMediaSrc(
    today.imageMobile.trim() || today.imageDesktop.trim(),
  );
  return (
    <div className="bg-ggc-subtle flex h-full w-full flex-col items-center justify-center gap-3 p-6">
      <p className="text-ggc-caption text-ggc-ink-muted m-0 font-medium">
        App open
      </p>
      <div
        className="bg-ggc-surface-raised outline-ggc-accent rounded-ggc-lg h-72 w-48 overflow-hidden outline outline-2 outline-offset-[-2px]"
        data-outlined="true"
      >
        {src ? (
          // Decorative phone art; the list carries the meaning.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt="" className="h-full w-full object-cover" />
        ) : (
          <span className="text-ggc-caption text-ggc-ink-faint flex h-full items-center justify-center px-3 text-center">
            {today.label}
          </span>
        )}
      </div>
      <p className="text-ggc-caption text-ggc-ink-muted m-0 truncate text-center">
        Opens {today.opensLabel}
      </p>
    </div>
  );
}
