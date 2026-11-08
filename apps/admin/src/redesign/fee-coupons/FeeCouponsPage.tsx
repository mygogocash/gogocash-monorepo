"use client";

import { ADMIN_V2_OUT_OF_SCOPE_MESSAGE } from "@gogocash/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { formatMoney } from "@/redesign/format";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DataTable, { type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import FilterBar from "../ui/FilterBar";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import type { StatusTone } from "../ui/statusTones";
import SummaryFrames, { type SummaryType } from "../ui/SummaryFrames";
import FeeCouponEditor from "./FeeCouponEditor";
import {
  createFeeCoupon,
  getFeeCouponsSummary,
  listFeeCoupons,
  updateFeeCoupon,
  type FeeCoupon,
} from "./feeCouponApi";
import {
  boundedFeeCouponForm,
  buildFeeCouponEditBody,
  buildFeeCouponSavePayload,
  emptyFeeCouponForm,
  feeCouponRowControls,
  feeCouponStatusWords,
  feeCouponTitle,
  feeCouponToForm,
  feeCouponWindow,
  feeCouponWriteAccess,
  feeTakesOffWords,
  formCanSave,
  isFeeCouponEnded,
  isFeeCouponLive,
  randomFeeCouponCode,
  type FeeCouponForm,
  type FeeCouponFrameKey,
  type FeeCouponStatusWords,
} from "./feeCouponsModel";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";

const STATUS_TONE: Record<FeeCouponStatusWords, StatusTone> = {
  Live: "positive",
  "Starts later": "info",
  Ended: "returned",
  Off: "neutral",
  "Run out": "warning",
};

type PanelMode =
  { kind: "add" } | { kind: "edit"; id: string; from: FeeCouponForm };

/**
 * Page 49 · Withdraw fee coupons (#4238).
 * Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=fee-coupons.
 *
 * Boards: 1A list + frames, 1B add code already used, 1C saved,
 * 1D none yet, 1E loading, 1F could not load.
 *
 * UI only — never touches apps/api/src/withdraw/*.
 */
