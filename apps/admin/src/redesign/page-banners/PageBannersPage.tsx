"use client";

import { useQueries, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useMemo, useState } from "react";

import { buildBannerSlotFormState } from "@/components/banner/bannerFormPayload";
import { usePermissions } from "@/hooks/usePermissions";
import {
  SPECIFIC_PAGE_BANNER_TARGET_IDS,
  SPECIFIC_PAGE_BANNER_TARGETS,
  specificPageBannerAdminSurface,
} from "@/lib/bannerAdminSurfaces";
import { fetcher } from "@/lib/axios/client";
import {
  MARKET_FILTERS,
  marketDisplayName,
  parseMarketFilter,
} from "@/lib/marketFilter";
import { pathImage } from "@/utils/helper";
import type {
  BannerData,
  BannerRequestForm,
  BannerSlotId,
  SpecificPageBannerTargetId,
} from "@/types/banner";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DataTable, { type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import type { StatusTone } from "../ui/statusTones";
import PageBannerEditor from "./PageBannerEditor";
import {
  buildPageBannerRows,
  type PageBannerRow,
  type PageBannerStatusWords,
} from "./pageBannersModel";

const STATUS_TONE: Record<PageBannerStatusWords, StatusTone> = {
  Showing: "positive",
  "Starts later": "info",
  "Empty slot": "neutral",
  "Needs a picture": "warning",
  Off: "neutral",
  Ended: "returned",
};

/**
 * Page 53 · Page banners (#4242): one list of All brands, All shops and
 * Product discovery slides; Edit opens the side panel; Save shows the green
 * confirmation. Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=page-banners.
 */
export default function PageBannersPage() {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { can, canMutateGlobal } = usePermissions();
  const canManage = can("banner:manage") && (canMutateGlobal ?? true);

  const market = parseMarketFilter(searchParams.get("market")) ?? "TH";
  const [editing, setEditing] = useState<{
    targetId: SpecificPageBannerTargetId;
    slot: BannerSlotId;
  } | null>(null);
  const [form, setForm] = useState<BannerRequestForm>(() =>
    buildBannerSlotFormState(undefined, 1),
  );
  const [saved, setSaved] = useState<string | null>(null);

  const targetQueries = useQueries({
    queries: SPECIFIC_PAGE_BANNER_TARGET_IDS.map((id) => {
      const surface = specificPageBannerAdminSurface(id, market);
      return {
        queryKey: surface.queryKey,
        queryFn: () => fetcher(surface.fetchPath) as Promise<BannerData>,
      };
    }),
  });

  const byTarget = useMemo(() => {
    const map: Partial<
      Record<SpecificPageBannerTargetId, BannerData | undefined>
    > = {};
    SPECIFIC_PAGE_BANNER_TARGET_IDS.forEach((id, index) => {
      map[id] = targetQueries[index]?.data;
    });
    return map;
  }, [targetQueries]);

  const rows = useMemo(() => buildPageBannerRows(byTarget), [byTarget]);
  const loading = targetQueries.some((query) => query.isLoading);
  const loadError = targetQueries.find((query) => query.isError)?.error;

  const setMarket = useCallback(
    (next: string) => {
      const params = new URLSearchParams(searchParams.toString());
      if (!next || next === "TH") params.delete("market");
      else params.set("market", next);
      const qs = params.toString();
      router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
      setEditing(null);
      setSaved(null);
    },
    [pathname, router, searchParams],
  );

  const openEdit = useCallback(
    (row: PageBannerRow) => {
      setSaved(null);
      setForm(buildBannerSlotFormState(byTarget[row.targetId], row.slot));
      setEditing({ targetId: row.targetId, slot: row.slot });
    },
    [byTarget],
  );

  const closeEdit = useCallback(() => {
    setEditing(null);
  }, []);

  const editingSurface = editing
    ? specificPageBannerAdminSurface(editing.targetId, market)
    : null;
  const editingTitle = editing
    ? `${SPECIFIC_PAGE_BANNER_TARGETS[editing.targetId].label} · Slide No. ${editing.slot}`
    : "";

  const refreshTarget = useCallback(
    async (targetId: SpecificPageBannerTargetId) => {
      const surface = specificPageBannerAdminSurface(targetId, market);
      await queryClient.invalidateQueries({ queryKey: surface.queryKey });
    },
    [market, queryClient],
  );

  const columns = useMemo(
    () => buildColumns(canManage, openEdit),
    [canManage, openEdit],
  );

  return (
    <div className="flex min-h-0 flex-col gap-6">
      <PageHeader
        title="Page banners"
        icon="image"
        subtitle="Set the banner on top of All brands, All shops and Product discovery."
        actions={
          <FormField
            as="select"
            label="Market"
            hideLabel
            value={market}
            options={MARKET_FILTERS.map((code) => ({
              value: code,
              label: `${code} — ${marketDisplayName(code)}`,
            }))}
            onChange={(event) => setMarket(event.target.value)}
            className="w-[220px]"
          />
        }
      />

      {saved ? <Notice tone="confirmation">{saved}</Notice> : null}

      {loadError || loading ? (
        // One block for loading and failed, so the error line stays on the
        // page across both (#5710 review L2).
        <StateBlock
          variant="read"
          what="page banners"
          shape="rows"
          count={5}
          label="Loading page banners"
          error={loadError ?? null}
          onRetry={() => {
            targetQueries.forEach((query) => {
              if (query.isError) void query.refetch();
            });
          }}
        />
      ) : (
        <DataTable
          title="Page banners"
          columns={columns}
          rows={rows}
          rowKey={(row) => row.key}
          selectedKey={editing ? `${editing.targetId}:${editing.slot}` : null}
          minWidth={900}
          stacked={{
            title: (row) => `${row.pageLabel}, ${row.slotLabel}`,
            // Only the page's h1 is above this list.
            headingLevel: 2,
            status: "status",
            facts: ["page", "picture", "opens"],
            action: "action",
          }}
          density="list"
        />
      )}

      <DetailPanelDock>
        <PageBannerEditor
          open={Boolean(editing)}
          title={editingTitle}
          savePath={editingSurface?.fetchPath ?? ""}
          form={form}
          setForm={setForm}
          canManage={canManage}
          onClose={closeEdit}
          onSaved={async () => {
            if (!editing) return;
            await refreshTarget(editing.targetId);
            setSaved("Saved");
            setEditing(null);
          }}
          onCleared={async () => {
            if (!editing) return;
            await refreshTarget(editing.targetId);
            setSaved("Banner slot cleared");
            setEditing(null);
          }}
        />
      </DetailPanelDock>
    </div>
  );
}

function buildColumns(
  canManage: boolean,
  openEdit: (row: PageBannerRow) => void,
): DataTableColumn<PageBannerRow>[] {
  return [
    {
      key: "page",
      header: "Page",
      width: "minmax(140px, 1.1fr)",
      cell: (row) => (
        <span className="flex flex-col gap-0.5">
          <span className="font-medium">{row.pageLabel}</span>
          <span className="text-ggc-caption text-ggc-ink-muted">
            {row.slotLabel}
          </span>
        </span>
      ),
    },
    {
      key: "picture",
      header: "Picture",
      width: "96px",
      cell: (row) =>
        row.pictureSrc ? (
          // eslint-disable-next-line @next/next/no-img-element -- admin media proxy / mock URLs
          <img
            src={pathImage(row.pictureSrc, "banner")}
            alt=""
            className="rounded-ggc-md border-ggc-line h-12 w-20 border object-cover"
          />
        ) : (
          <span className="text-ggc-ink-muted">—</span>
        ),
    },
    {
      key: "opens",
      header: "Where it opens",
      width: "minmax(160px, 1.4fr)",
      cell: (row) => <span className="break-all">{row.opens}</span>,
    },
    {
      key: "status",
      header: "Status",
      width: "minmax(140px, 1fr)",
      cell: (row) => (
        <StatusPill
          label={row.status}
          tone={STATUS_TONE[row.status]}
          sub={row.statusDates}
        />
      ),
    },
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "96px",
      align: "end",
      cell: (row) =>
        canManage ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => openEdit(row)}
          >
            Edit
          </Button>
        ) : null,
    },
  ];
}
