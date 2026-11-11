"use client";

/**
 * Home page banner redesign (#4241 / tab 52): fill the five home slots per
 * market — picture, where it opens, dates — behind
 * `NEXT_PUBLIC_ADMIN_DESIGN_MIX=home-banner`. Legacy home-small is not shown.
 */

import { useQuery } from "@tanstack/react-query";
import { COMPILED_COUNTRIES } from "@gogocash/contracts";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useMemo, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { homeBannerAdminSurface } from "@/lib/bannerAdminSurfaces";
import { fetcher } from "@/lib/axios/client";
import { parseMarketFilter } from "@/lib/marketFilter";
import type { BannerData, BannerSlotId } from "@/types/banner";
import { pathImage } from "@/utils/helper";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import CountryPicker, { type CountryOption } from "../ui/CountryPicker";
import DetailPanelDock from "../ui/DetailPanelDock";
import ErrorLine from "../ui/ErrorLine";
import PhonePreview from "../ui/PhonePreview";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import Toast, { type ToastMessage } from "../ui/Toast";
import HomeBannerSlotEditor from "./HomeBannerSlotEditor";
import { homeBannerSlotRows } from "./homeBannerModel";
import PageContainer from "../ui/PageContainer";

const MARKET_COUNTRIES: readonly CountryOption[] = COMPILED_COUNTRIES.map(
  (country) => ({ code: country.iso2, name: country.name }),
);

/**
 * Home page banner (Marketing › Home page banner). Boards 1A–1D.
 */
export default function HomeBannerPage() {
  const { can, canMutateGlobal } = usePermissions();
  const canEdit = Boolean(can("banner:manage") && (canMutateGlobal ?? true));

  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const market = parseMarketFilter(searchParams.get("market")) ?? "TH";

  const cfg = useMemo(() => homeBannerAdminSurface(market), [market]);
  const bannerQuery = useQuery<BannerData>({
    queryKey: cfg.queryKey,
    queryFn: () => fetcher(cfg.fetchPath),
  });

  const [editingSlot, setEditingSlot] = useState<BannerSlotId | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const rows = useMemo(
    () => homeBannerSlotRows(bannerQuery.data),
    [bannerQuery.data],
  );
  const editingRow = rows.find((row) => row.slot === editingSlot) ?? null;

  const setMarket = useCallback(
    (code: string) => {
      const next = code || "TH";
      if (next === market) return;
      const params = new URLSearchParams(searchParams.toString());
      if (next === "TH") params.delete("market");
      else params.set("market", next);
      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname);
      setEditingSlot(null);
    },
    [market, pathname, router, searchParams],
  );

  const hasData = bannerQuery.data != null;
  const waiting = !hasData && (bannerQuery.isPending || bannerQuery.isLoading);
  const readFailed = bannerQuery.isError;
  let body = null;
  if (waiting) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading home page banners"
      />
    );
  } else if (hasData) {
    body = (
      <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {rows.map((row) => (
              <li
                key={row.slot}
                className="border-ggc-line bg-ggc-surface-raised rounded-ggc-lg flex flex-wrap items-center gap-4 border p-4"
              >
                <div className="bg-ggc-subtle rounded-ggc-md relative h-16 w-28 shrink-0 overflow-hidden">
                  {row.imageId ? (
                    // Decorative thumbnail; the slot name carries the meaning.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={pathImage(row.imageId)}
                      alt=""
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span className="text-ggc-caption text-ggc-ink-faint flex h-full items-center justify-center px-2 text-center">
                      No picture
                    </span>
                  )}
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <p className="text-ggc-body text-ggc-ink m-0 font-medium">
                    {row.label}
                  </p>
                  <p className="text-ggc-caption text-ggc-ink-muted m-0">
                    Opens {row.opensLabel}
                  </p>
                  <StatusPill
                    label={row.status}
                    tone={row.statusTone}
                    sub={row.scheduleLine || undefined}
                  />
                </div>
                {canEdit && !readFailed ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-label={`Edit ${row.label}`}
                    onClick={() => setEditingSlot(row.slot)}
                  >
                    Edit
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>

        <PhonePreview label={`Home screen preview, ${market}`}>
          <HomeBannerPhoneArt rows={rows} />
        </PhonePreview>
      </div>
    );
  }

  return (
    <PageContainer width="wide" className="relative">
      <PageHeader
        title="Home page banner"
        icon="image"
        tile="info"
        subtitle="Fill the banner slots on the app home page: what picture shows, where it opens, and between which dates."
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

      {/* Stays mounted for the page's life. A failed read is passed through
          even when cached slots are still on screen, and the slots stay under it. */}
      <ErrorLine
        error={readFailed ? bannerQuery.error : null}
        op="read"
        about="Could not load home page banners."
        onRetry={() => void bannerQuery.refetch()}
        onReload={() => void bannerQuery.refetch()}
      />
      {body}

      <DetailPanelDock>
        <HomeBannerSlotEditor
          open={editingSlot != null}
          slot={editingSlot}
          slotLabel={editingRow?.label ?? "Banner slot"}
          bannerData={bannerQuery.data}
          savePath={cfg.fetchPath}
          canEdit={canEdit && !readFailed}
          onClose={() => setEditingSlot(null)}
          onSaved={async (message) => {
            const result = await bannerQuery.refetch();
            if (result.isError) return;
            setToast({ title: message });
          }}
        />
      </DetailPanelDock>

      <Toast message={toast} onClose={() => setToast(null)} />
    </PageContainer>
  );
}

function HomeBannerPhoneArt({
  rows,
}: {
  rows: ReturnType<typeof homeBannerSlotRows>;
}) {
  const carousel = rows.filter((row) => row.slot <= 3);
  const lower = rows.filter((row) => row.slot >= 4);

  return (
    <div className="bg-ggc-subtle flex h-full w-full flex-col gap-3 p-4">
      <p className="text-ggc-caption text-ggc-ink-muted m-0 font-medium">
        Home
      </p>
      <div className="flex flex-col gap-2">
        {carousel.map((row) => (
          <SlotFrame key={row.slot} row={row} tall />
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2">
        {lower.map((row) => (
          <SlotFrame key={row.slot} row={row} />
        ))}
      </div>
    </div>
  );
}

function SlotFrame({
  row,
  tall = false,
}: {
  row: ReturnType<typeof homeBannerSlotRows>[number];
  tall?: boolean;
}) {
  const outlined = row.outlined
    ? "outline outline-2 outline-offset-[-2px] outline-ggc-accent"
    : "border-ggc-line border";
  return (
    <div
      className={`bg-ggc-surface-raised rounded-ggc-md overflow-hidden ${outlined} ${tall ? "h-28" : "h-20"}`}
      data-slot={row.slot}
      data-outlined={row.outlined ? "true" : "false"}
    >
      {row.imageId ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={pathImage(row.imageId)}
          alt=""
          className="h-full w-full object-cover"
        />
      ) : (
        <span className="text-ggc-caption text-ggc-ink-faint flex h-full items-center justify-center px-2 text-center">
          {row.label}
        </span>
      )}
    </div>
  );
}