export default function FeeCouponsPage() {
  const queryClient = useQueryClient();
  const { apiRole, canMutateGlobal, countrySet } = usePermissions();
  // Only the admins the API takes a fee coupon write from (#5158). Below
  // Super Admin, a coupon only a Super Admin may save gets no Edit and no
  // Switch on, but keeps Switch off, which the API takes alone from any
  // admin who may write (#5216, feeCouponRowControls).
  const access = feeCouponWriteAccess({ apiRole, canMutateGlobal, countrySet });
  const mayWrite = access.mayWrite;

  const [search, setSearch] = useState("");
  const [frame, setFrame] = useState<FeeCouponFrameKey | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [panel, setPanel] = useState<PanelMode | null>(null);
  const [form, setForm] = useState<FeeCouponForm>(emptyFeeCouponForm());
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const searchArea = useRef<HTMLDivElement>(null);
  // The server trims the search; spaces alone list every coupon.
  const searched = search.trim();

  const listQ = useQuery({
    queryKey: ["fee-coupons", "list", search],
    queryFn: () => listFeeCoupons({ search, page: 1, limit: 100 }),
    retry: false,
  });

  const summaryQ = useQuery({
    queryKey: ["fee-coupons", "summary"],
    queryFn: () => getFeeCouponsSummary(),
    retry: false,
  });

  const outsideMarkets =
    listQ.isError &&
    getApiErrorMessage(listQ.error, "").includes(ADMIN_V2_OUT_OF_SCOPE_MESSAGE);

  const coupons = listQ.data?.data ?? [];
  const summary = summaryQ.data?.summary;

  const filtered = useMemo(() => {
    if (frame === "live") return coupons.filter((row) => isFeeCouponLive(row));
    if (frame === "ended")
      return coupons.filter((row) => isFeeCouponEnded(row));
    if (frame === "used") {
      return coupons.filter((row) => {
        const used = summary?.items[row._id]?.counts.used_this_month ?? 0;
        return used > 0 || row.quantity_used > 0;
      });
    }
    return coupons;
  }, [coupons, frame, summary]);

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const pageSafe = Math.min(page, totalPages);
  const pageRows = useMemo(() => {
    const start = (pageSafe - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, pageSafe, pageSize]);

  const liveCount = summary?.counts.live ?? 0;
  const usedCount = summary?.counts.used_this_month ?? 0;
  const endedCount = summary?.counts.ended ?? 0;
  const waivedSub = summary
    ? formatMoney(
        summary.totals.waived_this_month.amount,
        summary.totals.waived_this_month.currency,
      )
    : "Waiting on the server";

  const frameTypes = useMemo<SummaryType[]>(
    () => [
      {
        key: "live",
        label: "Live",
        color: "green",
        value: summary ? liveCount : "—",
        unit: liveCount === 1 ? "coupon" : "coupons",
        title: "Show only live fee coupons",
        pressedTitle: "Show all fee coupons",
      },
      {
        key: "used",
        label: "Used this month",
        color: "blue",
        value: summary ? usedCount : "—",
        unit: usedCount === 1 ? "use" : "uses",
        sub: waivedSub,
        title: "Show fee coupons used this month",
        pressedTitle: "Show all fee coupons",
      },
      {
        key: "ended",
        label: "Ended",
        color: "grey",
        value: summary ? endedCount : "—",
        unit: endedCount === 1 ? "coupon" : "coupons",
        title: "Show ended fee coupons",
        pressedTitle: "Show all fee coupons",
      },
    ],
    [endedCount, liveCount, summary, usedCount, waivedSub],
  );

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (panel?.kind === "edit") {
        // Only what the admin changed since Edit was pressed (#5157).
        return updateFeeCoupon(
          panel.id,
          buildFeeCouponEditBody(form, panel.from, panel.id),
        );
      }
      return createFeeCoupon(
        buildFeeCouponSavePayload(form, { editingId: null }),
      );
    },
    onSuccess: async () => {
      setSaveError(null);
      setSaved(form.name.trim() || form.code || "Fee coupon");
      setPanel(null);
      await queryClient.invalidateQueries({ queryKey: ["fee-coupons"] });
    },
    onError: (error) => {
      setSaveError(getApiErrorMessage(error, "Could not save"));
    },
  });

  // Switch off / Switch on sends `{ disabled }` alone, as the classic row's
  // Disable does (#5157), so it never rewrites the rest of the coupon.
  const switchMutation = useMutation({
    mutationFn: (row: FeeCoupon) =>
      updateFeeCoupon(row._id, { disabled: !row.disabled }),
    onMutate: () => {
      setSwitchError(null);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["fee-coupons"] });
    },
    onError: (error) => {
      setSwitchError(getApiErrorMessage(error, "Could not switch this coupon"));
    },
  });

  // Add opens as the Super Admin default or, below Super Admin, as a percent
  // off with a total uses limit, the one kind the API takes (#5158).
  const openAdd = () => {
    setSaveError(null);
    setForm({
      ...(access.mayManageElevated
        ? emptyFeeCouponForm()
        : boundedFeeCouponForm()),
      code: randomFeeCouponCode(),
      codeSource: "generate",
    });
    setPanel({ kind: "add" });
  };

  // Clear filters goes away once pressed: focus the search box, never the
  // page body.
  const clearSearch = () => {
    setSearch("");
    setFrame(null);
    setPage(1);
    searchArea.current
      ?.querySelector<HTMLInputElement>('input[type="search"]')
      ?.focus();
  };

  const columns: readonly DataTableColumn<FeeCoupon>[] = [
    {
      key: "coupon",
      header: "Coupon",
      width: "minmax(0, 1.6fr)",
      cell: (row) => {
        const title = feeCouponTitle(row);
        return (
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-ggc-ink font-medium">{title.title}</span>
            <span className="text-ggc-caption text-ggc-ink-muted font-mono">
              {title.sub}
            </span>
          </span>
        );
      },
    },
    {
      key: "takes",
      header: "Takes off",
      width: "minmax(140px, 1fr)",
      cell: (row) => feeTakesOffWords(row),
    },
    {
      key: "per",
      header: "Per member",
      width: "100px",
      cell: (row) => String(row.usage_per_user),
    },
    {
      key: "used",
      header: "Used",
      width: "88px",
      cell: (row) => String(row.quantity_used),
    },
    {
      key: "waived",
      header: "THB waived",
      width: "120px",
      type: "money",
      cell: (row) => {
        const item = summary?.items[row._id];
        if (!summaryQ.isSuccess) {
          return (
            <span className="text-ggc-ink-muted">Waiting on the server</span>
          );
        }
        if (!item) return formatMoney(0, "THB");
        return formatMoney(
          item.totals.waived.amount,
          item.totals.waived.currency,
        );
      },
    },
    {
      key: "window",
      header: "Window",
      width: "minmax(180px, 1.2fr)",
      cell: (row) => (
        <span className="text-ggc-caption text-ggc-ink-muted tabular-nums">
          {feeCouponWindow(row)}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "120px",
      cell: (row) => {
        const status = feeCouponStatusWords(row);
        return <StatusPill label={status} tone={STATUS_TONE[status]} />;
      },
    },
    {
      key: "actions",
      header: "Actions",
      width: "168px",
      cell: (row) => {
        if (!mayWrite) return null;
        const controls = feeCouponRowControls(access, row);
        if (!controls.mayEdit && !controls.maySwitch) {
          return (
            <span className="text-ggc-caption text-ggc-ink-muted">
              Super Admin only
            </span>
          );
        }
        return (
          <div className="flex flex-wrap gap-1">
            {controls.mayEdit ? (
              <Button
                type="button"
                variant="text"
                size="sm"
                onClick={() => {
                  setSaveError(null);
                  const loaded = feeCouponToForm(row);
                  setForm(loaded);
                  setPanel({ kind: "edit", id: row._id, from: loaded });
                }}
              >
                Edit
              </Button>
            ) : null}
            {controls.maySwitch ? (
              <Button
                type="button"
                variant="text"
                size="sm"
                disabled={switchMutation.isPending}
                onClick={() => switchMutation.mutate(row)}
              >
                {row.disabled ? "Switch on" : "Switch off"}
              </Button>
            ) : null}
          </div>
        );
      },
    },
  ];

  if (outsideMarkets) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader
          title="Withdraw fee coupons"
          icon="ticket"
          tile="accent"
          subtitle="Codes that cut or waive the withdrawal fee."
          sample
        />
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {ADMIN_V2_OUT_OF_SCOPE_MESSAGE}
        </p>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        title="Withdraw fee coupons"
        icon="ticket"
        tile="accent"
        subtitle="Run the codes that cut or waive the 20.00 THB withdrawal fee, and see how much fee they waived."
        sample
        actions={
          mayWrite ? (
            <Button
              type="button"
              variant="primary"
              size="header"
              onClick={openAdd}
            >
              Add a fee coupon
            </Button>
          ) : undefined
        }
      />

      {saved ? <Notice tone="confirmation">Saved {saved}.</Notice> : null}

      {switchError ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {switchError}
        </p>
      ) : null}

      {summaryQ.isLoading && listQ.isLoading ? (
        <StateBlock
          variant="loading"
          shape="frames"
          label="Loading withdraw fee coupons"
        />
      ) : (
        <SummaryFrames
          totals={[
            {
              label: "Fee coupons",
              value: coupons.length,
              unit: coupons.length === 1 ? "coupon" : "coupons",
              sub: summary
                ? `Live ${liveCount} · Used this month ${usedCount} · Ended ${endedCount}`
                : "Waiting on the server",
            },
          ]}
          types={frameTypes}
          pressedKey={frame}
          onToggle={(key) => {
            setFrame((current) =>
              current === key ? null : (key as FeeCouponFrameKey),
            );
            setPage(1);
          }}
        />
      )}

      <div ref={searchArea}>
        <FilterBar
          searchLabel="Find a coupon"
          searchPlaceholder="Name or code"
          searchValue={search}
          onSearchChange={(value) => {
            setSearch(value);
            setPage(1);
          }}
        />
      </div>

      {listQ.isLoading ? (
        <StateBlock
          variant="loading"
          shape="rows"
          label="Loading fee coupons"
        />
      ) : null}

      {listQ.isError && !outsideMarkets ? (
        <StateBlock
          variant="error"
          what="fee coupons"
          reason={getApiErrorMessage(listQ.error, "Could not load")}
          onRetry={() => void listQ.refetch()}
        />
      ) : null}

      {listQ.isSuccess && coupons.length === 0 && searched ? (
        <StateBlock
          variant="empty"
          title="No fee coupon matches"
          text={`Nothing for "${searched}" in name or code.`}
          onClearFilters={clearSearch}
        />
      ) : null}

      {listQ.isSuccess && coupons.length === 0 && !searched ? (
        <StateBlock
          variant="empty"
          title="No fee coupons yet"
          // Only an admin the API takes a write from is asked to add one,
          // and only for the kinds the API takes from them.
          text={
            !mayWrite
              ? "Fee coupons show here once one is added."
              : access.mayManageElevated
                ? "Add a fee coupon to cut or waive the withdrawal fee."
                : "Add a fee coupon to take a percent off the withdrawal fee."
          }
          action={
            mayWrite ? (
              <Button type="button" variant="primary" onClick={openAdd}>
                Add a fee coupon
              </Button>
            ) : undefined
          }
        />
      ) : null}

      {listQ.isSuccess && coupons.length > 0 && filtered.length === 0 ? (
        // A pressed frame that matches none of the coupons: say so, never a
        // table with a header and no rows (#5812 review r3, L4).
        <StateBlock
          variant="empty"
          title="No fee coupon matches"
          text="No coupon is in the frame you picked. Clear filters to see every coupon."
          onClearFilters={clearSearch}
        />
      ) : null}

      {listQ.isSuccess && filtered.length > 0 ? (
        <DataTable
          title="Fee coupons"
          columns={columns}
          rows={pageRows}
          rowKey={(row) => row._id}
          density="list"
          minWidth={1100}
          stacked={{
            title: (row) => feeCouponTitle(row).title,
            // Every coupon the system made is "Made by the system": its code
            // tells two apart.
            tieBreak: (row) => feeCouponTitle(row).sub,
            status: "status",
            facts: ["takes", "used", "waived", "window"],
            action: "actions",
            // The page's h1 is the only heading above the list.
            headingLevel: 2,
          }}
          pager={{
            page: pageSafe,
            pageSize: pageSize,
            total,
            onPageChange: setPage,
            onPageSizeChange: (size: number) => {
              setPageSize(size);
              setPage(1);
            },
          }}
        />
      ) : null}

      <DetailPanelDock>
        <FeeCouponEditor
          open={panel !== null}
          mode={panel?.kind === "edit" ? "edit" : "add"}
          form={form}
          editingId={panel?.kind === "edit" ? panel.id : null}
          onChange={(next) => {
            setSaveError(null);
            setForm(next);
          }}
          onClose={() => {
            setPanel(null);
            setSaveError(null);
          }}
          onSave={() => {
            if (!mayWrite) return;
            const editingId = panel?.kind === "edit" ? panel.id : null;
            if (
              !formCanSave(form, editingId, {
                mayManageElevated: access.mayManageElevated,
              })
            ) {
              return;
            }
            // Nothing changed: close without a request, so the API writes no
            // empty update and no activity row (#5157 review L4).
            const editBody =
              panel?.kind === "edit"
                ? buildFeeCouponEditBody(form, panel.from, panel.id)
                : null;
            if (editBody && Object.keys(editBody).length === 0) {
              setPanel(null);
              return;
            }
            saveMutation.mutate();
          }}
          busy={saveMutation.isPending}
          readOnly={!mayWrite}
          mayManageElevated={access.mayManageElevated}
          error={saveError}
        />
      </DetailPanelDock>
    </div>
  );
}
